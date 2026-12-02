// MatFree Engine - Scientific Computing Functions
// FFT, ODE solvers, polynomial ops, interpolation, signal processing, special functions

import { Value, Matrix, RuntimeError, complexMul, randu, randnScalar } from './value'
import type { Interpreter } from './interpreter'
import { mldivide, householderQR, luDecomp, cholDecomp, svdDecomp, pinvMatrix, eigDecomp, matrixNorm, companionRoots } from './linalg'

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
// FFT / Signal Processing — O(N log N) Radix-2 + Bluestein Chirp-Z
// ═══════════════════════════════════════════════════════════════

/** Iterative in-place power-of-2 Cooley-Tukey FFT. */
function fftRadix2InPlace(re: Float64Array, im: Float64Array, invert: boolean): void {
  const n = re.length
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr
      const ti = im[i]; im[i] = im[j]; im[j] = ti
    }
  }
  const sign = invert ? 1 : -1
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const ang = (sign * 2 * Math.PI) / len
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        // Direct trig per twiddle avoids cumulative recurrence drift on large N
        const theta = ang * k
        const wR = Math.cos(theta), wI = Math.sin(theta)
        const uR = re[i + k], uI = im[i + k]
        const vR = re[i + k + half] * wR - im[i + k + half] * wI
        const vI = re[i + k + half] * wI + im[i + k + half] * wR
        re[i + k] = uR + vR
        im[i + k] = uI + vI
        re[i + k + half] = uR - vR
        im[i + k + half] = uI - vI
      }
    }
  }
  if (invert) {
    for (let i = 0; i < n; i++) {
      re[i] /= n
      im[i] /= n
    }
  }
}

/** Exact O(N log N) 1D FFT for ANY length N >= 0 (Radix-2 + Bluestein's algorithm). */
export function fft1D(reIn: number[], imIn: number[]): [number[], number[]] {
  const n = reIn.length
  if (n === 0) return [[], []]
  if (n === 1) return [[reIn[0]], [imIn[0]]]

  if ((n & (n - 1)) === 0) {
    const re = Float64Array.from(reIn)
    const im = Float64Array.from(imIn)
    fftRadix2InPlace(re, im, false)
    return [Array.from(re), Array.from(im)]
  }

  // Bluestein's chirp-z algorithm: reduce arbitrary-length N DFT to power-of-2 convolution of size M >= 2N - 1
  let M = 1
  while (M < 2 * n - 1) M <<= 1

  const wR = new Float64Array(n)
  const wI = new Float64Array(n)
  const aR = new Float64Array(M)
  const aI = new Float64Array(M)
  const bR = new Float64Array(M)
  const bI = new Float64Array(M)

  const twoN = 2 * n
  for (let j = 0; j < n; j++) {
    // Modulo 2N keeps j^2 exact in integer arithmetic and avoids phase precision loss for large N
    const j2mod = (j * j) % twoN
    const angle = (Math.PI * j2mod) / n
    const c = Math.cos(angle), s = Math.sin(angle)
    // w_j = exp(-i * pi * j^2 / n) = c - i*s
    wR[j] = c
    wI[j] = -s
    // a_j = x_j * w_j
    const xr = reIn[j], xi = imIn[j]
    aR[j] = xr * c + xi * s
    aI[j] = xi * c - xr * s
    // b_j = conj(w_j) = c + i*s, mirrored at M - j
    bR[j] = c
    bI[j] = s
    if (j > 0) {
      bR[M - j] = c
      bI[M - j] = s
    }
  }

  fftRadix2InPlace(aR, aI, false)
  fftRadix2InPlace(bR, bI, false)
  for (let k = 0; k < M; k++) {
    const ar = aR[k], ai = aI[k], br = bR[k], bi = bI[k]
    aR[k] = ar * br - ai * bi
    aI[k] = ar * bi + ai * br
  }
  fftRadix2InPlace(aR, aI, true)

  const outRe = new Array<number>(n)
  const outIm = new Array<number>(n)
  for (let k = 0; k < n; k++) {
    // X_k = w_k * conv_k
    outRe[k] = wR[k] * aR[k] - wI[k] * aI[k]
    outIm[k] = wR[k] * aI[k] + wI[k] * aR[k]
  }
  return [outRe, outIm]
}

export function ifft1D(re: number[], im: number[]): [number[], number[]] {
  const n = re.length
  if (n === 0) return [[], []]
  const conjIm = im.map(v => -v)
  const [fR, fI] = fft1D(re, conjIm)
  return [fR.map(v => v / n), fI.map(v => -v / n)]
}

function fftReal(re: number[], im: number[]): [number[], number[]] {
  return fft1D(re, im)
}

function ifftReal(re: number[], im: number[]): [number[], number[]] {
  return ifft1D(re, im)
}

function transformAlongDim(
  m: Matrix,
  nTransform: number | null,
  dimArg: number | null,
  inverse: boolean
): Matrix {
  if (m.numel() === 0) return Matrix.zeros(m.rows, m.cols)
  // Default dimension: along row (dim 2) if 1xN row vector, else along column (dim 1)
  const dim = dimArg ?? (m.rows === 1 && m.cols > 1 ? 2 : 1)
  if (dim !== 1 && dim !== 2) throw new RuntimeError('fft/ifft: dimension must be 1 or 2')

  const srcLen = dim === 1 ? m.rows : m.cols
  const L = nTransform !== null ? nTransform : srcLen
  if (L < 0 || !Number.isInteger(L)) throw new RuntimeError('fft/ifft: transform length n must be a non-negative integer')
  if (L === 0) return dim === 1 ? Matrix.zeros(0, m.cols) : Matrix.zeros(m.rows, 0)

  const fn = inverse ? ifft1D : fft1D
  if (dim === 1) {
    const outRe = new Array<number>(L * m.cols).fill(0)
    const outIm = new Array<number>(L * m.cols).fill(0)
    for (let c = 0; c < m.cols; c++) {
      const re = new Array<number>(L).fill(0)
      const im = new Array<number>(L).fill(0)
      const copyLen = Math.min(srcLen, L)
      for (let r = 0; r < copyLen; r++) {
        re[r] = m.get(r, c)
        im[r] = m.getIm(r, c)
      }
      const [fR, fI] = fn(re, im)
      for (let r = 0; r < L; r++) {
        outRe[r * m.cols + c] = fR[r]
        outIm[r * m.cols + c] = fI[r]
      }
    }
    return new Matrix(L, m.cols, outRe, outIm)
  } else {
    const outRe = new Array<number>(m.rows * L).fill(0)
    const outIm = new Array<number>(m.rows * L).fill(0)
    for (let r = 0; r < m.rows; r++) {
      const re = new Array<number>(L).fill(0)
      const im = new Array<number>(L).fill(0)
      const copyLen = Math.min(srcLen, L)
      for (let c = 0; c < copyLen; c++) {
        re[c] = m.get(r, c)
        im[c] = m.getIm(r, c)
      }
      const [fR, fI] = fn(re, im)
      for (let c = 0; c < L; c++) {
        outRe[r * L + c] = fR[c]
        outIm[r * L + c] = fI[c]
      }
    }
    return new Matrix(m.rows, L, outRe, outIm)
  }
}

reg('fft', (a) => {
  const m = mat(a[0])
  const nArg = a.length >= 2 && !a[1].isEmpty() ? Math.round(num(a[1])) : null
  const dimArg = a.length >= 3 ? Math.round(num(a[2])) : null
  return Value.fromMatrix(transformAlongDim(m, nArg, dimArg, false))
})

reg('ifft', (a) => {
  const m = mat(a[0])
  const nArg = a.length >= 2 && !a[1].isEmpty() ? Math.round(num(a[1])) : null
  const dimArg = a.length >= 3 ? Math.round(num(a[2])) : null
  const res = transformAlongDim(m, nArg, dimArg, true)
  // Drop tiny numerical conjugate-cancellation residue on real signals
  if (res.imag) {
    let maxRe = 0, maxIm = 0
    for (let i = 0; i < res.data.length; i++) {
      if (Math.abs(res.data[i]) > maxRe) maxRe = Math.abs(res.data[i])
      if (Math.abs(res.imag[i]) > maxIm) maxIm = Math.abs(res.imag[i])
    }
    if (maxIm <= 1e-13 * Math.max(1, maxRe)) delete res.imag
  }
  return Value.fromMatrix(res)
})

reg('fft2', (a) => {
  const m = mat(a[0])
  const rows = a.length >= 2 && !a[1].isEmpty() ? Math.round(num(a[1])) : null
  const cols = a.length >= 3 && !a[2].isEmpty() ? Math.round(num(a[2])) : null
  const step1 = transformAlongDim(m, rows, 1, false)
  const step2 = transformAlongDim(step1, cols, 2, false)
  return Value.fromMatrix(step2)
})

reg('ifft2', (a) => {
  const m = mat(a[0])
  const rows = a.length >= 2 && !a[1].isEmpty() ? Math.round(num(a[1])) : null
  const cols = a.length >= 3 && !a[2].isEmpty() ? Math.round(num(a[2])) : null
  const step1 = transformAlongDim(m, rows, 1, true)
  const res = transformAlongDim(step1, cols, 2, true)
  if (res.imag) {
    let maxRe = 0, maxIm = 0
    for (let i = 0; i < res.data.length; i++) {
      if (Math.abs(res.data[i]) > maxRe) maxRe = Math.abs(res.data[i])
      if (Math.abs(res.imag[i]) > maxIm) maxIm = Math.abs(res.imag[i])
    }
    if (maxIm <= 1e-13 * Math.max(1, maxRe)) delete res.imag
  }
  return Value.fromMatrix(res)
})

function shift2D(m: Matrix, inverse: boolean, dimOnly?: number): Matrix {
  const R = m.rows, C = m.cols
  if (R === 0 || C === 0) return m.clone()
  const shiftFn = inverse ? Math.ceil : Math.floor
  const rShift = (dimOnly === undefined || dimOnly === 1) ? shiftFn(R / 2) : 0
  const cShift = (dimOnly === undefined || dimOnly === 2) ? shiftFn(C / 2) : 0
  const outRe = new Array<number>(R * C)
  const outIm = m.imag ? new Array<number>(R * C) : undefined
  for (let r = 0; r < R; r++) {
    const dstR = (r + rShift) % R
    for (let c = 0; c < C; c++) {
      const dstC = (c + cShift) % C
      outRe[dstR * C + dstC] = m.get(r, c)
      if (outIm) outIm[dstR * C + dstC] = m.getIm(r, c)
    }
  }
  return new Matrix(R, C, outRe, outIm)
}

reg('fftshift', (a) => {
  const m = mat(a[0])
  const dim = a.length >= 2 ? Math.round(num(a[1])) : undefined
  return Value.fromMatrix(shift2D(m, false, dim))
})

reg('ifftshift', (a) => {
  const m = mat(a[0])
  const dim = a.length >= 2 ? Math.round(num(a[1])) : undefined
  return Value.fromMatrix(shift2D(m, true, dim))
})

reg('abs_fft', (a) => {
  const m = mat(a[0])
  const re = [...m.data], im = new Array(m.numel()).fill(0)
  const [outRe, outIm] = fftReal(re, im)
  const mag = outRe.map((r, i) => Math.sqrt(r * r + outIm[i] * outIm[i]))
  return Value.fromMatrix(new Matrix(1, mag.length, mag))
})

// Convolution
reg('conv', (a) => {
  const u = mat(a[0]).data, v = mat(a[1]).data
  const n = u.length + v.length - 1
  const result = new Array(n).fill(0)
  for (let i = 0; i < u.length; i++)
    for (let j = 0; j < v.length; j++)
      result[i + j] += u[i] * v[j]
  return Value.fromMatrix(new Matrix(1, n, result))
})

reg('deconv', (a) => {
  const u = [...mat(a[0]).data], v = mat(a[1]).data
  const n = u.length - v.length + 1
  if (n <= 0) throw new RuntimeError('deconv: divisor longer than dividend')
  const q = new Array(n).fill(0)
  const r = [...u]
  for (let i = 0; i < n; i++) {
    q[i] = r[i] / v[0]
    for (let j = 0; j < v.length; j++) r[i + j] -= q[i] * v[j]
  }
  return Value.fromMatrix(new Matrix(1, n, q))
})

// Filter
reg('filter', (a) => {
  const b = mat(a[0]).data, aa = mat(a[1]).data, x = mat(a[2]).data
  const n = x.length, nb = b.length, na = aa.length
  const y = new Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < nb; j++) if (i - j >= 0) y[i] += b[j] * x[i - j]
    for (let j = 1; j < na; j++) if (i - j >= 0) y[i] -= aa[j] * y[i - j]
    y[i] /= aa[0]
  }
  return Value.fromMatrix(new Matrix(1, n, y))
})

// ═══════════════════════════════════════════════════════════════
// Polynomial Operations
// ═══════════════════════════════════════════════════════════════

reg('polyval', (a) => {
  const pm = mat(a[0]), x = mat(a[1])
  if (!pm.imag && !x.imag) {
    const p = pm.data
    const result = x.data.map(xv => {
      let v = 0
      for (let i = 0; i < p.length; i++) v = v * xv + p[i]
      return v
    })
    return Value.fromMatrix(new Matrix(x.rows, x.cols, result))
  }
  const n = x.numel()
  const outRe = new Array<number>(n), outIm = new Array<number>(n)
  for (let k = 0; k < n; k++) {
    const xr = x.data[k], xi = x.imag ? x.imag[k] : 0
    let vr = 0, vi = 0
    for (let i = 0; i < pm.data.length; i++) {
      ;[vr, vi] = complexMul(vr, vi, xr, xi)
      vr += pm.data[i]
      if (pm.imag) vi += pm.imag[i]
    }
    outRe[k] = vr; outIm[k] = vi
  }
  return Value.fromMatrix(new Matrix(x.rows, x.cols, outRe, outIm))
})

reg('polyfit', (a) => {
  const x = mat(a[0]).data, y = mat(a[1]).data, n = Math.floor(num(a[2]))
  const m = x.length
  if (m === 0) throw new RuntimeError('polyfit: x and y must be non-empty')
  if (n < 0) throw new RuntimeError('polyfit: degree must be non-negative')
  // Center and scale x -> z = (x - mu) / sigma to prevent Vandermonde ill-conditioning
  const mu = x.reduce((s, v) => s + v, 0) / m
  let varSum = 0
  for (let i = 0; i < m; i++) varSum += (x[i] - mu) * (x[i] - mu)
  const sigma = Math.sqrt(varSum / Math.max(1, m - 1)) || 1

  const V = new Matrix(m, n + 1)
  for (let i = 0; i < m; i++) {
    const z = (x[i] - mu) / sigma
    let zp = 1
    for (let j = n; j >= 0; j--) {
      V.set(i, j, zp)
      zp *= z
    }
  }
  const q = mldivide(V, new Matrix(m, 1, [...y])).x.data

  // Unscale q(z) where z = (1/sigma)*x - (mu/sigma) back to p(x) via exact Horner composition
  const invSig = 1 / sigma
  const shift = -mu / sigma
  let p = [0]
  for (let k = 0; k <= n; k++) {
    // Multiply p(x) by (invSig * x + shift) and add q[k] to constant term
    const next = new Array<number>(p.length + 1).fill(0)
    for (let i = 0; i < p.length; i++) {
      next[i] += p[i] * invSig
      next[i + 1] += p[i] * shift
    }
    next[next.length - 1] += q[k]
    p = next
  }
  // Trim leading zero from initial [0]
  while (p.length > n + 1) p.shift()
  return Value.fromMatrix(new Matrix(1, n + 1, p))
})

reg('roots', (a) => {
  const p = mat(a[0]).data
  return Value.fromMatrix(companionRoots(p))
})

reg('poly', (a) => {
  let rMat = mat(a[0])
  if (rMat.rows > 1 && rMat.cols > 1) {
    if (rMat.rows !== rMat.cols) throw new RuntimeError('poly requires a vector or square matrix')
    rMat = eigDecomp(rMat, false).values
  }
  let pRe = [1], pIm = [0]
  for (let k = 0; k < rMat.numel(); k++) {
    const rr = rMat.data[k], ri = rMat.imag ? rMat.imag[k] : 0
    const nextRe = new Array<number>(pRe.length + 1).fill(0)
    const nextIm = new Array<number>(pRe.length + 1).fill(0)
    for (let i = 0; i < pRe.length; i++) {
      nextRe[i] += pRe[i]
      nextIm[i] += pIm[i]
      const [mr, mi] = complexMul(rr, ri, pRe[i], pIm[i])
      nextRe[i + 1] -= mr
      nextIm[i + 1] -= mi
    }
    pRe = nextRe; pIm = nextIm
  }
  // Clean numerical conjugate-pair noise (1e-15) when roots came from real polynomial/matrix
  const maxRe = pRe.reduce((mx, v) => Math.max(mx, Math.abs(v)), 0)
  const hasRealImag = pIm.some(v => Math.abs(v) > 1e-12 * Math.max(1, maxRe))
  return Value.fromMatrix(new Matrix(1, pRe.length, pRe, hasRealImag ? pIm : undefined))
})

