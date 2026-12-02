// MatFree Engine - Built-in Functions

import { Value, Matrix, RuntimeError, CellArray, complexMul, complexDiv, finalizeImag, randu, randnScalar, getRngState, setRngSeed } from './value'
import type { Interpreter } from './interpreter'
import type { PlotFigure, PlotSeries, SubplotCell } from './plot'
import { matrixNorm, svdDecomp } from './linalg'
import { getScientificBuiltin, hasScientificBuiltin, allScientificNames } from './scientific'
import { getSymbolicBuiltin, hasSymbolicBuiltin, allSymbolicNames } from './symbolic'
import { getAdvancedBuiltin, hasAdvancedBuiltin, allAdvancedNames } from './advanced'
import { getHelp, searchHelp } from './help'

type BuiltinFn = (args: Value[], interp: Interpreter) => Value

const builtins: Map<string, BuiltinFn> = new Map()

function reg(name: string, fn: BuiltinFn) { builtins.set(name, fn) }

function num(v: Value): number {
  if (v === undefined) throw new RuntimeError('Missing required argument')
  return v.toScalar()
}
function mat(v: Value): Matrix {
  if (v === undefined) throw new RuntimeError('Missing required argument')
  return v.toMatrix()
}

// ─── MATLAB reduction semantics ──────────────────────────────────────────────
// Vectors reduce to a scalar; matrices reduce column-wise to a row vector.
// An explicit dim argument (1 = down columns, 2 = across rows) overrides.

function isVecM(m: Matrix): boolean { return m.rows === 1 || m.cols === 1 }

/** Slices of m along dim: dim 1 yields each column, dim 2 yields each row. */
function dimSlices(m: Matrix, dim: number): number[][] {
  const out: number[][] = []
  if (dim === 2) {
    for (let r = 0; r < m.rows; r++) { const v: number[] = []; for (let c = 0; c < m.cols; c++) v.push(m.get(r, c)); out.push(v) }
  } else {
    for (let c = 0; c < m.cols; c++) { const v: number[] = []; for (let r = 0; r < m.rows; r++) v.push(m.get(r, c)); out.push(v) }
  }
  return out
}

function reduceDim(m: Matrix, dimArg: number | null, fn: (v: number[]) => number): Value {
  if (dimArg === null && isVecM(m)) return Value.fromScalar(fn([...m.data]))
  const dim = dimArg ?? 1
  const vals = dimSlices(m, dim).map(fn)
  return Value.fromMatrix(dim === 2 ? new Matrix(vals.length, 1, vals) : new Matrix(1, vals.length, vals))
}

function dimOf(a: Value[], i: number): number | null {
  return a.length > i && a[i] !== undefined ? Math.floor(a[i].toScalar()) : null
}

function sampleVariance(v: number[]): number {
  const mu = v.reduce((s, x) => s + x, 0) / v.length
  return v.reduce((s, x) => s + (x - mu) ** 2, 0) / Math.max(1, v.length - 1)
}

// ─── Principal-branch complex elementary functions & broadcasting ─────────────

function cSqrt(xr: number, xi: number): [number, number] {
  if (xi === 0) return xr >= 0 ? [Math.sqrt(xr), 0] : [0, Math.sqrt(-xr)]
  const r = Math.hypot(xr, xi)
  if (xr >= 0) {
    const u = Math.sqrt(0.5 * (r + xr))
    return [u, u === 0 ? 0 : xi / (2 * u)]
  }
  const v = (xi < 0 ? -1 : 1) * Math.sqrt(0.5 * (r - xr))
  return [v === 0 ? 0 : xi / (2 * v), v]
}

function cLog(xr: number, xi: number): [number, number] {
  if (xi === 0 && xr >= 0) return [Math.log(xr), 0]
  return [Math.log(Math.hypot(xr, xi)), Math.atan2(xi, xr)]
}

function cExp(xr: number, xi: number): [number, number] {
  if (xi === 0) return [Math.exp(xr), 0]
  const ex = Math.exp(xr)
  return [ex * Math.cos(xi), ex * Math.sin(xi)]
}

function applyComplexElem(
  v: Value,
  realFast: ((x: number) => number) | null,
  complexFn: (re: number, im: number) => [number, number],
  domainAlwaysReal: (x: number) => boolean = () => true,
): Value {
  const m = mat(v)
  if (!m.imag && realFast && m.data.every(domainAlwaysReal)) {
    return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map(realFast)))
  }
  const n = m.numel()
  const outRe = new Array<number>(n)
  const outIm = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const [rr, ri] = complexFn(m.data[i], m.imag ? m.imag[i] : 0)
    outRe[i] = rr
    outIm[i] = ri
  }
  return Value.fromMatrix(new Matrix(m.rows, m.cols, outRe, finalizeImag(outIm)))
}

function applyBinaryElemBroadcast(v1: Value, v2: Value, fn: (x: number, y: number) => number): Value {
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

function parseDimsArgs(a: Value[]): [number, number] {
  if (a.length === 0) return [1, 1]
  if (a.length === 1) {
    const m = mat(a[0])
    if (m.numel() >= 2) return [Math.max(0, Math.floor(m.data[0])), Math.max(0, Math.floor(m.data[1]))]
    const n = Math.max(0, Math.floor(m.data[0] ?? 0))
    return [n, n]
  }
  return [Math.max(0, Math.floor(num(a[0]))), Math.max(0, Math.floor(num(a[1])))]
}

function reduceComplexDim(
  m: Matrix,
  dimArg: number | null,
  fnReal: (v: number[]) => number,
  fnComplex: (re: number[], im: number[]) => [number, number],
): Value {
  if (!m.imag) return reduceDim(m, dimArg, fnReal)
  if (dimArg === null && isVecM(m)) {
    const [rr, ri] = fnComplex([...m.data], [...m.imag])
    return Value.fromComplex(rr, ri)
  }
  const dim = dimArg ?? 1
  if (dim === 2) {
    const outRe = new Array<number>(m.rows), outIm = new Array<number>(m.rows)
    for (let r = 0; r < m.rows; r++) {
      const sRe: number[] = [], sIm: number[] = []
      for (let c = 0; c < m.cols; c++) { sRe.push(m.get(r, c)); sIm.push(m.getIm(r, c)) }
      ;[outRe[r], outIm[r]] = fnComplex(sRe, sIm)
    }
    return Value.fromMatrix(new Matrix(m.rows, 1, outRe, finalizeImag(outIm)))
  } else {
    const outRe = new Array<number>(m.cols), outIm = new Array<number>(m.cols)
    for (let c = 0; c < m.cols; c++) {
      const sRe: number[] = [], sIm: number[] = []
      for (let r = 0; r < m.rows; r++) { sRe.push(m.get(r, c)); sIm.push(m.getIm(r, c)) }
      ;[outRe[c], outIm[c]] = fnComplex(sRe, sIm)
    }
    return Value.fromMatrix(new Matrix(1, m.cols, outRe, finalizeImag(outIm)))
  }
}

// Math functions
reg('sin', (a) => applyComplexElem(a[0], Math.sin, (x, y) => [Math.sin(x) * Math.cosh(y), Math.cos(x) * Math.sinh(y)]))
reg('cos', (a) => applyComplexElem(a[0], Math.cos, (x, y) => [Math.cos(x) * Math.cosh(y), -Math.sin(x) * Math.sinh(y)]))
reg('tan', (a) => applyComplexElem(a[0], Math.tan, (x, y) => {
  return complexDiv(Math.sin(x) * Math.cosh(y), Math.cos(x) * Math.sinh(y), Math.cos(x) * Math.cosh(y), -Math.sin(x) * Math.sinh(y))
}))
reg('asin', (a) => applyComplexElem(a[0], Math.asin, (x, y) => {
  if (y === 0 && Math.abs(x) <= 1) return [Math.asin(x), 0]
  // -i * log(i*z + sqrt(1 - z^2))
  const [z2r, z2i] = complexMul(x, y, x, y)
  const [sr, si] = cSqrt(1 - z2r, -z2i)
  const [lr, li] = cLog(-y + sr, x + si)
  return [li, -lr]
}, x => Math.abs(x) <= 1))
reg('acos', (a) => applyComplexElem(a[0], Math.acos, (x, y) => {
  if (y === 0 && Math.abs(x) <= 1) return [Math.acos(x), 0]
  // -i * log(z + i * sqrt(1 - z^2))
  const [z2r, z2i] = complexMul(x, y, x, y)
  const [sr, si] = cSqrt(1 - z2r, -z2i)
  const [lr, li] = cLog(x - si, y + sr)
  return [li, -lr]
}, x => Math.abs(x) <= 1))
reg('atan', (a) => applyComplexElem(a[0], Math.atan, (x, y) => {
  if (y === 0) return [Math.atan(x), 0]
  // (i/2) * log((1 - i*z) / (1 + i*z)) where i*z = -y + i*x
  const [qr, qi] = complexDiv(1 + y, -x, 1 - y, x)
  const [lr, li] = cLog(qr, qi)
  return [-0.5 * li, 0.5 * lr]
}))
reg('atan2', (a) => applyBinaryElemBroadcast(a[0], a[1], Math.atan2))
reg('sinh', (a) => applyComplexElem(a[0], Math.sinh, (x, y) => [Math.sinh(x) * Math.cos(y), Math.cosh(x) * Math.sin(y)]))
reg('cosh', (a) => applyComplexElem(a[0], Math.cosh, (x, y) => [Math.cosh(x) * Math.cos(y), Math.sinh(x) * Math.sin(y)]))
reg('tanh', (a) => applyComplexElem(a[0], Math.tanh, (x, y) => {
  return complexDiv(Math.sinh(x) * Math.cos(y), Math.cosh(x) * Math.sin(y), Math.cosh(x) * Math.cos(y), Math.sinh(x) * Math.sin(y))
}))
reg('exp', (a) => applyComplexElem(a[0], Math.exp, cExp))
reg('log', (a) => applyComplexElem(a[0], Math.log, cLog, x => x >= 0 || Number.isNaN(x)))
reg('log2', (a) => applyComplexElem(a[0], Math.log2, (x, y) => {
  const [lr, li] = cLog(x, y)
  return [lr / Math.LN2, li / Math.LN2]
}, x => x >= 0 || Number.isNaN(x)))
reg('log10', (a) => applyComplexElem(a[0], Math.log10, (x, y) => {
  const [lr, li] = cLog(x, y)
  return [lr / Math.LN10, li / Math.LN10]
}, x => x >= 0 || Number.isNaN(x)))
reg('sqrt', (a) => applyComplexElem(a[0], Math.sqrt, cSqrt, x => x >= 0 || Number.isNaN(x)))
reg('abs', (a) => {
  const m = mat(a[0])
  if (m.imag) {
    const im = m.imag
    return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map((re, i) => Math.hypot(re, im[i]))))
  }
  return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map(Math.abs)))
})

