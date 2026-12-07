import type { ScoreResponse } from '@/types/api'
import { PILLAR_ORDER, type PillarKey, computeHappinessIndex } from '@/lib/pillars'
import type { PillarPriorities } from '@/components/SearchOptions'
import { socialConnectionScore, acquaintancesNearbyScore, type SocialConnectionTier } from '@/lib/socialProximity'
import { bestCost, minBeds, type Beds, type HousingCost } from '@/lib/budgetCost'
export { closeTieProximityScore, acquaintanceProximityScore, socialConnectionScore, acquaintancesNearbyScore } from '@/lib/socialProximity'
export type { SocialConnectionTier, SocialConnectionPoint } from '@/lib/socialProximity'
import { commutePillarScore, commuteTimeScore } from '@/lib/commuteTime'
import { applyAoPreferences, applyWaterfrontPreference, type WaterfrontSubPreference } from '@/lib/aoPreference'
import { applyNbPreferencesV9 } from '@/lib/nbPreference'

type PriorityLevel = 'None' | 'Low' | 'Medium' | 'High'

function equalAllocation(pillars: PillarKey[]): Record<string, number> {
  const out: Record<string, number> = {}
  const equal = 100 / pillars.length
  let remainder = 100
  for (let i = 0; i < pillars.length; i++) {
    const k = pillars[i]
    if (i < pillars.length - 1) {
      const tokens = Math.trunc(equal)
      out[k] = tokens
      remainder -= tokens
    } else {
      out[k] = remainder
    }
  }
  return out
}

function prioritiesToTokens(priorities: Partial<Record<string, string>> | null | undefined): Record<string, number> {
  if (!priorities) return equalAllocation(PILLAR_ORDER)

  // Include extra keys (e.g. natural_beauty) that are in priorities but not PILLAR_ORDER.
  const allKeys: string[] = [...PILLAR_ORDER]
  for (const k of Object.keys(priorities)) {
    if (!allKeys.includes(k) && String(priorities[k] ?? 'none').toLowerCase().trim() !== 'none') {
      allKeys.push(k)
    }
  }

  const weights: Record<string, number> = {}
  const weightMap: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3 }

  let totalWeight = 0
  for (const k of allKeys) {
    const raw = String(priorities[k] ?? 'none').toLowerCase().trim()
    const w = weightMap[raw] ?? 0
    weights[k] = w
    totalWeight += w
  }

  if (totalWeight <= 0) return equalAllocation(PILLAR_ORDER)

  // Largest remainder method, mirroring backend behavior (stable tie-break by original pillar order).
  const proportional: Record<string, number> = {}
  const fractional: Array<{ k: string; frac: number; idx: number }> = []
  for (let idx = 0; idx < allKeys.length; idx++) {
    const k = allKeys[idx]
    const w = weights[k]
    if (w > 0) {
      const p = (w / totalWeight) * 100
      proportional[k] = p
      fractional.push({ k, frac: p - Math.trunc(p), idx })
    } else {
      proportional[k] = 0
    }
  }

  const rounded: Record<string, number> = {}
  let totalRounded = 0
  for (const k of allKeys) {
    const v = Math.trunc(proportional[k] ?? 0)
    rounded[k] = v
    totalRounded += v
  }

  let remainder = 100 - totalRounded
  if (remainder > 0 && fractional.length) {
    fractional.sort((a, b) => {
      if (b.frac !== a.frac) return b.frac - a.frac
      return a.idx - b.idx
    })
    for (let i = 0; i < remainder; i++) {
      const pick = fractional[i]
      if (!pick) break
      rounded[pick.k] = (rounded[pick.k] ?? 0) + 1
    }
  }

  // Ensure all standard pillars exist (extra keys already present via allKeys loop).
  for (const k of PILLAR_ORDER) rounded[k] = Number.isFinite(rounded[k]) ? rounded[k] : 0
  return rounded
}

function isSchoolsDisabledFromResult(data: ScoreResponse): boolean {
  const qe = (data.livability_pillars as any)?.quality_education
  const fallbackUsed = qe?.data_quality?.fallback_used === true
  const reason = String(qe?.data_quality?.reason || '').toLowerCase()
  return fallbackUsed && reason.includes('disabled')
}

function applySchoolsDisabledOverride(tokenAllocation: Record<string, number | undefined>): Record<string, number> {
  const out: Record<string, number> = { ...tokenAllocation }
  out.quality_education = 0

  let remaining = 0
  for (const k of Object.keys(out)) {
    if (k === 'quality_education') continue
    const v = Number(out[k] ?? 0)
    if (Number.isFinite(v)) remaining += v
  }
  if (remaining <= 0) return out

  const scale = 100 / remaining
  for (const k of Object.keys(out)) {
    if (k === 'quality_education') continue
    out[k] = Number(out[k] ?? 0) * scale
  }

  return out
}

/**
 * Pillar participates in weighted HomeFit total. Execution failures (`status === 'failed'`, "?" in UI)
 * are excluded so priority weight is renormalized across pillars that actually scored — avoids "dead"
 * weight on failed rows and a headline total that feels inconsistent with visible pillar scores.
 */
function isPillarEligibleForHomeFitBlend(pillar: { score?: unknown; status?: string; gain_only_left_out?: boolean } | null | undefined): boolean {
  if (!pillar || typeof pillar.score !== 'number' || !Number.isFinite(pillar.score)) return false
  if (pillar.status === 'failed') return false
  if (pillar.gain_only_left_out) return false
  return true
}