reg('polyder', (a) => {
  const p = mat(a[0]).data
  const n = p.length - 1
  const d = new Array(n)
  for (let i = 0; i < n; i++) d[i] = p[i] * (n - i)
  return Value.fromMatrix(new Matrix(1, d.length, d))
})

reg('polyint', (a) => {
  const p = mat(a[0]).data
  const c = a.length > 1 ? num(a[1]) : 0
  const result = new Array(p.length + 1)
  for (let i = 0; i < p.length; i++) result[i] = p[i] / (p.length - i)
  result[p.length] = c
  return Value.fromMatrix(new Matrix(1, result.length, result))
})

// ═══════════════════════════════════════════════════════════════
// ODE Solver (Runge-Kutta 4/5 - Dormand-Prince, aka ode45)
// ═══════════════════════════════════════════════════════════════

reg('ode45', (a, interp) => {
  const fh = a[0].funcHandle()
  const tspan = mat(a[1]).data
  if (tspan.length < 2) throw new RuntimeError('ode45: tspan must have at least 2 elements [t0, tf]')
  const y0 = mat(a[2]).data
  const t0 = tspan[0], tf = tspan[tspan.length - 1]
  const dim = y0.length
  const rtol = 1e-6, atol = 1e-9

  if (tf === t0) {
    const tMat = new Matrix(1, 1, [t0])
    const yMat = new Matrix(1, dim, [...y0])
    return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(tMat), Value.fromMatrix(yMat)] })
  }

  const dir = tf > t0 ? 1 : -1
  const fixedPoints = tspan.length > 2
  if (fixedPoints) {
    for (let i = 1; i < tspan.length; i++) {
      if (dir * (tspan[i] - tspan[i - 1]) <= 0) {
        throw new RuntimeError('ode45: tspan entries must be strictly monotonic')
      }
    }
  }

  let h = (tf - t0) / 100 // signed step (negative for backward integration tf < t0)
  const ts: number[] = [t0]
  const ys: number[][] = [[...y0]]

  let t = t0, y = [...y0]
  let targetIdx = 1

  const callF = (tCur: number, yCur: number[]): number[] => {
    const tVal = Value.fromScalar(tCur)
    const yVal = Value.fromMatrix(new Matrix(dim, 1, yCur))
    const result = interp.callFuncHandle(fh, [tVal, yVal])
    return [...result.toMatrix().data]
  }

  // Dormand-Prince 5(4) embedded Runge-Kutta pair
  const A = [
    [],
    [1 / 5],
    [3 / 40, 9 / 40],
    [44 / 45, -56 / 15, 32 / 9],
    [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
    [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
    [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
  ]
  const C = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1]
  const B5 = [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84, 0]
  const B4 = [5179 / 57600, 0, 7571 / 16695, 393 / 640, -92097 / 339200, 187 / 2100, 1 / 40]

  const tScale = Math.max(1, Math.abs(t0), Math.abs(tf))
  let steps = 0
  while (dir * (tf - t) > 1e-14 * tScale && steps < 100000) {
    const nextGoal = fixedPoints ? tspan[targetIdx] : tf
    let hStep = h
    let hitGoal = false
    if (dir * (t + hStep - nextGoal) >= -1e-14 * tScale) {
      hStep = nextGoal - t
      hitGoal = true
    }

    const k: number[][] = []
    k.push(callF(t, y))
    for (let s = 1; s < 7; s++) {
      const ys2 = y.map((v, i) => {
        let acc = v
        for (let j = 0; j < s; j++) acc += hStep * A[s][j] * k[j][i]
        return acc
      })
      k.push(callF(t + C[s] * hStep, ys2))
    }
    const y5 = y.map((v, i) => { let acc = v; for (let s = 0; s < 7; s++) acc += hStep * B5[s] * k[s][i]; return acc })
    const y4 = y.map((v, i) => { let acc = v; for (let s = 0; s < 7; s++) acc += hStep * B4[s] * k[s][i]; return acc })

    let err = 0
    for (let i = 0; i < dim; i++) {
      const sc = atol + rtol * Math.max(Math.abs(y[i]), Math.abs(y5[i]))
      err = Math.max(err, Math.abs(y5[i] - y4[i]) / sc)
    }

    if (err > 1 && Math.abs(hStep) > 1e-13 * Math.max(1, Math.abs(t))) {
      h = hStep * Math.max(0.1, 0.9 * Math.pow(err, -0.2))
      steps++
      continue
    }

    t = hitGoal ? nextGoal : t + hStep
    y = y5
    if (!fixedPoints) {
      ts.push(t)
      ys.push([...y])
    } else if (hitGoal) {
      ts.push(nextGoal)
      ys.push([...y])
      targetIdx++
      if (targetIdx >= tspan.length) break
    }

    const factor = Math.min(5, Math.max(0.2, 0.9 * Math.pow(Math.max(err, 1e-10), -0.2)))
    if (!hitGoal || err > 0.5) {
      h = hStep * factor
    }
    steps++
  }

  const nOut = ts.length
  const tMat = new Matrix(nOut, 1, ts)
  const yMat = new Matrix(nOut, dim)
  for (let i = 0; i < nOut; i++)
    for (let j = 0; j < dim; j++) yMat.set(i, j, ys[i][j])

  return Value.fromCell({
    rows: 1, cols: 2,
    data: [Value.fromMatrix(tMat), Value.fromMatrix(yMat)]
  })
})

// ═══════════════════════════════════════════════════════════════
// Numerical Calculus
// ═══════════════════════════════════════════════════════════════

reg('diff', (a) => {
  let cur = mat(a[0])
  const n = a.length > 1 && !a[1].isEmpty() ? Math.floor(num(a[1])) : 1
  if (n < 0) throw new RuntimeError('diff: order n must be non-negative')
  if (n === 0) return Value.fromMatrix(cur.clone())
  const dim = a.length > 2 ? Math.round(num(a[2])) : (cur.rows === 1 && cur.cols > 1 ? 2 : 1)
  if (dim !== 1 && dim !== 2) throw new RuntimeError('diff: dim must be 1 or 2')

  for (let iter = 0; iter < n; iter++) {
    if (dim === 1) {
      if (cur.rows <= 1) return Value.fromMatrix(Matrix.zeros(0, cur.cols))
      const nr = cur.rows - 1, nc = cur.cols
      const re = new Array<number>(nr * nc)
      const im = cur.imag ? new Array<number>(nr * nc) : undefined
      for (let r = 0; r < nr; r++) {
        for (let c = 0; c < nc; c++) {
          re[r * nc + c] = cur.get(r + 1, c) - cur.get(r, c)
          if (im) im[r * nc + c] = cur.getIm(r + 1, c) - cur.getIm(r, c)
        }
      }
      cur = new Matrix(nr, nc, re, im)
    } else {
      if (cur.cols <= 1) return Value.fromMatrix(Matrix.zeros(cur.rows, 0))
      const nr = cur.rows, nc = cur.cols - 1
      const re = new Array<number>(nr * nc)
      const im = cur.imag ? new Array<number>(nr * nc) : undefined
      for (let r = 0; r < nr; r++) {
        for (let c = 0; c < nc; c++) {
          re[r * nc + c] = cur.get(r, c + 1) - cur.get(r, c)
          if (im) im[r * nc + c] = cur.getIm(r, c + 1) - cur.getIm(r, c)
        }
      }
      cur = new Matrix(nr, nc, re, im)
    }
  }
  return Value.fromMatrix(cur)
})

reg('gradient', (a, interp) => {
  const m = mat(a[0])
  const R = m.rows, C = m.cols
  if (R === 0 || C === 0) return Value.fromMatrix(m.clone())

  if (R === 1 || C === 1) {
    const h = a.length >= 2 ? num(a[1]) : 1
    const n = m.numel()
    const g = new Array<number>(n)
    if (n === 1) {
      g[0] = 0
    } else {
      g[0] = (m.data[1] - m.data[0]) / h
      g[n - 1] = (m.data[n - 1] - m.data[n - 2]) / h
      for (let i = 1; i < n - 1; i++) g[i] = (m.data[i + 1] - m.data[i - 1]) / (2 * h)
    }
    return Value.fromMatrix(new Matrix(R, C, g))
  }

  const hx = a.length >= 2 ? num(a[1]) : 1
  const hy = a.length >= 3 ? num(a[2]) : hx
  const FX = new Matrix(R, C)
  for (let r = 0; r < R; r++) {
    FX.set(r, 0, (m.get(r, 1) - m.get(r, 0)) / hx)
    FX.set(r, C - 1, (m.get(r, C - 1) - m.get(r, C - 2)) / hx)
    for (let c = 1; c < C - 1; c++) {
      FX.set(r, c, (m.get(r, c + 1) - m.get(r, c - 1)) / (2 * hx))
    }
  }

  if (interp.getNargout() >= 2) {
    const FY = new Matrix(R, C)
    for (let c = 0; c < C; c++) {
      FY.set(0, c, (m.get(1, c) - m.get(0, c)) / hy)
      FY.set(R - 1, c, (m.get(R - 1, c) - m.get(R - 2, c)) / hy)
      for (let r = 1; r < R - 1; r++) {
        FY.set(r, c, (m.get(r + 1, c) - m.get(r - 1, c)) / (2 * hy))
      }
    }
    return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(FX), Value.fromMatrix(FY)] })
  }
  return Value.fromMatrix(FX)
})

reg('trapz', (a) => {
  let x: number[], y: number[]
  if (a.length >= 2) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i) }
  let s = 0
  for (let i = 0; i < y.length - 1; i++) s += (x[i + 1] - x[i]) * (y[i] + y[i + 1]) / 2
  return Value.fromScalar(s)
})

reg('cumtrapz', (a) => {
  let x: number[], y: number[]
  if (a.length >= 2) { x = [...mat(a[0]).data]; y = [...mat(a[1]).data] }
  else { y = [...mat(a[0]).data]; x = y.map((_, i) => i) }
  const result = [0]
  let s = 0
  for (let i = 0; i < y.length - 1; i++) { s += (x[i + 1] - x[i]) * (y[i] + y[i + 1]) / 2; result.push(s) }
  return Value.fromMatrix(new Matrix(1, result.length, result))
})

// Numerical integration (adaptive Simpson)
reg('integral', (a, interp) => {
  const fh = a[0].funcHandle()
  const lo = num(a[1]), hi = num(a[2])
  const rawF = (x: number) => interp.callFuncHandle(fh, [Value.fromScalar(x)]).toScalar()
  // Guard against NaN/Inf from the integrand at extreme substituted points
  const safe = (f: (t: number) => number) => (t: number) => { const v = f(t); return Number.isFinite(v) ? v : 0 }

  let result: number
  const E = 1e-12 // keep substitutions off their singular endpoints
  if (lo === -Infinity && hi === Infinity) {
    // x = t/(1-t^2), dx = (1+t^2)/(1-t^2)^2 dt, t in (-1, 1)
    const g = safe((t: number) => { const d = 1 - t * t; return rawF(t / d) * (1 + t * t) / (d * d) })
    result = adaptiveSimpson(g, -1 + E, 1 - E, 1e-10, 24)
  } else if (hi === Infinity) {
    // x = lo + t/(1-t), dx = 1/(1-t)^2 dt, t in [0, 1)
    const g = safe((t: number) => { const d = 1 - t; return rawF(lo + t / d) / (d * d) })
    result = adaptiveSimpson(g, 0, 1 - E, 1e-10, 24)
  } else if (lo === -Infinity) {
    // x = hi - t/(1-t), dx = 1/(1-t)^2 dt, t in [0, 1)
    const g = safe((t: number) => { const d = 1 - t; return rawF(hi - t / d) / (d * d) })
    result = adaptiveSimpson(g, 0, 1 - E, 1e-10, 24)
  } else {
    result = adaptiveSimpson(rawF, lo, hi, 1e-10, 20)
  }
  return Value.fromScalar(result)
})

function adaptiveSimpson(f: (x: number) => number, a: number, b: number, tol: number, maxDepth: number): number {
  const c = (a + b) / 2
  const h = b - a
  const fa = f(a), fb = f(b), fc = f(c)
  const s = h / 6 * (fa + 4 * fc + fb)
  return simpsonHelper(f, a, b, tol, s, fa, fb, fc, maxDepth)
}

function simpsonHelper(f: (x: number) => number, a: number, b: number, tol: number, whole: number, fa: number, fb: number, fc: number, depth: number): number {
  const c = (a + b) / 2, h = b - a
  const d = (a + c) / 2, e = (c + b) / 2
  const fd = f(d), fe = f(e)
  const left = h / 12 * (fa + 4 * fd + fc)
  const right = h / 12 * (fc + 4 * fe + fb)
  const s2 = left + right
  if (depth <= 0 || Math.abs(s2 - whole) < 15 * tol) return s2 + (s2 - whole) / 15
  return simpsonHelper(f, a, c, tol / 2, left, fa, fc, fd, depth - 1) +
         simpsonHelper(f, c, b, tol / 2, right, fc, fb, fe, depth - 1)
}

// ═══════════════════════════════════════════════════════════════
// Interpolation
// ═══════════════════════════════════════════════════════════════

function naturalSplineEval(x: number[], y: number[], xq: number[]): number[] {
  const n = x.length - 1
  if (n === 0) return xq.map(() => y[0])
  if (n === 1) {
    const slope = (y[1] - y[0]) / (x[1] - x[0])
    return xq.map(xv => y[0] + slope * (xv - x[0]))
  }
  const h = new Array<number>(n), alpha = new Array<number>(n + 1).fill(0)
  for (let i = 0; i < n; i++) h[i] = x[i + 1] - x[i]
  for (let i = 1; i < n; i++) alpha[i] = (3 / h[i]) * (y[i + 1] - y[i]) - (3 / h[i - 1]) * (y[i] - y[i - 1])
  const l = new Array<number>(n + 1).fill(1), mu = new Array<number>(n + 1).fill(0), z = new Array<number>(n + 1).fill(0)
  for (let i = 1; i < n; i++) {
    l[i] = 2 * (x[i + 1] - x[i - 1]) - h[i - 1] * mu[i - 1]
    mu[i] = h[i] / l[i]
    z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i]
  }
  const c = new Array<number>(n + 1).fill(0), b = new Array<number>(n), d = new Array<number>(n)
  for (let j = n - 1; j >= 0; j--) {
    c[j] = z[j] - mu[j] * c[j + 1]
    b[j] = (y[j + 1] - y[j]) / h[j] - (h[j] * (c[j + 1] + 2 * c[j])) / 3
    d[j] = (c[j + 1] - c[j]) / (3 * h[j])
  }
  return xq.map(xv => {
    let i = 0
    if (xv >= x[n]) i = n - 1
    else if (xv <= x[0]) i = 0
    else {
      let lo = 0, hi = n - 1
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (x[mid + 1] < xv) lo = mid + 1
        else if (x[mid] > xv) hi = mid - 1
        else { i = mid; break }
      }
      if (lo > hi) i = Math.min(n - 1, Math.max(0, lo))
    }
    const dx = xv - x[i]
    return y[i] + dx * (b[i] + dx * (c[i] + dx * d[i]))
  })
}

reg('interp1', (a) => {
  const xRaw = mat(a[0]).data, yRaw = mat(a[1]).data, xq = mat(a[2])
  if (xRaw.length < 2 || xRaw.length !== yRaw.length) {
    throw new RuntimeError('interp1: x and y must have the same length >= 2')
  }
  // Sort knots ascending and validate uniqueness
  const pairs = xRaw.map((xv, idx) => ({ x: xv, y: yRaw[idx] })).sort((p, q) => p.x - q.x)
  for (let i = 1; i < pairs.length; i++) {
    if (pairs[i].x === pairs[i - 1].x) throw new RuntimeError('interp1: sample points x must be distinct')
  }
  const x = pairs.map(p => p.x)
  const y = pairs.map(p => p.y)
  const n = x.length

  const method = a.length > 3 && a[3].isString() ? a[3].string().toLowerCase() : 'linear'
  let extrapMode: 'nan' | 'extrap' | 'val' = (method === 'spline') ? 'extrap' : 'nan'
  let extrapVal = NaN
  if (a.length > 4) {
    if (a[4].isString() && a[4].string().toLowerCase() === 'extrap') extrapMode = 'extrap'
    else {
      extrapMode = 'val'
      extrapVal = num(a[4])
    }
  }

  if (method === 'spline' || method === 'cubic') {
    const rawVals = naturalSplineEval(x, y, xq.data)
    const out = xq.data.map((xv, idx) => {
      if (xv < x[0] || xv > x[n - 1]) {
        if (extrapMode === 'val') return extrapVal
        if (extrapMode === 'nan') return NaN
      }
      return rawVals[idx]
    })
    return Value.fromMatrix(new Matrix(xq.rows, xq.cols, out))
  }

  const result = xq.data.map(xv => {
    if (Number.isNaN(xv)) return NaN
    const outOfBounds = xv < x[0] || xv > x[n - 1]
    if (outOfBounds) {
      if (extrapMode === 'nan') return NaN
      if (extrapMode === 'val') return extrapVal
    }
    if (method === 'nearest') {
      let minD = Infinity, minI = 0
      for (let i = 0; i < n; i++) {
        const d = Math.abs(xv - x[i])
        if (d <= minD) { minD = d; minI = i }
      }
      return y[minI]
    }
    // Linear interpolation (with symmetric linear extrapolation on both ends when 'extrap')
    let i: number
    if (xv <= x[0]) {
      i = 0
    } else if (xv >= x[n - 1]) {
      i = n - 2
    } else {
      let lo = 0, hi = n - 2
      i = 0
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (x[mid + 1] < xv) lo = mid + 1
        else if (x[mid] > xv) hi = mid - 1
        else { i = mid; break }
      }
    }
    const t = (xv - x[i]) / (x[i + 1] - x[i])
    return y[i] + t * (y[i + 1] - y[i])
  })
  return Value.fromMatrix(new Matrix(xq.rows, xq.cols, result))
})