// Complex number utilities
reg('real', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(new Matrix(m.rows, m.cols, [...m.data]))
})
reg('imag', (a) => {
  const m = mat(a[0])
  if (m.imag) return Value.fromMatrix(new Matrix(m.rows, m.cols, [...m.imag]))
  return Value.fromMatrix(new Matrix(m.rows, m.cols, new Array(m.numel()).fill(0)))
})
reg('conj', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(new Matrix(m.rows, m.cols, [...m.data], m.imag ? m.imag.map(v => -v) : undefined))
})
reg('angle', (a) => {
  const m = mat(a[0])
  const out = new Array(m.numel())
  for (let i = 0; i < m.numel(); i++) {
    const re = m.data[i], im = m.imag ? m.imag[i] : 0
    out[i] = Math.atan2(im, re)
  }
  return Value.fromMatrix(new Matrix(m.rows, m.cols, out))
})
reg('ceil', (a) => applyComplexElem(a[0], Math.ceil, (r, i) => [Math.ceil(r), Math.ceil(i)]))
reg('floor', (a) => applyComplexElem(a[0], Math.floor, (r, i) => [Math.floor(r), Math.floor(i)]))
reg('round', (a) => applyComplexElem(a[0], Math.round, (r, i) => [Math.round(r), Math.round(i)]))
const fixScalar = (v: number) => (v > 0 ? Math.floor(v) : Math.ceil(v))
reg('fix', (a) => applyComplexElem(a[0], fixScalar, (r, i) => [fixScalar(r), fixScalar(i)]))
reg('mod', (a) => applyBinaryElemBroadcast(a[0], a[1], (x, y) => {
  if (y === 0) return x
  return x - Math.floor(x / y) * y
}))
reg('rem', (a) => applyBinaryElemBroadcast(a[0], a[1], (x, y) => {
  if (y === 0) return NaN
  return x % y
}))
reg('sign', (a) => applyComplexElem(a[0], Math.sign, (r, i) => {
  if (i === 0) return [Math.sign(r), 0]
  const mag = Math.hypot(r, i)
  return mag === 0 ? [0, 0] : [r / mag, i / mag]
}))
// max/min: extremum(A), [m,i] = extremum(A), extremum(A,B) elementwise,
// extremum(A,[],dim). Vector → scalar; matrix → column-wise (MATLAB).
function extremum(a: Value[], interp: Interpreter, better: (x: number, y: number) => boolean): Value {
  // Two-arg elementwise with broadcasting: max(A, B)
  if (a.length === 2 && a[1] !== undefined && mat(a[1]).numel() > 0) {
    const m1 = mat(a[0]), m2 = mat(a[1])
    const rr = Math.max(m1.rows, m2.rows), cc = Math.max(m1.cols, m2.cols)
    const r = new Matrix(rr, cc)
    for (let i = 0; i < rr; i++) for (let j = 0; j < cc; j++) {
      const x = m1.getWithBroadcast(i, j), y = m2.getWithBroadcast(i, j)
      r.set(i, j, better(x, y) ? x : y)
    }
    return r.isScalar() ? Value.fromScalar(r.scalarValue()) : Value.fromMatrix(r)
  }
  // max(A) / max(A, [], dim)
  const m = mat(a[0])
  const dimArg = dimOf(a, 2)
  const wantIdx = interp.getNargout() >= 2
  const pick = (v: number[]): [number, number] => {
    let bi = 0
    for (let i = 1; i < v.length; i++) if (better(v[i], v[bi])) bi = i
    return [v[bi], bi + 1] // 1-based index
  }
  if (dimArg === null && isVecM(m)) {
    const [val, idx] = pick([...m.data])
    if (wantIdx) return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromScalar(val), Value.fromScalar(idx)] })
    return Value.fromScalar(val)
  }
  const dim = dimArg ?? 1
  const results = dimSlices(m, dim).map(pick)
  const shape = (vals: number[]) => dim === 2 ? new Matrix(vals.length, 1, vals) : new Matrix(1, vals.length, vals)
  const vals = shape(results.map(r => r[0]))
  if (wantIdx) {
    const idxs = shape(results.map(r => r[1]))
    return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(vals), Value.fromMatrix(idxs)] })
  }
  return Value.fromMatrix(vals)
}
reg('max', (a, interp) => extremum(a, interp, (x, y) => x > y))
reg('min', (a, interp) => extremum(a, interp, (x, y) => x < y))
reg('sum', (a) => reduceComplexDim(
  mat(a[0]),
  dimOf(a, 1),
  v => v.reduce((s, x) => s + x, 0),
  (re, im) => [re.reduce((s, x) => s + x, 0), im.reduce((s, x) => s + x, 0)],
))
reg('prod', (a) => reduceComplexDim(
  mat(a[0]),
  dimOf(a, 1),
  v => v.reduce((s, x) => s * x, 1),
  (re, im) => {
    let pr = 1, pi = 0
    for (let i = 0; i < re.length; i++) [pr, pi] = complexMul(pr, pi, re[i], im[i])
    return [pr, pi]
  },
))

function cumComplexDim(
  m: Matrix,
  dimArg: number | null,
  stepReal: (acc: number, x: number) => number,
  stepComplex: (ar: number, ai: number, xr: number, xi: number) => [number, number],
  initRe: number,
): Value {
  if (!m.imag) {
    if (dimArg === null && isVecM(m)) {
      let s = initRe
      return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map(v => (s = stepReal(s, v)))))
    }
    const dim = dimArg ?? 1
    const r = new Matrix(m.rows, m.cols)
    if (dim === 2) {
      for (let row = 0; row < m.rows; row++) {
        let s = initRe
        for (let c = 0; c < m.cols; c++) { s = stepReal(s, m.get(row, c)); r.set(row, c, s) }
      }
    } else {
      for (let c = 0; c < m.cols; c++) {
        let s = initRe
        for (let row = 0; row < m.rows; row++) { s = stepReal(s, m.get(row, c)); r.set(row, c, s) }
      }
    }
    return Value.fromMatrix(r)
  }
  const rRe = new Array<number>(m.numel()), rIm = new Array<number>(m.numel())
  if (dimArg === null && isVecM(m)) {
    let sr = initRe, si = 0
    for (let i = 0; i < m.numel(); i++) {
      ;[sr, si] = stepComplex(sr, si, m.data[i], m.imag[i])
      rRe[i] = sr; rIm[i] = si
    }
    return Value.fromMatrix(new Matrix(m.rows, m.cols, rRe, finalizeImag(rIm)))
  }
  const dim = dimArg ?? 1
  if (dim === 2) {
    for (let row = 0; row < m.rows; row++) {
      let sr = initRe, si = 0
      for (let c = 0; c < m.cols; c++) {
        ;[sr, si] = stepComplex(sr, si, m.get(row, c), m.getIm(row, c))
        rRe[row * m.cols + c] = sr; rIm[row * m.cols + c] = si
      }
    }
  } else {
    for (let c = 0; c < m.cols; c++) {
      let sr = initRe, si = 0
      for (let row = 0; row < m.rows; row++) {
        ;[sr, si] = stepComplex(sr, si, m.get(row, c), m.getIm(row, c))
        rRe[row * m.cols + c] = sr; rIm[row * m.cols + c] = si
      }
    }
  }
  return Value.fromMatrix(new Matrix(m.rows, m.cols, rRe, finalizeImag(rIm)))
}