/**
 * Personal priorities that can only raise a place's total, never lower it (docs/SOCIAL_PROXIMITY.md,
 * owner decision 2026-11-26 "a missing run-in is not a loss", gain-only rule 2026-12-07). Such a priority
 * counts at its weight when its score is at or above the total without it; otherwise the total is the one
 * without it. Continuous at the crossover (both totals are equal there), so a person moving a few meters
 * never makes a place score worse than having nobody nearby.
 */
export const GAIN_ONLY_PRIORITY_KEYS: readonly string[] = ['acquaintances_nearby']

export function reweightScoreResponseFromPriorities(
  data: ScoreResponse,
  priorities: Record<string, PriorityLevel> | PillarPriorities
): ScoreResponse {
  // Payloads are often reweighted more than once; decide gain-only afresh each time.
  let base = data
  for (const k of GAIN_ONLY_PRIORITY_KEYS) {
    const v = (base.livability_pillars as any)?.[k]
    if (v?.gain_only_left_out) {
      const { gain_only_left_out: _stale, ...rest } = v
      base = { ...base, livability_pillars: { ...base.livability_pillars, [k]: rest } } as ScoreResponse
    }
  }
  let out = reweightAll(base, priorities)
  for (const k of GAIN_ONLY_PRIORITY_KEYS) {
    const pillar = (out.livability_pillars as any)?.[k]
    if (!pillar || !(Number(pillar.weight) > 0) || typeof pillar.score !== 'number') continue
    if (pillar.score >= out.total_score) continue
    const leftOut = {
      ...out,
      livability_pillars: { ...out.livability_pillars, [k]: { ...pillar, gain_only_left_out: true } },
    } as ScoreResponse
    out = reweightAll(leftOut, priorities)
  }
  return out
}

function reweightAll(
  data: ScoreResponse,
  priorities: Record<string, PriorityLevel> | PillarPriorities
): ScoreResponse {
  const tokenAllocationInt = prioritiesToTokens(priorities as Partial<Record<string, string>>)
  const tokenAllocation = isSchoolsDisabledFromResult(data)
    ? applySchoolsDisabledOverride(tokenAllocationInt)
    : tokenAllocationInt

  const nextPillars: any = { ...data.livability_pillars }
  /** Sum of per-pillar rounded contributions so headline total matches card rows (avoids 49.1 vs 50.1-style drift). */
  let totalFromRoundedContributions = 0

  // If any pillar with a score gets weight 0 from tokenAllocation, we need a fallback so we don't show 0%.
  // Build fallback by merging user priorities with payload importance_level only for pillars that would be 0,
  // so the total always reflects the user's current preferences.
  const payloadKeys = Object.keys(nextPillars).filter(
    (k) => nextPillars[k] && typeof nextPillars[k].score === 'number'
  )
  // Use fallback only when a pillar with a score has 0 weight but the user did NOT set it to None (e.g. key mismatch).
  // When the user explicitly set a pillar to None, use tokenAllocation so that pillar gets 0% and the total is correct.
  const anyZeroWeightNeedingFallback = payloadKeys.some(
    (k) => Number(tokenAllocation[k] ?? 0) === 0 && String((priorities as Record<string, string>)[k] ?? 'none').toLowerCase().trim() !== 'none'
  )
  const fallbackAllocation =
    anyZeroWeightNeedingFallback && payloadKeys.length > 0
      ? (() => {
          const userPriorities = priorities as Partial<Record<string, string>>
          const merged: Record<string, string> = {}
          for (const k of PILLAR_ORDER) {
            const userLevel = String(userPriorities[k] ?? 'none').toLowerCase().trim()
            const hasScore = payloadKeys.includes(k)
            if (hasScore && (userLevel === 'none' || userLevel === '')) {
              const fromPayload = (nextPillars[k] as any)?.importance_level
              const s = String(fromPayload ?? 'Medium').trim()
              merged[k] = s === 'Low' || s === 'Medium' || s === 'High' ? s : 'Medium'
            } else {
              merged[k] = userLevel === 'low' || userLevel === 'medium' || userLevel === 'high'
                ? (userPriorities[k] ?? 'Medium')
                : userLevel === 'none'
                  ? 'none'
                  : 'Medium'
            }
          }
          // Carry over extra keys (commute_time, social_connection, etc.) that this loop drops
          // because it only walks PILLAR_ORDER -- without this, any pillar unexpectedly landing
          // at 0 weight (a failed/degraded score elsewhere) silently zeroes every synthetic
          // pillar's weight too, regardless of what the user set it to.
          for (const k of Object.keys(userPriorities)) {
            if ((PILLAR_ORDER as string[]).includes(k)) continue
            const userLevel = String(userPriorities[k] ?? 'none').toLowerCase().trim()
            if (userLevel === 'low' || userLevel === 'medium' || userLevel === 'high') {
              merged[k] = userPriorities[k] as string
            }
          }
          const alloc = prioritiesToTokens(merged)
          return isSchoolsDisabledFromResult(data) ? applySchoolsDisabledOverride(alloc) : alloc
        })()
      : null

  const allocation = fallbackAllocation ?? tokenAllocation
  const eligibleKeys = Object.keys(nextPillars).filter((k) => isPillarEligibleForHomeFitBlend(nextPillars[k]))
  let allocSum = 0
  for (const k of eligibleKeys) {
    allocSum += Number(allocation[k] ?? 0)
  }

  const processedKeys = new Set<string>()
  for (const k of Object.keys(nextPillars)) {
    const pillar = nextPillars[k]
    if (!pillar || !isPillarEligibleForHomeFitBlend(pillar)) continue
    processedKeys.add(k)

    const baseW = Number(allocation[k] ?? 0)
    const weight = allocSum > 0 ? Math.round(((baseW / allocSum) * 100) * 10) / 10 : 0
    const score = Number(pillar.score ?? 0)
    const contributionRaw = allocSum > 0 ? (score * baseW) / allocSum : 0
    const contribution = Math.round(contributionRaw * 100) / 100
    totalFromRoundedContributions += contribution

    // Normalize priority label casing to backend style.
    const p = String((priorities as any)?.[k] ?? pillar.importance_level ?? 'None')
    const importanceLevel = p === 'Low' || p === 'Medium' || p === 'High' ? p : 'None'

    nextPillars[k] = {
      ...pillar,
      weight,
      contribution,
      importance_level: importanceLevel,
    }
  }

  // Missing numeric score, execution failures, or stale API rows: no weight/contribution in the blend.
  for (const k of Object.keys(nextPillars)) {
    if (processedKeys.has(k)) continue
    const pillar = nextPillars[k]
    if (!pillar) continue
    nextPillars[k] = {
      ...pillar,
      weight: 0,
      contribution: 0,
    }
  }

  const nextTotal = Math.round(totalFromRoundedContributions * 100) / 100
  const finalTokenAllocation = fallbackAllocation ?? tokenAllocation

  return {
    ...data,
    livability_pillars: nextPillars,
    total_score: nextTotal,
    token_allocation: finalTokenAllocation as Record<string, number>,
    allocation_type: 'priority_based',
  }
}

