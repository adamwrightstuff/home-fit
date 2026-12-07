import { Suspense } from 'react'
import NeighborhoodDirectory from '../neighborhood-directory'
import CatalogPageClient from '../catalog-page-client'

export const metadata = {
  title: 'Explore neighborhoods — Trovamo',
  description: 'Browse and compare neighborhoods by livability score across 12 pillars.',
  alternates: { canonical: 'https://www.trovamo.co/catalog/la' },
  openGraph: {
    title: 'Explore neighborhoods — Trovamo',
    description: 'Browse and compare neighborhoods by livability score across 12 pillars.',
    url: 'https://www.trovamo.co/catalog/la',
    siteName: 'Trovamo',
    type: 'website',
  },
}

export default function LaCatalogPage() {
  return (
    <>
      <Suspense
      fallback={
        <div className="flex min-h-[50dvh] flex-col items-center justify-center gap-2 px-4 text-center text-sm text-[var(--hf-text-secondary)]">
          <h1 className="text-xl font-semibold text-[var(--hf-text-primary)]">Explore neighborhoods</h1>
          <p>Compare neighborhoods by livability score across 12 pillars. Loading the interactive catalog…</p>
        </div>
      }
    >
      <CatalogPageClient initialMetroFilter="la" />
      </Suspense>
      <NeighborhoodDirectory metro="la" />
    </>
  )
}