reg('cumsum', (a) => cumComplexDim(mat(a[0]), dimOf(a, 1), (s, x) => s + x, (ar, ai, xr, xi) => [ar + xr, ai + xi], 0))
reg('cumprod', (a) => cumComplexDim(mat(a[0]), dimOf(a, 1), (s, x) => s * x, complexMul, 1))

// Matrix creation (supports scalar n, two scalars (r, c), or size vector [r, c])
reg('zeros', (a) => {
  if (a.length === 0) return Value.fromScalar(0)
  const [r, c] = parseDimsArgs(a)
  return Value.fromMatrix(Matrix.zeros(r, c))
})
reg('ones', (a) => {
  if (a.length === 0) return Value.fromScalar(1)
  const [r, c] = parseDimsArgs(a)
  return Value.fromMatrix(Matrix.ones(r, c))
})
reg('eye', (a) => {
  if (a.length === 0) return Value.fromScalar(1)
  const [r, c] = parseDimsArgs(a)
  return Value.fromMatrix(Matrix.eye(r, c))
})
reg('rand', (a) => {
  if (a.length === 0) return Value.fromScalar(randu())
  const [r, c] = parseDimsArgs(a)
  return Value.fromMatrix(Matrix.rand(r, c))
})
reg('randn', (a) => {
  if (a.length === 0) return Value.fromScalar(randnScalar())
  const [r, c] = parseDimsArgs(a)
  return Value.fromMatrix(Matrix.randn(r, c))
})

reg('rng', (a) => {
  if (a.length === 0) return Value.fromScalar(getRngState())
  if (!a[0]) { setRngSeed(1); return Value.empty() }
  if (a[0].isString()) {
    const s = a[0].string().toLowerCase()
    if (s === 'default') setRngSeed(1)
    else if (s === 'shuffle') setRngSeed((Date.now() & 0xffffffff) >>> 0)
    return Value.empty()
  }
  setRngSeed(num(a[0]))
  return Value.empty()
})
reg('randperm', (a) => {
  if (!a[0]) throw new RuntimeError('randperm: n required')
  const n = Math.floor(num(a[0]))
  const k = a.length > 1 ? Math.floor(num(a[1])) : n
  if (n <= 0 || k <= 0 || k > n) throw new RuntimeError('randperm: invalid n or k')
  // Fisher-Yates partial shuffle using our RNG
  const arr = Array.from({ length: n }, (_, i) => i + 1)
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(randu() * (n - i))
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp
  }
  return Value.fromMatrix(new Matrix(1, k, arr.slice(0, k)))
})
reg('randi', (a) => {
  // randi(imax) or randi([imin imax], sz...)
  if (!a[0]) throw new RuntimeError('randi: imax or [imin imax] required')
  let imin = 1, imax = 1
  let rows = 1, cols = 1
  if (a.length === 1) {
    // randi(imax) -> scalar
    imax = Math.floor(num(a[0]))
  } else {
    const r = mat(a[0])
    if (r.numel() >= 2) { imin = Math.floor(r.data[0]); imax = Math.floor(r.data[1]) }
    else { imax = Math.floor(r.data[0]) }
    if (a.length === 2) {
      const sz = mat(a[1])
      if (sz.numel() === 1) { rows = Math.floor(sz.data[0]); cols = rows }
      else if (sz.numel() >= 2) { rows = Math.floor(sz.data[0]); cols = Math.floor(sz.data[1]) }
    } else if (a.length >= 3) {
      rows = Math.floor(num(a[1])); cols = Math.floor(num(a[2]))
    }
  }
  if (imax < imin) { const t = imin; imin = imax; imax = t }
  const out: number[] = []
  const total = rows * cols
  for (let i = 0; i < total; i++) out.push(Math.floor(randu() * (imax - imin + 1)) + imin)
  return Value.fromMatrix(new Matrix(rows, cols, out))
})
reg('linspace', (a) => Value.fromMatrix(Matrix.linspace(num(a[0]), num(a[1]), a.length > 2 ? num(a[2]) : 100)))
reg('colon', (a) => {
  if (a.length === 2) return generateRange(num(a[0]), 1, num(a[1]))
  return generateRange(num(a[0]), num(a[1]), num(a[2]))
})
reg('diag', (a) => {
  const m = mat(a[0])
  const k = a.length > 1 ? Math.round(num(a[1])) : 0
  // Vector (including scalar when k != 0) -> construct square matrix with v on k-th diagonal
  const isVecInput = (m.rows === 1 || m.cols === 1) && !(m.rows === 1 && m.cols === 1 && k === 0)
  if (isVecInput) {
    const n = m.numel()
    const sz = n + Math.abs(k)
    const r = Matrix.zeros(sz, sz)
    const rOff = k < 0 ? -k : 0
    const cOff = k > 0 ? k : 0
    for (let i = 0; i < n; i++) {
      r.set(rOff + i, cOff + i, m.data[i])
      if (m.imag) r.setIm(rOff + i, cOff + i, m.imag[i])
    }
    return Value.fromMatrix(r)
  }
  if (m.rows === 1 && m.cols === 1 && k === 0) {
    return Value.fromMatrix(m.clone())
  }
  // 2D matrix -> extract k-th diagonal (c = r + k) as a column vector
  const dRe: number[] = []
  const dIm: number[] | undefined = m.imag ? [] : undefined
  for (let r = 0; r < m.rows; r++) {
    const c = r + k
    if (c >= 0 && c < m.cols) {
      dRe.push(m.get(r, c))
      if (dIm) dIm.push(m.getIm(r, c))
    }
  }
  return Value.fromMatrix(new Matrix(dRe.length, dRe.length === 0 ? 0 : 1, dRe, finalizeImag(dIm)))
})
reg('reshape', (a) => {
  const m = mat(a[0])
  const emptyDim = (v: Value | undefined) => !!v && v.isMatrix() && v.matrix().numel() === 0
  let rows: number | null
  let cols: number | null
  if (a.length === 2 && a[1].isMatrix() && a[1].matrix().numel() >= 2) {
    const d = a[1].matrix().data
    rows = d[0]
    cols = d[1]
  } else {
    rows = emptyDim(a[1]) ? null : num(a[1])
    cols = a.length < 3 || emptyDim(a[2]) ? null : num(a[2])
  }
  const n = m.numel()
  if (rows === null && cols === null) throw new RuntimeError('reshape: at least one dimension must be specified')
  if (rows === null) {
    if (!cols || n % cols !== 0) throw new RuntimeError('Number of elements must not change. Use [] as one of the size inputs to automatically calculate the appropriate size for that dimension.')
    rows = n / cols
  }
  if (cols === null) {
    if (!rows || n % rows !== 0) throw new RuntimeError('Number of elements must not change. Use [] as one of the size inputs to automatically calculate the appropriate size for that dimension.')
    cols = n / rows
  }
  return Value.fromMatrix(m.reshape(rows, cols))
})
reg('repmat', (a) => {
  const m = mat(a[0]), rr = num(a[1]), cc = a.length > 2 ? num(a[2]) : rr
  const R = new Matrix(m.rows * rr, m.cols * cc)
  for (let ri = 0; ri < rr; ri++) for (let ci = 0; ci < cc; ci++)
    for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++)
      R.set(ri * m.rows + r, ci * m.cols + c, m.get(r, c))
  return Value.fromMatrix(R)
})