/**
 * Commute-time pillar score (opt-in, catalog-explorer only -- see CLAUDE.md: commute is not
 * one of the 13 research-backed residential pillars, and this isn't wired into the backend's
 * weight allocation). Linear decay anchored on Marchetti's constant, the transportation-research
 * finding that people budget ~30min one-way for travel regardless of era or geography: 100 at
 * <=15min, 80 at the 30min anchor, decaying to 0 at 90min. This is a placeholder curve, not
 * calibrated against research the way the real pillars' scoring functions are.
 */
export { commuteTimeScore }

/**
 * Injects a synthetic commute_time pillar into a catalog place's score so
 * reweightScoreResponseFromPriorities blends it like any other pillar (it treats any key in
 * livability_pillars with a numeric score as eligible -- see prioritiesToTokens' handling of
 * extra keys not in PILLAR_ORDER, the same mechanism political_lean uses). No-ops when minutes
 * is null (no work hub selected, or no precomputed time to this place), so the pillar simply
 * doesn't appear and gets no weight.
 */
export function withCommuteTimePillar(
  data: ScoreResponse,
  minutes: number | null | undefined,
  officeDays?: number | null,
  noRoute = false,
  estimated = false
): ScoreResponse {
  // Fully remote: commute doesn't touch daily life, so it drops out of the happiness index and
  // gets no pillar score (no numeric score means reweighting ignores it too).
  if (officeDays === 0) {
    const remote: ScoreResponse = {
      ...data,
      livability_pillars: {
        ...data.livability_pillars,
        commute_time: { score: null, skip_commute: true, weight: 0, contribution: 0, importance_level: null, breakdown: { office_days: 0 } },
      } as any,
    }
    const hi = computeHappinessIndex((remote.livability_pillars as any) ?? {})
    return hi !== null ? { ...remote, happiness_index: hi } : remote
  }
  // noRoute: the place was routed to the hub but has no time in the user's chosen mode. It scores
  // worst (not dropped), so it cannot beat a place with a long commute (docs/COMMUTE_TIME.md, fix 3).
  const score = commutePillarScore(minutes, officeDays, noRoute)
  if (score === null) return data
  const days = typeof officeDays === 'number' ? Math.min(5, Math.max(1, officeDays)) : 5
  const patched: ScoreResponse = {
    ...data,
    livability_pillars: {
      ...data.livability_pillars,
      commute_time: {
        score,
        weight: 0,
        contribution: 0,
        importance_level: null,
        breakdown: {
          minutes: typeof minutes === 'number' ? Math.round(minutes * 10) / 10 : null,
          office_days: days,
          ...(typeof minutes === 'number' ? {} : { no_route: true }),
          ...(estimated ? { estimated: true } : {}),
        },
      },
    } as any,
  }
  // The happiness index's commute component prefers this hub-based score over the area-mean one.
  const newHI = computeHappinessIndex((patched.livability_pillars as any) ?? {})
  return newHI !== null ? { ...patched, happiness_index: newHI } : patched
}

/**
 * Injects the two synthetic people pillars into a catalog place's score, same mechanism as
 * withCommuteTimePillar: any key in livability_pillars with a numeric score is eligible for a token
 * share via prioritiesToTokens' extra-keys handling. Close people go to social_connection and
 * acquaintances to acquaintances_nearby (see lib/socialProximity.ts). Each is left out when it has no
 * usable points (no close people, or no acquaintance inside the walk zone), so it gets no weight.
 */
