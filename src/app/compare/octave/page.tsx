import type { Metadata } from 'next'
import Link from 'next/link'
import ThemeToggle from '@/components/ThemeToggle'
import styles from '../matlab/compare.module.css'

const FAQS: { q: string; a: string }[] = [
  {
    q: 'Is FreeMat still maintained, and can I use MatFree instead of FreeMat?',
    a: 'FreeMat has not had an official public release since version 4.2 in 2013, making it difficult to install on modern Windows 11 and Apple Silicon macOS systems. MatFree provides an actively maintained, zero-install browser environment for 1-based matrix math, ODE45, FFT, symbolic calculus, and interactive 2D/3D plots.',
  },
  {
    q: 'When should I use MatFree vs GNU Octave?',
    a: 'Use MatFree when you want instant startup in a browser tab, interactive zoom/pan 2D and 3D plots, built-in notebooks with URL sharing, or Chromebook/tablet access without installing packages. Use GNU Octave when you need full desktop file-system access, C++ oct-files, or large multi-package batch pipelines.',
  },
  {
    q: 'Does MatFree run existing .m matrix syntax?',
    a: 'Yes for core numerical computing: 1-based indexing, matrix multiplication and backslash linear solve (A \\ b), element-wise operators (.*, ./, .^), anonymous and named functions, control flow, linear algebra (eig, svd, qr, lu, chol, rref), ode45, fft, and plotting.',
  },
  {
    q: 'Can I export MatFree scripts to Python or Julia?',
    a: 'Yes. MatFree includes built-in transpilers (to_python and to_julia, plus the Export modal in the Playground) that translate 1-based array indexing and slices into NumPy/SciPy or Julia code.',
  },
]

export const metadata: Metadata = {
  title: 'Browser Alternative to GNU Octave & FreeMat — Online Matrix IDE',
  description:
    'Compare MatFree with GNU Octave and FreeMat. Run 1-based .m matrix scripts, ODE45, SVD, FFT, symbolic calculus, and 2D/3D plots instantly in your browser with zero install.',
  alternates: { canonical: 'https://matfree.app/compare/octave' },
  openGraph: {
    title: 'MatFree vs GNU Octave & FreeMat — Browser Matrix Computing',
    description:
      'Instant browser alternative to FreeMat and GNU Octave for coursework, linear algebra, ODE45, FFT, plots, and shareable notebooks.',
    url: 'https://matfree.app/compare/octave',
    images: ['/og-image.png'],
  },
}

const ROWS: { feature: string; matfree: string; desktop: string }[] = [
  {
    feature: 'Installation',
    matfree: 'Zero install — opens in any desktop, Chromebook, or mobile browser',
    desktop: 'GNU Octave: ~1 GB desktop installer · FreeMat: unmaintained since 2013 (v4.2)',
  },
  {
    feature: 'License & cost',
    matfree: 'Free in-browser web app — no account required',
    desktop: 'GNU Octave: GPLv3 open source · FreeMat: MIT/GPL open source',
  },
  {
    feature: 'Linear algebra',
    matfree: 'eig (complex Schur), svd, qr, lu, chol, pinv, rref, expm, logm, sqrtm',
    desktop: 'LAPACK / BLAS desktop routines',
  },
  {
    feature: 'Symbolic math (CAS)',
    matfree: 'Built in (symdiff, symint, symsolve, symtaylor, symsimplify) — zero setup',
    desktop: 'GNU Octave requires installing Python + SymPy + symbolic pkg; FreeMat has none',
  },
  {
    feature: 'Interactive notebooks',
    matfree: 'Built-in cell notebook with Markdown, LaTeX, plots, and 1-click URL sharing',
    desktop: 'Desktop script editor / CLI (Jupyter requires separate kernel setup)',
  },
  {
    feature: '2D & 3D plotting',
    matfree: 'Inline canvas & 3D surface/mesh/contour with drag zoom, pan, PNG/SVG/CSV export',
    desktop: 'Qt / gnuplot / FLTK desktop figure windows',
  },
  {
    feature: 'Python & Julia export',
    matfree: 'Built-in 1-click transpiler to NumPy/SciPy and Julia',
    desktop: 'Manual rewrite',
  },
  {
    feature: 'Privacy & execution',
    matfree: 'Runs 100% client-side in your browser tab — no server queues or timeouts',
    desktop: 'Runs locally on desktop OS',
  },
]