reg('spline', (a) => {
  const xRaw = mat(a[0]).data, yRaw = mat(a[1]).data, xq = mat(a[2])
  if (xRaw.length < 2 || xRaw.length !== yRaw.length) {
    throw new RuntimeError('spline: x and y must have the same length >= 2')
  }
  const pairs = xRaw.map((xv, idx) => ({ x: xv, y: yRaw[idx] })).sort((p, q) => p.x - q.x)
  const result = naturalSplineEval(pairs.map(p => p.x), pairs.map(p => p.y), xq.data)
  return Value.fromMatrix(new Matrix(xq.rows, xq.cols, result))
})

// ═══════════════════════════════════════════════════════════════
// Special Mathematical Functions
// ═══════════════════════════════════════════════════════════════

// Gamma function (Lanczos approximation)
function gamma(z: number): number {
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z))
  z -= 1
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
  let x = c[0]
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i)
  const t = z + g + 0.5
  return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x
}

reg('gamma', (a) => applyElem(a[0], gamma))
reg('factorial_fn', (a) => applyElem(a[0], x => gamma(x + 1)))

// Beta function (overflow-safe via log-gamma, elementwise with broadcasting)
reg('beta', (a) => {
  const Z = mat(a[0]), W = mat(a[1])
  const [rr, cc] = Z.broadcastDims(W)
  const out = new Matrix(rr, cc)
  for (let r = 0; r < rr; r++) {
    for (let c = 0; c < cc; c++) {
      const zv = Z.getWithBroadcast(r, c), wv = W.getWithBroadcast(r, c)
      out.set(r, c, zv > 0 && wv > 0 ? Math.exp(gammaln(zv) + gammaln(wv) - gammaln(zv + wv)) : gamma(zv) * gamma(wv) / gamma(zv + wv))
    }
  }
  return Value.fromMatrix(out)
})

// Error function (Abramowitz & Stegun / rational + Newton-polished inverse)
function erf(x: number): number {
  if (Number.isNaN(x)) return NaN
  if (!Number.isFinite(x)) return x > 0 ? 1 : -1
  if (x === 0) return 0
  const sign = x >= 0 ? 1 : -1
  const ax = Math.abs(x)
  if (ax < 3.5) {
    // Power series erf(x) = (2/sqrt(pi)) * exp(-x^2) * sum_{k=0}^inf (2^k x^{2k+1}) / (1*3*...*(2k+1))
    // Positive terms only -> 16-digit accuracy with zero cancellation!
    const x2 = ax * ax
    let term = ax, sum = ax
    for (let k = 1; k < 80; k++) {
      term *= (2 * x2) / (2 * k + 1)
      sum += term
      if (term <= 1e-16 * sum) break
    }
    return sign * (2 / Math.sqrt(Math.PI)) * Math.exp(-x2) * sum
  }
  return sign * (1 - erfcPositive(ax))
}

function erfcPositive(x: number): number {
  if (x > 27) return 0
  // Lentz continued fraction for erfc(x) = (exp(-x^2)/sqrt(pi)) * CF (x >= 2)
  const tiny = 1e-300
  let b = x, c = b, d = 0, f = b
  for (let k = 1; k <= 100; k++) {
    const a = 0.5 * k
    b = (k % 2 === 1) ? x : 1
    d = b + a * d
    if (Math.abs(d) < tiny) d = tiny
    c = b + a / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const delta = c * d
    f *= delta
    if (Math.abs(delta - 1) < 1e-15) break
  }
  return (Math.exp(-x * x) / Math.sqrt(Math.PI)) / f
}

function erfcFn(x: number): number {
  if (Number.isNaN(x)) return NaN
  if (!Number.isFinite(x)) return x > 0 ? 0 : 2
  if (x < 0) return 2 - erfcFn(-x)
  if (x < 1.5) return 1 - erf(x)
  return erfcPositive(x)
}

function erfinvScalar(y: number): number {
  if (Number.isNaN(y) || y < -1 || y > 1) return NaN
  if (y === 1) return Infinity
  if (y === -1) return -Infinity
  if (y === 0) return 0
  // Winitzki initial approximation + 3 Halley iterations -> 15-16 digits
  const a = 0.147
  const s = Math.sign(y)
  const ay = Math.abs(y)
  const ln = Math.log(1 - ay * ay)
  const u = 2 / (Math.PI * a) + 0.5 * ln
  let x = s * Math.sqrt(Math.max(0, Math.sqrt(u * u - ln / a) - u))
  const twoOverSqrtPi = 2 / Math.sqrt(Math.PI)
  for (let i = 0; i < 4; i++) {
    const err = erf(x) - y
    const df = twoOverSqrtPi * Math.exp(-x * x)
    if (df === 0) break
    const step = err / df
    x -= step / (1 + x * step) // Halley's 3rd-order correction
  }
  return x
}

reg('erf', (a) => applyElem(a[0], erf))
reg('erfc', (a) => applyElem(a[0], erfcFn))
reg('erfinv', (a) => applyElem(a[0], erfinvScalar))

// ─── Full-precision Bessel functions J_nu, Y_nu, I_nu, K_nu ──────────────────

const EULER_GAMMA = 0.5772156649015328606

/** Hankel asymptotic expansion for J_nu(x) and Y_nu(x) when x >= 15 and |nu| < 4. */
function hankelJY(nu: number, x: number): [number, number] {
  const mu = 4 * nu * nu
  let P = 1, Q = 0
  let term = 1
  for (let m = 1; m <= 40; m++) {
    const next = term * (mu - (2 * m - 1) * (2 * m - 1)) / (8 * m * x)
    if (Math.abs(next) > Math.abs(term) && m > 2) break
    term = next
    const k = Math.floor(m / 2)
    const sgn = k % 2 === 0 ? 1 : -1
    if (m % 2 === 1) Q += sgn * term
    else P += sgn * term
    if (Math.abs(term) < 1e-16) break
  }
  const chi = x - (0.5 * nu + 0.25) * Math.PI
  const c = Math.cos(chi), s = Math.sin(chi)
  const amp = Math.sqrt(2 / (Math.PI * x))
  return [amp * (P * c - Q * s), amp * (P * s + Q * c)]
}

/** Power series for J_nu(x) on small/moderate x (x <= 15). */
function besselJSeries(nu: number, x: number): number {
  if (x === 0) return nu === 0 ? 1 : (nu > 0 ? 0 : NaN)
  const halfX = 0.5 * x
  const x24 = -halfX * halfX
  let term = Math.pow(halfX, nu) / gamma(nu + 1)
  if (!Number.isFinite(term) || term === 0) return 0
  let sum = term
  for (let k = 1; k <= 80; k++) {
    const denom = k * (nu + k)
    if (denom === 0) break
    term *= x24 / denom
    sum += term
    if (Math.abs(term) <= 1e-16 * Math.abs(sum) && k > halfX) break
  }
  return sum
}

/** Accurate J_nu(x) for real nu and real x (no cancellation blowups at large x). */
function besselJ(nu: number, x: number): number {
  if (Number.isNaN(nu) || Number.isNaN(x)) return NaN
  if (!Number.isFinite(x)) return 0
  if (x === 0) {
    if (nu === 0) return 1
    if (nu > 0 || Number.isInteger(nu)) return 0
    return Infinity
  }
  const isIntNu = Number.isInteger(nu)
  if (x < 0) {
    if (!isIntNu) return NaN // complex for non-integer nu and negative x
    const sgn = Math.abs(nu) % 2 === 1 ? -1 : 1
    return sgn * besselJ(nu, -x)
  }
  if (nu < 0) {
    if (isIntNu) {
      const n = -nu
      return (n % 2 === 1 ? -1 : 1) * besselJ(n, x)
    }
    if (x <= 15) return besselJSeries(nu, x)
    // Use J_{-nu} = J_nu cos(nu*pi) - Y_nu sin(nu*pi) with positive |nu|
    const pos = -nu
    const c = Math.cos(pos * Math.PI), s = Math.sin(pos * Math.PI)
    return besselJ(pos, x) * c - besselY(pos, x) * s
  }

  // Now nu >= 0, x > 0. Decompose nu = m + nu0 with integer m >= 0, nu0 in [0, 1).
  const m = Math.floor(nu)
  const nu0 = nu - m
  const jBase = (order: number) => (x <= 15 ? besselJSeries(order, x) : hankelJY(order, x)[0])

  if (m === 0) return jBase(nu0)
  if (m === 1) return jBase(nu0 + 1)

  if (x >= nu) {
    // Oscillatory region (x >= nu): upward three-term recurrence is forward-stable!
    let jm1 = jBase(nu0)
    let j0 = jBase(nu0 + 1)
    for (let k = 1; k < m; k++) {
      const jp1 = (2 * (nu0 + k) / x) * j0 - jm1
      jm1 = j0
      j0 = jp1
    }
    return j0
  }

  // Exponentially decaying region (x < nu): Miller's backward recurrence from M >> max(nu, x)
  const M = m + Math.max(45, Math.ceil(1.5 * x))
  let fk1 = 0
  let fk = 1e-100
  let fm = 0
  for (let k = M; k >= 1; k--) {
    const fkm1 = (2 * (nu0 + k) / x) * fk - fk1
    fk1 = fk
    fk = fkm1
    if (k - 1 === m) fm = fk
    // Rescale to prevent overflow
    if (Math.abs(fk) > 1e100) {
      fk *= 1e-100
      fk1 *= 1e-100
      fm *= 1e-100
    }
  }
  const f0 = fk
  const trueJ0 = jBase(nu0)
  if (trueJ0 === 0 || f0 === 0) return besselJSeries(nu, x)
  return fm * (trueJ0 / f0)
}

/** Exact Y_0(x) and Y_1(x) for 0 < x <= 15 via DLMF 10.8.1 series. */
function besselY01Small(x: number): [number, number] {
  const halfX = 0.5 * x
  const x24 = halfX * halfX
  const lnHalfX = Math.log(halfX)

  // Y0(x) = (2/pi)*(ln(x/2) + gamma)*J0(x) + (2/pi)*sum_{k=1}^inf (-1)^{k-1} H_k (x^2/4)^k / (k!)^2
  let j0 = 1, y0Sum = 0, term0 = 1, Hk = 0
  for (let k = 1; k <= 65; k++) {
    term0 *= -x24 / (k * k)
    Hk += 1 / k
    j0 += term0
    const yTerm = -term0 * Hk
    y0Sum += yTerm
    if (Math.abs(term0) < 1e-16 && Math.abs(yTerm) < 1e-16) break
  }
  const Y0 = (2 / Math.PI) * ((lnHalfX + EULER_GAMMA) * j0 + y0Sum)

  // Y1(x) = -2/(pi*x) + (2/pi)*ln(x/2)*J1(x) - (x/(2*pi))*sum_{k=0}^inf (-1)^k (psi(k+1)+psi(k+2)) (x^2/4)^k / (k!(k+1)!)
  let j1Sum = 1, term1 = 1
  let psi1 = -EULER_GAMMA, psi2 = -EULER_GAMMA + 1
  let y1Sum = psi1 + psi2
  for (let k = 1; k <= 65; k++) {
    term1 *= -x24 / (k * (k + 1))
    psi1 += 1 / k
    psi2 += 1 / (k + 1)
    j1Sum += term1
    const yTerm = term1 * (psi1 + psi2)
    y1Sum += yTerm
    if (Math.abs(term1) < 1e-16 && Math.abs(yTerm) < 1e-16) break
  }
  const J1 = halfX * j1Sum
  const Y1 = -2 / (Math.PI * x) + (2 / Math.PI) * lnHalfX * J1 - (x / (2 * Math.PI)) * y1Sum
  return [Y0, Y1]
}

function besselY(nu: number, x: number): number {
  if (Number.isNaN(nu) || Number.isNaN(x) || x < 0) return NaN
  if (x === 0) return -Infinity
  if (!Number.isFinite(x)) return 0
  if (nu < 0 && Number.isInteger(nu)) {
    const n = -nu
    return (n % 2 === 1 ? -1 : 1) * besselY(n, x)
  }
  if (nu < 0) {
    // Y_{-nu}(x) = Y_nu(x)*cos(nu*pi) + J_nu(x)*sin(nu*pi) for pos = -nu
    const pos = -nu
    return besselY(pos, x) * Math.cos(pos * Math.PI) + besselJ(pos, x) * Math.sin(pos * Math.PI)
  }

  const m = Math.floor(nu)
  const nu0 = nu - m
  let ym1: number, y0: number
  if (nu0 === 0) {
    if (x <= 15) [ym1, y0] = besselY01Small(x)
    else {
      ym1 = hankelJY(0, x)[1]
      y0 = hankelJY(1, x)[1]
    }
  } else {
    const baseY = (order: number) => {
      if (x > 15) return hankelJY(order, x)[1]
      const s = Math.sin(order * Math.PI), c = Math.cos(order * Math.PI)
      if (Math.abs(s) > 1e-5) return (besselJSeries(order, x) * c - besselJSeries(-order, x)) / s
      // Finite-difference around integer order if order is tiny-close to integer
      const h = 1e-6, nNear = Math.round(order)
      const yp = (besselJSeries(nNear + h, x) * Math.cos((nNear + h) * Math.PI) - besselJSeries(-(nNear + h), x)) / Math.sin((nNear + h) * Math.PI)
      const ym = (besselJSeries(nNear - h, x) * Math.cos((nNear - h) * Math.PI) - besselJSeries(-(nNear - h), x)) / Math.sin((nNear - h) * Math.PI)
      return 0.5 * (yp + ym) + (order - nNear) * (yp - ym) / (2 * h)
    }
    ym1 = baseY(nu0)
    if (m === 0) return ym1
    y0 = baseY(nu0 + 1)
  }

  if (m === 0) return ym1
  if (m === 1) return y0
  // Upward recurrence is unconditionally stable for Y_nu for ALL x > 0!
  for (let k = 1; k < m; k++) {
    const yp1 = (2 * (nu0 + k) / x) * y0 - ym1
    ym1 = y0
    y0 = yp1
  }
  return y0
}

/** Modified Bessel function of the first kind I_nu(x). */
function besselI(nu: number, x: number): number {
  if (Number.isNaN(nu) || Number.isNaN(x)) return NaN
  if (x === 0) {
    if (nu === 0) return 1
    if (nu > 0 || Number.isInteger(nu)) return 0
    return Infinity
  }
  const isIntNu = Number.isInteger(nu)
  if (x < 0) {
    if (!isIntNu) return NaN
    return (Math.abs(nu) % 2 === 1 ? -1 : 1) * besselI(nu, -x)
  }
  if (nu < 0 && isIntNu) return besselI(-nu, x)
  if (!Number.isFinite(x)) return Infinity

  // For x <= 40 + 0.5*|nu|, the power series has purely positive terms (when nu > -1),
  // so there is ZERO cancellation!
  if (x <= 40 || nu < 0) {
    const halfX = 0.5 * x
    const x24 = halfX * halfX
    // Use log-gamma to avoid overflow when nu is large
    let term: number
    if (nu >= 0) {
      term = Math.exp(nu * Math.log(halfX) - gammaln(nu + 1))
    } else {
      term = Math.pow(halfX, nu) / gamma(nu + 1)
    }
    let sum = term
    for (let k = 1; k <= 150; k++) {
      const denom = k * (nu + k)
      if (denom === 0) break
      term *= x24 / denom
      sum += term
      if (Math.abs(term) <= 1e-16 * Math.abs(sum)) break
    }
    return sum
  }

  // Large positive x > 40: Hankel asymptotic expansion for I_nu(x)
  const mu = 4 * nu * nu
  let sum = 1, term = 1
  for (let k = 1; k <= 40; k++) {
    const next = -term * (mu - (2 * k - 1) * (2 * k - 1)) / (8 * k * x)
    if (Math.abs(next) > Math.abs(term) && k > 2) break
    term = next
    sum += term
    if (Math.abs(term) < 1e-16) break
  }
  return (Math.exp(x) / Math.sqrt(2 * Math.PI * x)) * sum
}

