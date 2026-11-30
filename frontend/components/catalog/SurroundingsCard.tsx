import {
  NEIGHBOR_CATEGORIES,
  SURROUNDINGS_BASIS,
  SURROUNDINGS_EXPLAINER,
  surroundingsGroups,
  type Surroundings,
} from '@/lib/surroundings'

/**
 * Income, home value and safety nearby vs here, grouped by neighbor category. A description, not a score
 * (docs/SURROUNDINGS.md). 'compact' sits inside the Explorer panel and sheet; 'page' is a page section that matches
 * WhoLivesHere (heading plus white card). Small text uses the secondary color: tertiary is too faint to read here.
 */
export default function SurroundingsCard({ surroundings, size = 'compact' }: { surroundings?: Surroundings | null; size?: 'compact' | 'page' }) {
  const groups = surroundingsGroups(surroundings)
  if (groups.length === 0) return null
  const page = size === 'page'
  const text = page ? 'text-sm' : 'text-xs'
  const note = page ? 'text-xs' : 'text-[0.7rem]'
  const head = 'pb-1 text-right text-[0.65rem] font-semibold uppercase tracking-wide'
  const neighbors = surroundings?.neighbors?.filter(Boolean) ?? []

  const card = (
    <div
      className={`border border-[var(--hf-border)] text-[var(--hf-text-secondary)] ${
        page ? 'rounded-2xl bg-[var(--hf-card-bg)] p-4' : 'rounded-xl bg-[var(--hf-bg-subtle)] px-3 py-2.5'
      }`}
    >
      <table className={`w-full border-collapse [&_td]:px-0 [&_th]:pl-0 ${text}`}>
        <caption className="sr-only">Nearby places compared with this place</caption>
        <thead>
          <tr>
            {page ? (
              <td />
            ) : (
              <th scope="col" className="pb-1 text-left text-xs font-bold text-[var(--hf-text-primary)]">
                Around here
              </th>
            )}
            <th scope="col" className={`${head} ${page ? 'w-16' : 'w-[3.25rem]'}`}>Nearby</th>
            <th scope="col" className={`${head} ${page ? 'w-16' : 'w-[3.25rem]'}`}>Here</th>
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <tr>
              <th colSpan={3} scope="rowgroup" className="pt-1.5 text-left text-[0.65rem] font-semibold uppercase tracking-wide">
                {g.label}
              </th>
            </tr>
            {g.rows.map((r) =>
              'reason' in r ? (
                <tr key={r.label}>
                  <th scope="row" colSpan={3} className="text-left font-normal">
                    {r.label}
                    <span className={`block leading-snug ${note}`}>{r.reason}</span>
                  </th>
                </tr>
              ) : (
                <tr key={r.label} className="align-baseline">
                  <th scope="row" className="pr-1 text-left font-normal">{r.label}</th>
                  <td className="text-right tabular-nums">{r.around}</td>
                  <td className="text-right font-bold tabular-nums text-[var(--hf-text-primary)]">{r.here}</td>
                </tr>
              )
            )}
          </tbody>
        ))}
      </table>
      <p className={`m-0 mt-2 leading-snug ${note}`}>
        {SURROUNDINGS_BASIS}
        {neighbors.length > 0 && <> Closest: {neighbors.join(', ')}.</>}
      </p>
      <details className={note}>
        <summary className="cursor-pointer py-3 font-semibold md:py-1.5">How this is measured</summary>
        <p className="m-0 leading-snug">{SURROUNDINGS_EXPLAINER}</p>
        {NEIGHBOR_CATEGORIES.filter((c) => c.notShown).map((c) => (
          <p key={c.key} className="m-0 mt-1.5 leading-snug">
            <span className="font-semibold">{c.label}:</span> {c.notShown}
          </p>
        ))}
      </details>
    </div>
  )

  if (!page) return card
  return (
    <section className="mb-8" aria-labelledby="around-here-heading">
      <h2 id="around-here-heading" className="mb-3 text-lg font-bold text-[var(--hf-text-primary)]">
        Around here
      </h2>
      {card}
    </section>
  )
}
