// MatFree Engine - Advanced Functions
// Enhanced LA, signal processing windows, audio, regex, matrix functions

import { Value, Matrix, RuntimeError } from './value'
import type { Interpreter } from './interpreter'
import { mldivide, eigDecomp, svdDecomp } from './linalg'
import { fft1D } from './scientific'
import { toPython, toJulia } from './transpiler'

type BFn = (args: Value[], interp: Interpreter) => Value
const fns: Map<string, BFn> = new Map()
function reg(name: string, fn: BFn) { fns.set(name, fn) }
function num(v: Value): number {
  if (v === undefined) throw new RuntimeError('Missing required argument')
  return v.toScalar()
}
function mat(v: Value): Matrix {
  if (v === undefined) throw new RuntimeError('Missing required argument')
  return v.toMatrix()
}

// ═══════════════════════════════════════════════════════════════
// MATRIX FUNCTIONS (expm, logm, sqrtm)
// ═══════════════════════════════════════════════════════════════

// Matrix exponential via Padé approximation (scaling and squaring)
reg('expm', (a) => {
  const A = mat(a[0])
  if (A.rows !== A.cols) throw new RuntimeError('expm requires square matrix')
  const n = A.rows
  // Scale: find s such that ||A/2^s|| < 0.5
  let s = 0, norm = A.norm()
  while (norm > 0.5) { norm /= 2; s++ }
  let scaled = A.clone()
  for (let i = 0; i < s; i++) scaled = scaled.scalarOp(0.5, '*')
  // Diagonal Padé [6/6] approximant of exp:
  // c_{k+1} = c_k * (m - k) / ((k + 1) * (2m - k)), m = 6
  let N_mat = Matrix.eye(n), D_mat = Matrix.eye(n)
  let Ak = Matrix.eye(n)
  const c = [1, 1 / 2, 5 / 44, 1 / 66, 1 / 792, 1 / 15840, 1 / 665280]
  for (let k = 1; k <= 6; k++) {
    Ak = Ak.mul(scaled)
    const term = Ak.scalarOp(c[k], '*')
    N_mat = N_mat.add(term)
    D_mat = k % 2 === 0 ? D_mat.add(term) : D_mat.sub(term)
  }
  let result = mldivide(D_mat, N_mat).x
  // Unsquare
  for (let i = 0; i < s; i++) result = result.mul(result)
  return Value.fromMatrix(result)
})

// Matrix logarithm via adaptive inverse scaling and squaring
reg('logm', (a) => {
  const A = mat(a[0])
  if (A.rows !== A.cols) throw new RuntimeError('logm requires square matrix')
  const n = A.rows
  if (n === 0) return Value.fromMatrix(Matrix.zeros(0, 0))
  const I = Matrix.eye(n)
  let X = A.clone()
  let s = 0
  // Only take square roots while ||X - I||_F > 0.05 to avoid catastrophic cancellation
  while (s < 24 && X.sub(I).norm() > 0.05) {
    X = sqrtMatrix(X)
    s++
  }
  // Mercator / Taylor series for log(I + D) with ||D|| <= 0.05 (~25 terms -> < 1e-35 truncation error)
  const D = X.sub(I)
  let result = Matrix.zeros(n, n)
  let Dk = D.clone()
  for (let k = 1; k <= 26; k++) {
    const term = Dk.scalarOp(k % 2 === 1 ? 1 / k : -1 / k, '*')
    result = result.add(term)
    if (term.norm() <= 1e-16 * Math.max(1, result.norm())) break
    Dk = Dk.mul(D)
  }
  return Value.fromMatrix(result.scalarOp(Math.pow(2, s), '*'))
})

// Principal matrix square root via scaled Denman-Beavers iteration (with diagonal/eig fallback for singular matrices)
reg('sqrtm', (a) => Value.fromMatrix(sqrtMatrix(mat(a[0]))))