/** Modified Bessel function of the second kind K_nu(x). */
function besselK(nu: number, x: number): number {
  if (Number.isNaN(nu) || Number.isNaN(x) || x < 0) return NaN
  if (x === 0) return Infinity
  if (!Number.isFinite(x)) return 0
  const anu = Math.abs(nu) // K_{-nu}(x) === K_nu(x)
  const m = Math.floor(anu)
  const nu0 = anu - m

  const kBase = (order: number): number => {
    if (x >= 1.5) {
      // Doubly-exponentially decaying analytic integral K_v(x) = int_0^inf exp(-x*cosh(t))*cosh(v*t) dt.
      // Composite trapezoidal rule with h = 0.08 achieves full 16-digit IEEE-754 precision!
      const h = 0.08
      let sum = 0.5 * Math.exp(-x)
      for (let j = 1; j <= 100; j++) {
        const t = j * h
        const arg = -x * Math.cosh(t)
        if (arg < -710) break
        const val = Math.exp(arg) * Math.cosh(order * t)
        sum += val
        if (val < 1e-17 * sum) break
      }
      return h * sum
    }
    // Small x < 1.5: exact series / Wronskian
    if (order === 0) {
      const halfX = 0.5 * x, x24 = halfX * halfX
      let i0 = 1, k0Sum = 0, term = 1, Hk = 0
      for (let k = 1; k <= 40; k++) {
        term *= x24 / (k * k)
        Hk += 1 / k
        i0 += term
        k0Sum += term * Hk
        if (term < 1e-16) break
      }
      return -(Math.log(halfX) + EULER_GAMMA) * i0 + k0Sum
    }
    if (order === 1) {
      const k0 = kBase(0)
      const i0 = besselI(0, x), i1 = besselI(1, x)
      return (1 / x - i1 * k0) / i0 // exact Wronskian I0*K1 + I1*K0 = 1/x
    }
    const s = Math.sin(order * Math.PI)
    if (Math.abs(s) > 1e-5) {
      return (Math.PI / (2 * s)) * (besselI(-order, x) - besselI(order, x))
    }
    const h = 1e-6, nNear = Math.round(order)
    const kp = (Math.PI / (2 * Math.sin((nNear + h) * Math.PI))) * (besselI(-(nNear + h), x) - besselI(nNear + h, x))
    const km = (Math.PI / (2 * Math.sin((nNear - h) * Math.PI))) * (besselI(-(nNear - h), x) - besselI(nNear - h, x))
    return 0.5 * (kp + km) + (order - nNear) * (kp - km) / (2 * h)
  }

  let km1 = kBase(nu0)
  if (m === 0) return km1
  let k0 = kBase(nu0 + 1)
  if (m === 1) return k0
  // Upward recurrence is positive-term and unconditionally stable for K_nu!
  for (let k = 1; k < m; k++) {
    const kp1 = (2 * (nu0 + k) / x) * k0 + km1
    km1 = k0
    k0 = kp1
  }
  return k0
}

reg('besselj', (a) => {
  const nu = num(a[0])
  return applyElem(a[1], x => besselJ(nu, x))
})

// Normal distribution
reg('normpdf', (a) => {
  const mu = a.length > 1 ? num(a[1]) : 0
  const sigma = a.length > 2 ? num(a[2]) : 1
  return applyElem(a[0], x => Math.exp(-0.5 * ((x - mu) / sigma) ** 2) / (sigma * Math.sqrt(2 * Math.PI)))
})

reg('normcdf', (a) => {
  const mu = a.length > 1 ? num(a[1]) : 0
  const sigma = a.length > 2 ? num(a[2]) : 1
  return applyElem(a[0], x => 0.5 * (1 + erf((x - mu) / (sigma * Math.sqrt(2)))))
})

reg('norminv', (a) => {
  const mu = a.length > 1 ? num(a[1]) : 0
  const sigma = a.length > 2 ? num(a[2]) : 1
  return applyElem(a[0], p => {
    // Rational approximation
    if (p <= 0) return -Infinity; if (p >= 1) return Infinity
    const t = p < 0.5 ? Math.sqrt(-2 * Math.log(p)) : Math.sqrt(-2 * Math.log(1 - p))
    const c = [2.515517, 0.802853, 0.010328]
    const d = [1.432788, 0.189269, 0.001308]
    let x = t - (c[0] + c[1] * t + c[2] * t * t) / (1 + d[0] * t + d[1] * t * t + d[2] * t * t * t)
    if (p < 0.5) x = -x
    return mu + sigma * x
  })
})

// ═══════════════════════════════════════════════════════════════
// Linear Algebra (extended)
// ═══════════════════════════════════════════════════════════════

reg('eig', (a, interp) => {
  const m = mat(a[0])
  if (m.rows !== m.cols) throw new RuntimeError('eig requires square matrix')
  if (interp.getNargout() >= 2) return interp.callBuiltin('eig_full', a)
  return Value.fromMatrix(eigDecomp(m, false).values)
})

reg('svd', (a, interp) => {
  if (interp.getNargout() >= 2) return interp.callBuiltin('svd_full', a)
  const m = mat(a[0])
  const { s } = svdDecomp(m)
  return Value.fromMatrix(new Matrix(s.length, 1, s))
})

reg('cond', (a) => {
  const m = mat(a[0])
  if (m.numel() === 0) return Value.fromScalar(0)
  const pArg = a.length > 1 ? a[1] : null
  const p = pArg ? (pArg.isString() ? pArg.string().toLowerCase() : num(pArg)) : 2
  if (p === 2 || p === '2') {
    const { s } = svdDecomp(m)
    if (s.length === 0) return Value.fromScalar(0)
    const maxSv = s[0]
    const minSv = s[s.length - 1]
    if (maxSv === 0) return Value.fromScalar(Infinity)
    if (m.rows !== m.cols && s.length < Math.max(m.rows, m.cols)) {
      // Rectangular full-column/row rank condition number = sigma_max / sigma_min(k)
      return Value.fromScalar(minSv > 0 ? maxSv / minSv : Infinity)
    }
    return Value.fromScalar(minSv > 0 ? maxSv / minSv : Infinity)
  }
  if (m.rows !== m.cols) throw new RuntimeError('cond(A, p) for p ~= 2 requires a square matrix')
  const normP: number | string = (p === 'inf') ? Infinity : p
  const nA = matrixNorm(m, normP)
  try {
    const invA = m.inv()
    return Value.fromScalar(nA * matrixNorm(invA, normP))
  } catch {
    return Value.fromScalar(Infinity)
  }
})

reg('rcond', (a, interp) => {
  const c = interp.callBuiltin('cond', [a[0], Value.fromScalar(1)])
  const cv = c.toScalar()
  return Value.fromScalar(cv > 0 && isFinite(cv) ? 1 / cv : 0)
})

reg('pinv', (a) => {
  const m = mat(a[0])
  const tol = a.length > 1 ? num(a[1]) : undefined
  return Value.fromMatrix(pinvMatrix(m, tol))
})

// null_space: real implementation lives in advanced.ts (SVD-based). The
// scientific registry is consulted first, so no placeholder may live here.

reg('linsolve', (a, interp) => {
  const A = mat(a[0]), b = mat(a[1])
  const solved = mldivide(A, b)
  if (solved.warning) interp.print('Warning: ' + solved.warning + '\n')
  return Value.fromMatrix(solved.x)
})

reg('lu', (a, interp) => {
  const A = mat(a[0])
  const { L, Lperm, U, P } = luDecomp(A)
  if (interp.getNargout() >= 3) {
    return Value.fromCell({ rows: 1, cols: 3, data: [Value.fromMatrix(L), Value.fromMatrix(U), Value.fromMatrix(P)] })
  }
  return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(Lperm), Value.fromMatrix(U)] })
})

reg('chol', (a) => {
  const A = mat(a[0])
  const flag = a.length > 1 && a[1].isString() ? a[1].string().toLowerCase() : 'upper'
  if (flag !== 'upper' && flag !== 'lower') {
    throw new RuntimeError(`chol: unknown option '${flag}' (expected 'upper' or 'lower')`)
  }
  return Value.fromMatrix(cholDecomp(A, flag === 'upper'))
})

reg('qr', (a) => {
  const A = mat(a[0])
  const { Q, R } = householderQR(A)
  return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(Q), Value.fromMatrix(R)] })
})

// ═══════════════════════════════════════════════════════════════
// Optimization (fminsearch - Nelder-Mead)
// ═══════════════════════════════════════════════════════════════

reg('fminsearch', (a, interp) => {
  const fh = a[0].funcHandle()
  const x0 = [...mat(a[1]).data]
  const n = x0.length
  const callF = (x: number[]): number => interp.callFuncHandle(fh, [Value.fromMatrix(new Matrix(1, n, x))]).toScalar()

  // Nelder-Mead simplex
  const simplex: { x: number[]; f: number }[] = []
  simplex.push({ x: [...x0], f: callF(x0) })
  for (let i = 0; i < n; i++) {
    const p = [...x0]; p[i] += 0.05 * Math.max(Math.abs(p[i]), 1)
    simplex.push({ x: p, f: callF(p) })
  }

  for (let iter = 0; iter < 2000; iter++) {
    simplex.sort((a, b) => a.f - b.f)
    // Converge on BOTH function spread and simplex size — f-spread alone
    // terminates early when vertices straddle the minimum symmetrically.
    const fConverged = Math.abs(simplex[n].f - simplex[0].f) < 1e-12 * (1 + Math.abs(simplex[0].f))
    let diam = 0
    for (let i = 1; i <= n; i++)
      for (let j = 0; j < n; j++)
        diam = Math.max(diam, Math.abs(simplex[i].x[j] - simplex[0].x[j]))
    if (fConverged && diam < 1e-8 * (1 + Math.abs(simplex[0].x.reduce((s, v) => s + Math.abs(v), 0)))) break

    // Centroid (excluding worst)
    const c = new Array(n).fill(0)
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += simplex[i].x[j]
    for (let j = 0; j < n; j++) c[j] /= n

    // Reflection
    const worst = simplex[n].x
    const xr = c.map((v, j) => 2 * v - worst[j])
    const fr = callF(xr)

    if (fr < simplex[0].f) {
      const xe = c.map((v, j) => 3 * v - 2 * worst[j])
      const fe = callF(xe)
      simplex[n] = fe < fr ? { x: xe, f: fe } : { x: xr, f: fr }
    } else if (fr < simplex[n - 1].f) {
      simplex[n] = { x: xr, f: fr }
    } else {
      const xc = c.map((v, j) => 0.5 * (v + worst[j]))
      const fc = callF(xc)
      if (fc < simplex[n].f) {
        simplex[n] = { x: xc, f: fc }
      } else {
        for (let i = 1; i <= n; i++) {
          simplex[i].x = simplex[i].x.map((v, j) => 0.5 * (v + simplex[0].x[j]))
          simplex[i].f = callF(simplex[i].x)
        }
      }
    }
  }

  simplex.sort((a, b) => a.f - b.f)
  return Value.fromMatrix(new Matrix(1, n, simplex[0].x))
})

// fzero - scalar root finding via true Brent's method + validated bracketing
function brentZero(f: (x: number) => number, aInit: number, bInit: number, faInit: number, fbInit: number): number {
  const EPS = 2.220446049250313e-16
  let a = aInit, b = bInit, fa = faInit, fb = fbInit
  if (fa === 0) return a
  if (fb === 0) return b
  let c = a, fc = fa
  let d = b - a, e = d

  for (let iter = 0; iter < 150; iter++) {
    if ((fb > 0 && fc > 0) || (fb < 0 && fc < 0)) {
      c = a; fc = fa
      d = b - a; e = d
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b; b = c; c = a
      fa = fb; fb = fc; fc = fa
    }
    const tol = 2 * EPS * Math.abs(b) + 1e-15
    const xm = 0.5 * (c - b)
    if (Math.abs(xm) <= tol || fb === 0) return b

    if (Math.abs(e) >= tol && Math.abs(fa) > Math.abs(fb)) {
      let p: number, q: number
      const s = fb / fa
      if (a === c) {
        // Secant interpolation
        p = 2 * xm * s
        q = 1 - s
      } else {
        // Inverse quadratic interpolation
        q = fa / fc
        const r = fb / fc
        p = s * (2 * xm * q * (q - r) - (b - a) * (r - 1))
        q = (q - 1) * (r - 1) * (s - 1)
      }
      if (p > 0) q = -q
      p = Math.abs(p)
      const min1 = 3 * xm * q - Math.abs(tol * q)
      const min2 = Math.abs(e * q)
      if (2 * p < (min1 < min2 ? min1 : min2)) {
        e = d
        d = p / q
      } else {
        d = xm
        e = d
      }
    } else {
      d = xm
      e = d
    }
    a = b
    fa = fb
    if (Math.abs(d) > tol) b += d
    else b += xm >= 0 ? tol : -tol
    fb = f(b)
    if (!Number.isFinite(fb)) throw new RuntimeError('fzero: encountered non-finite function value during search')
  }
  return b
}

reg('fzero', (a, interp) => {
  const fh = a[0].funcHandle()
  const arg1 = mat(a[1])
  const callF = (x: number) => interp.callFuncHandle(fh, [Value.fromScalar(x)]).toScalar()

  // Case 1: explicit 2-element bracket [a, b]
  if (arg1.numel() === 2) {
    const lo = arg1.data[0], hi = arg1.data[1]
    const flo = callF(lo), fhi = callF(hi)
    if (!Number.isFinite(flo) || !Number.isFinite(fhi)) {
      throw new RuntimeError('fzero: function values at interval endpoints must be finite')
    }
    if (flo === 0) return Value.fromScalar(lo)
    if (fhi === 0) return Value.fromScalar(hi)
    if ((flo > 0 && fhi > 0) || (flo < 0 && fhi < 0)) {
      throw new RuntimeError('fzero: function values at interval endpoints must differ in sign')
    }
    return Value.fromScalar(brentZero(callF, lo, hi, flo, fhi))
  }

  if (arg1.numel() !== 1) {
    throw new RuntimeError('fzero: second argument must be a scalar initial guess x0 or 2-element interval [a, b]')
  }

  // Case 2: scalar initial guess x0 — geometric outward bracket expansion around x0
  const x0 = arg1.data[0]
  const fx0 = callF(x0)
  if (!Number.isFinite(fx0)) throw new RuntimeError('fzero: function value at initial guess must be finite')
  if (fx0 === 0) return Value.fromScalar(x0)

  let dx = x0 !== 0 ? Math.abs(x0) / 50 : 0.02
  let prevLeft = x0, fPrevLeft = fx0
  let prevRight = x0, fPrevRight = fx0

  for (let iter = 0; iter < 110; iter++) {
    const right = x0 + dx
    const fRight = callF(right)
    if (Number.isFinite(fRight)) {
      if (fRight === 0) return Value.fromScalar(right)
      if ((fPrevRight > 0 && fRight < 0) || (fPrevRight < 0 && fRight > 0)) {
        return Value.fromScalar(brentZero(callF, prevRight, right, fPrevRight, fRight))
      }
      prevRight = right
      fPrevRight = fRight
    }

    const left = x0 - dx
    const fLeft = callF(left)
    if (Number.isFinite(fLeft)) {
      if (fLeft === 0) return Value.fromScalar(left)
      if ((fLeft > 0 && fPrevLeft < 0) || (fLeft < 0 && fPrevLeft > 0)) {
        return Value.fromScalar(brentZero(callF, left, prevLeft, fLeft, fPrevLeft))
      }
      prevLeft = left
      fPrevLeft = fLeft
    }

    dx *= Math.SQRT2
  }

  throw new RuntimeError('fzero: could not find an interval with a sign change around initial guess')
})

// ═══════════════════════════════════════════════════════════════
// Utility helpers
// ═══════════════════════════════════════════════════════════════

reg('unique', (a) => {
  const m = mat(a[0])
  const u = [...new Set(m.data)].sort((a, b) => a - b)
  return Value.fromMatrix(new Matrix(1, u.length, u))
})

reg('union', (a) => {
  const m1 = mat(a[0]).data, m2 = mat(a[1]).data
  const u = [...new Set([...m1, ...m2])].sort((a, b) => a - b)
  return Value.fromMatrix(new Matrix(1, u.length, u))
})

reg('intersect', (a) => {
  const s1 = new Set(mat(a[0]).data), s2 = new Set(mat(a[1]).data)
  const u = [...s1].filter(v => s2.has(v)).sort((a, b) => a - b)
  return Value.fromMatrix(new Matrix(1, u.length, u))
})

