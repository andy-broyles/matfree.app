import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Online Matrix Playground, Plotter & ODE45 REPL',
  description: 'Interactive browser REPL and script editor for 1-based matrix math, SVD, eigenvalues, ODE45, FFT, symbolic calculus, and 2D/3D plots. Free, no install.',
  openGraph: {
    title: 'MatFree Playground — Online Matrix Calculator, Plotter & REPL',
    description: 'Write and run matrix math, ODE45, FFT, symbolic calculus, and interactive 2D/3D plots free in your browser.',
    url: 'https://matfree.app/playground',
    images: ['/og-image.png'],
  },
  alternates: {
    canonical: 'https://matfree.app/playground',
  },
}

export default function PlaygroundLayout({ children }: { children: React.ReactNode }) {
  return children
}