function sqrtMatrix(A: Matrix): Matrix {
  if (A.rows !== A.cols) throw new RuntimeError('sqrtm requires square matrix')
  const n = A.rows
  if (n === 0) return Matrix.zeros(0, 0)
  if (n === 1) {
    const v = A.get(0, 0), im = A.getIm(0, 0)
    if (im === 0 && v >= 0) return Matrix.scalar(Math.sqrt(v))
    const r = Math.hypot(v, im)
    const re = Math.sqrt(0.5 * (r + v))
    const imag = (im < 0 ? -1 : 1) * Math.sqrt(Math.max(0, 0.5 * (r - v)))
    return new Matrix(1, 1, [re], [imag])
  }

  // Fast exact path for diagonal matrices (including singular / negative diagonals)
  let isDiag = true
  for (let r = 0; r < n && isDiag; r++) {
    for (let c = 0; c < n; c++) {
      if (r !== c && (A.get(r, c) !== 0 || A.getIm(r, c) !== 0)) { isDiag = false; break }
    }
  }
  if (isDiag) {
    const out = Matrix.zeros(n, n)
    for (let i = 0; i < n; i++) {
      const s = sqrtMatrix(new Matrix(1, 1, [A.get(i, i)], A.imag ? [A.getIm(i, i)] : undefined))
      out.set(i, i, s.get(0, 0))
      if (s.imag) out.setIm(i, i, s.getIm(0, 0))
    }
    return out
  }

  let Y = A.clone(), Z = Matrix.eye(n)
  try {
    for (let i = 0; i < 35; i++) {
      const Yinv = Y.inv()
      const Zinv = Z.inv()
      // Fro-norm balancing scale g = sqrt(||Zinv|| * ||Yinv|| / (||Y|| * ||Z||)) accelerates initial steps safely
      const yn = Y.norm(), zn = Z.norm(), yin = Yinv.norm(), zin = Zinv.norm()
      let g = 1
      if (yn > 0 && zn > 0 && Number.isFinite(yin) && Number.isFinite(zin)) {
        const ratio = (yin * zin) / (yn * zn)
        if (ratio > 0 && Number.isFinite(ratio)) g = Math.pow(ratio, 0.25)
      }
      if (!Number.isFinite(g) || g <= 0 || Math.abs(g - 1) < 1e-2) g = 1
      const Ynew = Y.scalarOp(g, '*').add(Zinv.scalarOp(1 / g, '*')).scalarOp(0.5, '*')
      const Znew = Z.scalarOp(g, '*').add(Yinv.scalarOp(1 / g, '*')).scalarOp(0.5, '*')
      const diff = Ynew.sub(Y).norm()
      Y = Ynew; Z = Znew
      if (diff <= 1e-14 * Math.max(1, Y.norm())) break
    }
    return Y
  } catch {
    // Singular or near-singular fallback via eigendecomposition A = V * D * V^{-1} -> V * sqrt(D) * V^{-1}
    const { V, D } = eigDecomp(A, true)
    const sqrtD = sqrtMatrix(D)
    return mldivide(V.transpose(), sqrtD.transpose().mul(V.transpose())).x.transpose()
  }
}

// ═══════════════════════════════════════════════════════════════
// ENHANCED LINEAR ALGEBRA
// ═══════════════════════════════════════════════════════════════

// Full eigenvalue decomposition returning [V, D] where A*V = V*D
reg('eig_full', (a) => {
  const A = mat(a[0])
  const { V, D } = eigDecomp(A, true)
  return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(V), Value.fromMatrix(D)] })
})

// Full SVD: [U, S, V] = svd_full(A)
reg('svd_full', (a) => {
  const A = mat(a[0])
  const { U, S, V } = svdDecomp(A)
  return Value.fromCell({ rows: 1, cols: 3, data: [Value.fromMatrix(U), Value.fromMatrix(S), Value.fromMatrix(V)] })
})

// Orthonormal basis for the null space of A via SVD
reg('null_space', (a) => {
  const A = mat(a[0])
  const n = A.cols
  if (n === 0) return Value.fromMatrix(Matrix.zeros(0, 0))
  const { V, s } = svdDecomp(A)
  const maxS = s[0] ?? 0
  const tol = Math.max(A.rows, A.cols) * 2.220446049250313e-16 * Math.max(1, maxS)
  const nullCols: number[] = []
  for (let j = 0; j < n; j++) {
    const sj = j < s.length ? s[j] : 0
    if (sj <= tol) nullCols.push(j)
  }
  if (nullCols.length === 0) return Value.fromMatrix(Matrix.zeros(n, 0))
  const Z = new Matrix(n, nullCols.length)
  for (let c = 0; c < nullCols.length; c++) {
    const colIdx = nullCols[c]
    for (let r = 0; r < n; r++) Z.set(r, c, V.get(r, colIdx))
  }
  return Value.fromMatrix(Z)
})