// readcsv(text) - parse CSV string into matrix (comma or tab separated, numeric only)
reg('readcsv', (a) => {
  const text = a[0].string()
  // Support optional 2nd arg: 'header' to skip first line, or number of header lines
  let headerLines = 0
  if (a.length > 1) {
    if (a[1].isString() && a[1].string().toLowerCase() === 'header') headerLines = 1
    else if (a[1].isMatrix()) headerLines = Math.floor(mat(a[1]).data[0]) || 0
  }
  const lines = text.split(/\r?\n/)
  const dataLines = lines.filter(l => l.trim()).slice(headerLines)
  if (dataLines.length === 0) return Value.fromMatrix(new Matrix(0, 0))
  // Simple CSV parser supporting quotes and commas
  function parseCSVLine(line: string): (number | null)[] {
    const out: (number | null)[] = []
    let cur = '', inQ = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') { inQ = !inQ; continue }
      if ((ch === ',' || ch === '\t') && !inQ) {
        const t = cur.trim()
        out.push(t === '' || t.toLowerCase() === 'nan' || t.toLowerCase() === 'na' ? NaN : (isNaN(parseFloat(t)) ? NaN : parseFloat(t)))
        cur = ''
      } else cur += ch
    }
    const t = cur.trim()
    out.push(t === '' || t.toLowerCase() === 'nan' || t.toLowerCase() === 'na' ? NaN : (isNaN(parseFloat(t)) ? NaN : parseFloat(t)))
    return out
  }
  const rows = dataLines.map(parseCSVLine)
  const cols = Math.max(1, ...rows.map(r => r.length))
  const out = new Matrix(rows.length, cols)
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < cols; c++) {
      const v = rows[r][c]
      out.set(r, c, (v === null || v === undefined || Number.isNaN(v)) ? NaN : v)
    }
  }
  return Value.fromMatrix(out)
})

// writematrix(A) - return CSV string; writematrix(A, filename) - trigger download in browser
reg('writematrix', (a, interp) => {
  const m = mat(a[0])
  const lines: string[] = []
  for (let r = 0; r < m.rows; r++) {
    const row = []
    for (let c = 0; c < m.cols; c++) row.push(String(m.get(r, c)))
    lines.push(row.join(','))
  }
  const csv = lines.join('\n')
  if (a.length >= 2 && a[1].isString()) {
    const filename = a[1].string() || 'data.csv'
    interp.requestDownload(filename.endsWith('.csv') ? filename : filename + '.csv', 'text/csv', csv)
  }
  return Value.fromString(csv)
})

reg('writecsv', (a, interp) => (getScientificBuiltin('writematrix')!)(a, interp))

// readtable lite: treat first line as headers if 'header' or auto-detect non-numeric
reg('readtable', (a) => {
  if (!a[0] || !a[0].isString()) throw new RuntimeError('readtable: csv text required')
  const text = a[0].string()
  const lines = text.trim().split(/\r?\n/).filter(l => l.trim())
  if (lines.length === 0) return Value.fromStruct({})
  // parse with our csv logic
  const rows = lines.map((ln) => {
    // reuse readcsv logic by calling it would be circular; simple split with quote handling
    const out: string[] = []; let cur = '', inQ = false
    for (let i = 0; i < ln.length; i++) {
      const ch = ln[i]
      if (ch === '"') { inQ = !inQ; continue }
      if ((ch === ',' || ch === '\t') && !inQ) { out.push(cur.trim()); cur = '' }
      else cur += ch
    }
    out.push(cur.trim())
    return out
  })
  let hasHeader: boolean
  if (a.length > 1 && a[1] !== undefined) {
    if (a[1].isString()) {
      const flag = a[1].string().toLowerCase()
      hasHeader = flag === 'header' || flag === 'true'
    } else {
      hasHeader = a[1].toBool()
    }
  } else {
    // Auto-detect header row: true iff at least one cell in rows[0] is non-empty and non-numeric (excluding NaN/NA)
    hasHeader = rows[0].some(cell => {
      const t = cell.trim()
      if (t === '') return false
      const low = t.toLowerCase()
      if (low === 'nan' || low === 'na' || low === 'inf' || low === '-inf') return false
      return Number.isNaN(Number(t))
    })
  }
  let headers: string[] = []
  let start = 0
  if (hasHeader && rows.length > 0) {
    headers = rows[0]
    start = 1
  } else {
    headers = rows[0].map((_, i) => 'Var' + (i + 1))
  }
  const dataRows = rows.slice(start)
  const n = Math.max(0, ...dataRows.map(r => r.length))
  const s: any = {}
  for (let c = 0; c < headers.length; c++) {
    const key = headers[c] || ('Var' + (c + 1))
    const col: number[] = []
    for (const r of dataRows) {
      const v = (r[c] ?? '').trim()
      col.push(v === '' || v.toLowerCase() === 'nan' ? NaN : (isNaN(parseFloat(v)) ? NaN : parseFloat(v)))
    }
    s[key] = Value.fromMatrix(new Matrix(col.length, 1, col))
  }
  return Value.fromStruct(s)
})

reg('writetable', (a, interp) => {
  // Accept struct of column vectors; write CSV with headers
  if (!a[0] || !a[0].isStruct()) throw new RuntimeError('writetable: struct expected')
  // also guard empty struct case handled below
  const s = a[0].struct()
  const keys = Object.keys(s)
  const lens = keys.map(k => s[k].isMatrix() ? s[k].matrix().numel() : 0)
  const N = Math.max(0, ...lens)
  const lines: string[] = []
  lines.push(keys.join(','))
  for (let i = 0; i < N; i++) {
    const row = keys.map(k => {
      const m = s[k].isMatrix() ? s[k].matrix() : null
      const v = m ? m.data[Math.min(i, m.numel() - 1)] : ''
      return String(v)
    })
    lines.push(row.join(','))
  }
  const csv = lines.join('\n')
  if (a.length > 1 && a[1].isString()) {
    const fn = a[1].string() || 'table.csv'
    interp.requestDownload(fn.endsWith('.csv') ? fn : fn + '.csv', 'text/csv', csv)
  }
  return Value.fromString(csv)
})

// load/save lite using JSON (browser download for save)
reg('save', (a, interp) => {
  // save('file.mat', 'var1', 'var2', ...) or save('file.mat') saves all
  // Serialize known variables from current env
  const env = interp.currentEnv()
  const names: string[] = (env as any).variableNames ? (env as any).variableNames() : []
  const snap: any = {}
  for (const nm of names) {
    try {
      const v = (env as any).get ? (env as any).get(nm) : null
      if (v && v.isMatrix && v.isMatrix()) snap[nm] = { rows: v.matrix().rows, cols: v.matrix().cols, data: [...v.matrix().data] }
      else if (v && v.isString && v.isString()) snap[nm] = v.string()
      else snap[nm] = v ? v.display ? v.display(nm).trim() : String(nm) : null
    } catch {}
  }
  const json = JSON.stringify(snap)
  const name = a.length > 0 && a[0].isString() ? a[0].string() : 'workspace.mat.json'
  interp.requestDownload(name, 'application/json', json)
  return Value.fromString(json)
})

reg('load', (a) => {
  // load('json string or assume preloaded'); for browser demo accept json string
  if (!a[0] || !a[0].isString()) throw new RuntimeError('load: json string required')
  let txt = a[0].isString() ? a[0].string() : ''
  try {
    const obj = JSON.parse(txt)
    // Convert plain numbers/objects to Values best-effort (return struct)
    const toVal = (v: any): Value => {
      if (typeof v === 'number') return Value.fromScalar(v)
      if (Array.isArray(v)) return Value.fromMatrix(new Matrix(1, v.length, v))
      if (v && typeof v === 'object') {
        const s: any = {}
        for (const k of Object.keys(v)) s[k] = toVal(v[k])
        return Value.fromStruct(s)
      }
      return Value.fromString(String(v))
    }
    return toVal(obj)
  } catch {
    return Value.fromString(txt)
  }
})

reg('setdiff', (a) => {
  const s2 = new Set(mat(a[1]).data)
  const u = mat(a[0]).data.filter(v => !s2.has(v))
  return Value.fromMatrix(new Matrix(1, u.length, [...new Set(u)].sort((a, b) => a - b)))
})

reg('ismember', (a) => {
  const s = new Set(mat(a[1]).data)
  const m = mat(a[0])
  return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map(v => s.has(v) ? 1 : 0)))
})

reg('fliplr', (a) => {
  const m = mat(a[0])
  const r = new Matrix(m.rows, m.cols)
  for (let i = 0; i < m.rows; i++) for (let j = 0; j < m.cols; j++) r.set(i, m.cols - 1 - j, m.get(i, j))
  return Value.fromMatrix(r)
})

reg('flipud', (a) => {
  const m = mat(a[0])
  const r = new Matrix(m.rows, m.cols)
  for (let i = 0; i < m.rows; i++) for (let j = 0; j < m.cols; j++) r.set(m.rows - 1 - i, j, m.get(i, j))
  return Value.fromMatrix(r)
})

reg('rot90', (a) => {
  const m = mat(a[0]), k = a.length > 1 ? ((num(a[1]) % 4) + 4) % 4 : 1
  let r = m
  for (let i = 0; i < k; i++) {
    const t = new Matrix(r.cols, r.rows)
    for (let ri = 0; ri < r.rows; ri++) for (let ci = 0; ci < r.cols; ci++) t.set(r.cols - 1 - ci, ri, r.get(ri, ci))
    r = t
  }
  return Value.fromMatrix(r)
})

reg('kron', (a) => {
  const A = mat(a[0]), B = mat(a[1])
  const m = A.rows * B.rows, n = A.cols * B.cols
  const R = new Matrix(m, n)
  for (let i = 0; i < A.rows; i++)
    for (let j = 0; j < A.cols; j++)
      for (let p = 0; p < B.rows; p++)
        for (let q = 0; q < B.cols; q++)
          R.set(i * B.rows + p, j * B.cols + q, A.get(i, j) * B.get(p, q))
  return Value.fromMatrix(R)
})

reg('triu', (a) => {
  const m = mat(a[0]).clone(), k = a.length > 1 ? num(a[1]) : 0
  for (let r = 0; r < m.rows; r++) for (let c = 0; c < Math.min(r + k, m.cols); c++) m.set(r, c, 0)
  return Value.fromMatrix(m)
})

reg('tril', (a) => {
  const m = mat(a[0]).clone(), k = a.length > 1 ? num(a[1]) : 0
  for (let r = 0; r < m.rows; r++) for (let c = Math.max(r + k + 1, 0); c < m.cols; c++) m.set(r, c, 0)
  return Value.fromMatrix(m)
})

reg('magic', (a) => {
  const n = Math.floor(num(a[0]))
  if (n < 1) throw new RuntimeError('magic: n must be >= 1')
  if (n === 1) return Value.fromScalar(1)
  if (n === 2) return Value.fromMatrix(new Matrix(2, 2, [1, 3, 4, 2])) // no true 2x2 magic square exists; MATLAB returns this
  if (n % 2 === 1) {
    // Odd order: siamese method
    const m = Matrix.zeros(n, n)
    let r = 0, c = Math.floor(n / 2)
    for (let i = 1; i <= n * n; i++) {
      m.set(r, c, i); const nr = (r - 1 + n) % n, nc = (c + 1) % n
      if (m.get(nr, nc) !== 0) r = (r + 1) % n; else { r = nr; c = nc }
    }
    return Value.fromMatrix(m)
  }
  if (n % 4 === 0) {
    // Doubly-even: fill sequentially, then complement cells where
    // (r mod 4, c mod 4) lies on the main/anti block diagonals
    const m = Matrix.zeros(n, n)
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const v = r * n + c + 1
      const rm = r % 4, cm = c % 4
      const onPattern = (rm === cm) || (rm + cm === 3)
      m.set(r, c, onPattern ? n * n + 1 - v : v)
    }
    return Value.fromMatrix(m)
  }
  // Singly-even (n = 4k+2): LUX method built on the odd magic square of size n/2
  const half = n / 2
  const odd = Matrix.zeros(half, half)
  {
    let r = 0, c = Math.floor(half / 2)
    for (let i = 1; i <= half * half; i++) {
      odd.set(r, c, i); const nr = (r - 1 + half) % half, nc = (c + 1) % half
      if (odd.get(nr, nc) !== 0) r = (r + 1) % half; else { r = nr; c = nc }
    }
  }
  const m = Matrix.zeros(n, n)
  const k = (n - 2) / 4
  for (let r = 0; r < half; r++) {
    for (let c = 0; c < half; c++) {
      const base = (odd.get(r, c) - 1) * 4
      // L for rows < k, U for row k (except center swap), X for rows > k+1
      let kind: 'L' | 'U' | 'X'
      if (r < k) kind = 'L'
      else if (r === k) kind = c === Math.floor(half / 2) ? 'U' : 'L'
      else if (r === k + 1) kind = c === Math.floor(half / 2) ? 'L' : 'U'
      else kind = 'X'
      // L: 4 1 / 2 3   U: 1 4 / 2 3   X: 1 4 / 3 2
      const quad = kind === 'L' ? [4, 1, 2, 3] : kind === 'U' ? [1, 4, 2, 3] : [1, 4, 3, 2]
      m.set(2 * r, 2 * c, base + quad[0])
      m.set(2 * r, 2 * c + 1, base + quad[1])
      m.set(2 * r + 1, 2 * c, base + quad[2])
      m.set(2 * r + 1, 2 * c + 1, base + quad[3])
    }
  }
  return Value.fromMatrix(m)
})

reg('vander', (a) => {
  const v = mat(a[0]).data, n = a.length > 1 ? num(a[1]) : v.length
  const m = new Matrix(v.length, n)
  for (let i = 0; i < v.length; i++) for (let j = 0; j < n; j++) m.set(i, j, Math.pow(v[i], n - 1 - j))
  return Value.fromMatrix(m)
})

reg('logspace', (a) => {
  const a0 = num(a[0]), b0 = num(a[1]), n = a.length > 2 ? num(a[2]) : 50
  const result = new Array(n)
  for (let i = 0; i < n; i++) result[i] = Math.pow(10, a0 + i * (b0 - a0) / (n - 1))
  return Value.fromMatrix(new Matrix(1, n, result))
})

reg('meshgrid', (a) => {
  const x = mat(a[0]).data, y = a.length > 1 ? mat(a[1]).data : mat(a[0]).data // meshgrid(x) == meshgrid(x, x)
  const X = new Matrix(y.length, x.length)
  const Y = new Matrix(y.length, x.length)
  for (let r = 0; r < y.length; r++) for (let c = 0; c < x.length; c++) { X.set(r, c, x[c]); Y.set(r, c, y[r]) }
  return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(X), Value.fromMatrix(Y)] })
})

// ═══════════════════════════════════════════════════════════════
// QUICK-WIN: Statistics & Random
// ═══════════════════════════════════════════════════════════════

function quantileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN
  const idx = p * (sorted.length - 1)
  const lo = Math.floor(idx), hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

reg('quantile', (a) => {
  if (!a[0]) throw new RuntimeError('quantile: x required')
  const data = [...mat(a[0]).data].filter(v => isFinite(v))
  data.sort((x, y) => x - y)
  const pm = mat(a.length > 1 ? a[1] : Value.fromScalar(0.5))
  for (let i = 0; i < pm.data.length; i++) {
    const pp = pm.data[i]
    if (Number.isNaN(pp) || pp < 0 || pp > 1) throw new RuntimeError('quantile: p must be in [0, 1]')
  }
  const qs = pm.data.map(pp => quantileSorted(data, pp))
  return Value.fromMatrix(new Matrix(pm.rows, pm.cols, qs))
})

reg('prctile', (a) => {
  if (!a[0]) throw new RuntimeError('prctile: x required')
  const data = [...mat(a[0]).data].filter(v => isFinite(v))
  data.sort((x, y) => x - y)
  const pm = mat(a.length > 1 ? a[1] : Value.fromScalar(50))
  for (let i = 0; i < pm.data.length; i++) {
    const pp = pm.data[i]
    if (Number.isNaN(pp) || pp < 0 || pp > 100) throw new RuntimeError('prctile: p must be in [0, 100]')
  }
  const qs = pm.data.map(pp => quantileSorted(data, pp / 100))
  return Value.fromMatrix(new Matrix(pm.rows, pm.cols, qs))
})

// ═══════════════════════════════════════════════════════════════
// QUICK-WIN: Signal processing additions
// ═══════════════════════════════════════════════════════════════

// Hilbert transform -> analytic signal (x + i*H(x))
reg('hilbert', (a) => {
  if (!a[0]) throw new RuntimeError('hilbert: x required')
  const m = mat(a[0])
  const n = m.numel()
  const re = [...m.data]
  const im0 = m.imag ? [...m.imag] : new Array(n).fill(0)
  // FFT(x)
  const [fR, fI] = fftReal(re, im0)
  // Double positive freqs, zero negative, keep DC/Nyquist
  const h = new Array(n).fill(0)
  if (n > 0) h[0] = 1
  if (n > 1) h[Math.floor(n / 2)] = 1
  for (let i = 1; i < Math.floor((n + 1) / 2); i++) h[i] = 2
  const yR = fR.map((v, i) => v * h[i])
  const yI = fI.map((v, i) => v * h[i])
  // IFFT
  const [oR, oI] = ifftReal(yR, yI)
  const out = new Matrix(m.rows, m.cols, oR)
  out.imag = oI
  return Value.fromMatrix(out)
})

