'use client'

import { useEffect, useMemo, useRef, useState, useCallback, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import styles from './playground.module.css'
import type { PlotFigure, HelpEntry } from '@/engine'
import PlotCanvas from '@/components/PlotCanvas'
import Plot3D from '@/components/Plot3D'
import type { Plot3DData } from '@/components/Plot3D'
import VariableExplorer from '@/components/VariableExplorer'
import CommandPalette from '@/components/CommandPalette'
import Autocomplete, { getAutocompleteSuggestions } from '@/components/Autocomplete'
import CodeEditor, { findEnclosingFunctionHelp, parseErrorLine } from '@/components/CodeEditor'
import FileTree from '@/components/FileTree'
import type { MFFile } from '@/components/FileTree'
import MathEquationEditor from '@/components/MathEquationEditor'
import ThemeToggle from '@/components/ThemeToggle'
import { toPython, toJulia } from '@/engine/transpiler'
import { useEngineSession, useElapsedSeconds, hasTextSelection } from '@/lib/useEngineSession'
import type { RunResult } from '@/lib/engineSession'
import { appendMerged, classifyOutput, upsertPlot } from '@/lib/outputFormat'
import { csvToAssignment, isValidIdentifier } from '@/lib/csvImport'

interface OutputItem {
  type: 'input' | 'output' | 'error' | 'plot' | 'info' | 'audio' | 'plot3d' | 'latex'
  text?: string
  figure?: PlotFigure
  audioSrc?: string
  plot3d?: Plot3DData
  html?: string
}

function toOutputItem(text: string): OutputItem {
  const o = classifyOutput(text)
  if (o.type === 'latex') return { type: 'latex', html: o.html }
  if (o.type === 'plot3d') return { type: 'plot3d', plot3d: o.plot3d }
  if (o.type === 'audio') return { type: 'audio', audioSrc: o.audioSrc }
  return { type: 'output', text: o.text }
}

const stoppedMessage = (workspaceCleared: boolean) => workspaceCleared
  ? 'Stopped. The workspace was too large to keep, so it was cleared.\n'
  : 'Stopped. Variables are back to how they were before this command.\n'

const EXAMPLES = [
  { cat: 'Plotting', items: [
    { name: 'Sine Wave', code: "x = linspace(0, 4*pi, 200);\nplot(x, sin(x))\ntitle('Sine Wave')\nxlabel('x')\nylabel('sin(x)')" },
    { name: 'Multi-Plot', code: "x = linspace(0, 2*pi, 100);\nhold('on')\nplot(x, sin(x))\nplot(x, cos(x))\nplot(x, sin(x).*cos(x))\nlegend('sin', 'cos', 'sin*cos')\ntitle('Trigonometric Functions')" },
    { name: 'Scatter', code: "x = randn(1, 200);\ny = x + randn(1, 200) * 0.4;\nscatter(x, y)\ntitle('Scatter with Correlation')\nxlabel('X')\nylabel('Y')" },
    { name: 'Bar Chart', code: "values = [23 45 12 67 34 56 78 42];\nbar(1:8, values)\ntitle('Monthly Revenue')\nxlabel('Month')\nylabel('Revenue ($k)')" },
    { name: 'Histogram', code: "data = randn(1, 2000);\nhist(data, 40)\ntitle('Normal Distribution (n=2000)')\nxlabel('Value')\nylabel('Frequency')" },
    { name: 'Area Plot', code: "x = linspace(0, 10, 100);\ny = exp(-x/3) .* sin(x);\narea(x, y)\ntitle('Damped Oscillation')" },
    { name: 'Heatmap', code: "A = magic(12);\nimagesc(A)\ntitle('Magic Square Heatmap')" },
    { name: 'Line Styles', code: "x = linspace(0, 2*pi, 50);\nhold('on')\nplot(x, sin(x), 'b')\nplot(x, sin(x + pi/4), 'r--')\nplot(x, sin(x + pi/2), 'g:')\nlegend('Phase 0', 'Phase 45', 'Phase 90')\ntitle('Phase Shifted Waves')" },
  ]},
  { cat: 'Symbolic Math', items: [
    { name: 'Differentiation', code: "% Symbolic differentiation\nsymdiff('x^3 + 2*x^2 - 5*x + 1', 'x')\n\n% Chain rule\nsymdiff('sin(x^2)', 'x')\n\n% Second derivative\nsymdiff('x^3 + 2*x^2 - 5*x + 1', 'x', 2)" },
    { name: 'Integration', code: "% Symbolic integration\nsymint('x^2', 'x')\nsymint('sin(x)', 'x')\nsymint('exp(x)', 'x')\nsymint('1/x', 'x')" },
    { name: 'Solve Equations', code: "% Solve x^2 - 5x + 6 = 0\nsymsolve('x^2 - 5*x + 6', 'x')\n\n% Solve cubic\nsymsolve('x^3 - 6*x^2 + 11*x - 6', 'x')" },
    { name: 'Taylor Series', code: "% Taylor expansion of sin(x) around 0, order 7\nsymtaylor('sin(x)', 'x', 0, 7)\n\n% Taylor expansion of exp(x)\nsymtaylor('exp(x)', 'x', 0, 5)" },
    { name: 'Simplify/Expand', code: "% Expand (x+1)^3\nsymexpand('(x+1)^3')\n\n% Simplify\nsymsimplify('x^2 + 2*x + 1')" },
    { name: 'Sym Plot', code: "% Plot a symbolic expression\nsymplot('sin(x)/x', 'x', [-10 10])" },
  ]},
  { cat: 'Scientific', items: [
    { name: 'FFT Spectrum', code: "fs = 100; t = linspace(0, 1, fs);\nx = sin(2*pi*10*t) + 0.5*sin(2*pi*25*t);\nX = abs_fft(x);\nplot(X)\ntitle('Frequency Spectrum')\nxlabel('Frequency bin')" },
    { name: 'ODE Solver', code: "% Solve y' = -0.5*y, y(0) = 2\nresult = ode45(@(t,y) -0.5*y, [0 10], [2]);\nt = result{1}; y = result{2};\nplot(t, y)\ntitle('Exponential Decay (ODE45)')\nxlabel('Time')\nylabel('y(t)')" },
    { name: 'Curve Fitting', code: "x = [1 2 3 4 5 6 7 8];\ny = [1.2 3.8 8.1 16.2 24.8 37.1 49.0 63.9];\np = polyfit(x, y, 2);\nxf = linspace(1, 8, 50);\nyf = polyval(p, xf);\nhold('on')\nscatter(x, y, 6)\nplot(xf, yf, 'r')\nlegend('Data', 'Quadratic Fit')\ntitle('Polynomial Curve Fitting')" },
    { name: 'Root Finding', code: "% Find where x^3 - 2x - 5 = 0\nroot = fzero(@(x) x^3 - 2*x - 5, 2);\nfprintf('Root: x = %f\\n', root)\n\n% Verify\nfprintf('f(root) = %f\\n', root^3 - 2*root - 5)" },
    { name: 'Optimization', code: "% Minimize Rosenbrock function\nf = @(x) (1-x(1))^2 + 100*(x(2)-x(1)^2)^2;\nresult = fminsearch(f, [-1 1]);\nfprintf('Minimum at: [%f, %f]\\n', result(1), result(2))" },
    { name: 'Interpolation', code: "x = [0 1 2 3 4 5];\ny = [0 0.84 0.91 0.14 -0.76 -0.96];\nxq = linspace(0, 5, 100);\nyq = spline(x, y, xq);\nhold('on')\nscatter(x, y, 6)\nplot(xq, yq, 'r')\nlegend('Data', 'Cubic Spline')\ntitle('Spline Interpolation')" },
    { name: 'Integration', code: "% Numerical integration\nresult1 = integral(@(x) sin(x), 0, pi);\nfprintf('integral(sin, 0, pi) = %f\\n', result1)\n\nresult2 = integral(@(x) exp(-x.^2), -10, 10);\nfprintf('integral(exp(-x^2), -inf, inf) ≈ %f\\n', result2)\nfprintf('sqrt(pi) = %f\\n', sqrt(pi))" },
    { name: 'Normal Dist', code: "x = linspace(-4, 4, 200);\ny1 = normpdf(x, 0, 1);\ny2 = normpdf(x, 0, 0.5);\ny3 = normpdf(x, 1, 1.5);\nhold('on')\nplot(x, y1)\nplot(x, y2)\nplot(x, y3)\nlegend('N(0,1)', 'N(0,0.25)', 'N(1,2.25)')\ntitle('Normal Distributions')" },
  ]},
  { cat: '3D Plots', items: [
    { name: 'Surface Plot', code: "[X, Y] = meshgrid(linspace(-2, 2, 30));\nZ = sin(X.^2 + Y.^2) .* exp(-0.3*(X.^2 + Y.^2));\nsurf(X, Y, Z)" },
    { name: 'Mesh Plot', code: "[X, Y] = meshgrid(linspace(-3, 3, 25));\nZ = X .* exp(-X.^2 - Y.^2);\nmesh(X, Y, Z)" },
    { name: 'Contour Plot', code: "[X, Y] = meshgrid(linspace(-3, 3, 40));\nZ = sin(X) .* cos(Y);\ncontour(X, Y, Z)" },
    { name: '3D Helix', code: "t = linspace(0, 10*pi, 500);\nx = cos(t); y = sin(t); z = t / (10*pi);\nplot3(x, y, z)" },
  ]},
  { cat: 'Signal & Audio', items: [
    { name: 'Window Functions', code: "n = 64;\nhold('on')\nplot(hamming(n))\nplot(hanning(n))\nplot(blackman(n))\nplot(bartlett(n))\nlegend('Hamming', 'Hanning', 'Blackman', 'Bartlett')\ntitle('Window Functions')" },
    { name: 'Chirp Signal', code: "t = linspace(0, 1, 8000);\ny = chirp(t, 20, 1, 2000);\nplot(t, y)\ntitle('Chirp Signal (20Hz to 2000Hz)')\nxlabel('Time (s)')" },
    { name: 'Audio Synthesis', code: "% Generate a 440Hz tone (A4 note)\nfs = 8192;\nt = linspace(0, 0.5, fs/2);\ny = 0.5 * sin(2*pi*440*t);\nsound(y, fs)" },
    { name: 'Waveforms', code: "t = linspace(0, 4*pi, 500);\nhold('on')\nplot(t, sin(t))\nplot(t, sawtooth(t))\nplot(t, square(t))\nlegend('Sine', 'Sawtooth', 'Square')\ntitle('Waveform Comparison')" },
    { name: 'Cross-Corr', code: "x = [zeros(1, 20) ones(1, 10) zeros(1, 20)];\ny = [zeros(1, 25) ones(1, 10) zeros(1, 15)];\nr = xcorr(x, y);\nplot(r)\ntitle('Cross-Correlation')\nxlabel('Lag')" },
  ]},
  { cat: 'Math & LA', items: [
    { name: 'Matrix Ops', code: 'A = [2 1; 5 3];\nfprintf(\'det(A) = %f\\n\', det(A))\nB = inv(A);\ndisp(B)\ndisp(A * B)' },
    { name: 'Eigenvalues', code: "A = [4 1 2; 1 3 1; 2 1 5];\ne = eig(A);\nfprintf('Eigenvalues: ');\ndisp(e)" },
    { name: 'Full SVD', code: "A = [1 2; 3 4; 5 6];\nresult = svd_full(A);\nfprintf('U =\\n'); disp(result{1})\nfprintf('S =\\n'); disp(result{2})\nfprintf('V =\\n'); disp(result{3})" },
    { name: 'Matrix Exp', code: "A = [0 -1; 1 0];\nfprintf('A = rotation matrix:\\n'); disp(A)\nE = expm(A);\nfprintf('expm(A) = [cos(1) -sin(1); sin(1) cos(1)]:\\n');\ndisp(E)" },
    { name: 'LU Factor', code: "A = [2 1 1; 4 3 3; 8 7 9];\nresult = lu(A);\nfprintf('L =\\n'); disp(result{1})\nfprintf('U =\\n'); disp(result{2})" },
    { name: 'Functions', code: 'function result = factorial(n)\n  if n <= 1\n    result = 1;\n  else\n    result = n * factorial(n-1);\n  end\nend\nfor i = 1:12\n  fprintf(\'%2d! = %d\\n\', i, factorial(i))\nend' },
    { name: 'Fibonacci Plot', code: 'n = 25;\nfib = zeros(1, n);\nfib(1) = 1; fib(2) = 1;\nfor i = 3:n\n  fib(i) = fib(i-1) + fib(i-2);\nend\nstem(1:n, fib)\ntitle(\'Fibonacci Sequence\')\nxlabel(\'n\')\nylabel(\'F(n)\')' },
    { name: 'Primes & Factors', code: "p = primes(100);\nfprintf('Primes up to 100: '); disp(p)\n\nfprintf('\\nPrime factorization of 360: '); disp(factor(360))\n\nfprintf('Is 97 prime? %d\\n', isprime(97))\nfprintf('GCD(48, 36) = %d\\n', gcd(48, 36))\nfprintf('LCM(12, 18) = %d\\n', lcm(12, 18))" },
    { name: 'Statistics', code: "data = [4 8 15 16 23 42];\nfprintf('Mean:   %f\\n', mean(data))\nfprintf('Std:    %f\\n', std(data))\nfprintf('Median: %f\\n', median(data))\nfprintf('Var:    %f\\n', var(data))\nfprintf('C(42,6) = %d\\n', nchoosek(42, 6))" },
  ]},
]

const SHORTCUTS = [
  { keys: 'Ctrl+K', desc: 'Command palette' },
  { keys: 'Tab', desc: 'Autocomplete' },
  { keys: 'Enter', desc: 'Execute' },
  { keys: 'Shift+Enter', desc: 'Multi-line' },
  { keys: 'Up/Down', desc: 'History' },
  { keys: 'Ctrl+L', desc: 'Clear' },
  { keys: 'Ctrl+F', desc: 'Find in editor' },
  { keys: 'Ctrl+Enter', desc: 'Run editor' },
  { keys: 'Ctrl+C', desc: 'Stop running code' },
  { keys: 'Ctrl+S', desc: 'Share link' },
]

const INITIAL_ITEMS: OutputItem[] = [
  { type: 'output', text: 'MatFree v0.5.0 \u2014 Free Scientific Computing Environment\n' },
  { type: 'info', text: 'Ctrl+K: Command palette  |  Tab: Autocomplete  |  help(\'topic\'): Documentation\n\n' },
]

function QueryCodeLoader({ onLoadCode }: { onLoadCode: (code: string) => void }) {
  const searchParams = useSearchParams()
  useEffect(() => {
    const initialCode = searchParams.get('code')
    if (initialCode) onLoadCode(initialCode)
  }, [searchParams, onLoadCode])
  return null
}

function PlaygroundInner() {
  const [items, setItems] = useState<OutputItem[]>(INITIAL_ITEMS)
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [histIdx, setHistIdx] = useState(-1)
  const [multiline, setMultiline] = useState('')
  const [isEditorMode, setIsEditorMode] = useState(false)
  const [editorCode, setEditorCode] = useState('')
  const [showVars, setShowVars] = useState(true)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [shareMsg, setShareMsg] = useState('')
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false)
  const [acVisible, setAcVisible] = useState(false)
  const [acIdx, setAcIdx] = useState(0)
  const [acWord, setAcWord] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  const [showFiles, setShowFiles] = useState(false)
  const [fileName, setFileName] = useState('untitled.m')
  const [exportLang, setExportLang] = useState<string | null>(null)
  const [showLoadUrl, setShowLoadUrl] = useState(false)
  const [loadUrlInput, setLoadUrlInput] = useState('')
  const [loadUrlVar, setLoadUrlVar] = useState('data')
  const [showMathEditor, setShowMathEditor] = useState(false)
  const [mathExpr, setMathExpr] = useState('')
  const [showToolsMenu, setShowToolsMenu] = useState(false)
  const [editorHeightPct, setEditorHeightPct] = useState(44)
  const [editorErrorLine, setEditorErrorLine] = useState<number | null>(null)
  const mainAreaRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)

  const { busy, busySince, vars, canStop, run, stop, reset } = useEngineSession()
  const elapsed = useElapsedSeconds(busySince)
  // Fast commands finish before this; avoids flashing the indicator on every Enter.
  const showBusy = busy && elapsed >= 0.3
  const varNames = useMemo(() => vars.map(v => v.name), [vars])

  const termRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const lastRunRef = useRef('')
  const [showExamples, setShowExamples] = useState(false)

  const handleQueryCode = useCallback((initialCode: string) => {
    setIsEditorMode(true)
    setEditorCode(initialCode)
  }, [])

  useEffect(() => {
    try { const h = localStorage.getItem('mf_history'); if (h) setHistory(JSON.parse(h)) } catch {}
    try {
      const hasUrlCode = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('code')
      if (!hasUrlCode) {
        const c = localStorage.getItem('mf_editor')
        if (c) setEditorCode(c)
      }
    } catch {}
    if (window.matchMedia('(max-width: 900px)').matches) setShowVars(false)
  }, [])

  useEffect(() => { try { localStorage.setItem('mf_editor', editorCode) } catch {} }, [editorCode])
  useEffect(() => { if (termRef.current) termRef.current.scrollTop = termRef.current.scrollHeight }, [items])

  // Global keyboard shortcut for command palette
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setCmdPaletteOpen(v => !v) }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // Ctrl+C interrupts running code (as in MATLAB) unless there is text selected to copy.
  useEffect(() => {
    if (!busy || !canStop) return
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'c' && !hasTextSelection()) { e.preventDefault(); stop() }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [busy, canStop, stop])

  const pushItems = useCallback((next: OutputItem[]) => setItems(prev => appendMerged(prev, next, 'output')), [])

  const executeCode = useCallback((code: string, opts: { echo?: boolean; strings?: Record<string, string> } = {}): Promise<RunResult> => {
    if (!code.trim()) return Promise.resolve({ status: 'ok' })
    lastRunRef.current = code
    let started = false
    return run(code, {
      onStart: () => { started = true; if (opts.echo !== false) pushItems([{ type: 'input', text: code }]) },
      onOutput: texts => pushItems(texts.map(toOutputItem)),
      onPlot: figure => setItems(prev => upsertPlot(prev, figure, 'plot')),
    }, opts.strings).then(result => {
      if (result.status === 'error') {
        pushItems([{ type: 'error', text: result.error + '\n' }])
        setEditorErrorLine(parseErrorLine(result.error))
      } else {
        setEditorErrorLine(null)
        if (result.status === 'stopped' && result.reason === 'stop' && started) {
          pushItems([{ type: 'info', text: stoppedMessage(result.workspaceCleared) }])
        }
      }
      return result
    })
  }, [run, pushItems])

  const handleSubmit = useCallback(() => {
    setAcVisible(false)
    const code = multiline ? multiline + '\n' + input : input
    if (!code.trim()) return
    if (checkContinuation(code)) { setMultiline(code); setInput(''); return }
    setMultiline('')
    const newHist = [code, ...history.filter(h => h !== code)].slice(0, 200)
    setHistory(newHist)
    try { localStorage.setItem('mf_history', JSON.stringify(newHist)) } catch {}
    setHistIdx(-1); setInput('')
    executeCode(code)
  }, [input, multiline, executeCode, history])

  // Extract current word for autocomplete. Nothing is highlighted until the user
  // arrows into the list, so Enter keeps running the command as typed.
  const updateAcWord = useCallback((val: string) => {
    const match = val.match(/([a-zA-Z_]\w*)$/)
    if (match && match[1].length >= 2) { setAcWord(match[1]); setAcVisible(true); setAcIdx(-1) }
    else { setAcVisible(false); setAcWord('') }
  }, [])

  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setInput(e.target.value)
    updateAcWord(e.target.value)
  }, [updateAcWord])

  const applyAutocomplete = useCallback((name: string) => {
    const match = input.match(/([a-zA-Z_]\w*)$/)
    if (match) setInput(input.slice(0, input.length - match[1].length) + name)
    else setInput(input + name)
    setAcVisible(false)
    inputRef.current?.focus()
  }, [input])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const suggestions = acVisible ? getAutocompleteSuggestions(acWord, varNames) : []
    if (suggestions.length > 0) {
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && acIdx >= 0)) {
        e.preventDefault()
        applyAutocomplete(suggestions[Math.min(Math.max(acIdx, 0), suggestions.length - 1)])
        return
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); setAcIdx(i => Math.min(i + 1, suggestions.length - 1)); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setAcIdx(i => Math.max(i - 1, -1)); return }
    }
    if (acVisible && e.key === 'Escape') { setAcVisible(false); return }
    if (e.key === 'Tab') { e.preventDefault(); updateAcWord(input); return }
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); setMultiline(prev => prev ? prev + '\n' + input : input); setInput(''); return }
    if (e.key === 'Enter') { e.preventDefault(); handleSubmit(); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); const idx = Math.min(histIdx + 1, history.length - 1); setHistIdx(idx); if (history[idx]) setInput(history[idx]) }
    if (e.key === 'ArrowDown') { e.preventDefault(); const idx = Math.max(histIdx - 1, -1); setHistIdx(idx); setInput(idx >= 0 ? history[idx] : '') }
    if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); setItems([]) }
    if (e.key === 's' && e.ctrlKey) { e.preventDefault(); shareCode(input.trim() || lastRunRef.current) }
    if (e.key === 'k' && e.ctrlKey) { e.preventDefault(); setCmdPaletteOpen(true) }
  }, [handleSubmit, histIdx, history, input, editorCode, acVisible, acIdx, acWord, varNames, applyAutocomplete, updateAcWord])

  // Same session as the REPL so workspace vars stay shared (MATLAB-style).
  const runEditor = useCallback(() => {
    if (!editorCode.trim() || busy) return
    executeCode(editorCode)
  }, [editorCode, executeCode, busy])

  const handleEditorKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runEditor(); return }
    if (e.key === 's' && e.ctrlKey) { e.preventDefault(); shareCode(editorCode) }
  }, [runEditor, editorCode])

  const shareCode = useCallback((code: string) => {
    if (!code.trim()) { setShareMsg('Empty'); setTimeout(() => setShareMsg(''), 2000); return }
    const url = `${window.location.origin}/playground?code=${encodeURIComponent(code)}`
    navigator.clipboard.writeText(url).then(() => { setShareMsg('Copied!'); setTimeout(() => setShareMsg(''), 2000) })
    .catch(() => { setShareMsg('Failed'); setTimeout(() => setShareMsg(''), 2000) })
  }, [])

  const resetSession = useCallback(() => {
    reset()
    setItems([])
  }, [reset])

  // CSV drag & drop
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragOver(false)
    const file = e.dataTransfer.files[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result as string
      const csv = text ? csvToAssignment(file.name, text) : null
      if (!csv) {
        pushItems([{ type: 'error', text: `No numeric data found in ${file.name}\n` }])
        return
      }
      executeCode(csv.code, { echo: false }).then(result => {
        if (result.status === 'ok') pushItems([{ type: 'info', text: `Imported ${file.name} as '${csv.varName}' (${csv.rows}x${csv.cols} matrix)\n` }])
      })
    }
    reader.readAsText(file)
  }, [executeCode, pushItems])

  const handleCmdSelect = useCallback((entry: HelpEntry) => {
    executeCode(`help('${entry.name}')`)
  }, [executeCode])

  const handleLoadUrl = useCallback(async () => {
    const url = loadUrlInput.trim()
    const name = loadUrlVar.trim()
    if (!url) return
    if (!isValidIdentifier(name)) {
      pushItems([{ type: 'error', text: `'${name}' is not a valid variable name (use letters, digits and _; start with a letter)\n` }])
      return
    }
    setShowLoadUrl(false)
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      const result = await executeCode(`${name} = readcsv(__url_content);`, { echo: false, strings: { __url_content: text } })
      if (result.status === 'ok') {
        pushItems([{ type: 'info', text: `Loaded CSV from URL as '${name}'\n` }])
        setLoadUrlInput('')
      }
    } catch (e) {
      const hint = e instanceof TypeError ? ' (the server may not allow cross-origin requests)' : ''
      pushItems([{ type: 'error', text: `Failed to load URL: ${(e as Error).message}${hint}\n` }])
    }
  }, [loadUrlInput, loadUrlVar, executeCode, pushItems])

  const sourceCode = useCallback(() => {
    if (isEditorMode) return editorCode
    return input.trim() || lastRunRef.current
  }, [isEditorMode, editorCode, input])

  const handleExampleClick = useCallback((code: string) => {
    setShowExamples(false)
    setEditorErrorLine(null)
    if (isEditorMode) setEditorCode(code); else executeCode(code)
  }, [isEditorMode, executeCode])

  const startSplitResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const onMove = (ev: MouseEvent) => {
      const box = mainAreaRef.current?.getBoundingClientRect()
      if (!box || box.height < 120) return
      const pct = ((ev.clientY - box.top) / box.height) * 100
      setEditorHeightPct(Math.max(20, Math.min(76, pct)))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [])

  const downloadScript = useCallback(() => {
    const code = sourceCode().trim()
    if (!code) return
    const blob = new Blob([code + '\n'], { type: 'text/plain;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = fileName.endsWith('.m') ? fileName : `${fileName}.m`
    a.click()
  }, [sourceCode, fileName])

  const handleFileUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = (ev.target?.result as string) ?? ''
      if (file.name.toLowerCase().endsWith('.m')) {
        setFileName(file.name)
        setEditorCode(text)
        setIsEditorMode(true)
        setEditorErrorLine(null)
      } else {
        const csv = text ? csvToAssignment(file.name, text) : null
        if (!csv) {
          pushItems([{ type: 'error', text: `No numeric data found in ${file.name}\n` }])
          return
        }
        executeCode(csv.code, { echo: false }).then(result => {
          if (result.status === 'ok') pushItems([{ type: 'info', text: `Imported ${file.name} as '${csv.varName}' (${csv.rows}x${csv.cols} matrix)\n` }])
        })
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }, [executeCode, pushItems])

  const insertMobileSymbol = useCallback((sym: string) => {
    if (isEditorMode) {
      setEditorCode(prev => prev + sym)
    } else {
      setInput(prev => prev + sym)
      inputRef.current?.focus()
    }
  }, [isEditorMode])

  const replSigHelp = useMemo(
    () => findEnclosingFunctionHelp(input, input.length),
    [input],
  )

  return (
    <div className={styles.playground} onClick={() => setShowToolsMenu(false)}>
      <Suspense fallback={null}>
        <QueryCodeLoader onLoadCode={handleQueryCode} />
      </Suspense>
      <input
        ref={uploadInputRef}
        type="file"
        accept=".m,.csv,.tsv,.txt"
        style={{ display: 'none' }}
        onChange={handleFileUpload}
      />
      <h1 className={styles.srOnly}>MatFree Online Matrix Playground, Plotter, and ODE45 REPL</h1>
      <noscript>
        <div className={styles.noscriptBanner}>
          MatFree Playground runs 1-based matrix computations, linear algebra (SVD, eigenvalues, QR, LU, Cholesky, RREF), ODE45 differential equations, FFT signal processing, symbolic calculus, and interactive 2D/3D plots locally in your browser. Enable JavaScript to launch the interactive REPL, or browse the <a href="/functions">200+ built-in functions reference</a>.
        </div>
      </noscript>
      <header className={styles.header}>
        <a href="/" className={styles.headerLogo}>
          <span className={styles.logoIcon}>M</span>
          <span>MatFree</span>
        </a>
        <div className={styles.headerTabs}>
          <button className={`${styles.tab} ${!isEditorMode ? styles.tabActive : ''}`} onClick={() => setIsEditorMode(false)}>Terminal</button>
          <button className={`${styles.tab} ${isEditorMode ? styles.tabActive : ''}`} onClick={() => setIsEditorMode(true)}>Split IDE</button>
        </div>
        <div className={styles.headerActions}>
          <button className={`${styles.actionBtn} ${styles.examplesToggle}`} onClick={() => { setShowFiles(false); setShowExamples(v => !v) }}>
            Examples
          </button>
          <button className={styles.actionBtn} onClick={() => setCmdPaletteOpen(true)} title="Command Palette (Ctrl+K)">
            Search
          </button>
          <button className={styles.actionBtn} onClick={() => setShowFiles(v => !v)} title="Saved scripts">
            Files
          </button>
          <button className={styles.actionBtn} onClick={() => setShowVars(v => !v)}>
            {showVars ? 'Hide Vars' : 'Vars'}
          </button>

          <div className={styles.toolsWrap} onClick={e => e.stopPropagation()}>
            <button
              className={styles.actionBtn}
              onClick={() => setShowToolsMenu(v => !v)}
              aria-expanded={showToolsMenu}
            >
              Tools &#9662;
            </button>
            {showToolsMenu && (
              <div className={styles.toolsMenu}>
                <button className={styles.toolsItem} onClick={() => { setShowToolsMenu(false); setShowMathEditor(true) }}>
                  <span>Equation Builder</span>
                </button>
                <button className={styles.toolsItem} onClick={() => { setShowToolsMenu(false); uploadInputRef.current?.click() }}>
                  <span>Import .m / .csv File…</span>
                </button>
                <button className={styles.toolsItem} onClick={() => { setShowToolsMenu(false); setShowLoadUrl(true) }}>
                  <span>Load CSV from URL…</span>
                </button>
                <div className={styles.toolsDivider} />
                <button className={styles.toolsItem} onClick={() => { setShowToolsMenu(false); downloadScript() }}>
                  <span>Download Script (.m)</span>
                </button>
                <button className={styles.toolsItem} onClick={() => { setShowToolsMenu(false); setExportLang('python') }}>
                  <span>Export Python / Julia…</span>
                </button>
                <div className={styles.toolsDivider} />
                <a href="/functions" className={styles.toolsItem} onClick={() => setShowToolsMenu(false)}>
                  <span>200+ Functions Reference</span>
                </a>
                <button className={styles.toolsItem} onClick={() => { setShowToolsMenu(false); setShowShortcuts(s => !s) }}>
                  <span>Keyboard Shortcuts</span>
                </button>
              </div>
            )}
          </div>

          <a href="/notebook" className={styles.actionBtn} style={{ textDecoration: 'none' }}>Notebook</a>
          <ThemeToggle />
          <button className={styles.actionBtn} onClick={() => shareCode(sourceCode())}>
            {shareMsg || 'Share'}
          </button>
          <button className={styles.resetBtn} onClick={resetSession}>Reset</button>
        </div>
      </header>

      {showShortcuts && (
        <div className={styles.shortcutsBar}>
          {SHORTCUTS.map((s, i) => (<span key={i} className={styles.shortcut}><kbd>{s.keys}</kbd> {s.desc}</span>))}
          <button className={styles.shortcutsClose} onClick={() => setShowShortcuts(false)}>close</button>
        </div>
      )}

      <div className={styles.body}>
        {showFiles ? (
          <aside className={`${styles.sidebar} ${styles.sidebarOpen}`}>
            <FileTree
              visible={showFiles}
              onOpen={(f: MFFile) => { setEditorCode(f.content); setFileName(f.name); setIsEditorMode(true); setEditorErrorLine(null) }}
              currentCode={editorCode}
              currentName={fileName}
              onNameChange={setFileName}
            />
          </aside>
        ) : (
          <aside className={`${styles.sidebar} ${showExamples ? styles.sidebarOpen : ''}`}>
            {EXAMPLES.map((cat, ci) => (
              <div key={ci} className={styles.sideSection}>
                <h3>{cat.cat}</h3>
                {cat.items.map((ex, i) => (
                  <button key={i} className={styles.exBtn} onClick={() => handleExampleClick(ex.code)}>{ex.name}</button>
                ))}
              </div>
            ))}
          </aside>
        )}

        <div
          ref={mainAreaRef}
          className={`${styles.mainArea} ${isDragOver ? styles.dragOver : ''}`}
          onDragOver={e => { e.preventDefault(); setIsDragOver(true) }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          onClick={() => setShowExamples(false)}
        >
          {isDragOver && <div className={styles.dropOverlay}>Drop CSV file to import</div>}

          {isEditorMode && (
            <>
              <div className={styles.editor} style={{ height: `${editorHeightPct}%` }}>
                <div className={styles.editorBar}>
                  <span>{fileName}</span>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {showBusy && <span className={styles.runningLabel}>Running {elapsed.toFixed(1)}s</span>}
                    <button
                      type="button"
                      onClick={downloadScript}
                      style={{ background: 'none', border: '1px solid var(--border)', color: 'var(--text-muted)', padding: '3px 9px', borderRadius: 5, fontSize: 11, cursor: 'pointer' }}
                      title="Download .m file"
                    >
                      Save .m
                    </button>
                    {busy && canStop
                      ? <button className={styles.stopBtn} onClick={stop} title="Stop running code (Ctrl+C)">Stop</button>
                      : <button className={styles.runBtn} onClick={runEditor} disabled={busy}>Run (Ctrl+Enter)</button>}
                  </div>
                </div>
                <div className={styles.editorWrap}>
                  <CodeEditor
                    value={editorCode}
                    onChange={v => { setEditorCode(v); if (editorErrorLine) setEditorErrorLine(null) }}
                    onKeyDown={handleEditorKeyDown}
                    placeholder="Write your .m script here… (Ctrl+Enter to run)"
                    errorLine={editorErrorLine}
                  />
                </div>
              </div>
              <div
                className={styles.splitHandle}
                onMouseDown={startSplitResize}
                title="Drag to resize editor and terminal"
              >
                <span className={styles.splitGrip} />
              </div>
            </>
          )}

          <div className={`${styles.terminal} ${isEditorMode ? styles.terminalSplit : ''}`} ref={termRef} onClick={() => inputRef.current?.focus()}>
            {items.map((item, i) => {
              if (item.type === 'plot' && item.figure) return <div key={i} className={styles.plotWrap}><PlotCanvas figure={item.figure} /></div>
              if (item.type === 'plot3d' && item.plot3d) return <div key={i} className={styles.plotWrap}><Plot3D data={item.plot3d} /></div>
              if (item.type === 'latex' && item.html) return <div key={i} className={styles.latexWrap} dangerouslySetInnerHTML={{ __html: item.html }} />
              if (item.type === 'audio' && item.audioSrc) return (
                <div key={i} className={styles.audioWrap}>
                  <span style={{ color: '#22c55e', fontSize: 12, marginRight: 8 }}>Audio</span>
                  <audio controls src={item.audioSrc} style={{ height: 28, verticalAlign: 'middle' }} />
                </div>
              )
              return (
                <div key={i} className={`${styles.line} ${styles[item.type]}`}>
                  {item.type === 'input' && <span className={styles.promptChar}>&gt;&gt; </span>}
                  <span style={{ whiteSpace: 'pre-wrap' }}>{item.text}</span>
                </div>
              )
            })}
            {showBusy && (
              <div className={styles.busyLine}>
                <span className={styles.busyDot} />
                <span>Running… {elapsed.toFixed(1)}s</span>
                {canStop && <button className={styles.busyStop} onClick={e => { e.stopPropagation(); stop() }}>Stop</button>}
                {canStop && <span className={styles.busyHint}>or press Ctrl+C</span>}
              </div>
            )}
            {replSigHelp && (
              <div className={styles.replSigHint}>
                <strong style={{ color: 'var(--accent-light)' }}>{replSigHelp.syntax}</strong>
                <span>— {replSigHelp.description}</span>
              </div>
            )}
            <div className={styles.inputLine} style={{ position: 'relative' }}>
              <Autocomplete
                query={acWord}
                visible={acVisible}
                selectedIdx={acIdx}
                varNames={varNames}
                onSelect={applyAutocomplete}
              />
              <span className={styles.promptChar}>{multiline ? '.. ' : '>> '}</span>
              <input
                ref={inputRef}
                className={styles.inputField}
                value={input}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                onBlur={() => setTimeout(() => setAcVisible(false), 150)}
                autoFocus
                spellCheck={false}
                placeholder={items.length <= 2 ? "Try: x = linspace(0, 2*pi, 100); plot(x, sin(x))" : ""}
              />
            </div>
          </div>

          <div className={styles.mobileKeyBar}>
            {['[', ']', '(', ')', ';', ':', '.*', './', '.^', "'", '@', '=', 'pi'].map(sym => (
              <button key={sym} type="button" className={styles.mobileKeyBtn} onClick={() => insertMobileSymbol(sym)}>
                {sym}
              </button>
            ))}
            <button
              type="button"
              className={styles.mobileRunBtn}
              onClick={() => (isEditorMode ? runEditor() : handleSubmit())}
            >
              Run &#9654;
            </button>
          </div>
        </div>

        {showVars && (
          <aside className={styles.rightPanel}>
            <h3>Workspace</h3>
            <VariableExplorer
              vars={vars}
              onInspect={(name) => executeCode(`disp(${name})`)}
              onPlot={(code) => executeCode(code)}
            />
          </aside>
        )}
      </div>

      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        onSelect={handleCmdSelect}
        onRun={executeCode}
      />

      {showMathEditor && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setShowMathEditor(false)}>
          <div style={{ width: '100%', maxWidth: 560, background: '#0e0e16', borderRadius: 12, border: '1px solid #2a2a3a', overflow: 'hidden' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #2a2a3a', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 600, color: '#e4e4ef', fontSize: 14 }}>Equation Editor</span>
              <button onClick={() => setShowMathEditor(false)} style={{ background: 'none', border: 'none', color: '#666680', cursor: 'pointer', fontSize: 18 }}>×</button>
            </div>
            <div style={{ padding: 16 }}>
              <MathEquationEditor
                value={mathExpr}
                onChange={setMathExpr}
                onInsertCode={(code) => { executeCode(code); setShowMathEditor(false) }}
              />
            </div>
          </div>
        </div>
      )}

      {showLoadUrl && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setShowLoadUrl(false)}>
          <div style={{ background: '#13131d', border: '1px solid #3a3a52', borderRadius: 12, padding: 20, width: 400 }}
            onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 12px', color: '#e4e4ef' }}>Load CSV from URL</h3>
            <input value={loadUrlInput} onChange={e => setLoadUrlInput(e.target.value)} placeholder="https://example.com/data.csv"
              style={{ width: '100%', background: '#0e0e16', border: '1px solid #3a3a52', borderRadius: 6, color: '#e4e4ef', padding: '8px 12px', fontSize: 13, marginBottom: 8, boxSizing: 'border-box' }} />
            <input value={loadUrlVar} onChange={e => setLoadUrlVar(e.target.value)} placeholder="Variable name"
              style={{ width: '100%', background: '#0e0e16', border: '1px solid #3a3a52', borderRadius: 6, color: '#e4e4ef', padding: '8px 12px', fontSize: 13, marginBottom: 12, boxSizing: 'border-box' }} />
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={handleLoadUrl} style={{ background: '#22c55e', border: 'none', color: '#fff', padding: '8px 16px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600 }}>Load</button>
              <button onClick={() => setShowLoadUrl(false)} style={{ background: '#1e1e2e', border: '1px solid #3a3a52', color: '#a0a0b8', padding: '8px 16px', borderRadius: 6, fontSize: 12, cursor: 'pointer' }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {exportLang && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setExportLang(null)}>
          <div style={{ background: '#13131d', border: '1px solid #3a3a52', borderRadius: 12, width: 600, maxHeight: '80vh', overflow: 'auto', padding: 20 }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, color: '#e4e4ef', fontSize: 16 }}>Export Code</h3>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => setExportLang('python')} style={{ padding: '4px 12px', borderRadius: 6, border: exportLang === 'python' ? '1px solid #4f46e5' : '1px solid #3a3a52', background: exportLang === 'python' ? 'rgba(79,70,229,0.15)' : 'transparent', color: '#e4e4ef', cursor: 'pointer', fontSize: 12 }}>Python</button>
                <button onClick={() => setExportLang('julia')} style={{ padding: '4px 12px', borderRadius: 6, border: exportLang === 'julia' ? '1px solid #22c55e' : '1px solid #3a3a52', background: exportLang === 'julia' ? 'rgba(34,197,94,0.15)' : 'transparent', color: '#e4e4ef', cursor: 'pointer', fontSize: 12 }}>Julia</button>
              </div>
            </div>
            <pre style={{ background: '#0a0a0f', padding: 16, borderRadius: 8, color: '#c4c4d8', fontSize: 13, fontFamily: 'var(--font-mono)', lineHeight: 1.5, overflow: 'auto', whiteSpace: 'pre-wrap', maxHeight: 400 }}>
              {(() => {
                const code = sourceCode().trim()
                if (!code) return '% Write or run some code, then export it.'
                try { return exportLang === 'julia' ? toJulia(code) : toPython(code) } catch (e: any) { return `% Export error: ${e.message}\n% Make sure your code is valid.` }
              })()}
            </pre>
            <button onClick={() => {
              try {
                const code = sourceCode().trim()
                if (!code) return
                navigator.clipboard.writeText(exportLang === 'julia' ? toJulia(code) : toPython(code))
              } catch {}
            }} style={{ marginTop: 8, background: '#4f46e5', border: 'none', color: '#fff', padding: '6px 16px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600 }}>Copy to Clipboard</button>
          </div>
        </div>
      )}
    </div>
  )
}

function checkContinuation(code: string): boolean {
  const kw = ['if', 'for', 'while', 'switch', 'try', 'function']
  let depth = 0
  for (const t of code.split(/\s+/)) { if (kw.includes(t)) depth++; if (t === 'end') depth-- }
  return depth > 0
}

export default function PlaygroundPage() {
  return <PlaygroundInner />
}