// Matrix properties
reg('size', (a, interp) => {
  const [rows, cols] = a[0].dims()
  if (a.length > 1) { const d = num(a[1]); return Value.fromScalar(d === 1 ? rows : d === 2 ? cols : 1) }
  if (interp.getNargout() >= 2) {
    const dims = [Value.fromScalar(rows), Value.fromScalar(cols)]
    while (dims.length < interp.getNargout()) dims.push(Value.fromScalar(1))
    return Value.fromCell({ rows: 1, cols: dims.length, data: dims })
  }
  return Value.fromMatrix(new Matrix(1, 2, [rows, cols]))
})
reg('length', (a) => { const [rows, cols] = a[0].dims(); return Value.fromScalar(Math.max(rows, cols)) })
reg('numel', (a) => Value.fromScalar(a[0].isMatrix() ? a[0].matrix().numel() : a[0].isString() ? a[0].string().length : a[0].isCell() ? a[0].cell().data.length : 1))
reg('mat2str', (a) => {
  const m = mat(a[0])
  if (m.numel() === 0) return Value.fromString('[]')
  const rows: string[] = []
  for (let r = 0; r < m.rows; r++) {
    const vals: string[] = []
    for (let c = 0; c < m.cols; c++) vals.push(String(m.get(r, c)))
    rows.push(vals.join(' '))
  }
  return Value.fromString('[' + rows.join(';') + ']')
})
reg('sub2ind', (a) => {
  const rows = mat(a[0]).data[0]
  const r = mat(a[1]), c = mat(a[2])
  const n = Math.max(r.numel(), c.numel())
  const data = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const rr = r.data[Math.min(i, r.data.length - 1)]
    const cc = c.data[Math.min(i, c.data.length - 1)]
    data[i] = (cc - 1) * rows + rr
  }
  return Value.fromMatrix(new Matrix(r.rows, r.cols, data))
})
reg('ind2sub', (a, interp) => {
  const rows = mat(a[0]).data[0]
  const idx = mat(a[1])
  const rs = new Array<number>(idx.numel())
  const cs = new Array<number>(idx.numel())
  idx.data.forEach((k, i) => { rs[i] = ((k - 1) % rows) + 1; cs[i] = Math.floor((k - 1) / rows) + 1 })
  const rv = Value.fromMatrix(new Matrix(idx.rows, idx.cols, rs))
  const cv = Value.fromMatrix(new Matrix(idx.rows, idx.cols, cs))
  if (interp.getNargout() >= 2) return Value.fromCell({ rows: 1, cols: 2, data: [rv, cv] })
  return rv
})
reg('isempty', (a) => { const [rows, cols] = a[0].dims(); return Value.fromLogical(rows * cols === 0) })
reg('isscalar', (a) => Value.fromLogical(mat(a[0]).isScalar()))
reg('isvector', (a) => { const m = mat(a[0]); return Value.fromLogical(m.rows === 1 || m.cols === 1) })

// Linear algebra
reg('det', (a) => {
  const [dr, di] = mat(a[0]).detComplex()
  return Value.fromComplex(dr, di)
})
reg('inv', (a) => Value.fromMatrix(mat(a[0]).inv()))
reg('trace', (a) => {
  const [tr, ti] = mat(a[0]).traceComplex()
  return Value.fromComplex(tr, ti)
})
reg('norm', (a) => {
  const m = mat(a[0])
  const p = a.length > 1 && a[1] !== undefined
    ? (a[1].isString() ? a[1].string() : num(a[1]))
    : 2
  return Value.fromScalar(matrixNorm(m, p))
})
reg('rank', (a) => {
  const m = mat(a[0])
  if (m.numel() === 0) return Value.fromScalar(0)
  const tolArg = a.length > 1 ? num(a[1]) : null
  const { s: svs } = svdDecomp(m)
  if (!svs.length) return Value.fromScalar(0)
  const maxS = svs[0]
  const eps = 2.220446049250313e-16
  const tol = tolArg ?? (Math.max(m.rows, m.cols) * eps * Math.max(1, maxS))
  let r = 0
  for (const s of svs) if (s > tol) r++
  return Value.fromScalar(r)
})
reg('dot', (a) => {
  const m1 = mat(a[0]), m2 = mat(a[1])
  if (m1.numel() !== m2.numel()) throw new RuntimeError('dot: vectors must have the same length')
  if (!m1.imag && !m2.imag) {
    return Value.fromScalar(m1.data.reduce((s, v, i) => s + v * m2.data[i], 0))
  }
  let sr = 0, si = 0
  for (let i = 0; i < m1.data.length; i++) {
    // Sesquilinear inner product conj(a_i) * b_i
    const ar = m1.data[i], ai = m1.imag ? -m1.imag[i] : 0
    const br = m2.data[i], bi = m2.imag ? m2.imag[i] : 0
    const [pr, pi] = complexMul(ar, ai, br, bi)
    sr += pr; si += pi
  }
  return Value.fromComplex(sr, si)
})
reg('cross', (a) => {
  const u = mat(a[0]).data, v = mat(a[1]).data
  return Value.fromMatrix(new Matrix(1, 3, [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]))
})

// Statistics (vector → scalar; matrix → column-wise)
reg('mean', (a) => reduceComplexDim(
  mat(a[0]),
  dimOf(a, 1),
  v => v.reduce((s, x) => s + x, 0) / v.length,
  (re, im) => [re.reduce((s, x) => s + x, 0) / re.length, im.reduce((s, x) => s + x, 0) / im.length],
))
reg('median', (a) => reduceDim(mat(a[0]), dimOf(a, 1), v => {
  const d = [...v].sort((x, y) => x - y)
  const n = d.length
  return n % 2 ? d[(n - 1) / 2] : (d[n / 2 - 1] + d[n / 2]) / 2
}))
reg('std', (a) => reduceDim(mat(a[0]), dimOf(a, 1), v => Math.sqrt(sampleVariance(v))))
reg('var', (a) => reduceDim(mat(a[0]), dimOf(a, 1), v => sampleVariance(v)))
reg('sort', (a, interp) => {
  const m = mat(a[0])
  let dimArg: number | null = null
  let desc = false
  for (let k = 1; k < a.length; k++) {
    if (a[k] === undefined) continue
    if (a[k].isString()) {
      const s = a[k].string().toLowerCase()
      if (s === 'descend') desc = true
      else if (s === 'ascend') desc = false
    } else {
      dimArg = Math.round(num(a[k]))
    }
  }
  const cmp = (x: number, y: number) => {
    if (Number.isNaN(x) && Number.isNaN(y)) return 0
    if (Number.isNaN(x)) return 1 // NaNs sort to the end
    if (Number.isNaN(y)) return -1
    return desc ? y - x : x - y
  }
  const wantIdx = interp.getNargout() >= 2
  const sortSlice = (v: number[]): [number[], number[]] => {
    const order = v.map((_, i) => i).sort((i, j) => cmp(v[i], v[j]))
    return [order.map(i => v[i]), order.map(i => i + 1)]
  }
  if (dimArg === null && isVecM(m)) {
    const [vals, idxs] = sortSlice([...m.data])
    const sorted = new Matrix(m.rows, m.cols, vals)
    if (wantIdx) return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(sorted), Value.fromMatrix(new Matrix(m.rows, m.cols, idxs))] })
    return Value.fromMatrix(sorted)
  }
  const dim = dimArg ?? 1
  const sorted = new Matrix(m.rows, m.cols), indices = new Matrix(m.rows, m.cols)
  if (dim === 2) {
    for (let r = 0; r < m.rows; r++) {
      const row: number[] = []
      for (let c = 0; c < m.cols; c++) row.push(m.get(r, c))
      const [vals, idxs] = sortSlice(row)
      for (let c = 0; c < m.cols; c++) { sorted.set(r, c, vals[c]); indices.set(r, c, idxs[c]) }
    }
  } else {
    for (let c = 0; c < m.cols; c++) {
      const col: number[] = []
      for (let r = 0; r < m.rows; r++) col.push(m.get(r, c))
      const [vals, idxs] = sortSlice(col)
      for (let r = 0; r < m.rows; r++) { sorted.set(r, c, vals[r]); indices.set(r, c, idxs[r]) }
    }
  }
  if (wantIdx) return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(sorted), Value.fromMatrix(indices)] })
  return Value.fromMatrix(sorted)
})

