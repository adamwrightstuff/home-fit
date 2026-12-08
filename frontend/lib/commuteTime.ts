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
 * Straight line in one-way minutes: 100 at 0, 0 at 120 or more (about 0.83 points a minute). The shape follows
 * the research: every study models commute time as a linear cost, and revealed-preference work prices an hour
 * of commuting at a roughly constant amount, so there is no free plateau and no kink. The endpoints are choices
 * (no study gives a zero point); see docs/COMMUTE_TIME.md, change log 2026-12-08.
 */
export const COMMUTE_ZERO_MINUTES = 120
export function commuteTimeScore(minutes: number | null | undefined): number | null {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return null
  return Math.max(0, 100 - (minutes * 100) / COMMUTE_ZERO_MINUTES)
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
