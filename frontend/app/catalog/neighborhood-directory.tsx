import { loadAllNeighborhoods } from '@/lib/catalogServer'
import { CATALOG_METROS, CATALOG_METRO_META, type CatalogMetro } from '@/lib/catalogMetros'

/**
 * Server-rendered list of every catalog neighborhood as plain links, so the catalog's HTML carries
 * the names, scores and /neighborhoods/ URLs that crawlers need (the interactive grid loads in the browser).
 */
export default function NeighborhoodDirectory({ metro }: { metro?: CatalogMetro }) {
  const all = loadAllNeighborhoods()
  const metros = metro ? [metro] : CATALOG_METROS
  const groups = metros
    .map((m) => ({
      metro: m,
      places: all
        .filter((e) => e.metro === m)
        .sort((a, b) => a.catalog.name.localeCompare(b.catalog.name)),
    }))
    .filter((g) => g.places.length > 0)
  if (groups.length === 0) return null

  return (
    <section
      aria-labelledby="neighborhood-directory-heading"
      className="mx-auto w-full max-w-6xl px-4 pb-16 pt-10 text-sm text-[var(--hf-text-secondary)]"
    >
      <h2 id="neighborhood-directory-heading" className="mb-4 text-base font-semibold text-[var(--hf-text-primary)]">
        All neighborhoods
      </h2>
      {groups.map((g) => (
        <details key={g.metro} className="mb-2">
          <summary className="cursor-pointer py-1">
            {CATALOG_METRO_META[g.metro]?.longLabel ?? g.metro} ({g.places.length})
          </summary>
          <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
            {g.places.map((e) => {
              const total = typeof e.score.total_score === 'number' ? Math.round(e.score.total_score) : null
              const where = [e.catalog.county_borough, e.catalog.state_abbr].filter(Boolean).join(', ')
              return (
                <li key={e.slug}>
                  <a href={`/neighborhoods/${e.slug}`} className="hover:underline">
                    {e.catalog.name}
                    {where ? `, ${where}` : ''}
                  </a>
                  {total != null ? <span className="text-[var(--hf-text-tertiary)]"> · HomeFit {total}</span> : null}
                </li>
              )
            })}
          </ul>
        </details>
      ))}
    </section>
  )
}
