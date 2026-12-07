'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { getSavedScore, type SavedScoreRow } from '@/lib/savedScores'
import type { CatalogMapPlaceWithMetro } from '@/lib/catalogMapTypes'
import { catalogRowKey } from '@/lib/catalogMapTypes'
import type { WorkCommute } from '@/lib/workZones'
import { reweightScoreResponseFromPriorities, personalHousingScore, applyScenerySubPreferencesToScore } from '@/lib/reweight'
import { PILLAR_META, PILLAR_ORDER, isHappinessPillar, type PillarKey } from '@/lib/pillars'
import { PERSONAL_ROWS } from '@/components/catalog/fitOptions'
import type { ScoreResponse } from '@/types/api'
import { DEFAULT_PRIORITIES, type PillarPriorities } from '@/components/SearchOptions'
import PillarInfoIcon from '@/components/PillarInfoIcon'
import RelocationEquivalent from '@/components/RelocationEquivalent'
import InMetroPrice, { type PriceRow } from '@/components/InMetroPrice'
import type { HousingCost } from '@/lib/budgetCost'
import type { PlaceSpec } from '@/lib/relocation'
import { applyCommuteAndPeople, applyExplorerScoreAdjustments, readCompareContext, type CompareContext } from '@/lib/explorerScoreAdjust'

type ScoreMode = 'yours' | 'catalog'

/**
 * Phone layout for the compare page (inline styles cannot use media queries). Under 640px: the top bar scrolls with the page and wraps, with the place names on
 * their own line, the overall scoreboard scrolls with the page instead of staying pinned, and each pillar row becomes the pillar name,
 * then the two places side by side, then the difference bar, so no column is squeezed off the screen.
 */
const COMPARE_NARROW_CSS = `
@media (max-width: 640px) {
  .cmp-nav { position: static !important; flex-wrap: wrap; row-gap: 0.4rem; }
  .cmp-nav-names { flex: 1 1 100%; flex-wrap: wrap; row-gap: 0.15rem; }
  .cmp-nav-names > span { white-space: normal !important; }
  .cmp-score { position: static !important; }
  .cmp-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) !important; gap: 0.5rem !important; }
  .cmp-row > :nth-child(1) { grid-column: 1 / -1; order: 0; }
  .cmp-row > :nth-child(2) { order: 1; }
  .cmp-row > :nth-child(4) { order: 2; }
  .cmp-row > :nth-child(3) { grid-column: 1 / -1; order: 3; }
  .cmp-row-head > :nth-child(1), .cmp-row-head > :nth-child(3) { display: none; }
}
`

function isCatalogKey(id: string): boolean {
  return id.includes('|')
}

/** Identify a compared place for the cost estimate: catalog key, or a saved place's coordinates. */
function relocationSpec(id: string, row: SavedScoreRow | null): PlaceSpec | null {
  if (isCatalogKey(id)) return { key: id }
  const coords = (row?.score_payload as { coordinates?: { lat?: number; lon?: number } } | undefined)?.coordinates
  if (!row || typeof coords?.lat !== 'number' || typeof coords?.lon !== 'number') return null
  const li = (row.location_info ?? {}) as { city?: string; state?: string }
  return { saved: { name: row.input, lat: coords.lat, lon: coords.lon, city: li.city, state: li.state } }
}

async function loadRowForId(id: string): Promise<SavedScoreRow> {
  if (!isCatalogKey(id)) return getSavedScore(id)
  const res = await fetch('/api/catalog-map/all')
  if (!res.ok) throw new Error(`Catalog load failed (${res.status})`)
  const json = (await res.json()) as { places?: CatalogMapPlaceWithMetro[] }
  const listed = (json.places ?? []).find((p) => catalogRowKey(p.catalog) === id)
  if (!listed) throw new Error(`Catalog place not found: ${id}`)
  // The list payload is slimmed; the comparison needs the full per-pillar detail.
  const detailRes = await fetch(`/api/catalog-map?metro=${listed.metro}&key=${encodeURIComponent(id)}`)
  if (!detailRes.ok) throw new Error(`Catalog place load failed (${detailRes.status})`)
  const place = ((await detailRes.json()) as { place: CatalogMapPlaceWithMetro }).place
  const name = place.catalog.name + (place.catalog.county_borough ? `, ${place.catalog.county_borough}` : '')
  return {
    id,
    user_id: '',
    input: name,
    location_info: { city: place.catalog.name, state: place.catalog.state_abbr } as Record<string, unknown>,
    score_payload: place.score as unknown as Record<string, unknown>,
    // Not part of the saved-row shape: kept so Compare can add the commute and people pillars.
    work_commute: place.work_commute ?? null,
    lat: place.catalog.lat,
    lon: place.catalog.lon,
    metro: listed.metro,
    housing_cost: listed.housing_cost ?? null,
    priorities: null,
    created_at: '',
    updated_at: '',
  } as unknown as SavedScoreRow
}