// String functions
reg('num2str', (a) => {
  if (a[0].isString()) return a[0]
  const m = mat(a[0])
  const prec = a.length > 1 ? num(a[1]) : undefined
  const text = (v: number) => {
    if (prec !== undefined) {
      const s = v.toPrecision(prec)
      return s.includes('e') ? s : s.replace(/\.?0+$/, '')
    }
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v)
    return v.toFixed(4).replace(/\.?0+$/, '')
  }
  const lines: string[] = []
  for (let r = 0; r < m.rows; r++) {
    const parts: string[] = []
    for (let c = 0; c < m.cols; c++) parts.push(text(m.get(r, c)))
    lines.push(parts.join(' '))
  }
  return Value.fromString(lines.join('\n'))
})
reg('int2str', (a) => Value.fromString(String(Math.round(num(a[0])))))
reg('str2num', (a) => parseNumericText(a[0].string()))
reg('str2double', (a) => Value.fromScalar(parseFloat(a[0].string())))
reg('strcat', (a) => Value.fromString(a.map(v => v.isString() ? v.string() : String(num(v))).join('')))
reg('strsplit', (a) => {
  const s = a[0].string(); const delim = a.length > 1 ? a[1].string() : ' '
  const parts = s.split(delim)
  const c: CellArray = { rows: 1, cols: parts.length, data: parts.map(p => Value.fromString(p)) }
  return Value.fromCell(c)
})
reg('sprintf', (a) => Value.fromString(applyFormat(a[0].string(), a.slice(1))))
reg('upper', (a) => Value.fromString(a[0].string().toUpperCase()))
reg('lower', (a) => Value.fromString(a[0].string().toLowerCase()))
reg('strtrim', (a) => Value.fromString(a[0].string().trim()))
reg('strcmp', (a) => Value.fromLogical(a[0].string() === a[1].string()))
reg('strcmpi', (a) => Value.fromLogical(a[0].string().toLowerCase() === a[1].string().toLowerCase()))
reg('strlength', (a) => Value.fromScalar(a[0].string().length))
reg('contains', (a) => Value.fromLogical(a[0].string().includes(a[1].string())))
reg('startsWith', (a) => Value.fromLogical(a[0].string().startsWith(a[1].string())))
reg('endsWith', (a) => Value.fromLogical(a[0].string().endsWith(a[1].string())))
reg('replace', (a) => Value.fromString(a[0].string().split(a[1].string()).join(a[2].string())))
reg('strrep', (a) => {
  if (a.length < 3) throw new RuntimeError('Not enough input arguments.')
  return Value.fromString(a[0].string().split(a[1].string()).join(a[2].string()))
})
reg('strjoin', (a) => {
  if (a.length < 1) throw new RuntimeError('Not enough input arguments.')
  const delim = a.length > 1 ? a[1].string() : ' '
  return Value.fromString(a[0].cell().data.map(v => !v ? '' : v.isString() ? v.string() : String(num(v))).join(delim))
})

// Type functions
reg('class', (a) => Value.fromString(a[0].className()))
reg('isa', (a) => Value.fromLogical(a[0].className() === a[1].string()))
reg('isnumeric', (a) => Value.fromLogical(a[0].isMatrix() && !a[0].matrix().logical))
reg('ischar', (a) => Value.fromLogical(a[0].isString() || (a[0].isMatrix() && !!a[0].matrix().chars)))
reg('islogical', (a) => Value.fromLogical(a[0].isMatrix() && !!a[0].matrix().logical))
reg('isinf', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map((re, i) => {
    const im = m.imag ? m.imag[i] : 0
    return ((!isFinite(re) && !isNaN(re)) || (!isFinite(im) && !isNaN(im))) ? 1 : 0
  })))
})
reg('isnan', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map((re, i) => {
    const im = m.imag ? m.imag[i] : 0
    return (isNaN(re) || isNaN(im)) ? 1 : 0
  })))
})
reg('isfinite', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map((re, i) => {
    const im = m.imag ? m.imag[i] : 0
    return (isFinite(re) && isFinite(im)) ? 1 : 0
  })))
})
reg('double', (a) => {
  if (a[0].isMatrix()) {
    const m = a[0].matrix().clone()
    delete m.logical
    delete m.chars
    return Value.fromMatrix(m)
  }
  return Value.fromScalar(num(a[0]))
})
reg('logical', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map((re, i) => {
    const im = m.imag ? m.imag[i] : 0
    return (re !== 0 || im !== 0) ? 1 : 0
  })))
})
reg('true', (a) => logicalFill(a, 1))
reg('false', (a) => logicalFill(a, 0))
reg('char', (a) => {
  if (a[0].isString()) return a[0]
  const m = mat(a[0]); return Value.fromString(String.fromCharCode(...m.data))
})

// I/O (web-adapted)
reg('disp', (a, interp) => { interp.print(a[0].isString() ? a[0].string() + '\n' : a[0].display().replace(/^ans = ?\n?/, '')); return Value.empty() })
reg('fprintf', (a, interp) => {
  let fmt: string, startIdx: number
  if (a[0].isMatrix() && a[0].matrix().isScalar() && (num(a[0]) === 1 || num(a[0]) === 2)) { fmt = a[1].string(); startIdx = 2 }
  else { fmt = a[0].string(); startIdx = 1 }
  interp.print(applyFormat(fmt, a.slice(startIdx)).replace(/\\n/g, '\n').replace(/\\t/g, '\t'))
  return Value.empty()
})
reg('error', (a) => {
  if (a.length >= 2 && a[0].isString() && a[1].isString()) {
    throw new RuntimeError(applyFormat(a[1].string(), a.slice(2)))
  }
  throw new RuntimeError(a[0].isString() ? a[0].string() : a[0].display())
})
reg('warning', (a, interp) => { interp.print('Warning: ' + (a[0].isString() ? a[0].string() : a[0].display()) + '\n'); return Value.empty() })
reg('input', () => Value.fromString('[input not supported in web]'))

// Cell/struct
reg('cell', (a) => {
  const r = a.length > 0 ? num(a[0]) : 0, c = a.length > 1 ? num(a[1]) : r
  return Value.fromCell({ rows: r, cols: c, data: Array(r * c).fill(Value.empty()) })
})
reg('struct', (a) => {
  const s: { [k: string]: Value } = {}
  for (let i = 0; i + 1 < a.length; i += 2) s[a[i].string()] = a[i + 1]
  return Value.fromStruct(s)
})
reg('fieldnames', (a) => {
  const s = a[0].struct()
  const c: CellArray = { rows: Object.keys(s).length, cols: 1, data: Object.keys(s).map(k => Value.fromString(k)) }
  return Value.fromCell(c)
})
reg('isfield', (a) => Value.fromLogical(a[1].string() in a[0].struct()))
reg('rmfield', (a) => {
  const s = { ...a[0].struct() }; delete s[a[1].string()]; return Value.fromStruct(s)
})

// Utility
reg('tic', () => { (globalThis as any).__matfree_tic = performance.now(); return Value.empty() })
reg('toc', (_, interp) => {
  const t = ((performance.now() - ((globalThis as any).__matfree_tic ?? performance.now())) / 1000)
  interp.print(`Elapsed time is ${t.toFixed(6)} seconds.\n`)
  return Value.fromScalar(t)
})
reg('nargin', () => Value.fromScalar(0))
reg('nargout', () => Value.fromScalar(0))

// Logical
reg('any', (a) => {
  const m = mat(a[0])
  const nz = m.imag ? m.data.map((re, i) => (re !== 0 || m.imag![i] !== 0) ? 1 : 0) : m.data
  const mNz = m.imag ? new Matrix(m.rows, m.cols, nz) : m
  if (dimOf(a, 1) === null && isVecM(mNz)) return Value.fromLogical(mNz.data.some(v => v !== 0))
  return reduceDim(mNz, dimOf(a, 1), v => v.some(x => x !== 0) ? 1 : 0)
})
reg('all', (a) => {
  const m = mat(a[0])
  const nz = m.imag ? m.data.map((re, i) => (re !== 0 || m.imag![i] !== 0) ? 1 : 0) : m.data
  const mNz = m.imag ? new Matrix(m.rows, m.cols, nz) : m
  if (dimOf(a, 1) === null && isVecM(mNz)) return Value.fromLogical(mNz.data.every(v => v !== 0))
  return reduceDim(mNz, dimOf(a, 1), v => v.every(x => x !== 0) ? 1 : 0)
})
reg('find', (a, interp) => {
  const m = mat(a[0])
  if (interp.getNargout() >= 2) {
    const rs: number[] = [], cs: number[] = [], vsRe: number[] = [], vsIm: number[] = []
    for (let c = 0; c < m.cols; c++) for (let r = 0; r < m.rows; r++) {
      const re = m.get(r, c), im = m.getIm(r, c)
      if (re !== 0 || im !== 0) { rs.push(r + 1); cs.push(c + 1); vsRe.push(re); vsIm.push(im) }
    }
    const data = [
      Value.fromMatrix(new Matrix(rs.length, 1, rs)),
      Value.fromMatrix(new Matrix(cs.length, 1, cs)),
      Value.fromMatrix(new Matrix(vsRe.length, 1, vsRe, finalizeImag(vsIm))),
    ]
    return Value.fromCell({ rows: 1, cols: 3, data })
  }
  // 1-output find: 1-based column-major linear indices
  const idx: number[] = []
  let lin = 1
  for (let c = 0; c < m.cols; c++) {
    for (let r = 0; r < m.rows; r++, lin++) {
      if (m.get(r, c) !== 0 || m.getIm(r, c) !== 0) idx.push(lin)
    }
  }
  const isCol = m.cols === 1 && m.rows > 1
  return Value.fromMatrix(isCol ? new Matrix(idx.length, 1, idx) : new Matrix(1, idx.length, idx))
})
reg('not', (a) => {
  const m = mat(a[0])
  return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map((re, i) => {
    const im = m.imag ? m.imag[i] : 0
    return (re === 0 && im === 0) ? 1 : 0
  })))
})