// histcounts(x, nbins|edges) -> [counts, edges] cell when nargout>=2 else counts
reg('histcounts', (a, interp) => {
  if (!a[0]) throw new RuntimeError('histcounts: x required')
  const x = [...mat(a[0]).data].filter(v => isFinite(v))
  let edges: number[]
  if (a.length >= 2 && a[1].isMatrix() && mat(a[1]).numel() > 1) {
    edges = [...mat(a[1]).data]
  } else {
    const nb = a.length > 1 ? Math.max(1, Math.floor(num(a[1]))) : Math.max(1, Math.ceil(Math.sqrt(Math.max(1, x.length))))
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < x.length; i++) {
      if (x[i] < lo) lo = x[i]
      if (x[i] > hi) hi = x[i]
    }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1 }
    else if (lo === hi) { lo -= 0.5; hi += 0.5 }
    edges = Array.from({ length: nb + 1 }, (_, i) => lo + (hi - lo) * (i / nb))
  }
  const nb = edges.length - 1
  const counts = new Array<number>(nb).fill(0)
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    if (v < edges[0] || v > edges[nb]) continue
    if (v === edges[nb]) { counts[nb - 1]++; continue }
    let lo = 0, hi = nb - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (edges[mid + 1] <= v) lo = mid + 1
      else if (edges[mid] > v) hi = mid - 1
      else { counts[mid]++; break }
    }
  }
  const cvec = new Matrix(1, nb, counts)
  const evec = new Matrix(1, edges.length, edges)
  if (interp.getNargout() >= 2) return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(cvec), Value.fromMatrix(evec)] })
  return Value.fromMatrix(cvec)
})

// medfilt1(x, n)
reg('medfilt1', (a) => {
  if (!a[0]) throw new RuntimeError('medfilt1: x required')
  const x = [...mat(a[0]).data]
  const n = a.length > 1 ? Math.max(1, Math.floor(num(a[1]))) : 3
  const half = Math.floor(n / 2)
  const y = x.map((_, i) => {
    const win: number[] = []
    for (let k = -half; k <= half; k++) {
      const j = i + k
      if (j >= 0 && j < x.length) win.push(x[j])
    }
    win.sort((p, q) => p - q)
    return win[Math.floor(win.length / 2)] ?? x[i]
  })
  return Value.fromMatrix(new Matrix(1, y.length, y))
})

// sgolayfilt(x, order, framelen) - Savitzky-Golay via local poly fit (educational impl)
reg('sgolayfilt', (a) => {
  if (!a[0]) throw new RuntimeError('sgolayfilt: x required')
  const x = [...mat(a[0]).data]
  const order = a.length > 1 ? Math.floor(num(a[1])) : 1
  let framelen = Math.floor(num(a[2]))
  if (framelen % 2 === 0) framelen += 1 // must be odd
  framelen = Math.max(framelen, order + 2)
  const half = Math.floor(framelen / 2)
  // Precompute design matrix for centered window
  const out = x.slice()
  for (let i = 0; i < x.length; i++) {
    const xs: number[] = [], ys: number[] = []
    for (let k = -half; k <= half; k++) {
      const j = i + k
      if (j >= 0 && j < x.length) { xs.push(k); ys.push(x[j]) }
    }
    if (xs.length <= order) { out[i] = x[i]; continue }
    // Vandermonde for poly fit
    const m = xs.length, p = order + 1
    const A = new Matrix(m, p)
    for (let r = 0; r < m; r++) for (let c = 0; c < p; c++) A.set(r, c, Math.pow(xs[r], c))
    // (A'A)^-1 A' y , eval at 0 (center)
    const At = A.transpose()
    const AtA = At.mul(A)
    try {
      const coeffs = mldivide(A, new Matrix(m, 1, ys)).x
      out[i] = coeffs.data[0] // constant term is value at k=0 after centering
    } catch { out[i] = x[i] }
  }
  return Value.fromMatrix(new Matrix(1, out.length, out))
})

// ═══════════════════════════════════════════════════════════════
// QUICK-WIN: findpeaks with prominence/width
// Return pks (and locs when nargout>=2) as [pks, locs] cell or just pks
// ═══════════════════════════════════════════════════════════════

reg('findpeaks', (a, interp) => {
  if (!a[0]) throw new RuntimeError('findpeaks: x required')
  const y = [...mat(a[0]).data]
  // Options: 'MinPeakProminence', val; 'MinPeakWidth', val (samples); 'MinPeakDistance', val
  let minProm = 0, minWidth = 1, minDist = 1
  for (let i = 1; i < a.length; i += 2) {
    if (a[i] && a[i].isString()) {
      const key = a[i].string().toLowerCase()
      const val = a[i + 1] ? num(a[i + 1]) : 0
      if (key.includes('prom')) minProm = val
      else if (key.includes('width')) minWidth = Math.max(1, val)
      else if (key.includes('dist')) minDist = Math.max(1, val)
    }
  }
  // Simple peak detection: strict local max
  const peaks: { val: number; idx: number }[] = []
  for (let i = 1; i < y.length - 1; i++) {
    if (y[i] > y[i - 1] && y[i] > y[i + 1]) peaks.push({ val: y[i], idx: i + 1 }) // 1-based
  }
  // Compute crude prominence (height above nearest higher neighbor valley)
  function prominence(i0: number): number {
    const h = y[i0]
    // left valley
    let lv = h
    for (let j = i0 - 1; j >= 0; j--) { lv = Math.min(lv, y[j]); if (y[j] > h) break }
    // right valley
    let rv = h
    for (let j = i0 + 1; j < y.length; j++) { rv = Math.min(rv, y[j]); if (y[j] > h) break }
    return h - Math.max(lv, rv)
  }
  let kept = peaks.filter(p => prominence((p.idx - 1)) >= minProm)
  // Enforce min distance (greedy keep highest)
  kept.sort((a, b) => b.val - a.val)
  const final: typeof kept = []
  for (const p of kept) {
    if (final.every(q => Math.abs(q.idx - p.idx) >= minDist)) final.push(p)
  }
  final.sort((a, b) => a.idx - b.idx)
  // Width proxy: count samples above half-prominence around peak (very rough)
  // For demo we just return peaks; width can be added later if needed.
  const pks = final.map(p => p.val)
  const locs = final.map(p => p.idx)
  const wantLocs = interp.getNargout() >= 2
  if (wantLocs) return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(new Matrix(1, pks.length, pks)), Value.fromMatrix(new Matrix(1, locs.length, locs))] })
  return Value.fromMatrix(new Matrix(1, pks.length, pks))
})

// ═══════════════════════════════════════════════════════════════
// QUICK-WIN: lsqcurvefit(@model, p0, xdata, ydata)
// Simple Gauss-Newton / Levenberg-Marquardt style using finite-diff J and fminsearch fallback
// ═══════════════════════════════════════════════════════════════

/**
 * Adaptive Levenberg-Marquardt nonlinear least-squares solver (Nielsen trust-region schedule)
 * solving min_x 1/2 ||r(x)||_2^2 via QR-based augmented least squares [J; sqrt(lambda)*I] dx = [-r; 0].
 */
function levenbergMarquardt(rFn: (x: number[]) => number[], x0: number[], maxIter: number = 150): number[] {
  const n = x0.length
  if (n === 0) return []
  let x = [...x0]
  let r = rFn(x)
  const m = r.length
  if (m === 0) return x
  let cost = 0.5 * r.reduce((s, v) => s + v * v, 0)

  const computeJacobian = (xc: number[], rc: number[]): Matrix => {
    const J = new Matrix(m, n)
    for (let j = 0; j < n; j++) {
      const h = 1.4901161193847656e-8 * Math.max(1, Math.abs(xc[j]))
      const xp = [...xc]; xp[j] += h
      const rp = rFn(xp)
      for (let i = 0; i < m; i++) J.set(i, j, (rp[i] - rc[i]) / h)
    }
    return J
  }

  let J = computeJacobian(x, r)
  let maxDiag = 0
  for (let j = 0; j < n; j++) {
    let colSq = 0
    for (let i = 0; i < m; i++) colSq += J.get(i, j) * J.get(i, j)
    if (colSq > maxDiag) maxDiag = colSq
  }
  let lambda = 1e-3 * (maxDiag > 0 ? maxDiag : 1)
  let nu = 2

  for (let iter = 0; iter < maxIter; iter++) {
    if (Math.sqrt(2 * cost) < 1e-13) break

    // Check gradient norm ||J^T r||_inf
    let gInf = 0
    for (let j = 0; j < n; j++) {
      let gj = 0
      for (let i = 0; i < m; i++) gj += J.get(i, j) * r[i]
      if (Math.abs(gj) > gInf) gInf = Math.abs(gj)
    }
    if (gInf < 1e-12) break

    // Solve augmented QR system [J; sqrt(lambda)*I] * dx = [-r; 0]
    const sqrtLam = Math.sqrt(Math.max(lambda, 1e-30))
    const augA = new Matrix(m + n, n)
    const augB = new Matrix(m + n, 1)
    for (let i = 0; i < m; i++) {
      augB.set(i, 0, -r[i])
      for (let j = 0; j < n; j++) augA.set(i, j, J.get(i, j))
    }
    for (let j = 0; j < n; j++) augA.set(m + j, j, sqrtLam)

    const dx = mldivide(augA, augB).x.data
    let dxNorm = 0, xNorm = 0
    for (let j = 0; j < n; j++) {
      dxNorm += dx[j] * dx[j]
      xNorm += x[j] * x[j]
    }
    dxNorm = Math.sqrt(dxNorm)
    xNorm = Math.sqrt(xNorm)
    if (dxNorm <= 1e-13 * (xNorm + 1e-13)) break

    const xCand = x.map((v, j) => v + dx[j])
    const rCand = rFn(xCand)
    const costCand = 0.5 * rCand.reduce((s, v) => s + v * v, 0)

    // Predicted reduction: -dx^T J^T r - 1/2 ||J dx||^2 = 1/2 dx^T (lambda * dx - J^T r)
    let predRed = 0
    for (let j = 0; j < n; j++) {
      let gj = 0
      for (let i = 0; i < m; i++) gj += J.get(i, j) * r[i]
      predRed += 0.5 * dx[j] * (lambda * dx[j] - gj)
    }

    const rho = predRed > 0 ? (cost - costCand) / predRed : (costCand < cost ? 1 : -1)
    if (Number.isFinite(costCand) && rho > 0) {
      x = xCand
      r = rCand
      cost = costCand
      J = computeJacobian(x, r)
      lambda = Math.max(1e-15, lambda * Math.max(1 / 3, 1 - Math.pow(2 * rho - 1, 3)))
      nu = 2
    } else {
      lambda *= nu
      nu *= 2
      if (lambda > 1e16) break
    }
  }
  return x
}

reg('lsqcurvefit', (a, interp) => {
  if (a.length < 4 || !a[0] || !a[0].isFuncHandle()) throw new RuntimeError('lsqcurvefit: requires @(model), p0, xdata, ydata')
  const fh = a[0].funcHandle()
  const p0Mat = mat(a[1])
  const xdataMat = mat(a[2])
  const ydata = [...mat(a[3]).data]
  const m = xdataMat.numel()
  const pRows = p0Mat.rows, pCols = p0Mat.cols

  const evalResiduals = (p: number[]): number[] => {
    const pv = Value.fromMatrix(new Matrix(pRows, pCols, p))
    // Try vectorized evaluation first, fall back to scalar per-sample if user handle isn't vectorized
    try {
      const vRes = interp.callFuncHandle(fh, [pv, Value.fromMatrix(xdataMat)]).toMatrix()
      if (vRes.numel() === m) {
        return vRes.data.map((val, i) => val - ydata[i])
      }
    } catch { }
    const res = new Array<number>(m)
    for (let i = 0; i < m; i++) {
      const yi = interp.callFuncHandle(fh, [pv, Value.fromScalar(xdataMat.data[i])]).toScalar()
      res[i] = yi - ydata[i]
    }
    return res
  }

  const pOpt = levenbergMarquardt(evalResiduals, [...p0Mat.data], 150)
  return Value.fromMatrix(new Matrix(pRows, pCols, pOpt))
})

// ═══════════════════════════════════════════════════════════════
// QUICK-WIN: spectrogram lite
// Returns S (power matrix, freq x time), and when nargout>=3 also {f, t} via cell
// ═══════════════════════════════════════════════════════════════

reg('spectrogram', (a, interp) => {
  if (!a[0]) throw new RuntimeError('spectrogram: x required')
  const x = [...mat(a[0]).data]
  const nfft = a.length > 1 ? Math.floor(num(a[1])) : 256
  const noverlap = a.length > 2 ? Math.floor(num(a[2])) : Math.floor(nfft / 2)
  const fs = a.length > 3 ? num(a[3]) : 1
  const hop = Math.max(1, nfft - noverlap)
  const cols: number[][] = []
  const times: number[] = []
  const N = x.length
  for (let start = 0; start + nfft <= N; start += hop) {
    const seg = x.slice(start, start + nfft)
    // zero pad if needed
    while (seg.length < nfft) seg.push(0)
    const [fR, fI] = fftReal(seg, new Array(nfft).fill(0))
    // one-sided power
    const half = Math.floor(nfft / 2) + 1
    const P = fR.slice(0, half).map((re, i) => {
      const im = fI[i]
      return (re * re + im * im) / nfft
    })
    cols.push(P)
    times.push((start + nfft / 2) / fs)
  }
  if (cols.length === 0) {
    // degenerate
    const S = new Matrix(1, 1, [0])
    return interp.getNargout() >= 3
      ? Value.fromCell({ rows: 1, cols: 3, data: [Value.fromMatrix(S), Value.fromMatrix(new Matrix(1, 0, [])), Value.fromMatrix(new Matrix(1, 0, []))] })
      : Value.fromMatrix(S)
  }
  const nf = cols[0].length
  const nt = cols.length
  const flat: number[] = []
  for (let r = 0; r < nf; r++) for (let c = 0; c < nt; c++) flat.push(cols[c][r])
  const S = new Matrix(nf, nt, flat)
  if (interp.getNargout() >= 3) {
    const f = new Matrix(nf, 1, Array.from({ length: nf }, (_, i) => (i * fs) / (2 * (nf - 1) || 1)))
    const t = new Matrix(1, nt, times)
    return Value.fromCell({ rows: 1, cols: 3, data: [Value.fromMatrix(S), Value.fromMatrix(f), Value.fromMatrix(t)] })
  }
  return Value.fromMatrix(S)
})

// ═══════════════════════════════════════════════════════════════
// Optimization additions: lsqnonlin, fminbnd, fsolve (small systems)
// ═══════════════════════════════════════════════════════════════

reg('lsqnonlin', (a, interp) => {
  if (a.length < 2 || !a[0] || !a[0].isFuncHandle()) throw new RuntimeError('lsqnonlin: requires @residuals, x0')
  const fh = a[0].funcHandle()
  const x0Mat = mat(a[1])
  const rRows = x0Mat.rows, rCols = x0Mat.cols
  const callR = (x: number[]) => {
    const xv = Value.fromMatrix(new Matrix(rRows, rCols, x))
    const rv = interp.callFuncHandle(fh, [xv])
    return [...rv.toMatrix().data]
  }
  const xOpt = levenbergMarquardt(callR, [...x0Mat.data], 150)
  return Value.fromMatrix(new Matrix(rRows, rCols, xOpt))
})

reg('fminbnd', (a, interp) => {
  if (a.length < 3 || !a[0] || !a[0].isFuncHandle()) throw new RuntimeError('fminbnd: @(f), x1, x2')
  const fh = a[0].funcHandle()
  let a0 = num(a[1]), b0 = num(a[2])
  if (b0 < a0) { const t = a0; a0 = b0; b0 = t }
  const f = (x: number) => interp.callFuncHandle(fh, [Value.fromScalar(x)]).toScalar()
  // Golden section search
  const phi = (1 + Math.sqrt(5)) / 2
  const resphi = 2 - phi
  let x1 = a0 + resphi * (b0 - a0)
  let x2 = b0 - resphi * (b0 - a0)
  let f1 = f(x1), f2 = f(x2)
  for (let i = 0; i < 60; i++) {
    if (Math.abs(b0 - a0) < 1e-9) break
    if (f1 < f2) {
      b0 = x2; x2 = x1; f2 = f1
      x1 = a0 + resphi * (b0 - a0); f1 = f(x1)
    } else {
      a0 = x1; x1 = x2; f1 = f2
      x2 = b0 - resphi * (b0 - a0); f2 = f(x2)
    }
  }
  const xmin = (a0 + b0) / 2
  return Value.fromScalar(xmin)
})

reg('fsolve', (a, interp) => {
  if (a.length < 2 || !a[0] || !a[0].isFuncHandle()) throw new RuntimeError('fsolve: @(f), x0')
  const fh = a[0].funcHandle()
  const x0Mat = mat(a[1])
  const rRows = x0Mat.rows, rCols = x0Mat.cols
  const callF = (xv: number[]) => {
    const v = interp.callFuncHandle(fh, [Value.fromMatrix(new Matrix(rRows, rCols, xv))])
    return [...v.toMatrix().data]
  }
  const xOpt = levenbergMarquardt(callF, [...x0Mat.data], 150)
  return Value.fromMatrix(new Matrix(rRows, rCols, xOpt))
})