// ═══════════════════════════════════════════════════════════════
// SIGNAL PROCESSING - Window Functions
// ═══════════════════════════════════════════════════════════════

reg('hamming', (a) => {
  const n = Math.floor(num(a[0]))
  if (n <= 0) return Value.fromMatrix(Matrix.zeros(0, 1))
  if (n === 1) return Value.fromScalar(1)
  const w = new Array<number>(n)
  for (let i = 0; i < n; i++) w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))
  return Value.fromMatrix(new Matrix(n, 1, w))
})

reg('hanning', (a) => {
  const n = Math.floor(num(a[0]))
  if (n <= 0) return Value.fromMatrix(Matrix.zeros(0, 1))
  if (n === 1) return Value.fromScalar(1)
  const w = new Array<number>(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)))
  return Value.fromMatrix(new Matrix(n, 1, w))
})

reg('blackman', (a) => {
  const n = Math.floor(num(a[0]))
  if (n <= 0) return Value.fromMatrix(Matrix.zeros(0, 1))
  if (n === 1) return Value.fromScalar(1)
  const w = new Array<number>(n)
  for (let i = 0; i < n; i++) w[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1))
  return Value.fromMatrix(new Matrix(n, 1, w))
})

reg('kaiser', (a) => {
  const n = Math.floor(num(a[0])), beta = a.length > 1 ? num(a[1]) : 5
  if (n <= 0) return Value.fromMatrix(Matrix.zeros(0, 1))
  if (n === 1) return Value.fromScalar(1)
  const w = new Array<number>(n)
  const i0b = besselI0(beta)
  for (let i = 0; i < n; i++) {
    const t = (2 * i) / (n - 1) - 1
    w[i] = besselI0(beta * Math.sqrt(Math.max(0, 1 - t * t))) / i0b
  }
  return Value.fromMatrix(new Matrix(n, 1, w))
})

reg('bartlett', (a) => {
  const n = Math.floor(num(a[0]))
  if (n <= 0) return Value.fromMatrix(Matrix.zeros(0, 1))
  if (n === 1) return Value.fromScalar(1)
  const w = new Array<number>(n)
  for (let i = 0; i < n; i++) w[i] = 1 - Math.abs((2 * i) / (n - 1) - 1)
  return Value.fromMatrix(new Matrix(n, 1, w))
})

function besselI0(x: number): number {
  const ax = Math.abs(x)
  if (ax <= 50) {
    let sum = 1, term = 1
    const x24 = 0.25 * ax * ax
    for (let k = 1; k <= 200; k++) {
      term *= x24 / (k * k)
      sum += term
      if (term <= 1e-16 * sum) break
    }
    return sum
  }
  let sum = 1, term = 1
  for (let k = 1; k <= 30; k++) {
    const next = (term * (2 * k - 1) * (2 * k - 1)) / (8 * k * ax)
    if (next > term && k > 2) break
    term = next
    sum += term
    if (term < 1e-16) break
  }
  return (Math.exp(ax) / Math.sqrt(2 * Math.PI * ax)) * sum
}