// Misc math
reg('pi', () => Value.fromScalar(Math.PI))
reg('Inf', () => Value.fromScalar(Infinity))
reg('NaN', () => Value.fromScalar(NaN))
reg('eps', () => Value.fromScalar(2.220446049250313e-16))
reg('realmin', () => Value.fromScalar(2.2250738585072014e-308))
reg('realmax', () => Value.fromScalar(1.7976931348623157e+308))

// Higher-order
reg('feval', (a, interp) => {
  const fn = a[0]
  const args = a.slice(1)
  if (fn.isString()) return interp.callBuiltin(fn.string(), args)
  if (fn.isFuncHandle()) return interp.callFuncHandle(fn.funcHandle(), args)
  throw new RuntimeError('feval: first arg must be string or function handle')
})
reg('arrayfun', (a, interp) => {
  const fh = a[0].funcHandle()
  const m = mat(a[1])
  const results: number[] = []
  for (const v of m.data) {
    const r = interp.callFuncHandle(fh, [Value.fromScalar(v)])
    results.push(r.toScalar())
  }
  return Value.fromMatrix(new Matrix(m.rows, m.cols, results))
})
reg('cellfun', (a, interp) => {
  const fh = a[0].funcHandle()
  const c = a[1].cell()
  const results: Value[] = []
  for (const v of c.data) results.push(interp.callFuncHandle(fh, [v]))
  return Value.fromCell({ rows: c.rows, cols: c.cols, data: results })
})

// Whos / workspace
reg('whos', (_, interp) => {
  const names = interp.currentEnv().variableNames()
  const lines = names.map(n => {
    const v = interp.currentEnv().get(n)!
    const sz = v.isMatrix() ? `${v.matrix().rows}x${v.matrix().cols}` : '1x1'
    return `  ${n.padEnd(15)} ${sz.padEnd(10)} ${v.type}`
  })
  interp.print('  Name           Size       Type\n' + lines.join('\n') + '\n')
  return Value.empty()
})
reg('clear', (a, interp) => {
  const env = interp.currentEnv()
  if (a.length === 0 || (a.length === 1 && a[0].isString() && (a[0].string() === 'all' || a[0].string() === 'variables'))) {
    env.clear()
    return Value.empty()
  }
  for (const v of a) if (v.isString()) env.deleteLocal(v.string())
  return Value.empty()
})
reg('exist', (a, interp) => {
  const n = a[0].string()
  if (interp.currentEnv().has(n)) return Value.fromScalar(1)
  if (builtins.has(n)) return Value.fromScalar(5)
  return Value.fromScalar(0)
})
reg('typecast_placeholder', () => Value.empty())

// ═══════════════════════════════════════════════════════════════
// PLOTTING FUNCTIONS
// ═══════════════════════════════════════════════════════════════

function parseLineSpec(spec: string): { color?: string, lineStyle?: 'solid' | 'dashed' | 'dotted' | 'none', marker?: 'none' | 'circle' | 'square' | 'diamond' | 'triangle' | 'x' | 'plus' } {
  const colorMap: Record<string, string> = { r: '#ef4444', g: '#22c55e', b: '#3b82f6', k: '#e4e4ef', w: '#ffffff', m: '#d946ef', c: '#06b6d4', y: '#eab308' }
  const result: ReturnType<typeof parseLineSpec> = {}
  for (const [k, v] of Object.entries(colorMap)) { if (spec.includes(k)) { result.color = v; break } }
  if (spec.includes('--')) result.lineStyle = 'dashed'
  else if (spec.includes(':')) result.lineStyle = 'dotted'
  else if (spec.includes('-.')) result.lineStyle = 'dashed'
  if (spec.includes('o')) result.marker = 'circle'
  else if (spec.includes('s')) result.marker = 'square'
  else if (spec.includes('d')) result.marker = 'diamond'
  else if (spec.includes('^')) result.marker = 'triangle'
  else if (spec.includes('x')) result.marker = 'x'
  else if (spec.includes('+')) result.marker = 'plus'
  return result
}

function getActiveAxes(fig: PlotFigure): SubplotCell | PlotFigure {
  if (fig.activeSubplot !== undefined && fig.subplots && fig.subplots[fig.activeSubplot]) {
    return fig.subplots[fig.activeSubplot]
  }
  return fig
}

function pushPlotSeries(
  fig: PlotFigure,
  s: PlotSeries,
  xScale: 'linear' | 'log' = 'linear',
  yScale: 'linear' | 'log' = 'linear',
): void {
  const target = getActiveAxes(fig)
  if (!fig.hold) {
    target.series = []
    target.xScale = xScale
    target.yScale = yScale
    if (target === fig) delete (fig as any).__heatmapData
  } else {
    if (xScale === 'log') target.xScale = 'log'
    if (yScale === 'log') target.yScale = 'log'
  }
  target.series.push(s)
}

reg('plot', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[], specIdx = -1
  if (a.length >= 2 && a[0].isMatrix() && a[1].isMatrix()) {
    x = [...mat(a[0]).data]; y = [...mat(a[1]).data]; specIdx = 2
  } else if (a.length >= 1 && a[0].isMatrix()) {
    y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1); specIdx = 1
  } else { return Value.empty() }
  const spec = specIdx < a.length && a[specIdx].isString() ? parseLineSpec(a[specIdx].string()) : {}
  pushPlotSeries(fig, { type: 'line', x, y, ...spec })
  interp.emitPlot()
  return Value.empty()
})

reg('scatter', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[]
  if (a.length >= 2) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1) }
  const sz = a.length >= 3 && a[2].isMatrix() ? num(a[2]) : 5
  pushPlotSeries(fig, { type: 'scatter', x, y, markerSize: sz })
  interp.emitPlot()
  return Value.empty()
})

reg('bar', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[]
  if (a.length >= 2 && a[0].isMatrix() && a[1].isMatrix()) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1) }
  pushPlotSeries(fig, { type: 'bar', x, y })
  interp.emitPlot()
  return Value.empty()
})

reg('stem', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[]
  if (a.length >= 2) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1) }
  pushPlotSeries(fig, { type: 'stem', x, y })
  interp.emitPlot()
  return Value.empty()
})

reg('stairs', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[]
  if (a.length >= 2) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1) }
  pushPlotSeries(fig, { type: 'stairs', x, y })
  interp.emitPlot()
  return Value.empty()
})

reg('area', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[]
  if (a.length >= 2) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1) }
  pushPlotSeries(fig, { type: 'area', x, y, fillAlpha: 0.3 })
  interp.emitPlot()
  return Value.empty()
})

reg('hist', (a, interp) => {
  const fig = interp.getCurrentFigure()
  const data = [...mat(a[0]).data].filter(Number.isFinite)
  const nbins = Math.max(1, Math.floor(a.length > 1 ? num(a[1]) : Math.max(5, Math.ceil(Math.sqrt(Math.max(1, data.length))))))
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < data.length; i++) {
    if (data[i] < lo) lo = data[i]
    if (data[i] > hi) hi = data[i]
  }
  if (!Number.isFinite(lo)) { lo = 0; hi = 1 }
  else if (lo === hi) { lo -= 0.5; hi += 0.5 }
  const binW = (hi - lo) / nbins || 1
  const counts = new Array<number>(nbins).fill(0)
  const centers = new Array<number>(nbins)
  for (let i = 0; i < nbins; i++) centers[i] = lo + (i + 0.5) * binW
  for (let i = 0; i < data.length; i++) {
    let b = Math.floor((data[i] - lo) / binW)
    if (b >= nbins) b = nbins - 1
    if (b < 0) b = 0
    counts[b]++
  }
  pushPlotSeries(fig, { type: 'hist', x: centers, y: counts })
  interp.emitPlot()
  return Value.empty()
})
reg('histogram', (a, interp) => builtins.get('hist')!(a, interp))

// errorbar(x, y, e) or errorbar(y, e)
reg('errorbar', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[], e: number[]
  if (a.length >= 3) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data]; e = [...mat(a[2]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i + 1); e = [...mat(a[1]).data] }
  pushPlotSeries(fig, { type: 'errorbar', x, y, e })
  interp.emitPlot()
  return Value.empty()
})

// quiver(x, y, u, v)
reg('quiver', (a, interp) => {
  const fig = interp.getCurrentFigure()
  const x = [...mat(a[0]).data], y = [...mat(a[1]).data], u = [...mat(a[2]).data], v = [...mat(a[3]).data]
  pushPlotSeries(fig, { type: 'quiver', x, y, u, v })
  interp.emitPlot()
  return Value.empty()
})

// boxplot(data) where data may be vector (single group) or matrix (columns as groups)
reg('boxplot', (a, interp) => {
  const fig = interp.getCurrentFigure()
  const m = mat(a[0])
  const groups: number[][] = []
  if (m.rows === 1 && m.cols > 1) {
    groups.push([...m.data])
  } else {
    for (let c = 0; c < m.cols; c++) {
      const g: number[] = []
      for (let r = 0; r < m.rows; r++) g.push(m.get(r, c))
      groups.push(g)
    }
  }
  pushPlotSeries(fig, { type: 'boxplot', x: groups.map((_, i) => i + 1), y: [], groups })
  interp.emitPlot()
  return Value.empty()
})