export function withSocialConnectionPillar(
  data: ScoreResponse,
  points: Array<{ tier: SocialConnectionTier; miles: number | null | undefined; label?: string; sameNeighborhood?: boolean }>
): ScoreResponse {
  const pillarFor = (tier: SocialConnectionTier, score: number | null) => {
    if (score === null) return null
    return {
      score,
      weight: 0,
      contribution: 0,
      importance_level: null,
      breakdown: {
        points: points
          .filter((p) => p.tier === tier)
          .map((p) => ({
            tier: p.tier,
            miles: typeof p.miles === 'number' ? Math.round(p.miles * 100) / 100 : null,
            label: p.label ?? null,
            ...(p.sameNeighborhood ? { same_neighborhood: true } : {}),
          })),
      },
    }
  }
  const close = pillarFor('close', socialConnectionScore(points))
  const acquaintances = pillarFor('acquaintance', acquaintancesNearbyScore(points))
  if (!close && !acquaintances) return data
  return {
    ...data,
    livability_pillars: {
      ...data.livability_pillars,
      ...(close ? { social_connection: close } : {}),
      ...(acquaintances ? { acquaintances_nearby: acquaintances } : {}),
    } as any,
  }
}

/**
 * Running total from partial pillar scores (tap-to-score flow).
 * Uses only completed pillars with valid scores (excludes failed runs) and renormalizes their weights to sum to 100.
 */
export function totalFromPartialPillarScores(
  partialScores: Record<string, number | { score: number; failed?: boolean }>,
  priorities: Partial<Record<string, string>> | PillarPriorities | null | undefined
): number | null {
  const completed = Object.entries(partialScores).filter(([_, s]) => {
    if (typeof s === 'number') return Number.isFinite(s)
    if (s && typeof s === 'object' && typeof s.score === 'number') return !(s as { failed?: boolean }).failed
    return false
  }) as [string, number][]
  const scores: Record<string, number> = {}
  for (const [k, s] of completed) {
    scores[k] = typeof s === 'number' ? s : (s as { score: number }).score
  }
  if (Object.keys(scores).length === 0) return null
  const tokens = prioritiesToTokens(priorities as Partial<Record<string, string>> | null | undefined)
  let weightSum = 0
  let weightedSum = 0
  for (const [k, score] of Object.entries(scores)) {
    const w = Number(tokens[k] ?? 0)
    if (w > 0) {
      weightSum += w
      weightedSum += score * w
    }
  }
  if (weightSum <= 0) {
    return Object.values(scores).reduce((a, s) => a + s, 0) / Object.keys(scores).length
  }
  return Math.round((weightedSum / weightSum) * 100) / 100
}

/**
 * Deal-breaker gate for housing_value: price-to-income ratio must clear the standard
 * affordability threshold (≤3x annual income — the same "Affordable (standard threshold)"
 * cutoff documented in pillars/housing_value.py's _score_local_affordability). Independent
 * of the importance weight; this only filters, never reweights.
 */
export const HOUSING_VALUE_DEALBREAKER_RATIO = 3.0

export function passesHousingValueDealbreaker(
  medianHomeValue: number | null | undefined,
  income: number | null | undefined
): boolean {
  if (!medianHomeValue || !income || income <= 0) return true
  return medianHomeValue / income <= HOUSING_VALUE_DEALBREAKER_RATIO
}

/**
 * Deal-breaker gate for air_travel_access: drive time to the nearest airport must clear
 * 60 minutes — the inflection point in pillars/air_travel_access.py's own _TIME_BANDS,
 * where scoring transitions from "good" (50min = 74pts) to visibly declining (70min =
 * 58pts), and which matches the general airport-catchment/relocation research convention
 * of 30-60 minutes as the "acceptable" range before access starts reading as a drawback.
 * 120 (the old value) was the band table's outer edge before "gentle decay," which is too
 * lenient to function as a dealbreaker in dense multi-airport metros like NYC/LA. Mirrors
 * that file's _drive_minutes (road-circuity-adjusted distance / area-type drive speed).
 */
export const AIR_TRAVEL_DEALBREAKER_MINUTES = 60
const AIRPORT_DRIVE_KMH: Record<string, number> = {
  urban_residential: 40.0, suburban: 52.0,
  urban_core: 33.0, urban: 38.0, dense_suburban: 45.0,
  exurban: 65.0, rural: 72.0,
}
const ROAD_CIRCUITY = 1.3

export function passesAirTravelDealbreaker(
  nearestAirportKm: number | null | undefined,
  effectiveAreaType: string | null | undefined,
  maxMinutes: number = AIR_TRAVEL_DEALBREAKER_MINUTES,
): boolean {
  if (!nearestAirportKm || nearestAirportKm <= 0) return true
  const kmh = AIRPORT_DRIVE_KMH[(effectiveAreaType || '').toLowerCase()] ?? 50.0
  const minutes = (nearestAirportKm * ROAD_CIRCUITY) / kmh * 60.0
  return minutes <= maxMinutes
}

/**
 * Deal-breaker gate for quality_education: pillar score must clear 50. Education scores are SchoolDigger
 * statewide percentiles (zoned_v1), and a "3-star" school is exactly the 50th to 70th percentile band
 * (stars are 0-10, 10-30, 30-50, 50-70, 70-90, 90-100), so 50 keeps the old "at least 3-star equivalent" meaning:
 * the schools that count are at or above the state median.
 */
