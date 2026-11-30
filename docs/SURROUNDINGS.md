# Surroundings ("Around here")

A description of the places around a place, next to the place's own figures. Not a pillar: no score, no weight, not counted in any total. Shown in the Explorer side panel, the mobile sheet (expanded), the neighborhood page and the results page (any searched address).

Catalog places use stored figures (`data/catalog_surroundings.json`). The results page calls `GET /catalog/surroundings` (frontend `/api/surroundings`) with the live score's own figures; it applies the same rules against the catalog places nearby. A catalog place within 0.25 miles of the searched point, or with the same name within 2 miles, is treated as the point itself. A searched place whose police agency also scores another catalog place (a city-wide rate such as Houston PD) gets no safety row. All rules live in `surroundings.py`, shared by both paths.

## Why

What people live with comes partly from next door. Research supports two effects that our pillars do not already count by radius:

- **Relative standing and prices.** People report lower happiness when nearby incomes rise, holding their own income fixed (Luttmer, "Neighbors as Negatives", Quarterly Journal of Economics, 2005). Expensive neighbors push prices up next door.
- **Crime across the line.** Violence in an area tracks violence in the areas next to it, separately from its own conditions (Morenoff, Sampson and Raudenbush, Criminology, 2001).

Amenities, active outdoors, healthcare, transit and economic opportunity already measure by radius, so they include the neighbors and are left out here. Schools are left out because the assigned district is set by the town line: a better district next door does nothing for a family that does not move.

## What it shows

| Row | Source (stored in the catalog) |
|---|---|
| Household income | `housing_value.summary.median_household_income` (Census ACS 2022) |
| Home value | `housing_value.summary.median_home_value` (Census ACS 2022) |
| Safety score | `community_safety.score` (0 to 100, higher is safer) |

"Nearby" is a weighted average over the other catalog places within 8 miles, each weighted `exp(-(d / 3 mi)^2)`, so the closest count most. The three closest are named.

## Neighbor taxonomy

Every signal about a neighbor B, relative to a focal place A, carries one of five tags describing how it behaves across the line. Tags describe; they never feed a pillar or a weight, and the core pillars are unchanged. Defined once in `surroundings.py` (`NEIGHBOR_CATEGORIES`, `FIELD_CATEGORY`, `CATEGORY_NOT_SHOWN`) and mirrored in `frontend/lib/surroundings.ts`; the card groups its rows by tag.

| Tag | Card heading | What belongs | Signals today |
|---|---|---|---|
| accessible_amenities | Amenities you can reach | Parks, transit stops, groceries, services and recreation in B that a resident of A can reach (by travel time and barrier friction) | None as a neighbor row: already counted by radius in the amenities, active outdoors, transit and healthcare pillars. The card says so under "How this is measured". |
| spillover_externalities | Safety nearby (the card does not claim spillover; we do not measure it) | Traffic cut-throughs, parking pressure, noise, runoff, flood exposure or crime flowing from B into A (by direction and road or physical links) | Safety score (Morenoff, Sampson and Raudenbush 2001) |
| boundary_locked_rules | Stops at the line | School catchments, municipal lines, tax rates, zoning | None as a neighbor row: schools follow the district line. The card says so under "How this is measured". |
| cost_space_arbitrage | Cost next door | Housing cost, layout and carrying-cost gaps between A and B, and whether using B's perks or commuting from B erases the savings | Home value |
| social_stability_context | Who lives around you | Turnover, household mix, community continuity in B | Household income (relative standing, Luttmer 2005) |

A new neighbor signal must take one of these tags before it is shown. Weighting by travel time, barriers or direction is part of each tag's definition but not yet built: every row still uses the straight-line weight below.

## Rules

- Only catalog places count as neighbors, not every town or tract. A place whose nearby weight is under 1.0 gets no figure (about 54% of places get one).
- Census caps: neighbors at the cap ($250,001 income, $2,000,001 home value) count at the cap, so the nearby figure is a floor. A place that is itself at the cap gets no comparison for that row.
- Safety uses only places whose rate is their own: a city incident-feed circle (`*_open_data`), or the yearly total of a police department that is not a sheriff or county force, is not shared by another catalog place, and does not cover a city neighborhood. Places on a city-wide, county, sheriff-station or state rate get no safety row and are not counted as anyone's neighbor for safety. In big cities without an incident feed (Houston, Phoenix, Atlanta and others), every neighborhood shares one city-wide rate, so a nearby figure there would only show where police reporting stops.
- A row scored at a pin the place list has since moved is left out entirely (no figure, not a neighbor).
- Missing data is never shown as zero. When a place has at least one figure, each other row says why it has none, from the stored `missing` reason: `not_own_rate` (the crime rate covers a wider area), `capped` (the place is over the Census limit), `few_nearby` or `no_data`. A place with no figure at all gets no card and no reason (open, see docs/UX_AUDIT_surroundings_2026-11-30.md).
- The card comes after the "Full breakdown" button in the Explorer panel and sheet, so it never pushes the main action off screen. What "Nearby" means is always visible; the method and the two categories with no row are under "How this is measured", which works on touch.

## Known limits (accepted, not validated)

- 8 miles, 3 miles and the 1.0 minimum weight are judgment calls (about a short drive), not fitted to any research.
- Straight-line distance, not drive time.
- No independent check that the nearby figure matches what residents experience.
- A neighbor's bad stored record flows into the nearby figure. North Miami's was one (a partial 2025 FBI release read as 0.14 violent crimes per 1,000); it is now pinned to 2022 (see docs/PILLAR_COMMUNITY_SAFETY.md).

## Build

Offline, from stored catalog numbers, no API calls:

```bash
cd ~/Dev/home-fit && PYTHONPATH=. python3 scripts/catalog/build_catalog_surroundings.py
```

Writes `data/catalog_surroundings.json`, joined into catalog places by `catalog_api.py` (list and detail) and `frontend/lib/catalogServer.ts` (neighborhood pages). Rebuild after any change to housing value, community safety or pins.
