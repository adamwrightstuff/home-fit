/**
 * Surroundings: median household income and median home value around a place, next to its own.
 * Display only: no score, no weight, not counted in any total (docs/SURROUNDINGS.md).
 * Built offline by scripts/catalog/build_catalog_surroundings.py into data/catalog_surroundings.json.
 */

export type SurroundingsFigure = { here: number; around: number }
export type Surroundings = {
  income?: SurroundingsFigure
  home_value?: SurroundingsFigure
  /** Community safety score (0-100), only from places whose crime rate is their own (no city-wide, county or state rates). */
  safety?: SurroundingsFigure
  /** The closest catalog places, nearest first. */
  neighbors?: string[]
  /** Why a figure is absent, set only when another figure is present (surroundings.py, figures()). */
  missing?: Partial<Record<SurroundingsField, MissingReason>>
}
export type SurroundingsField = 'income' | 'home_value' | 'safety'
export type MissingReason = 'not_own_rate' | 'no_data' | 'capped' | 'few_nearby'

/**
 * Neighbor taxonomy: how a signal from a nearby place behaves across the line into this one. Mirrors
 * NEIGHBOR_CATEGORIES in surroundings.py. Tags describe; they never feed a pillar or a weight.
 */
export type NeighborCategory =
  | 'accessible_amenities'
  | 'spillover_externalities'
  | 'boundary_locked_rules'
  | 'cost_space_arbitrage'
  | 'social_stability_context'

export const NEIGHBOR_CATEGORIES: { key: NeighborCategory; label: string; notShown?: string }[] = [
  {
    key: 'accessible_amenities',
    label: 'Amenities you can reach',
    notShown: 'Already in the score: amenities, parks, transit and healthcare are measured by distance, so places next door count.',
  },
  { key: 'spillover_externalities', label: 'What spills over' },
  {
    key: 'boundary_locked_rules',
    label: 'Stops at the line',
    notShown: 'Schools follow the district line, so a better district next door does not help without moving.',
  },
  { key: 'cost_space_arbitrage', label: 'Cost next door' },
  { key: 'social_stability_context', label: 'Who lives around you' },
]

/** Either both figures, or the reason there is no comparison. */
export type SurroundingsRow = { label: string; category: NeighborCategory } & ({ around: string; here: string } | { reason: string })

function thousands(v: number): string {
  if (v >= 999_500) return `$${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`
  return `$${Math.round(v / 1000).toLocaleString('en-US')}k`
}

const ROWS: { field: SurroundingsField; label: string; category: NeighborCategory; format: (v: number) => string }[] = [
  { field: 'income', label: 'Median household income', category: 'social_stability_context', format: thousands },
  { field: 'home_value', label: 'Median home value', category: 'cost_space_arbitrage', format: thousands },
  { field: 'safety', label: 'Safety score (0 to 100)', category: 'spillover_externalities', format: (v) => String(Math.round(v)) },
]

const CAP_LABEL: Partial<Record<SurroundingsField, string>> = { income: '$250,000', home_value: '$2,000,000' }

function missingText(field: SurroundingsField, reason: MissingReason): string {
  switch (reason) {
    case 'not_own_rate':
      return 'No comparison: the crime rate here covers a wider area.'
    case 'capped':
      return `No comparison: the Census reports only "over ${CAP_LABEL[field]}" here.`
    case 'few_nearby':
      return 'No comparison: too few scored places nearby with this figure.'
    case 'no_data':
      return 'No data for this place.'
  }
}

export function surroundingsRows(s: Surroundings | null | undefined): SurroundingsRow[] {
  if (!s || !ROWS.some((r) => s[r.field])) return []
  return ROWS.flatMap(({ field, label, category, format }): SurroundingsRow[] => {
    const v = s[field]
    if (v) return [{ label, category, around: format(v.around), here: format(v.here) }]
    const reason = s.missing?.[field]
    return reason ? [{ label, category, reason: missingText(field, reason) }] : []
  })
}

/** What "Nearby" means, always visible on the card. */
export const SURROUNDINGS_BASIS = 'Nearby: average of scored places within 8 miles, closest count most.'

export const SURROUNDINGS_EXPLAINER =
  'Income and home value are Census medians (ACS 2022). Towns we have not scored are not included. Nearby places over ' +
  'the Census limit ($250,000 income, $2,000,000 home value) count at the limit, so the real average may be higher. ' +
  'Safety runs 0 to 100, higher is safer, and uses only places with their own crime rate, not a city-wide, county, ' +
  'sheriff or state one. These figures are a description and do not change any score.'

/** Rows grouped under their neighbor category, in taxonomy order; empty categories are left out. */
export function surroundingsGroups(s: Surroundings | null | undefined) {
  const rows = surroundingsRows(s)
  return NEIGHBOR_CATEGORIES.map((c) => ({ ...c, rows: rows.filter((r) => r.category === c.key) })).filter((g) => g.rows.length > 0)
}