export const QUALITY_EDUCATION_DEALBREAKER_SCORE = 50

export function passesQualityEducationDealbreaker(
  score: number | null | undefined,
  min: number = QUALITY_EDUCATION_DEALBREAKER_SCORE,
): boolean {
  if (score === null || score === undefined) return true
  return score >= min
}

/**
 * Per-level floor for the same gate: every picked grade level (elementary, middle, high) that has a rated
 * school must clear the visitor's minimum (default: the state-median bar) on its own, so a strong elementary score cannot carry weak
 * middle or high schools past the blended-average check. A level with no rated school is skipped.
 */
export function passesQualityEducationLevelFloor(
  levels: Partial<Record<string, { score?: number | null }>> | null | undefined,
  picked: readonly string[],
  min: number = QUALITY_EDUCATION_DEALBREAKER_SCORE,
): boolean {
  if (!levels) return true
  for (const l of picked) {
    const s = levels[l]?.score
    if (typeof s === 'number' && s < min) return false
  }
  return true
}


/**
 * Deal-breaker gate for community_safety: pillar score must clear 25. Safety scores are
 * population-weighted national percentiles (pillars/community_safety.py), so this hides
 * the worst quarter nationally: places with more crime than where 75% of Americans live.
 * (The median, 50, hid most city neighborhoods — e.g. 62 of 105 LA places.)
 */
export const COMMUNITY_SAFETY_DEALBREAKER_SCORE = 25

export function passesCommunitySafetyDealbreaker(
  score: number | null | undefined,
  min: number = COMMUNITY_SAFETY_DEALBREAKER_SCORE,
): boolean {
  if (score === null || score === undefined) return true
  return score >= min
}

/**
 * Deal-breaker gate for healthcare_access: estimated drive time to the nearest hospital must
 * clear 30 minutes. ED-closure studies (Shen & Hsia, NBER w16690 / w22861) find heart-attack
 * and injury mortality rises when closures add 30+ minutes of driving; they measure the
 * increase from losing a nearby facility, not living far from one, so 30 is a research-grouped
 * cutoff, not a proven tipping point. Same distance-to-minutes conversion as air travel.
 */
export const HEALTHCARE_DEALBREAKER_MINUTES = 30

export function passesHealthcareAccessDealbreaker(
  nearestHospitalKm: number | null | undefined,
  areaType: string | null | undefined,
  maxMinutes: number = HEALTHCARE_DEALBREAKER_MINUTES,
): boolean {
  if (!nearestHospitalKm || nearestHospitalKm <= 0) return true
  const kmh = AIRPORT_DRIVE_KMH[(areaType || '').toLowerCase()] ?? 50.0
  const minutes = (nearestHospitalKm * ROAD_CIRCUITY) / kmh * 60.0
  return minutes <= maxMinutes
}

/**
 * Deal-breaker gate for public_transit_access: fails when the area has no rail stops and
 * only a handful of bus stops. Town-level counts, not distance from a pin (the catalog
 * scores an arbitrary point per town). The bus-stop cutoff is a judgment call, picked from
 * the catalog distribution (about 8% of current places fail), not a research-backed number.
 */
export const PUBLIC_TRANSIT_DEALBREAKER_MAX_BUS_STOPS = 10

export function passesPublicTransitDealbreaker(
  railStops: number | null | undefined,
  busStops: number | null | undefined,
  /** 1 = rail or more than a handful of bus stops (the original gate); 2 = rail only. `railStops` is the count of rail routes. */
  level: number = 1,
): boolean {
  if (level >= 2) return railStops === null || railStops === undefined ? true : railStops > 0
  if (railStops === null || railStops === undefined || busStops === null || busStops === undefined) return true
  return railStops > 0 || busStops > PUBLIC_TRANSIT_DEALBREAKER_MAX_BUS_STOPS
}

/** Step function on price-to-income ratio (0–50 pts). */
function scoreAffordabilityRatio(ratio: number): number {
  if (ratio <= 2.0) return 50
  if (ratio <= 2.5) return 45
  if (ratio <= 3.0) return 40
  if (ratio <= 3.5) return 35
  if (ratio <= 4.0) return 30
  if (ratio <= 4.5) return 25
  if (ratio <= 5.0) return 20
  if (ratio <= 6.0) return 15
  if (ratio <= 7.0) return 10
  return 5
}

/**
 * Housing cost as a share of income (0–50 pts), for a visitor's own cost and the same-size comparison.
 * Same points as Python _score_rent_affordability (a step function), joined by straight lines so a
 * cost share of 24.9% and 25.1% no longer differ by a whole step (the backend's rent curve still steps).
 * Past the last point (50% of income, 7 pts) the last segment's slope continues to 0 at about 59%,
 * instead of the step's drop from 7 to 0; that extension is a choice, not a finding.
 * scoreAffordabilityRatio is for home price / income (typically 2–7) and must never receive a cost
 * share (typically 0.2–0.5), which it would read as an extremely cheap home. Interim curve (30%
 * convention) until the cost-burden calibration replaces it.
 */