// Welch's power spectral density estimate (one-sided PSD normalized by window energy U = sum(w^2))
reg('pwelch', (a, interp) => {
  const x = mat(a[0]).data
  if (x.length === 0) throw new RuntimeError('pwelch: input signal must be non-empty')

  let win: number[]
  let segLen: number
  if (a.length >= 2 && !a[1].isEmpty()) {
    const m1 = mat(a[1])
    if (m1.numel() > 1) {
      win = [...m1.data]
      segLen = win.length
    } else {
      segLen = Math.max(1, Math.min(x.length, Math.floor(m1.data[0])))
      win = segLen === 1
        ? [1]
        : Array.from({ length: segLen }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (segLen - 1)))
    }
  } else {
    segLen = Math.min(256, x.length)
    win = segLen === 1
      ? [1]
      : Array.from({ length: segLen }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (segLen - 1)))
  }

  // Clamp window if longer than signal
  if (segLen > x.length) {
    segLen = x.length
    win = win.slice(0, segLen)
  }

  const noverlap = (a.length >= 3 && !a[2].isEmpty())
    ? Math.min(segLen - 1, Math.max(0, Math.floor(num(a[2]))))
    : Math.floor(segLen / 2)
  const hop = Math.max(1, segLen - noverlap)

  let defaultNfft = 256
  while (defaultNfft < segLen) defaultNfft <<= 1
  const nfft = (a.length >= 4 && !a[3].isEmpty()) ? Math.max(segLen, Math.floor(num(a[3]))) : Math.max(256, defaultNfft)
  const hasFs = a.length >= 5 && !a[4].isEmpty()
  const fs = hasFs ? num(a[4]) : 2 * Math.PI

  // Window energy U = sum_{n=0}^{L-1} w[n]^2 ensures Parseval's identity holds!
  let U = 0
  for (let i = 0; i < segLen; i++) U += win[i] * win[i]
  if (U === 0) U = 1

  const nBins = Math.floor(nfft / 2) + 1
  const psd = new Array<number>(nBins).fill(0)
  let nseg = 0

  for (let start = 0; start + segLen <= x.length; start += hop) {
    const re = new Array<number>(nfft).fill(0)
    const im = new Array<number>(nfft).fill(0)
    for (let i = 0; i < segLen; i++) re[i] = x[start + i] * win[i]
    const [fR, fI] = fft1D(re, im)
    for (let k = 0; k < nBins; k++) {
      psd[k] += fR[k] * fR[k] + fI[k] * fI[k]
    }
    nseg++
  }

  const scale = 1 / (nseg * fs * U)
  const hasNyquist = nfft % 2 === 0
  for (let k = 0; k < nBins; k++) {
    const oneSidedFactor = (k === 0 || (hasNyquist && k === nBins - 1)) ? 1 : 2
    psd[k] *= oneSidedFactor * scale
  }

  const pMat = new Matrix(nBins, 1, psd)
  if (interp.getNargout() >= 2) {
    const freqs = Array.from({ length: nBins }, (_, k) => (k * fs) / nfft)
    return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(pMat), Value.fromMatrix(new Matrix(nBins, 1, freqs))] })
  }
  return Value.fromMatrix(pMat)
})

// Cross-correlation
reg('xcorr', (a) => {
  const x = mat(a[0]).data
  const y = a.length > 1 ? mat(a[1]).data : x
  const n = x.length, m = y.length
  const len = n + m - 1
  const result = new Array(len).fill(0)
  for (let lag = -(m - 1); lag < n; lag++) {
    let sum = 0
    for (let i = 0; i < m; i++) { const j = i + lag; if (j >= 0 && j < n) sum += x[j] * y[i] }
    result[lag + m - 1] = sum
  }
  return Value.fromMatrix(new Matrix(1, len, result))
})

// ═══════════════════════════════════════════════════════════════
// AUDIO SYNTHESIS (Web Audio API)
// ═══════════════════════════════════════════════════════════════

reg('sound', (a, interp) => {
  const y = mat(a[0]).data
  const fs = a.length > 1 ? num(a[1]) : 8192
  // Encode as base64 WAV and create an audio tag via output
  const wav = encodeWAV(y, fs)
  const b64 = btoa(String.fromCharCode(...new Uint8Array(wav)))
  interp.print(`__audio:data:audio/wav;base64,${b64}\n`)
  return Value.empty()
})

reg('sawtooth', (a) => {
  const t = mat(a[0])
  return Value.fromMatrix(new Matrix(t.rows, t.cols, t.data.map(v => 2 * (v / (2 * Math.PI) - Math.floor(v / (2 * Math.PI) + 0.5)))))
})

reg('square', (a) => {
  const t = mat(a[0])
  const duty = a.length > 1 ? num(a[1]) : 0.5
  return Value.fromMatrix(new Matrix(t.rows, t.cols, t.data.map(v => {
    const phase = (v / (2 * Math.PI)) % 1
    return (phase >= 0 ? phase : phase + 1) < duty ? 1 : -1
  })))
})

reg('chirp', (a) => {
  const t = mat(a[0])
  const f0 = a.length > 1 ? num(a[1]) : 0
  const t1 = a.length > 2 ? num(a[2]) : 1
  const f1 = a.length > 3 ? num(a[3]) : 100
  const k = (f1 - f0) / t1
  return Value.fromMatrix(new Matrix(t.rows, t.cols, t.data.map(v => Math.sin(2 * Math.PI * (f0 * v + k / 2 * v * v)))))
})

function encodeWAV(samples: number[], sampleRate: number): ArrayBuffer {
  const n = samples.length
  const buf = new ArrayBuffer(44 + n * 2)
  const view = new DataView(buf)
  const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)) }
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); writeStr(8, 'WAVE')
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  writeStr(36, 'data'); view.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true)
  }
  return buf
}