const CATALOG_COMPARE_PRIORITIES: PillarPriorities = {
  ...DEFAULT_PRIORITIES,
  community_safety: 'Medium',
}

function prioritiesFromRow(row: SavedScoreRow): PillarPriorities {
  const p = row.priorities as Record<string, string> | null | undefined
  if (!p || typeof p !== 'object') {
    return isCatalogKey(row.id) ? CATALOG_COMPARE_PRIORITIES : { ...DEFAULT_PRIORITIES }
  }
  const levels = ['None', 'Low', 'Medium', 'High'] as const
  const out: Record<string, (typeof levels)[number]> = { ...DEFAULT_PRIORITIES }
  for (const k of Object.keys(out)) {
    const v = String(p[k] ?? '').trim()
    if (levels.includes(v as (typeof levels)[number])) {
      out[k] = v as (typeof levels)[number]
    }
  }
  return out as unknown as PillarPriorities
}

const STREET_ADDRESS_RE = /^\d+\s+\S/

function isStreetAddress(s: string): boolean {
  return STREET_ADDRESS_RE.test(s) || s.length > 40
}

function stateAbbr(state: string): string {
  const STATE_MAP: Record<string, string> = {
    Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA',
    Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA',
    Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA',
    Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD',
    Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO',
    Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
    'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND',
    Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI',
    'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT',
    Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI',
    Wyoming: 'WY', 'District of Columbia': 'DC',
  }
  if (state.length === 2) return state.toUpperCase()
  return STATE_MAP[state] ?? state
}

function placeDisplayParts(row: SavedScoreRow): { title: string; subtitle: string | null } {
  const input = typeof row.input === 'string' ? row.input.trim() : ''
  const loc = row.location_info as { city?: string; state?: string; zip?: string } | null | undefined

  if (input && isStreetAddress(input)) {
    const city = loc?.city?.trim()
    const state = loc?.state?.trim()
    const abbr = state ? stateAbbr(state) : ''
    const shortTitle = city && abbr ? `${city}, ${abbr}` : city || abbr || 'Unknown location'
    return { title: shortTitle, subtitle: input }
  }

  if (input) return { title: input, subtitle: null }

  const city = loc?.city?.trim() ?? ''
  const state = loc?.state?.trim() ?? ''
  const zip = loc?.zip?.trim() ?? ''
  const fallback = [city, state, zip].filter(Boolean).join(', ')
  return { title: fallback || 'Unknown location', subtitle: null }
}

function placeDisplayName(row: SavedScoreRow): string {
  return placeDisplayParts(row).title
}

type ComparePillarSide = {
  score: number | null
  confidence: number | null
  hasScore: boolean
  /** Gain-only priority scored below this place's total, so it is left out of the total. */
  leftOut: boolean
}

type PersonalKey = (typeof PERSONAL_ROWS)[number]['key']

type ComparePillarRow = {
  key: PillarKey | PersonalKey
  meta: { icon: string; name: string }
  isHappiness: boolean
  /** Commute / people rows: client-side personal priorities, not one of the 12 stored pillars. */
  personal: boolean
  a: ComparePillarSide
  b: ComparePillarSide
}

type SortBy = 'diff' | 'a' | 'b'

function getTier(score: number): { label: string } {
  if (score >= 90) return { label: 'Excellent' }
  if (score >= 75) return { label: 'Good' }
  if (score >= 60) return { label: 'Fair' }
  return { label: 'Poor' }
}

