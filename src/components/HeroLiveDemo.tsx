'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { Interpreter, type PlotFigure } from '@/engine'
import CodeEditor, { parseErrorLine } from './CodeEditor'
import PlotCanvas from './PlotCanvas'

interface Preset {
  id: string
  label: string
  sliderLabel?: string
  min?: number
  max?: number
  step?: number
  defaultParam?: number
  buildCode: (param: number) => string
}

const PRESETS: Preset[] = [
  {
    id: 'wave',
    label: 'Damped Oscillator',
    sliderLabel: 'Damping ζ',
    min: 0.04,
    max: 0.5,
    step: 0.02,
    defaultParam: 0.14,
    buildCode: (zeta) =>
      `t = linspace(0, 6*pi, 240);\nzeta = ${zeta.toFixed(2)};\ny = exp(-zeta * t) .* cos(2 * t);\nenv = exp(-zeta * t);\nhold('on')\nplot(t, y, 'b')\nplot(t, env, 'r--')\nplot(t, -env, 'r--')\nlegend('y(t)', '+Envelope', '-Envelope')\ntitle('Underdamped Response')\nxlabel('t (s)')`,
  },
  {
    id: 'fft',
    label: 'FFT Spectrum',
    sliderLabel: 'Tone 2 (Hz)',
    min: 8,
    max: 44,
    step: 2,
    defaultParam: 26,
    buildCode: (f2) =>
      `fs = 128;\nt = (0:127) / fs;\nsig = sin(2*pi*10*t) + 0.7*cos(2*pi*${f2}*t);\nmag = abs(fft(sig)) / 64;\nf = (0:63) * (fs / 128);\nplot(f, mag(1:64))\ntitle('Single-Sided Amplitude Spectrum')\nxlabel('Frequency (Hz)')\nylabel('|X(f)|')`,
  },
  {
    id: 'linalg',
    label: 'Eigenvalues & SVD',
    buildCode: () =>
      `A = [4 -1 1; -1 3 -2; 1 -2 3];\n[V, D] = eig(A);\nfprintf('Eigenvalues of A:\\n')\ndisp(diag(D)')\nfprintf('Singular values:\\n')\ndisp(svd(A)')\nfprintf('Residual ||A*V - V*D|| = %.2e\\n', norm(A*V - V*D))`,
  },
  {
    id: 'symbolic',
    label: 'Symbolic CAS',
    buildCode: () =>
      `f = 'x^3 - 6*x^2 + 11*x - 6';\nfprintf('f(x)    = %s\\n', f)\nfprintf('f''(x)   = %s\\n', symdiff(f, 'x'))\nfprintf('int(f)  = %s\\n', symint(f, 'x'))\nfprintf('Roots of f(x) = 0:\\n')\ndisp(symsolve(f, 'x'))`,
  },
]

function cleanSymMarker(s: string): string {
  return s.replace(/__sym:/g, '')
}