// ═══════════════════════════════════════════════════════════════
// Signal / time series: envelope, detrend, mov*, resample/decimate (lite)
// ═══════════════════════════════════════════════════════════════

reg('envelope', (a, interp) => {
  // envelope via abs(hilbert)
  const z = interp.callBuiltin('hilbert', [a[0]])
  const m = z.toMatrix()
  const env = m.data.map((re, i) => Math.hypot(re, m.imag ? m.imag[i] : 0))
  return Value.fromMatrix(new Matrix(m.rows, m.cols, env))
})

reg('detrend', (a) => {
  const x = [...mat(a[0]).data]
  // simple linear detrend
  const n = x.length
  const t = Array.from({ length: n }, (_, i) => i)
  // fit line
  let sx = 0, sy = 0, sxx = 0, sxy = 0
  for (let i = 0; i < n; i++) { sx += t[i]; sy += x[i]; sxx += t[i] * t[i]; sxy += t[i] * x[i] }
  const b = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1)
  const a0 = (sy - b * sx) / n
  const y = x.map((v, i) => v - (a0 + b * t[i]))
  return Value.fromMatrix(new Matrix(1, n, y))
})

function movReduce(x: number[], w: number, fn: (win: number[]) => number): number[] {
  const half = Math.floor(w / 2)
  return x.map((_, i) => {
    const win: number[] = []
    for (let k = -half; k <= half; k++) { const j = i + k; if (j >= 0 && j < x.length) win.push(x[j]) }
    return fn(win)
  })
}
reg('movmean', (a) => {
  const x = [...mat(a[0]).data]
  const w = a.length > 1 ? Math.max(1, Math.floor(num(a[1]))) : 3
  return Value.fromMatrix(new Matrix(1, x.length, movReduce(x, w, v => v.reduce((s, z) => s + z, 0) / v.length)))
})
reg('movmedian', (a) => {
  const x = [...mat(a[0]).data]
  const w = a.length > 1 ? Math.max(1, Math.floor(num(a[1]))) : 3
  return Value.fromMatrix(new Matrix(1, x.length, movReduce(x, w, v => { const s = [...v].sort((p, q) => p - q); return s[Math.floor(s.length / 2)] })))
})
reg('movstd', (a) => {
  const x = [...mat(a[0]).data]
  const w = a.length > 1 ? Math.max(1, Math.floor(num(a[1]))) : 3
  return Value.fromMatrix(new Matrix(1, x.length, movReduce(x, w, v => {
    const mu = v.reduce((s, z) => s + z, 0) / v.length
    return Math.sqrt(v.reduce((s, z) => s + (z - mu) * (z - mu), 0) / Math.max(1, v.length - 1))
  })))
})

/** Design a unity-DC-gain Hamming-windowed sinc lowpass FIR filter of even order M with cutoff fc in (0, 1) (1 = Nyquist). */
function designLowpassFIR(orderEven: number, fc: number): number[] {
  const M = orderEven % 2 === 0 ? orderEven : orderEven + 1
  const half = M / 2
  const h = new Array<number>(M + 1)
  let sum = 0
  for (let k = 0; k <= M; k++) {
    const n = k - half
    const sinc = n === 0 ? fc : Math.sin(Math.PI * fc * n) / (Math.PI * n)
    const win = 0.54 - 0.46 * Math.cos((2 * Math.PI * k) / M)
    h[k] = sinc * win
    sum += h[k]
  }
  for (let k = 0; k <= M; k++) h[k] /= sum
  return h
}

/** Zero-phase forward-backward FIR filtering with odd-symmetric boundary reflection (preserves DC & ramps). */
function zeroPhaseFIR(x: number[], h: number[]): number[] {
  const N = x.length
  if (N <= 1) return [...x]
  const M = h.length - 1
  const pad = Math.min(3 * Math.floor(M / 2), N > 1 ? 3 * (N - 1) : 0)

  const getReflected = (arr: number[], idx: number): number => {
    const L = arr.length
    if (idx >= 0 && idx < L) return arr[idx]
    if (L === 1) return arr[0]
    if (idx < 0) {
      const k = Math.min(L - 1, -idx)
      return 2 * arr[0] - arr[k]
    }
    const k = Math.max(0, 2 * (L - 1) - idx)
    return 2 * arr[L - 1] - arr[k]
  }

  const extLen = N + 2 * pad
  const ext = new Array<number>(extLen)
  for (let i = 0; i < extLen; i++) ext[i] = getReflected(x, i - pad)

  // Causal FIR forward, then reverse causal FIR backward (compensating exact M/2 + M/2 = M delay!)
  const half = Math.floor(M / 2)
  const applySymmetricFIR = (sig: number[]): number[] => {
    const out = new Array<number>(sig.length)
    for (let i = 0; i < sig.length; i++) {
      let acc = 0
      for (let k = 0; k <= M; k++) {
        const j = Math.min(sig.length - 1, Math.max(0, i + k - half))
        acc += h[k] * sig[j]
      }
      out[i] = acc
    }
    return out
  }

  const pass1 = applySymmetricFIR(ext)
  const pass2 = applySymmetricFIR(pass1)
  return pass2.slice(pad, pad + N)
}

reg('decimate', (a) => {
  const xm = mat(a[0])
  const x = [...xm.data]
  const q = Math.floor(num(a[1]))
  if (q < 1) throw new RuntimeError('decimate: factor q must be a positive integer')
  if (q === 1 || x.length <= 1) return Value.fromMatrix(xm.clone())

  const order = a.length > 2 ? Math.max(4, Math.floor(num(a[2]))) : Math.min(256, 2 * Math.max(16, 10 * q))
  const h = designLowpassFIR(order, 0.8 / q)
  const filtered = zeroPhaseFIR(x, h)

  const y: number[] = []
  for (let i = 0; i < filtered.length; i += q) y.push(filtered[i])
  const isCol = xm.cols === 1 && xm.rows > 1
  return Value.fromMatrix(isCol ? new Matrix(y.length, 1, y) : new Matrix(1, y.length, y))
})

reg('resample', (a) => {
  const xm = mat(a[0])
  const x = [...xm.data]
  let p = Math.floor(num(a[1])), q = a.length > 2 ? Math.floor(num(a[2])) : 1
  if (p <= 0 || q <= 0) throw new RuntimeError('resample: p and q must be positive integers')
  if (x.length === 0 || p === q) return Value.fromMatrix(xm.clone())

  // Reduce p/q by GCD
  let ga = p, gb = q
  while (gb !== 0) { const t = gb; gb = ga % gb; ga = t }
  p /= ga; q /= ga

  // Polyphase windowed-sinc anti-aliasing resampler with cutoff fc = 1 / max(p, q)
  const maxPQ = Math.max(p, q)
  const halfLen = 10 * maxPQ
  const fc = 1 / maxPQ
  const nOut = Math.ceil((x.length * p) / q)
  const y = new Array<number>(nOut)

  for (let m = 0; m < nOut; m++) {
    // Output index m corresponds to continuous input sample pos = m * q / p
    const pos = (m * q) / p
    const iCenter = Math.floor(pos)
    let acc = 0, wSum = 0
    const iStart = Math.max(0, iCenter - 10)
    const iEnd = Math.min(x.length - 1, iCenter + 11)
    for (let i = iStart; i <= iEnd; i++) {
      const u = (pos - i) * p // distance in upsampled grid [-halfLen, halfLen]
      if (Math.abs(u) > halfLen) continue
      const sinc = Math.abs(u) < 1e-12 ? fc : Math.sin(Math.PI * fc * u) / (Math.PI * u)
      const win = 0.54 + 0.46 * Math.cos((Math.PI * u) / halfLen)
      const coeff = p * sinc * win
      acc += x[i] * coeff
      wSum += coeff
    }
    y[m] = wSum !== 0 ? (acc / wSum) : 0
  }
  const isCol = xm.cols === 1 && xm.rows > 1
  return Value.fromMatrix(isCol ? new Matrix(y.length, 1, y) : new Matrix(1, y.length, y))
})

// ═══════════════════════════════════════════════════════════════
// Special functions additions
// ═══════════════════════════════════════════════════════════════

function gammaln(x: number): number {
  // Stirling / Lanczos lite for log-gamma (positive x)
  if (x <= 0) return NaN
  if (x < 1) return gammaln(x + 1) - Math.log(x)
  const z = x - 1
  const coeffs = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
  let sum = coeffs[0]
  for (let i = 1; i < coeffs.length; i++) sum += coeffs[i] / (z + i)
  const t = z + 7.5
  return Math.log(2.5066282746310005 * sum) + (z + 0.5) * Math.log(t) - t
}
reg('gammaln', (a) => applyElem(a[0], gammaln))

function psiDigamma(x: number): number {
  if (Number.isNaN(x)) return NaN
  if (x <= 0 && Math.floor(x) === x) return NaN
  if (x < 0) return psiDigamma(1 - x) - Math.PI / Math.tan(Math.PI * x)
  let xx = x, s = 0
  while (xx < 8) { s -= 1 / xx; xx += 1 }
  const t = 1 / xx, t2 = t * t
  const p = Math.log(xx) - 0.5 * t - t2 * (1 / 12 - t2 * (1 / 120 - t2 * (1 / 252 - t2 / 240)))
  return s + p
}
reg('psi', (a) => applyElem(a[0], psiDigamma))

reg('erfcinv', (a) => applyElem(a[0], (y) => {
  if (Number.isNaN(y) || y < 0 || y > 2) return NaN
  if (y === 0) return Infinity
  if (y === 2) return -Infinity
  if (y === 1) return 0
  // For tiny y (deep right tail), avoid 1 - y precision loss via asymptotic inverse + Halley on erfc
  if (y < 1e-8) {
    let x = Math.sqrt(-Math.log(y * Math.sqrt(Math.PI)))
    x = Math.sqrt(-Math.log(y * Math.sqrt(Math.PI) * x))
    const negTwoOverSqrtPi = -2 / Math.sqrt(Math.PI)
    for (let i = 0; i < 5; i++) {
      const err = erfcFn(x) - y
      const df = negTwoOverSqrtPi * Math.exp(-x * x)
      if (df === 0) break
      const step = err / df
      x -= step / (1 + x * step)
    }
    return x
  }
  if (y > 2 - 1e-8) {
    // Symmetry: erfcinv(2 - eps) = -erfcinv(eps)
    let x = Math.sqrt(-Math.log((2 - y) * Math.sqrt(Math.PI)))
    x = Math.sqrt(-Math.log((2 - y) * Math.sqrt(Math.PI) * x))
    const negTwoOverSqrtPi = -2 / Math.sqrt(Math.PI)
    for (let i = 0; i < 5; i++) {
      const err = erfcFn(x) - (2 - y)
      const df = negTwoOverSqrtPi * Math.exp(-x * x)
      if (df === 0) break
      const step = err / df
      x -= step / (1 + x * step)
    }
    return -x
  }
  return erfinvScalar(1 - y)
}))

reg('bessely', (a) => {
  const nu = num(a[0])
  return applyElem(a[1], v => besselY(nu, v))
})
reg('besseli', (a) => {
  const nu = num(a[0])
  return applyElem(a[1], v => besselI(nu, v))
})
reg('besselk', (a) => {
  const nu = num(a[0])
  return applyElem(a[1], v => besselK(nu, v))
})

// Full-precision Airy functions: airy(x) = Ai(x), or airy(k, x) for k = 0 (Ai), 1 (Ai'), 2 (Bi), 3 (Bi')
function airyScalar(k: number, x: number): number {
  if (Number.isNaN(x)) return NaN
  if (!Number.isFinite(x)) {
    if (x > 0) return (k === 0 || k === 1) ? 0 : Infinity
    return (k === 0 || k === 2) ? 0 : NaN
  }
  const c1 = 0.35502805388781724 // 1 / (3^(2/3) * Gamma(2/3))
  const c2 = 0.25881940379280680 // 1 / (3^(1/3) * Gamma(1/3))
  const sqrt3 = Math.sqrt(3)

  if (Math.abs(x) <= 4.5) {
    // Convergent Maclaurin power series (DLMF 9.4.1)
    const x3 = x * x * x
    let f = 1, ft = 1
    let g = x, gt = x
    let fp = 0, gp = 1
    for (let m = 1; m <= 50; m++) {
      // f_m = x^{3m} / ((3m)*(3m-1)*... ) -> f'_m = 3m * f_m / x = x^{3m-1} * ...
      const dfTerm = ft * (x * x) / (3 * m - 1)
      fp += dfTerm
      ft = dfTerm * x / (3 * m)
      f += ft

      const dgTerm = gt * (x * x) / (3 * m)
      gp += dgTerm
      gt = dgTerm * x / (3 * m + 1)
      g += gt

      if (Math.abs(ft) < 1e-16 && Math.abs(gt) < 1e-16 && Math.abs(dfTerm) < 1e-16) break
    }
    if (k === 0) return c1 * f - c2 * g
    if (k === 1) return c1 * fp - c2 * gp
    if (k === 2) return sqrt3 * (c1 * f + c2 * g)
    if (k === 3) return sqrt3 * (c1 * fp + c2 * gp)
    throw new RuntimeError('airy: k must be 0, 1, 2, or 3')
  }

  if (x > 0) {
    // DLMF 9.6.1-9.6.4 exact Bessel relations for x > 0
    const zeta = (2 / 3) * x * Math.sqrt(x)
    if (k === 0) return Math.sqrt(x / 3) * besselK(1 / 3, zeta) / Math.PI
    if (k === 1) return -(x / (Math.PI * sqrt3)) * besselK(2 / 3, zeta)
    if (k === 2) return Math.sqrt(x / 3) * (besselI(-1 / 3, zeta) + besselI(1 / 3, zeta))
    if (k === 3) return (x / sqrt3) * (besselI(-2 / 3, zeta) + besselI(2 / 3, zeta))
    throw new RuntimeError('airy: k must be 0, 1, 2, or 3')
  }

  // x < -4.5: DLMF 9.6.6-9.6.9 exact Bessel relations for z = -x > 0
  const z = -x
  const zeta = (2 / 3) * z * Math.sqrt(z)
  const j13 = besselJ(1 / 3, zeta), y13 = besselY(1 / 3, zeta)
  if (k === 0) return 0.5 * Math.sqrt(z) * (j13 - y13 / sqrt3)
  if (k === 2) return -0.5 * Math.sqrt(z) * (j13 / sqrt3 + y13)
  const j23 = besselJ(2 / 3, zeta), y23 = besselY(2 / 3, zeta)
  // J_{-2/3} = -1/2 J_{2/3} - sqrt(3)/2 Y_{2/3}
  const jm23 = -0.5 * j23 - 0.5 * sqrt3 * y23
  if (k === 1) return (z / 3) * (j23 - jm23)
  if (k === 3) return (z / sqrt3) * (jm23 + j23)
  throw new RuntimeError('airy: k must be 0, 1, 2, or 3')
}

reg('airy', (a) => {
  if (a.length >= 2) {
    const k = Math.round(num(a[0]))
    return applyElem(a[1], x => airyScalar(k, x))
  }
  return applyElem(a[0], x => airyScalar(0, x))
})

// ellipke(m): complete elliptic integrals of the first and second kind K(m), E(m)
function ellipkeScalar(m: number): [number, number] {
  if (Number.isNaN(m)) return [NaN, NaN]
  if (m > 1) throw new RuntimeError('ellipke: parameter m must be <= 1')
  if (m === 1) return [Infinity, 1]
  if (m === 0) return [0.5 * Math.PI, 0.5 * Math.PI]
  if (m < 0) {
    // Exact Gauss-Landen transformation for negative m
    const kp = Math.sqrt(1 - m)
    const [K1, E1] = ellipkeScalar(-m / (1 - m))
    return [K1 / kp, E1 * kp]
  }
  let a0 = 1, b0 = Math.sqrt(1 - m), c0 = Math.sqrt(m)
  let s = c0 * c0, p = 1
  for (let i = 0; i < 25; i++) {
    const a1 = 0.5 * (a0 + b0)
    const b1 = Math.sqrt(a0 * b0)
    const c1 = 0.5 * (a0 - b0)
    p *= 2
    s += p * c1 * c1
    a0 = a1; b0 = b1; c0 = c1
    if (Math.abs(c0) < 1e-16) break
  }
  const K = Math.PI / (2 * a0)
  const E = K * (1 - 0.5 * s)
  return [K, E]
}

