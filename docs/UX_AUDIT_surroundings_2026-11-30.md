# UX audit: "Around here" card (2026-11-30)

Standard: `docs/UX_PRINCIPLES_DRAFT.md` (six owner rules plus Candidates A and B, counted as rules since 2026-11-05) and the tokens and card patterns in `frontend/app/globals.css` and `WhoLivesHere`. Same method as `docs/UX_AUDIT.md`. Audited as shipped at b9130b91, including the category headings added in 89a6db40.

**Conclusion: Level 0.** Seven findings fixed, one Rule B failure open (S8). The builder did the audit, so it is not independent; Level 1 needs a re-check by someone else. S9 is a question for the owner, not a failure.

| Rule | First pass | After fixes |
|---|---|---|
| 1. One primary action | FAIL (S1) | Pass |
| 2. One home per action | Not applicable (no settings) | Not applicable |
| 3. Controls follow selection | Not applicable (no settings) | Not applicable |
| 4. Quiet by default | FAIL (S2) | Pass, see S9 |
| 5. Start from a suggestion | Not applicable (no input) | Not applicable |
| 6. Search finds, panels edit | Pass (read-only) | Pass |
| A. Say what a number means | FAIL (S3) | Pass |
| B. No silent gaps | FAIL (S4, S8) | FAIL (S8 open) |
| Design system and accessibility | FAIL (S5, S6, S7) | Pass for this card |

| ID | Finding | Status |
|---|---|---|
| S1 | At 375px the card pushed "Full breakdown" off the expanded sheet. | Fixed: the card follows the button in the sheet and panel. |
| S2 | The page card always showed the full method and two categories with no figures (471px tall at 375px). | Fixed: moved under "How this is measured", closed by default. No content category was removed. |
| S3 | In the Explorer the basis was only a hover tooltip, so touch users never saw it. Labels did not say "median" or "0 to 100". | Fixed: one visible line says what "Nearby" means, the labels are complete and the method opens on tap. |
| S4 | 351 of 807 cards left out a row without saying why. | Fixed: each missing row states its reason. No displayed figure changed in any of the 807 entries. |
| S5 | Page card was a beige box with a 0.65rem title, beside white cards with headings. | Fixed: page size uses the `WhoLivesHere` heading and white card. Compact keeps the subtle fill inside the Explorer. |
| S6 | Tertiary text was 2.51:1 on the beige fill (WCAG AA minimum is 4.5:1). | Fixed for this card: secondary text, 4.81:1 on beige and 5.74:1 on white. The tertiary token is still used elsewhere. |
| S7 | Figures had no programmatic link to the Nearby and Here headers. | Fixed: a real table with column and row headers. The disclosure is 42px tall on phones (control token is 40px). |
| S8 | Places with no figure at all show no card and no reason. | Open, owner decision: adding a reason there conflicts with Rule 4 because it would put an empty card on nearly half the places. |
| S9 | Three category headings sit over three single rows. "What spills over" above a safety score may read as proof that crime crosses the line here, which we do not measure. | "What spills over" renamed "Safety nearby" (owner decision 2026-11-30). One heading per single row is unchanged and still open. |

## What was checked

| View | How |
|---|---|
| Neighborhood page, 375px and desktop | Browser, before and after. Scarsdale (capped income) and Hempstead (all rows) after. |
| Explorer bottom sheet, 375px | Browser, before and after |
| Explorer side panel, 1280x800 | Browser, after only |
| Results page | Only `ResultsSurroundings`, with Hempstead's stored score, on a temporary page at 375px (removed). The full page was not opened, to avoid live scoring and place lookups. |
| Missing reasons | Every stored entry counted; Scarsdale's capped row seen in the browser; the city-wide-rate reason checked through the API only |
| Screen reader | Not tested. Markup only. |

## Build note

The stored file was built with the corrected Park Hill pin, which is not in the committed Denver place list. Rebuilding from a clean checkout adds Park Hill at its old pin and changes 30 Denver entries. Until Park Hill is rescored, rebuild only with the corrected pin and check that no figures change.