const COST_SHARE_KNOTS: Array<[number, number]> = [
  [0.20, 50],
  [0.25, 43],
  [0.30, 35],
  [0.35, 25],
  [0.40, 15],
  [0.50, 7],
  [0.50 + 7 / 80, 0], // last slope (8 pts per 10% of income) continued to 0
]

export function scoreCostShareOfIncome(share: number): number {
  if (!(share > COST_SHARE_KNOTS[0][0])) return COST_SHARE_KNOTS[0][1]
  for (let i = 1; i < COST_SHARE_KNOTS.length; i++) {
    const [x1, y1] = COST_SHARE_KNOTS[i]
    if (share <= x1) {
      const [x0, y0] = COST_SHARE_KNOTS[i - 1]
      return y0 + ((share - x0) / (x1 - x0)) * (y1 - y0)
    }
  }
  return 0
}

/** Space, 0 to 30, from rooms per unit (Census rooms: not bathrooms, halls or closets). Mirrors _score_space in pillars/housing_value.py. */
export function scoreHousingSpace(rooms: number | null | undefined): number | null {
  if (typeof rooms !== 'number' || !Number.isFinite(rooms) || rooms <= 0) return null
  if (rooms >= 8) return 30
  if (rooms >= 6.5) return 25
  if (rooms >= 5.5) return 20
  if (rooms >= 4.5) return 15
  if (rooms >= 3.5) return 10
  return 5
}

/**
 * Same-size comparison. Once the visitor's income and a bedroom count are known, every place's housing score is the
 * affordability of the same home there: the monthly cost of that many bedrooms (the Explorer's budget estimate:
 * Zillow ZIP value, 7% mortgage, ZIP property tax and insurance) as a share of income, on the pillar's own
 * cost-share curve. The visitor's current home uses what they actually pay when they have entered it. Space and
 * value for money drop out: the home is the same size everywhere, so the cost already says how much space the money
 * buys. The bedroom count is the budget filter's "home you need" when set, else the current home's bedrooms.
 */
export function sameSizeBeds(budget: { beds: Beds[]; chosen: boolean } | null | undefined, homeBedrooms: number | null | undefined): Beds | null {
  if (budget?.chosen && budget.beds.length) return minBeds(budget.beds)
  if (typeof homeBedrooms === 'number' && Number.isInteger(homeBedrooms) && homeBedrooms >= 0) {
    return Math.min(5, Math.max(1, homeBedrooms)) as Beds
  }
  return null
}

/**
 * The housing pillar as the same-size comparison (see sameSizeBeds), or null when this place has no monthly cost for
 * that size and the visitor has not entered their own: the caller then keeps the area-based score and marks it with
 * markSameSizeMissing, so the switch is never silent.
 */
export function applySameSizeHousingToScore(
  data: ScoreResponse,
  housingCost: HousingCost | null | undefined,
  ctx: { income: number; beds: Beds; down: number | null },
  ownMonthlyCost?: number | null
): ScoreResponse | null {
  const hv = (data.livability_pillars as any)?.housing_value
  if (!hv || !(ctx.income > 0)) return null
  const own = typeof ownMonthlyCost === 'number' && ownMonthlyCost > 0 ? ownMonthlyCost : null
  const monthly = own ?? bestCost(housingCost, { beds: [ctx.beds], max: null, down: ctx.down, chosen: true })?.cost.total ?? null
  if (monthly === null) return null
  const share = (monthly * 12) / ctx.income
  const affordability = scoreCostShareOfIncome(share)
  const bk = hv.breakdown ?? {}
  const patched: ScoreResponse = {
    ...data,
    livability_pillars: {
      ...data.livability_pillars,
      housing_value: {
        ...hv,
        score: Math.round(affordability * 20) / 10,
        breakdown: {
          ...bk,
          local_affordability: affordability,
          space: null,
          value_efficiency: null,
          same_size: { beds: ctx.beds, monthly: Math.round(monthly), share: Math.round(share * 100), own: own !== null },
        },
      },
    } as ScoreResponse['livability_pillars'],
  }
  const newHI = computeHappinessIndex((patched.livability_pillars as any) ?? {})
  return newHI !== null ? { ...patched, happiness_index: newHI } : patched
}

/** Marks a place that kept its area-based housing score because no same-size cost exists there. */
export function markSameSizeMissing(data: ScoreResponse, beds: Beds): ScoreResponse {
  const hv = (data.livability_pillars as any)?.housing_value
  if (!hv) return data
  return {
    ...data,
    livability_pillars: {
      ...data.livability_pillars,
      housing_value: { ...hv, breakdown: { ...(hv.breakdown ?? {}), same_size: { beds, missing: true } } },
    } as ScoreResponse['livability_pillars'],
  }
}

/**
 * One place's housing pillar for the visitor, used by every page so a place scores the same everywhere: the
 * same-size comparison when income and a bedroom count are known and a cost exists; otherwise the current home's
 * own size and cost, then income against area prices, as before.
 */