export default function HeroLiveDemo() {
  const [presetId, setPresetId] = useState<string>(PRESETS[0].id)
  const [param, setParam] = useState<number>(PRESETS[0].defaultParam ?? 0.14)
  const [code, setCode] = useState<string>(() => PRESETS[0].buildCode(PRESETS[0].defaultParam ?? 0.14))
  const [output, setOutput] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [figure, setFigure] = useState<PlotFigure | null>(null)
  const [execMs, setExecMs] = useState<number | null>(null)

  const activePreset = PRESETS.find(p => p.id === presetId) ?? PRESETS[0]

  const runSnippet = useCallback((src: string) => {
    const t0 = performance.now()
    const logs: string[] = []
    let latestFig: PlotFigure | null = null
    try {
      const interp = new Interpreter()
      interp.setOutput((txt) => logs.push(cleanSymMarker(txt)))
      interp.setPlotCallback((fig) => { latestFig = fig })
      interp.execute(src)
      setOutput(logs.join(''))
      setFigure(latestFig)
      setError(null)
      setExecMs(Math.max(0.1, performance.now() - t0))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    runSnippet(code)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const selectPreset = (p: Preset) => {
    setPresetId(p.id)
    const nextParam = p.defaultParam ?? 0
    setParam(nextParam)
    const nextCode = p.buildCode(nextParam)
    setCode(nextCode)
    runSnippet(nextCode)
  }

  const handleSlider = (val: number) => {
    setParam(val)
    const nextCode = activePreset.buildCode(val)
    setCode(nextCode)
    runSnippet(nextCode)
  }

  return (
    <div style={styles.shell}>
      <div style={styles.topBar}>
        <div style={styles.presetRow}>
          <span style={styles.liveDot} aria-hidden />
          <span style={styles.liveLabel}>Live Sandbox</span>
          {PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p)}
              style={{
                ...styles.presetBtn,
                ...(p.id === presetId ? styles.presetBtnActive : {}),
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div style={styles.topRight}>
          {execMs !== null && !error && (
            <span style={styles.timing}>{execMs < 1 ? '<1 ms' : `${execMs.toFixed(1)} ms`}</span>
          )}
          <Link
            href={`/playground?code=${encodeURIComponent(code)}`}
            rel="nofollow"
            style={styles.openFullLink}
          >
            Open in Playground &rarr;
          </Link>
        </div>
      </div>

      <div style={styles.splitGrid}>
        <div style={styles.leftCol}>
          {activePreset.sliderLabel !== undefined && (
            <div style={styles.sliderBar}>
              <label style={styles.sliderLabel}>
                <span>{activePreset.sliderLabel}:</span>
                <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-light)' }}>
                  {param}
                </strong>
              </label>
              <input
                type="range"
                min={activePreset.min}
                max={activePreset.max}
                step={activePreset.step}
                value={param}
                onChange={e => handleSlider(parseFloat(e.target.value))}
                style={styles.slider}
                aria-label={activePreset.sliderLabel}
              />
            </div>
          )}
          <CodeEditor
            value={code}
            onChange={setCode}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                runSnippet(code)
              }
            }}
            autoHeight
            minHeight={190}
            errorLine={parseErrorLine(error)}
          />
          <div style={styles.editorFooter}>
            <span style={styles.footerHint}>Edit any line · Drag slider or press Ctrl+Enter</span>
            <button type="button" onClick={() => runSnippet(code)} style={styles.runBtn}>
              Run &#9654;
            </button>
          </div>
        </div>

        <div style={styles.rightCol}>
          {error && (
            <pre style={styles.errorOut}>{error}</pre>
          )}
          {!error && figure && (
            <div style={styles.plotArea}>
              <PlotCanvas figure={figure} />
            </div>
          )}
          {!error && output.trim() && (
            <pre style={styles.consoleOut}>{output}</pre>
          )}
        </div>
      </div>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  shell: {
    maxWidth: 1080,
    margin: '44px auto 0',
    borderRadius: 14,
    border: '1px solid var(--border)',
    background: 'var(--bg-card)',
    overflow: 'hidden',
    textAlign: 'left',
    boxShadow: '0 20px 60px rgba(0, 0, 0, 0.28)',
  },
  topBar: {
    padding: '10px 14px',
    borderBottom: '1px solid var(--border)',
    background: 'var(--bg-elevated)',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  presetRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  liveDot: { width: 8, height: 8, borderRadius: '50%', background: 'var(--green)', display: 'inline-block' },
  liveLabel: { fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)', marginRight: 6 },
  presetBtn: {
    background: 'var(--bg-card)',
    border: '1px solid var(--border)',
    color: 'var(--text-muted)',
    padding: '4px 10px',
    borderRadius: 6,
    fontSize: 12,
    cursor: 'pointer',
    fontWeight: 500,
  },
  presetBtnActive: {
    background: 'var(--accent)',
    borderColor: 'var(--accent)',
    color: '#fff',
  },
  topRight: { display: 'flex', alignItems: 'center', gap: 12 },
  timing: { fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--green)' },
  openFullLink: { fontSize: 12, fontWeight: 600, color: 'var(--accent-light)', textDecoration: 'none', whiteSpace: 'nowrap' },
  splitGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))',
  },
  leftCol: {
    borderRight: '1px solid var(--border)',
    display: 'flex',
    flexDirection: 'column',
  },
  sliderBar: {
    padding: '8px 14px',
    borderBottom: '1px solid var(--border)',
    background: 'var(--bg)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  sliderLabel: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' },
  slider: { flex: 1, accentColor: 'var(--accent)', cursor: 'pointer' },
  editorFooter: {
    padding: '8px 12px',
    borderTop: '1px solid var(--border)',
    background: 'var(--bg-elevated)',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginTop: 'auto',
  },
  footerHint: { fontSize: 11, color: 'var(--text-muted)' },
  runBtn: {
    background: 'var(--green)',
    color: '#052e16',
    border: 'none',
    padding: '5px 14px',
    borderRadius: 6,
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
  },
  rightCol: {
    padding: 14,
    background: 'var(--terminal-bg)',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    minHeight: 250,
    overflow: 'auto',
  },
  plotArea: { width: '100%' },
  consoleOut: {
    margin: 0,
    padding: 12,
    fontFamily: 'var(--font-mono)',
    fontSize: 12.5,
    lineHeight: 1.6,
    color: 'var(--terminal-text)',
    whiteSpace: 'pre-wrap',
  },
  errorOut: {
    margin: 0,
    padding: 12,
    fontFamily: 'var(--font-mono)',
    fontSize: 12,
    color: 'var(--red)',
    whiteSpace: 'pre-wrap',
  },
}