// spy(A) sparsity plot (nonzero positions)
reg('spy', (a, interp) => {
  const fig = interp.getCurrentFigure()
  const m = mat(a[0])
  const xs: number[] = [], ys: number[] = []
  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      if (m.get(r, c) !== 0 || m.getIm(r, c) !== 0) { xs.push(c + 1); ys.push(r + 1) }
    }
  }
  pushPlotSeries(fig, { type: 'scatter', x: xs, y: ys, markerSize: 3 })
  interp.emitPlot()
  return Value.empty()
})

reg('title', (a, interp) => {
  const fig = interp.getCurrentFigure()
  getActiveAxes(fig).title = a[0].string()
  interp.emitPlot()
  return Value.empty()
})
reg('xlabel', (a, interp) => {
  const fig = interp.getCurrentFigure()
  getActiveAxes(fig).xlabel = a[0].string()
  interp.emitPlot()
  return Value.empty()
})
reg('ylabel', (a, interp) => {
  const fig = interp.getCurrentFigure()
  getActiveAxes(fig).ylabel = a[0].string()
  interp.emitPlot()
  return Value.empty()
})
reg('legend', (a, interp) => {
  const fig = interp.getCurrentFigure()
  fig.legend = true
  const axes = getActiveAxes(fig)
  for (let i = 0; i < a.length && i < axes.series.length; i++) axes.series[i].label = a[i].string()
  interp.emitPlot()
  return Value.empty()
})
reg('grid', (a, interp) => {
  const fig = interp.getCurrentFigure()
  if (a.length === 0) fig.grid = !fig.grid
  else fig.grid = a[0].isString() ? a[0].string() === 'on' : a[0].toBool()
  interp.emitPlot(); return Value.empty()
})
reg('hold', (a, interp) => {
  const fig = interp.getCurrentFigure()
  if (a.length === 0) fig.hold = !fig.hold
  else fig.hold = a[0].isString() ? a[0].string() === 'on' : a[0].toBool()
  return Value.empty()
})
reg('figure', (a, interp) => {
  const id = a.length > 0 ? num(a[0]) : interp.getCurrentFigure().id + 1
  interp.setCurrentFigure(id)
  return Value.empty()
})
reg('xlim', (a, interp) => {
  const m = mat(a[0])
  getActiveAxes(interp.getCurrentFigure()).xRange = [m.data[0], m.data[1]]
  interp.emitPlot()
  return Value.empty()
})
reg('ylim', (a, interp) => {
  const m = mat(a[0])
  getActiveAxes(interp.getCurrentFigure()).yRange = [m.data[0], m.data[1]]
  interp.emitPlot()
  return Value.empty()
})
reg('clf', (_, interp) => {
  const fig = interp.getCurrentFigure()
  fig.series = []
  fig.title = undefined; fig.xlabel = undefined; fig.ylabel = undefined
  fig.xRange = undefined; fig.yRange = undefined
  fig.xScale = 'linear'; fig.yScale = 'linear'
  fig.subplots = undefined; fig.subplotLayout = undefined; fig.activeSubplot = undefined
  delete (fig as any).__heatmapData
  delete (fig as any).__annotations
  interp.emitPlot()
  return Value.empty()
})
reg('close', (_, interp) => {
  const fig = interp.getCurrentFigure()
  fig.series = []
  fig.subplots = undefined; fig.subplotLayout = undefined; fig.activeSubplot = undefined
  interp.emitPlot()
  return Value.empty()
})

// Log-scale plots (store log10 coordinates + xScale/yScale = 'log' so axes format real 10^k powers)
reg('semilogx', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[], specIdx = -1
  if (a.length >= 2 && a[0].isMatrix() && a[1].isMatrix()) {
    x = mat(a[0]).data.map(v => v > 0 ? Math.log10(v) : NaN); y = [...mat(a[1]).data]; specIdx = 2
  } else {
    y = [...mat(a[0]).data]; x = y.map((_, i) => Math.log10(i + 1)); specIdx = 1
  }
  const spec = specIdx < a.length && a[specIdx].isString() ? parseLineSpec(a[specIdx].string()) : {}
  pushPlotSeries(fig, { type: 'line', x, y, ...spec }, 'log', 'linear')
  interp.emitPlot()
  return Value.empty()
})
reg('semilogy', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[], specIdx = -1
  if (a.length >= 2 && a[0].isMatrix() && a[1].isMatrix()) {
    x = [...mat(a[0]).data]; y = mat(a[1]).data.map(v => v > 0 ? Math.log10(v) : NaN); specIdx = 2
  } else {
    y = mat(a[0]).data.map(v => v > 0 ? Math.log10(v) : NaN); x = y.map((_, i) => i + 1); specIdx = 1
  }
  const spec = specIdx < a.length && a[specIdx].isString() ? parseLineSpec(a[specIdx].string()) : {}
  pushPlotSeries(fig, { type: 'line', x, y, ...spec }, 'linear', 'log')
  interp.emitPlot()
  return Value.empty()
})
reg('loglog', (a, interp) => {
  const fig = interp.getCurrentFigure()
  let x: number[], y: number[], specIdx = -1
  if (a.length >= 2 && a[0].isMatrix() && a[1].isMatrix()) {
    x = mat(a[0]).data.map(v => v > 0 ? Math.log10(v) : NaN)
    y = mat(a[1]).data.map(v => v > 0 ? Math.log10(v) : NaN)
    specIdx = 2
  } else {
    y = mat(a[0]).data.map(v => v > 0 ? Math.log10(v) : NaN)
    x = y.map((_, i) => Math.log10(i + 1))
    specIdx = 1
  }
  const spec = specIdx < a.length && a[specIdx].isString() ? parseLineSpec(a[specIdx].string()) : {}
  pushPlotSeries(fig, { type: 'line', x, y, ...spec }, 'log', 'log')
  interp.emitPlot()
  return Value.empty()
})

// Polar plot (converted to cartesian with polar reference grid flag)
reg('polar_plot', (a, interp) => {
  if (a.length < 2) throw new RuntimeError('polar requires theta and rho vectors')
  const fig = interp.getCurrentFigure()
  const theta = mat(a[0]).data, r = mat(a[1]).data
  if (theta.length !== r.length) throw new RuntimeError('polar: theta and rho must have the same length')
  const x = theta.map((t, i) => r[i] * Math.cos(t))
  const y = theta.map((t, i) => r[i] * Math.sin(t))
  const spec = a.length >= 3 && a[2].isString() ? parseLineSpec(a[2].string()) : {}
  pushPlotSeries(fig, { type: 'line', x, y, polar: true, ...spec })
  interp.emitPlot()
  return Value.empty()
})
reg('polar', (a, interp) => builtins.get('polar_plot')!(a, interp))
reg('polarplot', (a, interp) => builtins.get('polar_plot')!(a, interp))

// Pie chart
reg('pie_chart', (a, interp) => {
  if (a.length < 1) throw new RuntimeError('pie requires a numeric vector')
  const fig = interp.getCurrentFigure()
  const data = [...mat(a[0]).data].map(v => Math.max(0, Number.isFinite(v) ? v : 0))
  const axes = getActiveAxes(fig)
  axes.series = [{ type: 'pie', x: data.map((_, i) => i + 1), y: data }]
  axes.title = axes.title ?? 'Pie Chart'
  interp.emitPlot()
  return Value.empty()
})
reg('pie', (a, interp) => builtins.get('pie_chart')!(a, interp))

// Heatmap / imagesc
reg('imagesc', (a, interp) => {
  const fig = interp.getCurrentFigure(); fig.series = []
  const m = mat(a[0])
  // Pack matrix data as a special heatmap series
  fig.series.push({
    type: 'line', // we'll detect heatmap in renderer via metadata
    x: Array.from({ length: m.cols }, (_, i) => i + 1),
    y: Array.from({ length: m.rows }, (_, i) => i + 1),
    label: '__heatmap__',
    lineWidth: m.rows,
    markerSize: m.cols,
  })
  // Store raw data on the figure
  ;(fig as any).__heatmapData = [...m.data]
  ;(fig as any).__heatmapRows = m.rows
  ;(fig as any).__heatmapCols = m.cols
  interp.emitPlot(); return Value.empty()
})