export function personalHousingScore(
  data: ScoreResponse,
  opts: {
    income: number | null | undefined
    housingCost?: HousingCost | null
    budget?: { beds: Beds[]; chosen: boolean; down: number | null } | null
    isCurrentHome: boolean
    home?: { monthlyCost?: number | null; bedrooms?: number | null } | null
  }
): ScoreResponse {
  const income = opts.income && opts.income > 0 ? opts.income : null
  const beds = sameSizeBeds(opts.budget, opts.home?.bedrooms)
  const ownCost = opts.isCurrentHome ? opts.home?.monthlyCost ?? null : null
  if (income && beds) {
    const same = applySameSizeHousingToScore(data, opts.housingCost, { income, beds, down: opts.budget?.down ?? null }, ownCost)
    if (same) return same
  }
  let out = opts.isCurrentHome ? applyCurrentHomeDetailsToScore(data, opts.home) : data
  if (income) out = applyUserIncomeToScore(out, income, ownCost)
  return income && beds ? markSameSizeMissing(out, beds) : out
}

export type CurrentHomeDetails = { bedrooms?: number | null }

/** Census rooms for a bedroom count: bedrooms plus a living room and kitchen; a studio is one room. */
export function censusRoomsFromBedrooms(bedrooms: number | null | undefined): number | null {
  if (typeof bedrooms !== 'number' || !Number.isInteger(bedrooms) || bedrooms < 0) return null
  return bedrooms === 0 ? 1 : bedrooms + 2
}

/**
 * For the visitor's own home: score space from their bedroom count (converted to Census rooms, the unit the
 * pillar uses everywhere) in place of the area's median. Affordability is left as stored
 * (applyUserIncomeToScore sets it from the real monthly cost when income is known), so call this first. Value for
 * money stays on the area's current prices, like every other place. No-op without a bedroom count.
 */
export function applyCurrentHomeDetailsToScore(data: ScoreResponse, details: CurrentHomeDetails | null | undefined): ScoreResponse {
  const hv = (data.livability_pillars as any)?.housing_value
  if (!hv || typeof hv.score !== 'number' || !details) return data
  const newSpace = scoreHousingSpace(censusRoomsFromBedrooms(details.bedrooms))
  if (newSpace === null) return data
  const bk = hv.breakdown ?? {}
  const pool = hv.summary?.pooling
  const oldSpace = Number(pool?.space ?? bk.space)
  if (!Number.isFinite(oldSpace)) return data
  // The other components are unchanged, so the total moves by the space difference (rescaled when value for money
  // is missing, which scores the rest out of 80).
  const effRaw = pool && 'value_efficiency' in pool ? pool.value_efficiency : bk.value_efficiency
  const scale = effRaw == null ? 100 / 80 : 1
  const total = hv.score + (newSpace - oldSpace) * scale
  const patched: ScoreResponse = {
    ...data,
    livability_pillars: {
      ...data.livability_pillars,
      housing_value: {
        ...hv,
        score: Math.min(100, Math.max(0, total)),
        breakdown: { ...bk, space: newSpace, own_home: true },
        ...(pool ? { summary: { ...hv.summary, pooling: { ...pool, space: newSpace } } } : {}),
      },
    } as ScoreResponse['livability_pillars'],
  }
  const newHI = computeHappinessIndex((patched.livability_pillars as any) ?? {})
  return newHI !== null ? { ...patched, happiness_index: newHI } : patched
}

/**
 * Recompute housing_value score using either a user-supplied income against area median,
 * or an actual monthly cost (mortgage + tax) for the user's current home.
 * When actualMonthlyCost is provided, scores (cost * 12) / income on the cost-share curve,
 * bypassing median_home_value — correct for existing owners with a locked-in cost basis.
 * Also recomputes happiness_index since housing_value is one of its components.
 * Returns original data unchanged when userIncome is null/zero.
 */
export function applyUserIncomeToScore(
  data: ScoreResponse,
  userIncome: number | null | undefined,
  actualMonthlyCost?: number | null
): ScoreResponse {
  if (!userIncome || userIncome <= 0) return data
  const hv = (data.livability_pillars as any)?.housing_value
  if (!hv) return data

  let newAffordability: number
  if (actualMonthlyCost && actualMonthlyCost > 0) {
    newAffordability = scoreCostShareOfIncome((actualMonthlyCost * 12) / userIncome)
  } else {
    const medianHomeValue = Number(hv.summary?.pooling?.median_home_value ?? hv.summary?.median_home_value ?? 0)
    if (medianHomeValue <= 0) return data
    newAffordability = scoreAffordabilityRatio(medianHomeValue / userIncome)
  }

  const bk = hv.breakdown ?? {}
  // Pooled catalog places (D14): space and value efficiency come from the pooled tracts, not the single-tract breakdown.
  const pool = hv.summary?.pooling
  const space = Number(pool?.space ?? bk.space ?? 0)
  const effRaw = pool && 'value_efficiency' in pool ? pool.value_efficiency : bk.value_efficiency
  // No owner value means value efficiency is left out and the rest is rescaled to 100 (not scored 0).
  const newTotal = effRaw == null
    ? Math.min(100, Math.max(0, (newAffordability + space) * (100 / 80)))
    : Math.min(100, Math.max(0, newAffordability + space + Number(effRaw)))

  const patched: ScoreResponse = {
    ...data,
    livability_pillars: {
      ...data.livability_pillars,
      housing_value: {
        ...hv,
        score: newTotal,
        breakdown: { ...bk, local_affordability: newAffordability },
      },
    } as ScoreResponse['livability_pillars'],
  }

  const newHI = computeHappinessIndex((patched.livability_pillars as any) ?? {})
  return newHI !== null ? { ...patched, happiness_index: newHI } : patched
}

