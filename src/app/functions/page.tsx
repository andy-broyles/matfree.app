import type { Metadata } from 'next'
import Link from 'next/link'
import { getAllHelp, getCategories } from '@/engine/help'
import ThemeToggle from '@/components/ThemeToggle'
import FunctionsSearchBar from './FunctionsSearchBar'
import styles from './functions.module.css'

export const metadata: Metadata = {
  title: 'Built-in Function Reference — Matrix, ODE45, SVD, FFT & Symbolic Math',
  description:
    'Complete reference of 200+ built-in MatFree functions for linear algebra (eig, svd, rref, qr, lu, chol), ODE45, FFT signal processing, symbolic calculus, optimization, and 2D/3D plotting.',
  alternates: { canonical: 'https://matfree.app/functions' },
  openGraph: {
    title: 'MatFree Function Reference — 200+ Matrix & Scientific Functions',
    description:
      'Syntax and runnable browser examples for linear algebra, ODE45, FFT, symbolic math, statistics, and 2D/3D plots.',
    url: 'https://matfree.app/functions',
    images: ['/og-image.png'],
  },
}

function slugify(cat: string): string {
  return cat.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export default function FunctionsReferencePage() {
  const all = getAllHelp()
  const categories = getCategories()

  return (
    <div className={styles.page}>
      <nav className={styles.nav}>
        <Link href="/" className={styles.logo}>
          <span className={styles.logoIcon}>M</span>
          MatFree
        </Link>
        <div className={styles.navLinks}>
          <Link href="/playground">Playground</Link>
          <Link href="/notebook">Notebook</Link>
          <Link href="/compare/matlab">MATLAB&reg; Compare</Link>
          <Link href="/compare/octave">Octave &amp; FreeMat</Link>
          <ThemeToggle />
          <Link href="/playground" className={styles.cta}>Open REPL</Link>
        </div>
      </nav>

      <main className={styles.main}>
        <p className={styles.eyebrow}>Documentation &amp; Syntax Reference</p>
        <h1 className={styles.title}>
          {all.length}+ Built-in Matrix &amp; Scientific Functions
        </h1>
        <p className={styles.lead}>
          Every function below runs locally in your browser inside the{' '}
          <Link href="/playground">MatFree Playground</Link> and{' '}
          <Link href="/notebook">Notebook</Link> with zero installation. Click{' '}
          <strong>Try in REPL</strong> on any function to run a live example, or type{' '}
          <code>help(&apos;name&apos;)</code> directly in the terminal.
        </p>

        <FunctionsSearchBar totalCount={all.length} />

        <nav className={styles.catBar} aria-label="Function categories">
          {categories.map((cat) => {
            const count = all.filter((f) => f.category === cat).length
            return (
              <a key={cat} href={`#${slugify(cat)}`} className={styles.catPill}>
                {cat} ({count})
              </a>
            )
          })}
        </nav>

        {categories.map((cat) => {
          const items = all.filter((f) => f.category === cat)
          return (
            <section key={cat} id={slugify(cat)} data-cat-section={cat} className={styles.catSection}>
              <div className={styles.catHeader}>
                <h2>{cat}</h2>
                <span className={styles.catCount}>{items.length} functions</span>
              </div>
              <div className={styles.fnGrid}>
                {items.map((fn) => {
                  const sample = fn.examples?.[0] ?? `help('${fn.name}')`
                  const searchBlob = `${fn.name} ${fn.syntax} ${fn.description} ${fn.category}`.toLowerCase()
                  return (
                    <article key={fn.name} id={`fn-${fn.name}`} data-fn-search={searchBlob} className={styles.fnCard}>
                      <div className={styles.fnTop}>
                        <h3 className={styles.fnName}>{fn.name}</h3>
                        <Link
                          href={`/playground?code=${encodeURIComponent(sample)}`}
                          rel="nofollow"
                          className={styles.tryLink}
                        >
                          Try in REPL &rarr;
                        </Link>
                      </div>
                      <code className={styles.fnSyntax}>{fn.syntax}</code>
                      <p className={styles.fnDesc}>{fn.description}</p>
                      {fn.examples && fn.examples.length > 0 && (
                        <pre className={styles.fnExample}>{fn.examples[0]}</pre>
                      )}
                    </article>
                  )
                })}
              </div>
            </section>
          )
        })}

        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: 'MatFree Built-in Scientific Computing Functions',
              description:
                'Built-in 1-based matrix, linear algebra, ODE, FFT, symbolic calculus, and plotting functions in MatFree.',
              numberOfItems: all.length,
              itemListElement: categories.map((cat, idx) => ({
                '@type': 'ListItem',
                position: idx + 1,
                name: cat,
                url: `https://matfree.app/functions#${slugify(cat)}`,
              })),
            }),
          }}
        />

        <footer className={styles.footer}>
          <div className={styles.footerLinks}>
            <Link href="/">Home</Link>
            <Link href="/playground">Playground</Link>
            <Link href="/notebook">Notebook</Link>
            <Link href="/compare/matlab">MATLAB&reg; Comparison</Link>
            <Link href="/compare/octave">GNU Octave &amp; FreeMat Comparison</Link>
          </div>
          <p>
            MATLAB and Simulink are registered trademarks of The MathWorks, Inc. MatFree is an
            independent browser-based project and is not affiliated with, endorsed by, or sponsored
            by The MathWorks, Inc.
          </p>
        </footer>
      </main>
    </div>
  )
}