// ═══════════════════════════════════════════════════════════════
// REGULAR EXPRESSIONS
// ═══════════════════════════════════════════════════════════════

reg('regexp', (a) => {
  const str = a[0].string(), pat = a[1].string()
  const re = new RegExp(pat, 'g')
  const starts: number[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(str)) !== null) starts.push(m.index + 1) // 1-indexed
  return Value.fromMatrix(new Matrix(1, starts.length, starts))
})

reg('regexpi', (a) => {
  const str = a[0].string(), pat = a[1].string()
  const re = new RegExp(pat, 'gi')
  const starts: number[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(str)) !== null) starts.push(m.index + 1)
  return Value.fromMatrix(new Matrix(1, starts.length, starts))
})

reg('regexprep', (a) => {
  const str = a[0].string(), pat = a[1].string(), rep = a[2].string()
  return Value.fromString(str.replace(new RegExp(pat, 'g'), rep))
})

// ═══════════════════════════════════════════════════════════════
// SUBPLOT system
// ═══════════════════════════════════════════════════════════════

reg('subplot', (a, interp) => {
  const rows = Math.max(1, Math.round(num(a[0])))
  const cols = Math.max(1, Math.round(num(a[1])))
  const idx = Math.round(num(a[2]))
  if (idx < 1 || idx > rows * cols) throw new RuntimeError(`subplot: index ${idx} out of range 1..${rows * cols}`)
  const fig = interp.getCurrentFigure()
  if (!fig.subplots) fig.subplots = {}
  fig.subplotLayout = [rows, cols]
  fig.activeSubplot = idx
  if (!fig.subplots[idx]) fig.subplots[idx] = { series: [], title: '', xlabel: '', ylabel: '' }
  interp.emitPlot()
  return Value.empty()
})

// ═══════════════════════════════════════════════════════════════
// TEXT annotation on plots
// ═══════════════════════════════════════════════════════════════

reg('text', (a, interp) => {
  const x = num(a[0]), y = num(a[1]), str = a[2].string()
  const fig = interp.getCurrentFigure()
  if (!(fig as any).__annotations) (fig as any).__annotations = []
  ;(fig as any).__annotations.push({ x, y, text: str })
  interp.emitPlot()
  return Value.empty()
})

// ═══════════════════════════════════════════════════════════════
// TIMING / PROFILING
// ═══════════════════════════════════════════════════════════════

reg('timeit', (a, interp) => {
  const fh = a[0].funcHandle()
  const n = 10
  const start = performance.now()
  for (let i = 0; i < n; i++) interp.callFuncHandle(fh, [])
  const elapsed = (performance.now() - start) / n / 1000
  interp.print(`  Average time: ${elapsed.toExponential(4)} seconds (${n} runs)\n`)
  return Value.fromScalar(elapsed)
})

reg('pause', (a) => {
  // In browser context, this is a no-op but recognized
  return Value.empty()
})

// ═══════════════════════════════════════════════════════════════
// ADDITIONAL MATH
// ═══════════════════════════════════════════════════════════════

function broadcastPair(v1: Value, v2: Value, fn: (x: number, y: number) => number): Value {
  const m1 = mat(v1), m2 = mat(v2)
  if (m1.isScalar() && m2.isScalar()) return Value.fromScalar(fn(m1.data[0], m2.data[0]))
  const rOk = m1.rows === m2.rows || m1.rows === 1 || m2.rows === 1
  const cOk = m1.cols === m2.cols || m1.cols === 1 || m2.cols === 1
  if (!rOk || !cOk) throw new RuntimeError(`Matrix dimensions must agree (${m1.rows}x${m1.cols} vs ${m2.rows}x${m2.cols})`)
  const rows = Math.max(m1.rows, m2.rows), cols = Math.max(m1.cols, m2.cols)
  const out = new Matrix(rows, cols)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.set(r, c, fn(m1.getWithBroadcast(r, c), m2.getWithBroadcast(r, c)))
    }
  }
  return Value.fromMatrix(out)
}

