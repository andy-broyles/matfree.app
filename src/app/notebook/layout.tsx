import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Online Scientific Notebook — Matrices, Plots & LaTeX',
  description: 'Interactive browser notebooks combining 1-based matrix code cells, inline 2D/3D plots, ODE45, symbolic math, Markdown, and LaTeX. Free, shareable via URL.',
  openGraph: {
    title: 'MatFree Notebook — Interactive Matrix & Scientific Notebooks',
    description: 'Shareable browser notebooks for matrix math, ODE45, plots, Markdown, and LaTeX. Free, zero install.',
    url: 'https://matfree.app/notebook',
    images: ['/og-image.png'],
  },
  alternates: {
    canonical: 'https://matfree.app/notebook',
  },
}

export default function NotebookLayout({ children }: { children: React.ReactNode }) {
  return children
}
