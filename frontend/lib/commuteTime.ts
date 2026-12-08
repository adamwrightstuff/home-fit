/**
 * Pure commute-time helpers (no imports) so they can be tested without the app build.
 * See docs/COMMUTE_TIME.md. The curve is an unsourced placeholder (spec gap 1); the no-route
 * rule below is the one evidence-driven part: a place with no route in the mode the user chose
 * must score worst, not drop out and look better than a long-commute place.
 */

export type CommuteEntry = { transit?: number | null; drive?: number | null } | null | undefined
export type CommuteModeChoice = 'auto' | 'transit' | 'active' | null | undefined

export interface RouteSummary {
  /** Minutes the commute filter uses (transit only for transit-only hubs, else the faster mode); null when no mode has a time. */
  filterMinutes: number | null
  transit: number | null
  drive: number | null
}

/** Null only when the place has no stored entry for the hub (not routed at all). An entry with both modes null is a real "no route". */
export function summarizeRoute(entry: CommuteEntry, transitOnly: boolean): RouteSummary | null {
  if (!entry) return null
  const transit = typeof entry.transit === 'number' ? entry.transit : null
  const drive = typeof entry.drive === 'number' ? entry.drive : null
  const candidates = transitOnly ? [transit] : [transit, drive]
  const usable = candidates.filter((m): m is number => m !== null)
  return { filterMinutes: usable.length ? Math.min(...usable) : null, transit, drive }
}

/**
 * True when the place was routed to this hub and the user's chosen mode has no time:
 * transit chosen and no transit route, drive chosen at a drivable hub and no drive time, or no
 * mode chosen and neither usable mode has a time. Not "no route": active modes (never routed),
 * and drive to a transit-only hub (drive times there are unrealistic by design).
 */
export function isNoRoute(entry: CommuteEntry, transitOnly: boolean, mode: CommuteModeChoice): boolean {
  const s = summarizeRoute(entry, transitOnly)
  if (!s) return false
  if (mode === 'transit') return s.transit === null
  if (mode === 'auto') return !transitOnly && s.drive === null
  if (mode === 'active') return false
  return s.filterMinutes === null
}

/**
 * Score on a pay-cost scale. Weekly commute time is priced at 50% of the gross hourly wage (Small 1992, the
 * central estimate in the value-of-time literature, range 20% to 100%; read in Stutzer and Frey 2008), so the
 * cost as a share of pay is weekly hours x 0.5 / 40. Each 1% of pay costs 4 points, so the score is 0 when
 * commuting costs a quarter of pay (20 hours a week, 120 minutes each way for a 5-day worker). Office days
 * scale it (see commutePillarScore), which makes the whole score 100 - (1/6) x one-way minutes x office days.
 * Shape and price of time come from the studies; the 4 points per 1% of pay is a choice. See
 * docs/COMMUTE_TIME.md, change log 2026-12-08.
 */
export const COMMUTE_VALUE_OF_TIME_SHARE_OF_WAGE = 0.5
export const COMMUTE_POINTS_PER_PERCENT_OF_PAY = 4
const WORK_HOURS_PER_WEEK = 40
/** Share of pay (percent) that the commute time of a 5-day worker is worth. */
function payPercentFiveDays(oneWayMinutes: number): number {
  const weeklyHours = (oneWayMinutes * 2 * 5) / 60
  return ((weeklyHours * COMMUTE_VALUE_OF_TIME_SHARE_OF_WAGE) / WORK_HOURS_PER_WEEK) * 100
}
export function commuteTimeScore(minutes: number | null | undefined): number | null {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return null
  return Math.max(0, 100 - COMMUTE_POINTS_PER_PERCENT_OF_PAY * payPercentFiveDays(minutes))
}

/**
 * Commute pillar score for a place: the curve score scaled by office days (linear blend toward 100),
 * or 0 scaled the same way when there is no route in the chosen mode. Null when there is nothing to
 * score (no minutes and not a no-route case).
 */
export function commutePillarScore(
  minutes: number | null | undefined,
  officeDays: number | null | undefined,
  noRoute = false
): number | null {
  const base = noRoute && (minutes === null || minutes === undefined) ? 0 : commuteTimeScore(minutes)
  if (base === null) return null
  const days = typeof officeDays === 'number' ? Math.min(5, Math.max(1, officeDays)) : 5
  return 100 - (100 - base) * (days / 5)
}

/**
 * Rough one-way drive minutes to a work hub for a place with no stored routed time (an address
 * searched outside the catalog). Distance only, no area type (DPv2 principle 14).
 * Fit 2026-11-05 on 2,696 stored Google peak drive times (NYC, SF, LA catalogs, drivable hubs, places
 * at least 1 mile from the hub): minutes = 11 + 2.0 x straight-line miles, least absolute deviation.
 * Split-half check: the two halves fit a=11 b=2.0 and a=13 b=1.76; held-out median error 8.2 to 8.6 min
 * (p90 23), against 11.6 min (p90 32) for the old area-type speed table. Plausible range a 11 to 13,
 * b 1.76 to 2.0. Limits: three metros, peak Google times, a drive-only estimate, and few pairs beyond 60 miles.
 */
export const HUB_DRIVE_ESTIMATE = { baseMinutes: 11, minutesPerMile: 2.0 }

export function estimateHubDriveMinutes(straightLineMiles: number): number | null {
  if (!Number.isFinite(straightLineMiles) || straightLineMiles < 0) return null
  return HUB_DRIVE_ESTIMATE.baseMinutes + HUB_DRIVE_ESTIMATE.minutesPerMile * straightLineMiles
}