reg('deg2rad', (a) => Value.fromMatrix(new Matrix(mat(a[0]).rows, mat(a[0]).cols, mat(a[0]).data.map(v => v * Math.PI / 180))))
reg('rad2deg', (a) => Value.fromMatrix(new Matrix(mat(a[0]).rows, mat(a[0]).cols, mat(a[0]).data.map(v => v * 180 / Math.PI))))
reg('hypot', (a) => broadcastPair(a[0], a[1], Math.hypot))
reg('gcd', (a) => broadcastPair(a[0], a[1], (x, y) => gcd(Math.round(x), Math.round(y))))
reg('lcm', (a) => broadcastPair(a[0], a[1], (x, y) => {
  const aa = Math.round(x), bb = Math.round(y)
  if (aa === 0 || bb === 0) return 0
  return Math.abs(aa * bb) / gcd(aa, bb)
}))
reg('nchoosek', (a) => {
  const n = Math.round(num(a[0])), k = Math.round(num(a[1]))
  let result = 1; for (let i = 0; i < k; i++) result = result * (n - i) / (i + 1)
  return Value.fromScalar(Math.round(result))
})
reg('factorial_exact', (a) => {
  const n = Math.round(num(a[0]))
  let r = 1; for (let i = 2; i <= n; i++) r *= i
  return Value.fromScalar(r)
})
reg('primes', (a) => {
  const n = num(a[0])
  const sieve = new Uint8Array(n + 1)
  for (let i = 2; i * i <= n; i++) if (!sieve[i]) for (let j = i * i; j <= n; j += i) sieve[j] = 1
  const result: number[] = []
  for (let i = 2; i <= n; i++) if (!sieve[i]) result.push(i)
  return Value.fromMatrix(new Matrix(1, result.length, result))
})
reg('isprime', (a) => {
  const n = Math.round(num(a[0]))
  if (n < 2) return Value.fromLogical(false)
  for (let i = 2; i * i <= n; i++) if (n % i === 0) return Value.fromLogical(false)
  return Value.fromLogical(true)
})
reg('factor', (a) => {
  let n = Math.round(num(a[0]))
  const factors: number[] = []
  for (let d = 2; d * d <= n; d++) while (n % d === 0) { factors.push(d); n /= d }
  if (n > 1) factors.push(n)
  return Value.fromMatrix(new Matrix(1, factors.length, factors))
})

function gcd(a: number, b: number): number { a = Math.abs(a); b = Math.abs(b); while (b) { const t = b; b = a % b; a = t } return a }

// Date/time
reg('now', () => Value.fromScalar(Date.now() / 86400000 + 719529)) // datenum format
reg('datestr', (a, interp) => {
  const d = new Date((num(a[0]) - 719529) * 86400000)
  return Value.fromString(d.toISOString().slice(0, 19).replace('T', ' '))
})
reg('clock', () => {
  const d = new Date()
  return Value.fromMatrix(new Matrix(1, 6, [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]))
})

// ═══════════════════════════════════════════════════════════════
// 3D & CONTOUR PLOTS
// ═══════════════════════════════════════════════════════════════

function resolveSurfaceArgs(a: Value[]): { X: number[][]; Y: number[][]; Z: number[][]; levels?: number } {
  if (a.length === 0) throw new RuntimeError('Missing surface/contour matrix argument')
  if (a.length === 1 || (a.length === 2 && a[1].isMatrix() && a[1].matrix().isScalar())) {
    const Z = mat(a[0])
    if (Z.rows < 2 || Z.cols < 2) throw new RuntimeError('Surface/contour requires at least a 2x2 matrix')
    const levels = a.length === 2 ? Math.max(2, Math.round(a[1].toScalar())) : undefined
    const Xg: number[][] = [], Yg: number[][] = [], Zg: number[][] = []
    for (let r = 0; r < Z.rows; r++) {
      const xr: number[] = [], yr: number[] = [], zr: number[] = []
      for (let c = 0; c < Z.cols; c++) {
        xr.push(c + 1)
        yr.push(r + 1)
        zr.push(Z.get(r, c))
      }
      Xg.push(xr); Yg.push(yr); Zg.push(zr)
    }
    return { X: Xg, Y: Yg, Z: Zg, levels }
  }
  if (a.length < 3) throw new RuntimeError('Expected (Z) or (X, Y, Z) arguments')
  const rawX = mat(a[0]), rawY = mat(a[1]), Z = mat(a[2])
  if (Z.rows < 2 || Z.cols < 2) throw new RuntimeError('Surface/contour requires at least a 2x2 Z matrix')
  const levels = a.length >= 4 && a[3].isMatrix() && a[3].matrix().isScalar()
    ? Math.max(2, Math.round(a[3].toScalar()))
    : undefined
  // Support 1D coordinate vectors x (length cols) and y (length rows) as well as full 2D meshgrids
  const isVecX = rawX.rows === 1 || rawX.cols === 1
  const isVecY = rawY.rows === 1 || rawY.cols === 1
  if (isVecX && isVecY && rawX.numel() === Z.cols && rawY.numel() === Z.rows) {
    const Xg: number[][] = [], Yg: number[][] = [], Zg: number[][] = []
    for (let r = 0; r < Z.rows; r++) {
      const xr: number[] = [], yr: number[] = [], zr: number[] = []
      for (let c = 0; c < Z.cols; c++) {
        xr.push(rawX.data[c])
        yr.push(rawY.data[r])
        zr.push(Z.get(r, c))
      }
      Xg.push(xr); Yg.push(yr); Zg.push(zr)
    }
    return { X: Xg, Y: Yg, Z: Zg, levels }
  }
  if (rawX.rows !== Z.rows || rawX.cols !== Z.cols || rawY.rows !== Z.rows || rawY.cols !== Z.cols) {
    throw new RuntimeError('X, Y, and Z dimensions must agree')
  }
  return { ...build3DGrid(rawX, rawY, Z), levels }
}