// Help function
reg('help', (a, interp) => {
  if (a.length === 0) {
    interp.print('MatFree Help System\n')
    interp.print('  help(\'function_name\')  - Get help for a specific function\n')
    interp.print('  doc(\'topic\')           - Search documentation\n')
    interp.print('  whos                   - List workspace variables\n\n')
    interp.print('Categories: Math, Matrix, Linear Algebra, Statistics, Plotting,\n')
    interp.print('  Signal Processing, Polynomials, Calculus, Optimization,\n')
    interp.print('  Special Functions, I/O, Utility\n')
    return Value.empty()
  }
  const name = a[0].isString() ? a[0].string() : ''
  const entry = getHelp(name)
  if (entry) {
    interp.print(`\n  ${entry.name} - ${entry.description}\n`)
    interp.print(`  Syntax: ${entry.syntax}\n`)
    interp.print(`  Category: ${entry.category}\n`)
    if (entry.examples?.length) {
      interp.print(`  Examples:\n`)
      for (const ex of entry.examples) interp.print(`    ${ex}\n`)
    }
    interp.print('\n')
  } else {
    const results = searchHelp(name)
    if (results.length > 0) {
      interp.print(`  No exact match for '${name}'. Did you mean:\n`)
      for (const r of results.slice(0, 8)) interp.print(`    ${r.name.padEnd(15)} - ${r.description}\n`)
      interp.print('\n')
    } else {
      interp.print(`  No help found for '${name}'.\n`)
    }
  }
  return Value.empty()
})

reg('doc', (a, interp) => {
  const query = a.length > 0 ? (a[0].isString() ? a[0].string() : '') : ''
  const results = searchHelp(query)
  if (results.length === 0) { interp.print(`  No results for '${query}'.\n`); return Value.empty() }
  interp.print(`  Found ${results.length} results for '${query}':\n`)
  for (const r of results.slice(0, 20)) interp.print(`    ${r.name.padEnd(15)} ${r.syntax.padEnd(30)} ${r.description}\n`)
  interp.print('\n')
  return Value.empty()
})

// jsondecode(str) -> struct or cell
function jsonToValue(j: unknown): Value {
  if (j === null) return Value.empty()
  if (typeof j === 'number') return Value.fromScalar(j)
  if (typeof j === 'boolean') return Value.fromLogical(j)
  if (typeof j === 'string') return Value.fromString(j)
  if (Array.isArray(j)) {
    const data = j.map(jsonToValue)
    return Value.fromCell({ rows: 1, cols: data.length, data })
  }
  if (typeof j === 'object') {
    const s: Record<string, Value> = {}
    for (const [k, v] of Object.entries(j)) s[k] = jsonToValue(v)
    return Value.fromStruct(s)
  }
  return Value.empty()
}
reg('jsondecode', (a) => {
  const str = a[0].string()
  try {
    const j = JSON.parse(str)
    return jsonToValue(j)
  } catch (e) {
    throw new RuntimeError(`jsondecode: invalid JSON - ${(e as Error).message}`)
  }
})

// jsonencode(val) -> string
function valueToJson(v: Value): unknown {
  if (v.isEmpty()) return null
  if (v.isMatrix()) {
    const m = v.matrix()
    if (m.isScalar()) return m.scalarValue()
    if (m.numel() === 0) return []
    const rows: number[][] = []
    for (let r = 0; r < m.rows; r++) {
      const row: number[] = []
      for (let c = 0; c < m.cols; c++) row.push(m.get(r, c))
      rows.push(row)
    }
    return m.rows === 1 ? rows[0] : rows
  }
  if (v.isString()) return v.string()
  if (v.isStruct()) {
    const o: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v.struct())) o[k] = valueToJson(val)
    return o
  }
  if (v.isCell()) {
    return v.cell().data.map(valueToJson)
  }
  return null
}
reg('jsonencode', (a) => {
  try {
    return Value.fromString(JSON.stringify(valueToJson(a[0])))
  } catch (e) {
    throw new RuntimeError(`jsonencode: ${(e as Error).message}`)
  }
})

export function getBuiltin(name: string): BuiltinFn | undefined {
  return builtins.get(name) ??
    (getScientificBuiltin(name) as BuiltinFn | undefined) ??
    (getSymbolicBuiltin(name) as BuiltinFn | undefined) ??
    (getAdvancedBuiltin(name) as BuiltinFn | undefined)
}
export function hasBuiltin(name: string): boolean {
  return builtins.has(name) || hasScientificBuiltin(name) || hasSymbolicBuiltin(name) || hasAdvancedBuiltin(name)
}
export function allBuiltinNames(): string[] {
  return [...builtins.keys(), ...allScientificNames(), ...allSymbolicNames(), ...allAdvancedNames()]
}

function applyElem(v: Value, fn: (x: number) => number): Value {
  const m = mat(v)
  return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map(fn)))
}

function applyLogical(v: Value, fn: (x: number) => number): Value {
  const m = mat(v)
  return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map(fn)))
}

function logicalFill(a: Value[], fill: number): Value {
  let rows: number, cols: number
  if (a.length === 0) { rows = 1; cols = 1 }
  else if (a.length === 1 && a[0].isMatrix() && a[0].matrix().numel() >= 2) {
    const d = a[0].matrix().data
    rows = d[0]; cols = d[1]
  } else {
    rows = num(a[0]); cols = a.length > 1 ? num(a[1]) : rows
  }
  return Value.fromMatrix(Matrix.logicalFrom(rows, cols, new Array(rows * cols).fill(fill)))
}

function parseNumericText(text: string): Value {
  const s = text.trim()
  if (s.startsWith('[') && s.endsWith(']')) {
    const body = s.slice(1, -1).trim()
    if (!body) return Value.fromMatrix(new Matrix(0, 0))
    const rows = body.split(';').map(row => row.trim().split(/[\s,]+/).filter(Boolean).map(Number))
    let cols = 0
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].length > cols) cols = rows[i].length
    }
    const data = new Array(rows.length * cols).fill(0)
    rows.forEach((row, r) => row.forEach((v, c) => { data[r * cols + c] = v }))
    return Value.fromMatrix(new Matrix(rows.length, cols, data))
  }
  const n = parseFloat(s)
  return Number.isNaN(n) ? Value.empty() : Value.fromScalar(n)
}

const FORMAT_SPEC = /%([-+0 #]*)(\d*)(?:\.(\d+))?([diouxXeEfgGcs%])/g

function applyFormat(fmt: string, args: Value[]): string {
  const items: Value[] = []
  for (const v of args) {
    if (v.isMatrix() && v.matrix().numel() !== 1) {
      for (const x of v.matrix().columnMajor()) items.push(Value.fromScalar(x))
    } else items.push(v)
  }
  if (!fmt.includes('%')) return fmt
  let idx = 0
  let out = ''
  for (let pass = 0; pass < 10000; pass++) {
    let consumed = false
    out += fmt.replace(FORMAT_SPEC, (match, flags: string, width: string, prec: string | undefined, type: string) => {
      if (type === '%') return '%'
      if (idx >= items.length) return match
      consumed = true
      return formatOne(items[idx++], flags, width, prec, type)
    })
    if (!consumed || idx >= items.length) break
  }
  return out
}

function formatOne(v: Value, flags: string, width: string, prec: string | undefined, type: string): string {
  const w = width ? parseInt(width, 10) : 0
  const p = prec !== undefined ? parseInt(prec, 10) : undefined
  let body: string
  if (type === 'd' || type === 'i' || type === 'u') body = String(Math.trunc(num(v)))
  else if (type === 'o') body = Math.trunc(num(v)).toString(8)
  else if (type === 'x' || type === 'X') {
    body = (Math.trunc(num(v)) >>> 0).toString(16)
    if (type === 'X') body = body.toUpperCase()
  } else if (type === 'f' || type === 'F') body = num(v).toFixed(p ?? 6)
  else if (type === 'e' || type === 'E') body = formatExponential(num(v), p ?? 6, type === 'E')
  else if (type === 'g' || type === 'G') body = String(num(v))
  else if (type === 'c') body = v.isString() ? v.string() : String.fromCharCode(Math.trunc(num(v)))
  else if (type === 's') body = v.isString() ? v.string() : String(num(v))
  else body = ''
  if (w > body.length) {
    if (flags.includes('-')) return body.padEnd(w)
    if (flags.includes('0') && /[diouxXeEfFgG]/.test(type)) return body.padStart(w, '0')
    return body.padStart(w)
  }
  return body
}

function formatExponential(v: number, digits: number, upper: boolean): string {
  const raw = v.toExponential(digits)
  const m = raw.match(/^([+-]?\d(?:\.\d+)?)e([+-])(\d+)$/i)
  if (!m) return raw
  const body = `${m[1]}e${m[2]}${m[3].padStart(2, '0')}`
  return upper ? body.toUpperCase() : body
}

function generateRange(start: number, step: number, stop: number): Value {
  const vals: number[] = []
  if (step > 0) { for (let v = start; v <= stop + 1e-10; v += step) vals.push(v) }
  else if (step < 0) { for (let v = start; v >= stop - 1e-10; v += step) vals.push(v) }
  else throw new RuntimeError('Range step cannot be zero')
  return Value.fromMatrix(new Matrix(1, vals.length, vals))
}