/**
 * Patch active_outdoors.score and natural_beauty.score with OWA-reweighted values when the
 * viewer has selected scenery/outdoors sub-preferences, so the pillar tiles and total_score
 * actually reflect the preference instead of only reordering the list (the multiplier approach
 * this replaces -- aoPreferenceMultiplier/nbPreferenceMultiplier -- deliberately never mutated
 * the score; this does the opposite on purpose, since a reordered list with unchanged numbers
 * reads as broken to anyone not tracking the internal rationale). total_score itself isn't
 * touched here -- reweightScoreResponseFromPriorities (called downstream on every place, for
 * both sorting and display) recomputes it from livability_pillars, so patching the pillar score
 * here is sufficient for total_score to already reflect it wherever that function runs next.
 */
export function applyScenerySubPreferencesToScore(
  data: ScoreResponse,
  aoPrefs: string[],
  waterfrontSub: WaterfrontSubPreference | null,
  nbPrefs: string[],
): ScoreResponse {
  let patched = data
  let changed = false

  if (aoPrefs.length > 0 && aoPrefs.length < 3) {
    const ao = (data.livability_pillars as any)?.active_outdoors
    const bk = ao?.breakdown
    if (bk) {
      // A water-type sub-preference first reweights waterfront_lifestyle's own category mix
      // (ocean_beach/lake_river/bay_harbor) before the top-level OWA blend across
      // daily_urban_outdoors/wild_adventure/waterfront_lifestyle runs, so picking "Ocean & Beach"
      // both favors the waterfront component overall AND favors the ocean-specific share of it.
      let effectiveBk = bk
      if (waterfrontSub && aoPrefs.includes('waterfront')) {
        const wf = applyWaterfrontPreference(bk, waterfrontSub)
        if (wf !== null) effectiveBk = { ...bk, waterfront_lifestyle: (wf / 100) * 25 }
      }
      const newAoScore = applyAoPreferences(effectiveBk, aoPrefs as any)
      if (newAoScore !== null) {
        patched = {
          ...patched,
          livability_pillars: {
            ...patched.livability_pillars,
            active_outdoors: { ...ao, score: newAoScore },
          } as ScoreResponse['livability_pillars'],
        }
        changed = true
      }
    }
  }

  if (nbPrefs.length > 0 && nbPrefs.length < 4) {
    const nb = (data.livability_pillars as any)?.natural_beauty
    const v9 = nb?.v9_breakdown ?? nb?.details?.v9_breakdown
    const newNbScore = v9 ? applyNbPreferencesV9(v9, nbPrefs as any) : null
    if (newNbScore !== null) {
      patched = {
        ...patched,
        livability_pillars: {
          ...patched.livability_pillars,
          natural_beauty: { ...nb, score: newNbScore },
        } as ScoreResponse['livability_pillars'],
      }
      changed = true
    }
  }

  if (!changed) return data
  const newHI = computeHappinessIndex((patched.livability_pillars as any) ?? {})
  return newHI !== null ? { ...patched, happiness_index: newHI } : patched
}

/** Expose token allocation for UI: weight % per pillar from current priorities (no API). */
export function getPillarWeightsFromPriorities(
  priorities: Partial<Record<string, string>> | PillarPriorities | null | undefined
): Record<string, number> {
  return prioritiesToTokens(priorities as Partial<Record<string, string>> | null | undefined)
}

/** Per-pillar weight % and contribution from scores + priorities (recalculation without API). Excludes failed pillars. */
export function getPillarWeightsAndContributions(
  partialScores: Record<string, number | { score: number; failed?: boolean }>,
  priorities: Partial<Record<string, string>> | PillarPriorities | null | undefined
): Record<string, { weight: number; contribution: number }> {
  const tokens = prioritiesToTokens(priorities as Partial<Record<string, string>> | null | undefined)
  const completed = Object.entries(partialScores).filter(([_, s]) => {
    if (typeof s === 'number') return Number.isFinite(s)
    if (s && typeof s === 'object' && typeof s.score === 'number') return !(s as { failed?: boolean }).failed
    return false
  }) as [string, number][]
  const scores: Record<string, number> = {}
  for (const [k, s] of completed) {
    scores[k] = typeof s === 'number' ? s : (s as { score: number }).score
  }
  let weightSum = 0
  for (const [k] of completed) {
    weightSum += Number(tokens[k] ?? 0)
  }
  const scale = weightSum > 0 ? 100 / weightSum : 0
  const out: Record<string, { weight: number; contribution: number }> = {}
  for (const [k, score] of Object.entries(scores)) {
    const w = Number(tokens[k] ?? 0)
    const weight = weightSum > 0 ? Math.round(w * scale * 10) / 10 : 0
    const contribution = weightSum > 0 ? Math.round((score * (w * scale)) / 100 * 100) / 100 : 0
    out[k] = { weight, contribution }
  }
  return out
}


/** Original cutoff of each gate, used when a gate was switched on before strictness levels existed. */
export const GATE_DEFAULT_LEVEL: Record<string, number> = {
  community_safety: COMMUNITY_SAFETY_DEALBREAKER_SCORE,
  healthcare_access: HEALTHCARE_DEALBREAKER_MINUTES,
  air_travel_access: AIR_TRAVEL_DEALBREAKER_MINUTES,
  public_transit_access: 1,
}
