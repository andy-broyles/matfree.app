import type { Metadata } from 'next'
import { Analytics } from '@vercel/analytics/next'
import './globals.css'
import 'katex/dist/katex.min.css'

export const metadata: Metadata = {
  metadataBase: new URL('https://matfree.app'),
  title: {
    default: 'MatFree — Free Online Matrix Calculator, Plotter & IDE',
    template: '%s | MatFree',
  },
  description: 'Run 1-based matrix math, SVD, eigenvalues, ODE45, FFT, symbolic calculus, and interactive 2D/3D plots free in your browser. Zero install, no account, 200+ functions.',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16', type: 'image/x-icon' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
  },
  keywords: [
    'scientific computing', 'matrix calculator', 'linear algebra', 'numerical analysis',
    'octave alternative', 'freemat alternative', 'mat free', 'm-file language',
    'symbolic math', 'CAS', 'plotting', '3D plots', 'FFT', 'ODE solver', 'ode45 online',
    'free math software', 'browser math', 'online calculator', 'matrix operations',
    'signal processing', 'data visualization', 'notebook', 'REPL',
    'eigenvalues', 'SVD', 'rref calculator', 'curve fitting', 'interpolation', 'optimization',
  ],
  authors: [{ name: 'MatFree' }],
  creator: 'MatFree',
  publisher: 'MatFree',
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://matfree.app',
    siteName: 'MatFree',
    title: 'MatFree — Free Online Matrix Calculator, Plotter & IDE',
    description: 'Run 1-based matrix math, ODE45, SVD, FFT, symbolic calculus, and interactive 2D/3D plots free in your browser. No install, no license.',
    images: [
      {
        url: '/og-image.png',
        width: 1200,
        height: 630,
        alt: 'MatFree — Scientific computing, free in your browser',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MatFree — Free Online Matrix Calculator, Plotter & IDE',
    description: 'Run matrix and numerical computing code in your browser. Free, zero install, 200+ built-in functions.',
    images: ['/og-image.png'],
  },
  alternates: {
    canonical: 'https://matfree.app',
  },
  category: 'technology',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta name="theme-color" content="#0a0a0f" />
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem('mf_theme');if(t==='light')document.documentElement.setAttribute('data-theme','light')}catch(e){}`,
          }}
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=Source+Sans+3:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap" rel="stylesheet" />
        <script
          async
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-8532809764658723"
          crossOrigin="anonymous"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'WebApplication',
              name: 'MatFree',
              alternateName: ['MatFree.app', 'Mat Free'],
              url: 'https://matfree.app',
              image: 'https://matfree.app/og-image.png',
              description: 'Free matrix calculator, plotter, and scientific computing IDE in the browser. Matrices, SVD, eigenvalues, ODE45, FFT, symbolic calculus, plots, notebooks, and 200+ built-in functions.',
              disambiguatingDescription: 'In-browser numerical computing web application at matfree.app. Not the matfree Python package for JAX, and unaffiliated with The MathWorks, Inc.',
              applicationCategory: 'EducationalApplication',
              operatingSystem: 'Any',
              browserRequirements: 'Requires a modern web browser with JavaScript enabled',
              isAccessibleForFree: true,
              offers: {
                '@type': 'Offer',
                price: '0',
                priceCurrency: 'USD',
              },
              featureList: [
                'Symbolic differentiation and integration',
                'Interactive 2D and 3D plots',
                'Audio synthesis and playback',
                'Matrix operations and linear algebra',
                'ODE solver (ode45)',
                'FFT and signal processing',
                'Jupyter-style notebook mode',
                'Code export to Python and Julia',
                'LaTeX math rendering',
                '200+ built-in scientific functions',
              ],
            }),
          }}
        />
      </head>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  )
}