reg('ellipke', (a, interp) => {
  const M = mat(a[0])
  const Ks = new Array<number>(M.numel())
  const Es = new Array<number>(M.numel())
  for (let i = 0; i < M.numel(); i++) {
    const [K, E] = ellipkeScalar(M.data[i])
    Ks[i] = K; Es[i] = E
  }
  const Kmat = new Matrix(M.rows, M.cols, Ks)
  const Emat = new Matrix(M.rows, M.cols, Es)
  if (interp.getNargout() >= 2) {
    return Value.fromCell({ rows: 1, cols: 2, data: [Value.fromMatrix(Kmat), Value.fromMatrix(Emat)] })
  }
  return Value.fromMatrix(Kmat)
})

// Associated Legendre functions P_n^m(x) for m = 0..n (Condon-Shortley phase (-1)^m)
function assocLegendre(n: number, m: number, x: number): number {
  let pmm = 1
  if (m > 0) {
    const somx2 = Math.sqrt(Math.max(0, (1 - x) * (1 + x)))
    let fact = 1
    for (let i = 1; i <= m; i++) {
      pmm *= -fact * somx2
      fact += 2
    }
  }
  if (n === m) return pmm
  let pmmp1 = x * (2 * m + 1) * pmm
  if (n === m + 1) return pmmp1
  let pll = 0
  for (let l = m + 2; l <= n; l++) {
    pll = ((2 * l - 1) * x * pmmp1 - (l + m - 1) * pmm) / (l - m)
    pmm = pmmp1
    pmmp1 = pll
  }
  return pll
}

reg('legendre', (a) => {
  const nRaw = num(a[0])
  if (!Number.isInteger(nRaw) || nRaw < 0) {
    throw new RuntimeError('legendre: degree n must be a non-negative integer')
  }
  const n = nRaw
  const X = mat(a[1])
  const normMode = a.length > 2 && a[2].isString() ? a[2].string().toLowerCase() : 'unnorm'
  for (let i = 0; i < X.numel(); i++) {
    if (Math.abs(X.data[i]) > 1) {
      throw new RuntimeError('legendre: elements of X must lie in [-1, 1]')
    }
  }
  const cols = X.numel()
  const out = new Matrix(n + 1, cols)
  for (let m = 0; m <= n; m++) {
    let scale = 1
    if (normMode === 'sch' && m > 0) {
      // Schmidt semi-normalized: (-1)^m * sqrt(2 * (n-m)! / (n+m)!)
      scale = (m % 2 === 1 ? -1 : 1) * Math.sqrt(2 * Math.exp(gammaln(n - m + 1) - gammaln(n + m + 1)))
    } else if (normMode === 'norm') {
      // Fully normalized on [-1, 1]: (-1)^m * sqrt((n + 0.5) * (n-m)! / (n+m)!)
      scale = (m % 2 === 1 ? -1 : 1) * Math.sqrt((n + 0.5) * Math.exp(gammaln(n - m + 1) - gammaln(n + m + 1)))
    }
    for (let j = 0; j < cols; j++) {
      out.set(m, j, scale * assocLegendre(n, m, X.data[j]))
    }
  }
  return Value.fromMatrix(out)
})

// ═══════════════════════════════════════════════════════════════
// Monte Carlo / Random additions
// ═══════════════════════════════════════════════════════════════

reg('mvnrnd', (a) => {
  // mvnrnd(mu, Sigma, n) -> n x d matrix of samples ~ N(mu, Sigma)
  if (!a[0] || !a[1]) throw new RuntimeError('mvnrnd: mu, Sigma required')
  const mu = [...mat(a[0]).data]
  const Sigma = mat(a[1])
  const n = a.length > 2 ? Math.floor(num(a[2])) : 1
  const d = mu.length
  if (Sigma.rows !== d || Sigma.cols !== d) throw new RuntimeError('mvnrnd: Sigma must be d x d matching length(mu)')
  // Cholesky factor L such that L * L' = Sigma (allows positive semi-definite fallback)
  let L: Matrix
  try {
    L = cholDecomp(Sigma, false)
  } catch {
    L = Matrix.zeros(d, d)
    for (let i = 0; i < d; i++) {
      for (let j = 0; j <= i; j++) {
        let s = 0
        for (let k = 0; k < j; k++) s += L.get(i, k) * L.get(j, k)
        if (i === j) L.set(i, j, Math.sqrt(Math.max(0, Sigma.get(i, j) - s)))
        else {
          const ljj = L.get(j, j)
          L.set(i, j, ljj > 1e-14 ? (Sigma.get(i, j) - s) / ljj : 0)
        }
      }
    }
  }
  const out = new Matrix(n, d)
  for (let s = 0; s < n; s++) {
    const z = new Array<number>(d)
    for (let i = 0; i < d; i++) z[i] = randnScalar()
    for (let i = 0; i < d; i++) {
      let v = 0
      for (let j = 0; j <= i; j++) v += L.get(i, j) * z[j]
      out.set(s, i, mu[i] + v)
    }
  }
  return Value.fromMatrix(out)
})

reg('randsample', (a) => {
  const first = mat(a[0]).data
  const k = Math.floor(num(a[1]))
  const replace = a.length > 2 ? a[2].toBool() : false
  const pop = first.length === 1 ? Array.from({ length: Math.floor(first[0]) }, (_, i) => i + 1) : [...first]
  if (k < 0 || (!replace && k > pop.length)) throw new RuntimeError('randsample: invalid sample size k')
  if (replace) {
    const out: number[] = []
    for (let i = 0; i < k; i++) out.push(pop[Math.floor(randu() * pop.length)])
    return Value.fromMatrix(new Matrix(1, k, out))
  }
  // Partial Fisher-Yates without replacement
  const pool = [...pop]
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(randu() * (pool.length - i))
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp
  }
  return Value.fromMatrix(new Matrix(1, k, pool.slice(0, k)))
})

reg('bootstrp', (a, interp) => {
  if (a.length < 3 || !a[1] || !a[1].isFuncHandle()) throw new RuntimeError('bootstrp: nboot, @stat, data required')
  const nboot = Math.floor(num(a[0]))
  const fh = a[1].funcHandle()
  const data = [...mat(a[2]).data]
  const stats: number[] = []
  for (let b = 0; b < nboot; b++) {
    const samp: number[] = []
    for (let i = 0; i < data.length; i++) samp.push(data[Math.floor(randu() * data.length)])
    const v = interp.callFuncHandle(fh, [Value.fromMatrix(new Matrix(1, samp.length, samp))])
    stats.push(v.toScalar())
  }
  return Value.fromMatrix(new Matrix(nboot, 1, stats))
})

// ═══════════════════════════════════════════════════════════════
// Educational ML: kmeans, pca, regress
// ═══════════════════════════════════════════════════════════════

reg('kmeans', (a) => {
  if (!a[0] || !a[1]) throw new RuntimeError('kmeans: X, k required')
  const X = mat(a[0]) // rows = observations, cols = features (unless 1 x n row vector -> treat as n x 1)
  const ptsMat = (X.rows === 1 && X.cols > 1) ? X.transpose() : X
  const k = Math.max(1, Math.floor(num(a[1])))
  const n = ptsMat.rows, d = ptsMat.cols
  if (k > n) throw new RuntimeError('kmeans: k cannot exceed number of observations')

  const getRow = (r: number): number[] => {
    const pt = new Array<number>(d)
    for (let j = 0; j < d; j++) pt[j] = ptsMat.get(r, j)
    return pt
  }

  // k-means++ seeded initialization for reliable convergence
  const centers: number[][] = [getRow(Math.floor(randu() * n))]
  const distSq = new Array<number>(n).fill(Infinity)
  for (let c = 1; c < k; c++) {
    let total = 0
    for (let i = 0; i < n; i++) {
      let dc = 0
      for (let j = 0; j < d; j++) {
        const diff = ptsMat.get(i, j) - centers[c - 1][j]
        dc += diff * diff
      }
      if (dc < distSq[i]) distSq[i] = dc
      total += distSq[i]
    }
    if (total === 0) {
      centers.push(getRow(c % n))
    } else {
      let thresh = randu() * total
      let chosen = n - 1
      for (let i = 0; i < n; i++) {
        thresh -= distSq[i]
        if (thresh <= 0) { chosen = i; break }
      }
      centers.push(getRow(chosen))
    }
  }

  const assign = (pt: number[]) => {
    let bi = 0, bd = Infinity
    for (let c = 0; c < k; c++) {
      let dist = 0
      for (let j = 0; j < d; j++) dist += (pt[j] - centers[c][j]) ** 2
      if (dist < bd) { bd = dist; bi = c }
    }
    return bi
  }

  for (let it = 0; it < 50; it++) {
    const groups: number[][][] = Array.from({ length: k }, () => [])
    for (let i = 0; i < n; i++) {
      const pt = getRow(i)
      groups[assign(pt)].push(pt)
    }
    let moved = false
    for (let c = 0; c < k; c++) {
      if (groups[c].length === 0) continue
      const nc = new Array<number>(d).fill(0)
      for (const p of groups[c]) for (let j = 0; j < d; j++) nc[j] += p[j]
      for (let j = 0; j < d; j++) nc[j] /= groups[c].length
      if (nc.some((v, j) => Math.abs(v - centers[c][j]) > 1e-9)) moved = true
      centers[c] = nc
    }
    if (!moved) break
  }

  const labels: number[] = []
  for (let i = 0; i < n; i++) labels.push(assign(getRow(i)) + 1) // 1-based
  return Value.fromMatrix(new Matrix(n, 1, labels))
})

reg('pca', (a, interp) => {
  // [coeff, score, latent, explained, mu] = pca(X)  (X rows = observations)
  if (!a[0]) throw new RuntimeError('pca: X required')
  const X = mat(a[0])
  const n = X.rows, d = X.cols
  if (n === 0 || d === 0) return Value.fromMatrix(new Matrix(0, 0))
  // Center columns
  const mu = new Array<number>(d).fill(0)
  for (let j = 0; j < d; j++) {
    for (let i = 0; i < n; i++) mu[j] += X.get(i, j)
    mu[j] /= n
  }
  const Z = new Matrix(n, d)
  for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) Z.set(i, j, X.get(i, j) - mu[j])

  // SVD of centered data Z = U * S * V^T
  const { V, s } = svdDecomp(Z)
  const coeff = V.clone()
  // Enforce deterministic sign convention: largest-magnitude entry in each loading column is >= 0
  for (let c = 0; c < d; c++) {
    let maxIdx = 0, maxAbs = 0
    for (let r = 0; r < d; r++) {
      const av = Math.abs(coeff.get(r, c))
      if (av > maxAbs) { maxAbs = av; maxIdx = r }
    }
    if (coeff.get(maxIdx, c) < 0) {
      for (let r = 0; r < d; r++) coeff.set(r, c, -coeff.get(r, c))
    }
  }

  const score = Z.mul(coeff)
  const dof = Math.max(1, n - 1)
  const latent = new Array<number>(d).fill(0)
  for (let j = 0; j < Math.min(d, s.length); j++) latent[j] = (s[j] * s[j]) / dof
  const totalVar = latent.reduce((acc, v) => acc + v, 0) || 1
  const explained = latent.map(v => (v / totalVar) * 100)

  const nout = interp.getNargout()
  if (nout >= 2) {
    const outs: Value[] = [
      Value.fromMatrix(coeff),
      Value.fromMatrix(score),
      Value.fromMatrix(new Matrix(d, 1, latent)),
      Value.fromMatrix(new Matrix(d, 1, explained)),
      Value.fromMatrix(new Matrix(1, d, mu)),
    ]
    return Value.fromCell({ rows: 1, cols: nout, data: outs.slice(0, nout) })
  }
  return Value.fromMatrix(coeff)
})

reg('regress', (a) => {
  // b = regress(y, X) least squares via Householder QR / pivoted LU
  if (!a[0] || !a[1]) throw new RuntimeError('regress: y, X required')
  const y = mat(a[0])
  const X = mat(a[1])
  return Value.fromMatrix(mldivide(X, y).x)
})

// ═══════════════════════════════════════════════════════════════
// Image / 2D matrix ops (conv2, imfilter+fspecial lite, imresize, edge Sobel)
// ═══════════════════════════════════════════════════════════════

reg('conv2', (a) => {
  if (!a[0] || !a[1]) throw new RuntimeError('conv2: A, K required')
  const A = mat(a[0]), K = mat(a[1])
  const outR = A.rows + K.rows - 1, outC = A.cols + K.cols - 1
  const out = new Matrix(outR, outC)
  for (let r = 0; r < outR; r++) for (let c = 0; c < outC; c++) {
    let s = 0
    for (let kr = 0; kr < K.rows; kr++) for (let kc = 0; kc < K.cols; kc++) {
      const ar = r - kr, ac = c - kc
      if (ar >= 0 && ar < A.rows && ac >= 0 && ac < A.cols) s += A.get(ar, ac) * K.get(kr, kc)
    }
    out.set(r, c, s)
  }
  return Value.fromMatrix(out)
})

reg('fspecial', (a) => {
  if (!a[0]) throw new RuntimeError('fspecial: type required')
  const typ = (a[0].isString() ? a[0].string() : 'gaussian').toLowerCase()
  const sz = a.length > 1 ? Math.max(1, Math.floor(num(a[1]))) : 3
  if (typ === 'gaussian' || typ === 'gauss') {
    const sig = a.length > 2 ? num(a[2]) : 1
    const m = new Matrix(sz, sz)
    const c = Math.floor(sz / 2)
    let sum = 0
    for (let r = 0; r < sz; r++) for (let cc = 0; cc < sz; cc++) {
      const v = Math.exp(-((r - c) * (r - c) + (cc - c) * (cc - c)) / (2 * sig * sig))
      m.set(r, cc, v); sum += v
    }
    for (let i = 0; i < m.numel(); i++) m.data[i] /= sum || 1
    return Value.fromMatrix(m)
  }
  // average box
  const v = 1 / (sz * sz)
  return Value.fromMatrix(new Matrix(sz, sz, new Array(sz * sz).fill(v)))
})

reg('imfilter', (a) => {
  // imfilter(A, H) same size, zero pad
  if (!a[0] || !a[1]) throw new RuntimeError('imfilter: A, H required')
  const A = mat(a[0]), H = mat(a[1])
  const out = new Matrix(A.rows, A.cols)
  const hr = Math.floor(H.rows / 2), hc = Math.floor(H.cols / 2)
  for (let r = 0; r < A.rows; r++) for (let c = 0; c < A.cols; c++) {
    let s = 0
    for (let kr = 0; kr < H.rows; kr++) for (let kc = 0; kc < H.cols; kc++) {
      const ar = r + (kr - hr), ac = c + (kc - hc)
      const val = (ar >= 0 && ar < A.rows && ac >= 0 && ac < A.cols) ? A.get(ar, ac) : 0
      s += val * H.get(kr, kc)
    }
    out.set(r, c, s)
  }
  return Value.fromMatrix(out)
})

reg('imresize', (a) => {
  if (!a[0]) throw new RuntimeError('imresize: A required')
  const A = mat(a[0])
  let nr = A.rows, nc = A.cols
  if (a.length === 2 && a[1].isMatrix() && mat(a[1]).numel() >= 2) {
    nr = Math.floor(mat(a[1]).data[0]); nc = Math.floor(mat(a[1]).data[1])
  } else if (a.length === 2) {
    const sc = num(a[1]); nr = Math.max(1, Math.floor(A.rows * sc)); nc = Math.max(1, Math.floor(A.cols * sc))
  }
  const out = new Matrix(nr, nc)
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const sr = (r + 0.5) * (A.rows / nr) - 0.5
    const sc = (c + 0.5) * (A.cols / nc) - 0.5
    const r0 = Math.max(0, Math.min(A.rows - 1, Math.floor(sr)))
    const c0 = Math.max(0, Math.min(A.cols - 1, Math.floor(sc)))
    out.set(r, c, A.get(r0, c0))
  }
  return Value.fromMatrix(out)
})

reg('edge', (a) => {
  // Sobel lite
  if (!a[0]) throw new RuntimeError('edge: A required')
  const A = mat(a[0])
  const Gx = [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]]
  const Gy = [[-1, -2, -1], [0, 0, 0], [1, 2, 1]]
  const out = new Matrix(A.rows, A.cols)
  for (let r = 0; r < A.rows; r++) for (let c = 0; c < A.cols; c++) {
    let sx = 0, sy = 0
    for (let kr = -1; kr <= 1; kr++) for (let kc = -1; kc <= 1; kc++) {
      const rr = Math.max(0, Math.min(A.rows - 1, r + kr))
      const cc = Math.max(0, Math.min(A.cols - 1, c + kc))
      const v = A.get(rr, cc)
      sx += v * Gx[kr + 1][kc + 1]
      sy += v * Gy[kr + 1][kc + 1]
    }
    out.set(r, c, Math.hypot(sx, sy))
  }
  return Value.fromMatrix(out)
})

function applyElem(v: Value, fn: (x: number) => number): Value {
  const m = mat(v)
  return Value.fromMatrix(new Matrix(m.rows, m.cols, m.data.map(fn)))
}

export function getScientificBuiltin(name: string): BFn | undefined { return fns.get(name) }
export function hasScientificBuiltin(name: string): boolean { return fns.has(name) }
export function allScientificNames(): string[] { return [...fns.keys()] }