reg('surf', (a, interp) => {
  const data = resolveSurfaceArgs(a)
  interp.print(`__plot3d:${JSON.stringify({ type: 'surf', ...data, title: 'Surface Plot' })}\n`)
  return Value.empty()
})

reg('mesh', (a, interp) => {
  const data = resolveSurfaceArgs(a)
  interp.print(`__plot3d:${JSON.stringify({ type: 'mesh', ...data, title: 'Mesh Plot' })}\n`)
  return Value.empty()
})

reg('contour', (a, interp) => {
  const data = resolveSurfaceArgs(a)
  interp.print(`__plot3d:${JSON.stringify({ type: 'contour', ...data, title: 'Contour Plot' })}\n`)
  return Value.empty()
})

reg('contourf', (a, interp) => {
  const data = resolveSurfaceArgs(a)
  interp.print(`__plot3d:${JSON.stringify({ type: 'contourf', ...data, title: 'Filled Contour Plot' })}\n`)
  return Value.empty()
})

reg('plot3', (a, interp) => {
  const x = mat(a[0]).data, y = mat(a[1]).data, z = mat(a[2]).data
  interp.print(`__plot3d:${JSON.stringify({ type: 'plot3', x, y, z, title: '3D Line Plot' })}\n`)
  return Value.empty()
})

function build3DGrid(X: Matrix, Y: Matrix, Z: Matrix) {
  const rows = X.rows, cols = X.cols
  const Xg: number[][] = [], Yg: number[][] = [], Zg: number[][] = []
  for (let i = 0; i < rows; i++) {
    const xr: number[] = [], yr: number[] = [], zr: number[] = []
    for (let j = 0; j < cols; j++) { xr.push(X.get(i, j)); yr.push(Y.get(i, j)); zr.push(Z.get(i, j)) }
    Xg.push(xr); Yg.push(yr); Zg.push(zr)
  }
  return { X: Xg, Y: Yg, Z: Zg }
}

// ═══════════════════════════════════════════════════════════════
// CODE TRANSPILER (built-in functions)
// ═══════════════════════════════════════════════════════════════

reg('to_python', (a, interp) => {
  try {
    // Single-quoted MatFree strings keep literal \n; treat them as newlines here
    const code = a[0].string().replace(/\\n/g, '\n')
    const py = toPython(code)
    interp.print(py + '\n')
    return Value.fromString(py)
  } catch (e: any) {
    interp.print(`Transpiler error: ${e.message}\n`)
    return Value.empty()
  }
})

reg('to_julia', (a, interp) => {
  try {
    const code = a[0].string().replace(/\\n/g, '\n')
    const jl = toJulia(code)
    interp.print(jl + '\n')
    return Value.fromString(jl)
  } catch (e: any) {
    interp.print(`Transpiler error: ${e.message}\n`)
    return Value.empty()
  }
})

export function getAdvancedBuiltin(name: string): BFn | undefined { return fns.get(name) }
export function hasAdvancedBuiltin(name: string): boolean { return fns.has(name) }
export function allAdvancedNames(): string[] { return [...fns.keys()] }