export default function CompareOctaveFreeMatPage() {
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
          <Link href="/functions">Functions</Link>
          <Link href="/compare/matlab">MATLAB&reg; Compare</Link>
          <ThemeToggle />
          <Link href="/playground" className={styles.cta}>Open App</Link>
        </div>
      </nav>

      <main className={styles.main}>
        <p className={styles.eyebrow}>Open-Source &amp; Browser Comparison</p>
        <h1 className={styles.title}>
          MatFree vs GNU Octave &amp; FreeMat
        </h1>
        <p className={styles.lead}>
          Looking for a fast browser alternative to <strong>FreeMat</strong> (&ldquo;free mat&rdquo;)
          or an instant way to run <strong>GNU Octave</strong>-style 1-based matrix code without a
          gigabyte desktop install? MatFree executes matrices, ODE45, SVD, FFT, symbolic math, and
          interactive 2D/3D plots directly in your browser tab.
        </p>

        <div className={styles.actions}>
          <Link href="/playground" className={styles.primary}>Launch Playground</Link>
          <Link href="/functions" className={styles.secondary}>Browse 200+ Functions</Link>
        </div>

        <table className={styles.table}>
          <thead>
            <tr>
              <th>Capability</th>
              <th>MatFree (Browser)</th>
              <th>GNU Octave &amp; FreeMat (Desktop)</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.feature}>
                <td data-label="Capability">{row.feature}</td>
                <td data-label="MatFree">{row.matfree}</td>
                <td data-label="Octave & FreeMat">{row.desktop}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className={styles.section}>
          <h2>Switching from FreeMat</h2>
          <p>
            FreeMat was loved by students and engineers because it offered a lightweight, fast matrix
            prompt without heavy licensing. However, FreeMat&apos;s last release (4.2, June 2013) is
            32-bit era software that triggers OS Gatekeeper/SmartScreen blocks on modern macOS and
            Windows machines.
          </p>
          <p>
            MatFree picks up that lightweight philosophy for the modern web: open{' '}
            <Link href="/playground">matfree.app/playground</Link> on any laptop, lab computer, iPad,
            or Chromebook and run 1-based matrix scripts immediately — plus gain symbolic calculus,
            interactive 3D surface plots, audio synthesis, and shareable notebooks that FreeMat never
            had.
          </p>
        </section>

        <section className={styles.section}>
          <h2>How MatFree complements GNU Octave</h2>
          <ul>
            <li>
              <strong>Zero environment friction for coursework:</strong> Students can click a shared
              notebook URL and run <code>ode45</code>, <code>svd</code>, or <code>fft</code> without
              configuring Octave Forge packages or SymPy paths.
            </li>
            <li>
              <strong>No cloud container timeouts:</strong> Unlike server-hosted Octave web wrappers
              that disconnect after 60 seconds of inactivity, MatFree runs locally inside your
              browser&apos;s JavaScript/WebAssembly engine.
            </li>
            <li>
              <strong>Graduate to desktop when needed:</strong> For multi-gigabyte datasets, hardware
              serial I/O, or C++ <code>.oct</code> extensions, GNU Octave on the desktop remains an
              excellent open-source choice — and MatFree can also export scripts directly to Python
              (NumPy/SciPy) and Julia.
            </li>
          </ul>
        </section>

        <section className={styles.section}>
          <h2>Common questions</h2>
          <div className={styles.faq}>
            {FAQS.map((item) => (
              <div key={item.q}>
                <h3>{item.q}</h3>
                <p>{item.a}</p>
              </div>
            ))}
          </div>
        </section>

        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'FAQPage',
              mainEntity: FAQS.map((item) => ({
                '@type': 'Question',
                name: item.q,
                acceptedAnswer: { '@type': 'Answer', text: item.a },
              })),
            }),
          }}
        />

        <section className={styles.bottomCta}>
          <h2>Run matrix code in your browser right now</h2>
          <p>
            No download, no sign-up, and over 200 built-in mathematical functions ready to use.
          </p>
          <Link
            href="/playground?code=A%20%3D%20%5B4%201%202%3B%201%205%203%3B%202%203%206%5D%3B%0A%5BV%2C%20D%5D%20%3D%20eig(A)%0Arref(%5BA%20eye(3)%5D)"
            rel="nofollow"
            className={styles.primary}
          >
            Run eig(A) &amp; rref example
          </Link>
        </section>

        <footer className={styles.disclaimer}>
          GNU Octave is free software distributed under the GNU General Public License. MATLAB and
          Simulink are registered trademarks of The MathWorks, Inc. MatFree is an independent project
          and is not affiliated with The MathWorks, Inc., the GNU Project, or the FreeMat project.{' '}
          See also our <Link href="/compare/matlab">MATLAB&reg; comparison</Link> and{' '}
          <Link href="/functions">complete function reference</Link>.
        </footer>
      </main>
    </div>
  )
}