function CompareContent() {
  const { user, loading: authLoading } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const idA = searchParams.get('a')
  const idB = searchParams.get('b')

  const [rowA, setRowA] = useState<SavedScoreRow | null>(null)
  const [rowB, setRowB] = useState<SavedScoreRow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [sortBy, setSortBy] = useState<SortBy>('diff')
  // sessionStorage is only readable after mount (SSR renders without it), so load it in an effect.
  const [compareContext, setCompareContext] = useState<CompareContext | null>(null)
  const [householdIncome, setHouseholdIncome] = useState<number | null>(null)
  const [scoreMode, setScoreMode] = useState<ScoreMode>('yours')
  useEffect(() => {
    const ctx = readCompareContext()
    setCompareContext(ctx)
    try {
      const parsed = JSON.parse(localStorage.getItem('homefit_search_options') ?? 'null')
      const inc = ctx && ctx.householdIncome !== undefined ? ctx.householdIncome : parsed?.household_income
      setHouseholdIncome(typeof inc === 'number' && inc > 0 ? inc : null)
      if (!ctx && !(typeof inc === 'number' && inc > 0)) setScoreMode('catalog')
    } catch {
      if (!ctx) setScoreMode('catalog')
    }
  }, [])

  useEffect(() => {
    if (!idA || !idB || idA === idB) {
      setError('Select two different saved places to compare.')
      setLoading(false)
      return
    }
    const needsAuth = !isCatalogKey(idA) || !isCatalogKey(idB)
    if (needsAuth && !user) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    Promise.all([loadRowForId(idA), loadRowForId(idB)])
      .then(([a, b]) => {
        if (cancelled) return
        setRowA(a)
        setRowB(b)
      })
      .catch((e) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'Failed to load places for compare.')
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [idA, idB, user])

  const scoredARaw = rowA?.score_payload as ScoreResponse | undefined
  const scoredBRaw = rowB?.score_payload as ScoreResponse | undefined
  // "Your HomeFit": Explorer weights + score-affecting filters + household income.
  // "Catalog": the stored scores under each row's own (or default) weights.
  const personalize = (raw: ScoreResponse, row: SavedScoreRow): ScoreResponse => {
    const home = compareContext?.currentHome
    const isCurrentHome = !!home && isCatalogKey(row.id) && (home.key ? row.id === home.key : row.id.split('|')[0] === home.name)
    let out = personalHousingScore(raw, {
      income: householdIncome,
      housingCost: (row as unknown as { housing_cost?: HousingCost | null }).housing_cost ?? null,
      budget: compareContext?.budget ?? null,
      isCurrentHome,
      home,
    })
    if (compareContext) out = applyExplorerScoreAdjustments(out, compareContext.filters)
    if (compareContext) {
      const extra = row as unknown as { work_commute?: WorkCommute | null; lat?: number | string; lon?: number | string }
      const coords = (row.score_payload as { coordinates?: { lat?: number; lon?: number } } | undefined)?.coordinates
      out = applyCommuteAndPeople(
        out,
        { workCommute: extra.work_commute ?? null, lat: extra.lat ?? coords?.lat, lon: extra.lon ?? coords?.lon },
        compareContext
      )
      // Scenery / outdoors sub-preferences, applied last exactly as the Explorer listing does.
      const nb = compareContext.filters.filterNbTypes ?? []
      const ao = compareContext.filters.filterAoTypes ?? []
      if ((nb.length > 0 && nb.length < 4) || (ao.length > 0 && ao.length < 3)) {
        out = applyScenerySubPreferencesToScore(out, ao, null, nb)
      }
    }
    return out
  }

  const displayA = useMemo(() => {
    if (!rowA || !scoredARaw) return null
    if (scoreMode === 'yours') {
      return reweightScoreResponseFromPriorities(personalize(scoredARaw, rowA), compareContext?.priorities ?? prioritiesFromRow(rowA))
    }
    return reweightScoreResponseFromPriorities(scoredARaw, prioritiesFromRow(rowA))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowA, scoredARaw, scoreMode, compareContext, householdIncome])

  const displayB = useMemo(() => {
    if (!rowB || !scoredBRaw) return null
    if (scoreMode === 'yours') {
      return reweightScoreResponseFromPriorities(personalize(scoredBRaw, rowB), compareContext?.priorities ?? prioritiesFromRow(rowB))
    }
    return reweightScoreResponseFromPriorities(scoredBRaw, prioritiesFromRow(rowB))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowB, scoredBRaw, scoreMode, compareContext, householdIncome])

  const homefitA = typeof displayA?.total_score === 'number' ? displayA.total_score : null
  const homefitB = typeof displayB?.total_score === 'number' ? displayB.total_score : null
  const happinessA = typeof displayA?.happiness_index === 'number' ? displayA.happiness_index : null
  const happinessB = typeof displayB?.happiness_index === 'number' ? displayB.happiness_index : null

  const placeNameA = rowA ? placeDisplayName(rowA) : 'Place A'
  const placeNameB = rowB ? placeDisplayName(rowB) : 'Place B'

  const pillars: ComparePillarRow[] = useMemo(() => {
    if (!displayA || !displayB) return []
    const aPillars = displayA.livability_pillars as unknown as Record<string, { score?: number; confidence?: number; gain_only_left_out?: boolean }>
    const bPillars = displayB.livability_pillars as unknown as Record<string, { score?: number; confidence?: number; gain_only_left_out?: boolean }>
    const side = (pl: { score?: number; confidence?: number; gain_only_left_out?: boolean } | undefined): ComparePillarSide => {
      const score = typeof pl?.score === 'number' ? pl.score : null
      return { score, confidence: typeof pl?.confidence === 'number' ? pl.confidence : null, hasScore: score != null, leftOut: pl?.gain_only_left_out === true }
    }
    const standard: ComparePillarRow[] = PILLAR_ORDER.map((key) => ({
      key,
      meta: PILLAR_META[key],
      isHappiness: isHappinessPillar(key),
      personal: false,
      a: side(aPillars[key]),
      b: side(bPillars[key]),
    }))
    // Commute and people rows appear once the Explorer added them (a work hub picked, people added),
    // the same personal pillars that already count toward the HomeFit score above.
    const personal: ComparePillarRow[] = PERSONAL_ROWS
      .filter((r) => typeof aPillars[r.key]?.score === 'number' || typeof bPillars[r.key]?.score === 'number')
      .map((r) => ({
        key: r.key,
        meta: { icon: r.icon, name: r.name },
        // Your commute replaces the area commute term in the Happiness Index; the people rows don't feed it.
        isHappiness: r.key === 'commute_time',
        personal: true,
        a: side(aPillars[r.key]),
        b: side(bPillars[r.key]),
      }))
    return [...standard, ...personal]
  }, [displayA, displayB])

  const wins = useMemo(() => {
    let aWins = 0
    let bWins = 0
    let ties = 0
    pillars.forEach((p) => {
      if (!p.a.hasScore || !p.b.hasScore) return
      const diff = Math.abs((p.a.score ?? 0) - (p.b.score ?? 0))
      if (diff <= 1) ties += 1
      else if (p.a.score! > p.b.score!) aWins += 1
      else bWins += 1
    })
    return { aWins, bWins, ties }
  }, [pillars])

  const sortedPillars: ComparePillarRow[] = useMemo(() => {
    const base = [...pillars]
    const value = (p: ComparePillarRow) => {
      const a = p.a.score
      const b = p.b.score
      if (a == null || b == null) return -1
      if (sortBy === 'diff') return Math.abs(a - b)
      if (sortBy === 'a') return a
      return b
    }
    base.sort((p1, p2) => {
      const v1 = value(p1)
      const v2 = value(p2)
      if (v1 === -1 && v2 === -1) return 0
      if (v1 === -1) return 1
      if (v2 === -1) return -1
      return v2 - v1
    })
    return base
  }, [pillars, sortBy])

  const summary = useMemo(() => {
    if (!pillars.length) {
      return { aLeads: [] as string[], bLeads: [] as string[], aUnscored: 0, bUnscored: 0 }
    }
    type Lead = { name: string; delta: number }
    const aLeads: Lead[] = []
    const bLeads: Lead[] = []
    let aUnscored = 0
    let bUnscored = 0
    pillars.forEach((p) => {
      if (!p.a.hasScore && !p.personal) aUnscored += 1
      if (!p.b.hasScore && !p.personal) bUnscored += 1
      if (p.a.hasScore && p.b.hasScore) {
        const delta = (p.a.score ?? 0) - (p.b.score ?? 0)
        if (delta > 0) aLeads.push({ name: p.meta.name, delta })
        else if (delta < 0) bLeads.push({ name: p.meta.name, delta: -delta })
      }
    })
    const byDelta = (arr: Lead[]) =>
      arr
        .sort((x, y) => y.delta - x.delta)
        .slice(0, 3)
        .map((item) => item.name)
    return {
      aLeads: byDelta(aLeads),
      bLeads: byDelta(bLeads),
      aUnscored,
      bUnscored,
    }
  }, [pillars])

  const homefitWinner =
    homefitA != null && homefitB != null
      ? homefitA > homefitB
        ? 'a'
        : homefitB > homefitA
          ? 'b'
          : 'tie'
      : 'tie'

  const catalogCompare = !!idA && !!idB && isCatalogKey(idA) && isCatalogKey(idB)
  if (!authLoading && !user && !catalogCompare) {
    router.replace('/saved')
    return null
  }

  return (
    <main className="hf-page hf-page-no-hero">
      <div className="hf-container">
        <style>{COMPARE_NARROW_CSS}</style>
        <nav
          className="cmp-nav"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            padding: '0.75rem 0.25rem',
            backdropFilter: 'blur(12px)',
            background: 'color-mix(in srgb, var(--hf-page-bg) 80%, transparent)',
            borderBottom: '1px solid var(--hf-border)',
          }}
        >
          <div className="cmp-nav-names" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
            <Link href="/saved" className="hf-btn-link" style={{ fontSize: '0.9rem' }}>
              ← My places
            </Link>
            <span className="tr-muted" style={{ fontSize: '0.85rem' }}>
              Comparing
            </span>
            <span style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--hf-homefit-green)', whiteSpace: 'nowrap' }}>
              {placeNameA}
            </span>
            <span className="tr-muted" style={{ fontSize: '0.85rem' }}>
              vs
            </span>
            <span style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--hf-compare-b-accent)', whiteSpace: 'nowrap' }}>
              {placeNameB}
            </span>
          </div>
          <div role="group" aria-label="Score source" style={{ display: 'inline-flex', flexShrink: 0, borderRadius: 10, border: '1px solid var(--hf-border)', overflow: 'hidden', background: 'var(--hf-bg-subtle)' }}>
            {([['yours', 'Your HomeFit'], ['catalog', 'Catalog']] as const).map(([mode, label], i) => {
              const active = scoreMode === mode
              const disabled = mode === 'yours' && !compareContext && !householdIncome
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  disabled={disabled}
                  title={disabled ? 'Set weights or filters in Explore first' : undefined}
                  onClick={() => setScoreMode(mode)}
                  style={{
                    border: 'none',
                    borderRight: i === 0 ? '1px solid var(--hf-border)' : undefined,
                    padding: '0.45rem 0.7rem',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    background: active ? 'var(--hf-card-bg)' : 'transparent',
                    color: active ? 'var(--hf-text-primary)' : 'var(--hf-text-secondary)',
                    boxShadow: active ? 'inset 0 0 0 1px var(--hf-border)' : undefined,
                    opacity: disabled ? 0.5 : 1,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </nav>

        {loading && (
          <p className="tr-muted" style={{ marginTop: '1.5rem' }}>
            Loading comparison…
          </p>
        )}
        {!loading && error && (
          <div className="hf-card" style={{ marginTop: '1.5rem' }}>
            <p className="hf-auth-error" role="alert">
              {error}
            </p>
            <Link href="/saved" className="hf-btn-link" style={{ marginTop: '0.5rem', display: 'inline-block' }}>
              ← Back to My places
            </Link>
          </div>
        )}

        {!loading && !error && displayA && displayB && (
          <>
            <section
              aria-label="Overall comparison"
              className="cmp-score"
              style={{
                position: 'sticky',
                top: 48,
                zIndex: 90,
                marginTop: '0.75rem',
                background: 'var(--hf-card-bg)',
                borderRadius: 16,
                border: '1px solid var(--hf-border)',
                boxShadow: '0 6px 18px rgba(0,0,0,0.05)',
                overflow: 'hidden',
              }}
            >
              <div style={{ display: 'flex', height: 4 }}>
                <div
                  style={{
                    flex: 1,
                    background:
                      homefitWinner === 'a'
                        ? 'var(--hf-homefit-green)'
                        : 'color-mix(in srgb, var(--hf-border) 70%, transparent)',
                  }}
                />
                <div
                  style={{
                    flex: 1,
                    background:
                      homefitWinner === 'b'
                        ? 'var(--hf-compare-b-accent)'
                        : 'color-mix(in srgb, var(--hf-border) 70%, transparent)',
                  }}
                />
              </div>
              <div
                style={{
                  padding: '0.9rem 1.25rem 0.4rem',
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0,1fr) auto minmax(0,1fr)',
                  gap: '1.25rem',
                  alignItems: 'center',
                }}
              >
                <div style={{ textAlign: 'left', minWidth: 0 }}>
                  <div className="tr-label" style={{ marginBottom: '0.25rem', fontSize: '0.8rem' }}>
                    {placeNameA.toUpperCase()}
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--hf-homefit-green)' }}>
                    {homefitA != null ? homefitA.toFixed(1) : '—'}
                  </div>
                  <div className="tr-muted" style={{ fontSize: '0.85rem', marginTop: '0.15rem' }}>
                    Trovamo Score
                  </div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 600, marginTop: '0.2rem', color: 'var(--hf-happiness-teal)' }}>
                    {happinessA != null ? `Happiness ${happinessA.toFixed(1)}` : 'Happiness —'}
                  </div>
                  <div className="tr-muted" style={{ fontSize: '0.8rem', marginTop: '0.15rem' }}>
                    {wins.aWins} wins · {wins.ties} ties
                  </div>
                </div>

                <div style={{ textAlign: 'center' }}>
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: '50%',
                      border: '2px solid var(--hf-border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: '0.9rem',
                    }}
                  >
                    VS
                  </div>
                </div>

                <div style={{ textAlign: 'right', minWidth: 0 }}>
                  <div className="tr-label" style={{ marginBottom: '0.25rem', fontSize: '0.8rem' }}>
                    {placeNameB.toUpperCase()}
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--hf-compare-b-accent)' }}>
                    {homefitB != null ? homefitB.toFixed(1) : '—'}
                  </div>
                  <div className="tr-muted" style={{ fontSize: '0.85rem', marginTop: '0.15rem' }}>
                    Trovamo Score
                  </div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 600, marginTop: '0.2rem', color: 'var(--hf-happiness-teal)' }}>
                    {happinessB != null ? `Happiness ${happinessB.toFixed(1)}` : 'Happiness —'}
                  </div>
                  <div className="tr-muted" style={{ fontSize: '0.8rem', marginTop: '0.15rem' }}>
                    {wins.ties} ties · {wins.bWins} wins
                  </div>
                </div>
              </div>

              <div
                style={{
                  borderTop: '1px solid var(--hf-border)',
                  padding: '0.5rem 1.25rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, flex: 1, overflowX: 'auto' }}>
                  <span className="tr-label" style={{ fontSize: '0.75rem', flexShrink: 0 }}>
                    SORT BY
                  </span>
                  <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => setSortBy('diff')}
                      className={sortBy === 'diff' ? 'hf-btn-secondary' : 'hf-btn-link'}
                      style={{
                        fontSize: '0.85rem',
                        padding: '0.3rem 0.75rem',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Biggest difference
                    </button>
                    <button
                      type="button"
                      onClick={() => setSortBy('a')}
                      className={sortBy === 'a' ? 'hf-btn-secondary' : 'hf-btn-link'}
                      style={{
                        fontSize: '0.85rem',
                        padding: '0.3rem 0.75rem',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {placeNameA}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSortBy('b')}
                      className={sortBy === 'b' ? 'hf-btn-secondary' : 'hf-btn-link'}
                      style={{
                        fontSize: '0.85rem',
                        padding: '0.3rem 0.75rem',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {placeNameB}
                    </button>
                  </div>
                </div>
              </div>
            </section>
            {idA && idB && (() => {
              const specA = relocationSpec(idA, rowA)
              const specB = relocationSpec(idB, rowB)
              const priceOf = (row: SavedScoreRow | null, name: string): PriceRow | null => {
                const x = row as unknown as { metro?: string; housing_cost?: HousingCost | null } | null
                return x?.metro ? { name, metro: x.metro, cost: x.housing_cost ?? null } : null
              }
              const pa = priceOf(rowA, placeNameA)
              const pb = priceOf(rowB, placeNameB)
              if (pa && pb && pa.metro === pb.metro) {
                return <InMetroPrice a={pa} b={pb} budget={compareContext?.budget ?? null} income={householdIncome} />
              }
              if (!specA && !specB) return null
              return (
                <section aria-label="Cost of living" style={{ marginTop: '0.75rem', display: 'grid', gap: '0.5rem', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
                  {specA && (
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--hf-homefit-green)', marginBottom: 4 }}>{placeNameA}</div>
                      <RelocationEquivalent dest={specA} fallbackOrigin={specB ?? undefined} />
                    </div>
                  )}
                  {specB && (
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--hf-compare-b-accent)', marginBottom: 4 }}>{placeNameB}</div>
                      <RelocationEquivalent dest={specB} fallbackOrigin={specA ?? undefined} />
                    </div>
                  )}
                </section>
              )
            })()}

            <section style={{ marginTop: '1rem' }}>
              <div
                className="cmp-row cmp-row-head"
                style={{
                  display: 'grid',
                  gridTemplateColumns: '200px minmax(0,1fr) 80px minmax(0,1fr)',
                  gap: '0.5rem',
                  padding: '0.5rem 0.75rem',
                  borderBottom: '1px solid var(--hf-border)',
                  fontSize: '0.8rem',
                  textTransform: 'uppercase',
                  color: 'var(--hf-text-secondary)',
                }}
              >
                <div>Pillar</div>
                <div style={{ textAlign: 'center', color: 'var(--hf-homefit-green)', fontWeight: 600 }}>
                  {placeNameA.toUpperCase()}
                </div>
                <div />
                <div style={{ textAlign: 'center', color: 'var(--hf-compare-b-accent)', fontWeight: 600 }}>
                  {placeNameB.toUpperCase()}
                </div>
              </div>

              <div
                style={{
                  borderRadius: 16,
                  border: '1px solid var(--hf-border)',
                  overflow: 'hidden',
                  marginTop: '0.5rem',
                }}
              >
                {sortedPillars.map((p, idx) => {
                  const aScore = p.a.score
                  const bScore = p.b.score
                  const bothScored = p.a.hasScore && p.b.hasScore
                  const winner =
                    bothScored && aScore != null && bScore != null
                      ? aScore > bScore
                        ? 'a'
                        : bScore > aScore
                          ? 'b'
                          : 'tie'
                      : 'none'
                  const delta = bothScored && aScore != null && bScore != null ? aScore - bScore : null
                  const absDelta = delta != null ? Math.abs(delta) : 0
                  const maxDelta = 50
                  const fillPct = Math.min(1, absDelta / maxDelta) * 100
                  return (
                    <div
                      key={p.key}
                      className="cmp-row"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '200px minmax(0,1fr) 80px minmax(0,1fr)',
                        gap: '0.75rem',
                        padding: '0.75rem 0.75rem',
                        background: idx % 2 === 0 ? 'var(--hf-card-bg)' : 'var(--hf-bg-subtle)',
                        borderTop: idx === 0 ? 'none' : '1px solid var(--hf-border)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{ fontSize: '1.2rem' }}>{p.meta.icon}</span>
                        <div>
                          <div style={{ fontWeight: 700, color: 'var(--hf-text-primary)', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                            {p.meta.name}
                            {!p.personal && <PillarInfoIcon pillarKey={p.key as PillarKey} />}
                          </div>
                          {p.isHappiness && (
                            <div style={{ marginTop: '0.15rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                              <span
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: '50%',
                                  background: 'var(--hf-happiness-teal)',
                                }}
                              />
                              <span className="tr-muted" style={{ fontSize: '0.8rem' }}>
                                Happiness
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Place A column */}
                      <div
                        style={{
                          textAlign: 'center',
                          paddingLeft: '0.5rem',
                          borderLeft:
                            winner === 'a'
                              ? '3px solid var(--hf-homefit-green)'
                              : '3px solid transparent',
                        }}
                      >
                        {p.a.hasScore && aScore != null ? (
                          <>
                            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--hf-text-primary)' }}>
                              {aScore.toFixed(0)}
                            </div>
                            <div
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '0.15rem 0.5rem',
                                borderRadius: 999,
                                border: '1px solid var(--hf-border)',
                                fontSize: '0.75rem',
                                marginTop: '0.1rem',
                              }}
                            >
                              {getTier(aScore).label}
                            </div>
                            <div className="tr-muted" style={{ fontSize: '0.75rem', marginTop: '0.2rem' }}>
                              {p.a.leftOut ? 'Not counted: only adds when it lifts the score' : p.a.confidence != null ? `${p.a.confidence.toFixed(0)}% confidence` : '—'}
                            </div>
                          </>
                        ) : (
                          <div className="tr-muted" style={{ opacity: 0.5, fontSize: '0.85rem' }}>
                            —<br />
                            <span style={{ fontSize: '0.75rem' }}>{p.key === 'acquaintances_nearby' ? 'None within walking distance' : p.key === 'commute_time' ? 'No route for this place' : p.key === 'social_connection' ? 'No one close by' : 'No data for this place'}</span>
                            <br />
                            {!p.personal && <button
                              type="button"
                              onClick={() => router.push(`/saved/${idA ?? ''}?pillar=${p.key}`)}
                              className="hf-btn-link"
                              style={{ fontSize: '0.8rem', paddingTop: '0.15rem' }}
                            >
                              + Score
                            </button>}
                          </div>
                        )}
                      </div>

                      {/* Delta bar */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '0.8rem',
                          color: 'var(--hf-text-secondary)',
                        }}
                      >
                        {bothScored && delta != null ? (
                          <div
                            style={{
                              width: '100%',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 2,
                            }}
                          >
                            <div
                              style={{
                                flex: 1,
                                height: 4,
                                background: 'var(--hf-border)',
                                borderRadius: 999,
                                overflow: 'hidden',
                              }}
                            >
                              {delta > 0 && (
                                <div
                                  style={{
                                    width: `${fillPct}%`,
                                    height: '100%',
                                    background: 'var(--hf-homefit-green)',
                                  }}
                                />
                              )}
                            </div>
                            <div style={{ minWidth: 24, textAlign: 'center', fontSize: '0.8rem' }}>
                              {absDelta < 0.5 ? '=' : `${delta > 0 ? '+' : '-'}${absDelta.toFixed(0)}`}
                            </div>
                            <div
                              style={{
                                flex: 1,
                                height: 4,
                                background: 'var(--hf-border)',
                                borderRadius: 999,
                                overflow: 'hidden',
                              }}
                            >
                              {delta < 0 && (
                                <div
                                  style={{
                                    width: `${fillPct}%`,
                                    height: '100%',
                                    background: 'var(--hf-compare-b-accent)',
                                  }}
                                />
                              )}
                            </div>
                          </div>
                        ) : null}
                      </div>

                      {/* Place B column */}
                      <div
                        style={{
                          textAlign: 'center',
                          paddingRight: '0.5rem',
                          borderRight:
                            winner === 'b'
                              ? '3px solid var(--hf-compare-b-accent)'
                              : '3px solid transparent',
                        }}
                      >
                        {p.b.hasScore && bScore != null ? (
                          <>
                            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--hf-text-primary)' }}>
                              {bScore.toFixed(0)}
                            </div>
                            <div
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '0.15rem 0.5rem',
                                borderRadius: 999,
                                border: '1px solid var(--hf-border)',
                                fontSize: '0.75rem',
                                marginTop: '0.1rem',
                              }}
                            >
                              {getTier(bScore).label}
                            </div>
                            <div className="tr-muted" style={{ fontSize: '0.75rem', marginTop: '0.2rem' }}>
                              {p.b.leftOut ? 'Not counted: only adds when it lifts the score' : p.b.confidence != null ? `${p.b.confidence.toFixed(0)}% confidence` : '—'}
                            </div>
                          </>
                        ) : (
                          <div className="tr-muted" style={{ opacity: 0.5, fontSize: '0.85rem' }}>
                            —<br />
                            <span style={{ fontSize: '0.75rem' }}>{p.key === 'acquaintances_nearby' ? 'None within walking distance' : p.key === 'commute_time' ? 'No route for this place' : p.key === 'social_connection' ? 'No one close by' : 'No data for this place'}</span>
                            <br />
                            {!p.personal && <button
                              type="button"
                              onClick={() => router.push(`/saved/${idB ?? ''}?pillar=${p.key}`)}
                              className="hf-btn-link"
                              style={{ fontSize: '0.8rem', paddingTop: '0.15rem' }}
                            >
                              + Score
                            </button>}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            <section
              style={{
                marginTop: '1.75rem',
                marginBottom: '2.5rem',
                padding: '1rem 1.25rem',
                borderRadius: 12,
                background: 'var(--hf-bg-subtle)',
                border: '1px solid var(--hf-border)',
                maxWidth: 700,
              }}
            >
              <div className="tr-label" style={{ marginBottom: '0.5rem' }}>
                Summary
              </div>
              <p
                style={{
                  margin: 0,
                  fontSize: '0.98rem',
                  lineHeight: 1.5,
                  color: 'var(--hf-text-primary)',
                }}
              >
                <strong style={{ color: 'var(--hf-homefit-green)' }}>{placeNameA}</strong> leads on{' '}
                {summary.aLeads.length ? summary.aLeads.join(', ') : 'no pillars yet'}.
                {' '}
                <strong style={{ color: 'var(--hf-compare-b-accent)' }}>{placeNameB}</strong> leads on{' '}
                {summary.bLeads.length ? summary.bLeads.join(', ') : 'no pillars yet'}.
                {(summary.aUnscored > 0 || summary.bUnscored > 0) && (
                  <>
                    {' '}
                    {summary.aUnscored > 0 && (
                      <>
                        {summary.aUnscored} pillar{summary.aUnscored === 1 ? '' : 's'} unscored for {placeNameA}.
                      </>
                    )}
                    {summary.bUnscored > 0 && (
                      <>
                        {' '}
                        {summary.bUnscored} pillar{summary.bUnscored === 1 ? '' : 's'} unscored for {placeNameB}.
                      </>
                    )}{' '}
                    Use the <span style={{ fontWeight: 600 }}>+ Score</span> links above to fill the gaps.
                  </>
                )}
              </p>
            </section>
          </>
        )}
      </div>
    </main>
  )
}

export default function ComparePage() {
  return (
    <Suspense
      fallback={
        <main className="hf-page hf-page-no-hero">
          <div className="hf-container">
            <p className="tr-muted" style={{ marginTop: '1.5rem' }}>Loading comparison…</p>
          </div>
        </main>
      }
    >
      <CompareContent />
    </Suspense>
  )
}

