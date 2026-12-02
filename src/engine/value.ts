// MatFree Engine - Runtime Value System

export class RuntimeError extends Error {
  constructor(msg: string) { super(msg); this.name = 'RuntimeError' }
}

// Cap matrix allocations so runaway expressions (e.g. `1:1e9`, `zeros(1e5)`)
// fail with a clear error instead of freezing the tab or throwing a raw
// JS "Invalid array length". 5e7 elements ≈ 400 MB of doubles.
export const MAX_MATRIX_ELEMENTS = 5e7

/** Throws a clear RuntimeError if an allocation of n elements would exceed the cap. */
export function assertAllocSize(n: number, what = 'Matrix'): void {
  if (!Number.isFinite(n) || n < 0) throw new RuntimeError(`Invalid ${what} size (${n} elements)`)
  if (n > MAX_MATRIX_ELEMENTS) {
    throw new RuntimeError(
      `${what} too large: ${n.toExponential(1)} elements exceeds the ` +
      `${MAX_MATRIX_ELEMENTS.toExponential(0)} element limit`
    )
  }
}

/** IEEE-754-safe complex multiplication (ar + i*ai) * (br + i*bi). */
export function complexMul(ar: number, ai: number, br: number, bi: number): [number, number] {
  return [ar * br - ai * bi, ar * bi + ai * br]
}

/** Smith's overflow-safe complex division (ar + i*ai) / (br + i*bi), preserving Inf/NaN on / 0. */
export function complexDiv(ar: number, ai: number, br: number, bi: number): [number, number] {
  if (bi === 0) return [ar / br, ai / br]
  if (br === 0) return [ai / bi, -ar / bi]
  if (Math.abs(br) >= Math.abs(bi)) {
    const r = bi / br
    const d = br + bi * r
    return [(ar + ai * r) / d, (ai - ar * r) / d]
  }
  const r = br / bi
  const d = bi + br * r
  return [(ar * r + ai) / d, (ai * r - ar) / d]
}

/** Principal-branch complex power (ar + i*ai) ^ (br + i*bi). */
export function complexPow(ar: number, ai: number, br: number, bi: number): [number, number] {
  if (ai === 0 && bi === 0 && !(ar < 0 && !Number.isInteger(br) && Number.isFinite(br))) {
    return [Math.pow(ar, br), 0]
  }
  if (ar === 0 && ai === 0) {
    if (bi === 0) {
      if (br > 0) return [0, 0]
      if (br === 0) return [1, 0]
      if (br < 0) return [Infinity, 0]
    }
    return [NaN, NaN]
  }
  const r = Math.hypot(ar, ai)
  const theta = Math.atan2(ai, ar)
  const lnr = Math.log(r)
  const u = br * lnr - bi * theta
  const v = br * theta + bi * lnr
  const mag = Math.exp(u)
  return [mag * Math.cos(v), mag * Math.sin(v)]
}

/** Normalize -0 to 0 and drop all-zero imaginary arrays so purely real results stay real. */
export function finalizeImag(imag: number[] | undefined): number[] | undefined {
  if (!imag) return undefined
  let anyNonZero = false
  for (let i = 0; i < imag.length; i++) {
    if (imag[i] === 0) imag[i] = 0 // normalize -0 -> +0
    else anyNonZero = true // includes non-zero finite, Inf, -Inf, NaN
  }
  return anyNonZero ? imag : undefined
}

// ─── Shared Seeded PRNG (mulberry32) ─────────────────────────────────────────
let _rngState = (Math.random() * 0xffffffff) >>> 0

export function getRngState(): number {
  return _rngState >>> 0
}

export function setRngSeed(seed: number): void {
  _rngState = (Math.floor(seed) >>> 0) || 1
}

export function randu(): number {
  let t = (_rngState = (_rngState + 0x6D2B79F5) >>> 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export function randnScalar(): number {
  let u1 = randu()
  while (u1 === 0) u1 = randu()
  const u2 = randu()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

export class Matrix {
  data: number[]
  rows: number
  cols: number
  /** Optional imaginary parts (same layout as data). */
  imag?: number[]
  /** Logical class (results of comparisons, ~, &, |, true/false, isnan, ...).
   *  Only indexing and class queries look at it; arithmetic produces doubles. */
  logical?: boolean
  /** Character array stored as char codes. Display and class() treat it as char. */
  chars?: boolean

  constructor(rows: number, cols: number, data?: number[], imag?: number[]) {
    assertAllocSize(rows * cols, `${rows}x${cols} matrix`)
    this.rows = rows; this.cols = cols
    this.data = data ?? new Array(rows * cols).fill(0)
    if (imag && imag.length === rows * cols) this.imag = finalizeImag([...imag])
  }

  static scalar(v: number): Matrix { return new Matrix(1, 1, [v]) }
  static complexScalar(re: number, im: number): Matrix {
    return new Matrix(1, 1, [re], im !== 0 || Number.isNaN(im) ? [im] : undefined)
  }
  static logicalFrom(rows: number, cols: number, data: number[]): Matrix {
    const m = new Matrix(rows, cols, data)
    m.logical = true
    return m
  }
  /** Build a matrix from elements listed in column-major order. */
  static fromColumnMajor(rows: number, cols: number, values: number[], imag?: number[]): Matrix {
    const m = new Matrix(rows, cols)
    for (let k = 0; k < values.length; k++) {
      const r = k % rows, c = (k - r) / rows
      m.data[r * cols + c] = values[k]
    }
    if (imag) {
      const im = new Array(rows * cols).fill(0)
      for (let k = 0; k < imag.length; k++) {
        const r = k % rows, c = (k - r) / rows
        im[r * cols + c] = imag[k]
      }
      m.imag = finalizeImag(im)
    }
    return m
  }
  static zeros(r: number, c: number): Matrix { return new Matrix(r, c) }
  static ones(r: number, c: number): Matrix { return new Matrix(r, c, new Array(r * c).fill(1)) }
  static eye(n: number, cols = n): Matrix {
    const m = new Matrix(n, cols)
    for (let i = 0; i < Math.min(n, cols); i++) m.set(i, i, 1)
    return m
  }

  static rand(r: number, c: number): Matrix {
    const m = new Matrix(r, c)
    for (let i = 0; i < r * c; i++) m.data[i] = randu()
    return m
  }

  static randn(r: number, c: number): Matrix {
    const m = new Matrix(r, c)
    for (let i = 0; i < r * c; i++) m.data[i] = randnScalar()
    return m
  }

  static linspace(a: number, b: number, n: number): Matrix {
    const count = Math.max(0, Math.floor(n))
    const m = new Matrix(1, count)
    for (let i = 0; i < count; i++) m.data[i] = count > 1 ? a + i * (b - a) / (count - 1) : b
    return m
  }

  get(r: number, c: number): number { return this.data[r * this.cols + c] }
  getIm(r: number, c: number): number { return this.imag ? this.imag[r * this.cols + c] : 0 }
  set(r: number, c: number, v: number): void { this.data[r * this.cols + c] = v }
  setIm(r: number, c: number, v: number): void {
    if (v === 0 && !this.imag) return
    if (!this.imag) this.imag = new Array(this.rows * this.cols).fill(0)
    this.imag[r * this.cols + c] = v === 0 ? 0 : v
  }
  numel(): number { return this.rows * this.cols }
  isScalar(): boolean { return this.rows === 1 && this.cols === 1 }
  scalarValue(): number {
    if (!this.isScalar()) {
      throw new RuntimeError(`Expected a scalar value, got ${this.rows}x${this.cols} matrix`)
    }
    return this.data[0]
  }
  scalarImag(): number {
    if (!this.isScalar()) {
      throw new RuntimeError(`Expected a scalar value, got ${this.rows}x${this.cols} matrix`)
    }
    return this.imag ? this.imag[0] : 0
  }

  getWithBroadcast(r: number, c: number): number {
    const rr = this.rows === 1 ? 0 : r
    const cc = this.cols === 1 ? 0 : c
    return this.data[rr * this.cols + cc]
  }

  getImWithBroadcast(r: number, c: number): number {
    if (!this.imag) return 0
    const rr = this.rows === 1 ? 0 : r
    const cc = this.cols === 1 ? 0 : c
    return this.imag[rr * this.cols + cc]
  }

  clone(): Matrix {
    const m = new Matrix(this.rows, this.cols, [...this.data])
    if (this.imag) m.imag = [...this.imag]
    if (this.logical) m.logical = true
    if (this.chars) m.chars = true
    return m
  }

  /** Elements in MATLAB linear-index (column-major) order. */
  columnMajor(): number[] {
    const out = new Array(this.data.length)
    let k = 0
    for (let c = 0; c < this.cols; c++) for (let r = 0; r < this.rows; r++) out[k++] = this.data[r * this.cols + c]
    return out
  }

  columnMajorImag(): number[] | undefined {
    if (!this.imag) return undefined
    const out = new Array(this.imag.length)
    let k = 0
    for (let c = 0; c < this.cols; c++) for (let r = 0; r < this.rows; r++) out[k++] = this.imag[r * this.cols + c]
    return out
  }

  transpose(): Matrix {
    const m = new Matrix(this.cols, this.rows)
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) m.set(c, r, this.get(r, c))
    if (this.imag) {
      const im = new Array(this.cols * this.rows)
      for (let r = 0; r < this.rows; r++)
        for (let c = 0; c < this.cols; c++) im[c * this.rows + r] = this.imag[r * this.cols + c]
      m.imag = finalizeImag(im)
    }
    if (this.logical) m.logical = true
    return m
  }

  /** Hermitian (conjugate) transpose A^H. */
  ctranspose(): Matrix {
    const m = new Matrix(this.cols, this.rows)
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) m.set(c, r, this.get(r, c))
    if (this.imag) {
      const im = new Array(this.cols * this.rows)
      for (let r = 0; r < this.rows; r++)
        for (let c = 0; c < this.cols; c++) {
          const v = this.imag[r * this.cols + c]
          im[c * this.rows + r] = v === 0 ? 0 : -v
        }
      m.imag = finalizeImag(im)
    }
    if (this.logical) m.logical = true
    return m
  }

  add(o: Matrix): Matrix {
    const [rr, cc] = this.broadcastSize(o)
    const m = new Matrix(rr, cc)
    const hasIm = !!(this.imag || o.imag)
    const im = hasIm ? new Array<number>(rr * cc) : undefined
    for (let r = 0; r < rr; r++) for (let c = 0; c < cc; c++) {
      m.set(r, c, this.getWithBroadcast(r, c) + o.getWithBroadcast(r, c))
      if (im) {
        const ai = this.imag ? this.getImWithBroadcast(r, c) : 0
        const bi = o.imag ? o.getImWithBroadcast(r, c) : 0
        im[r * cc + c] = ai + bi
      }
    }
    if (im) m.imag = finalizeImag(im)
    return m
  }

  sub(o: Matrix): Matrix {
    const [rr, cc] = this.broadcastSize(o)
    const m = new Matrix(rr, cc)
    const hasIm = !!(this.imag || o.imag)
    const im = hasIm ? new Array<number>(rr * cc) : undefined
    for (let r = 0; r < rr; r++) for (let c = 0; c < cc; c++) {
      m.set(r, c, this.getWithBroadcast(r, c) - o.getWithBroadcast(r, c))
      if (im) {
        const ai = this.imag ? this.getImWithBroadcast(r, c) : 0
        const bi = o.imag ? o.getImWithBroadcast(r, c) : 0
        im[r * cc + c] = ai - bi
      }
    }
    if (im) m.imag = finalizeImag(im)
    return m
  }

  mul(o: Matrix): Matrix {
    if (this.cols !== o.rows) throw new RuntimeError(`Matrix dimensions do not agree for multiplication: ${this.rows}x${this.cols} * ${o.rows}x${o.cols}`)
    const m = new Matrix(this.rows, o.cols)
    if (this.imag || o.imag) {
      const ai = this.imag, bi = o.imag
      const outIm = new Array<number>(this.rows * o.cols)
      for (let r = 0; r < this.rows; r++)
        for (let c = 0; c < o.cols; c++) {
          let re = 0, im = 0
          for (let k = 0; k < this.cols; k++) {
            const xr = this.data[r * this.cols + k], xi = ai ? ai[r * this.cols + k] : 0
            const yr = o.data[k * o.cols + c], yi = bi ? bi[k * o.cols + c] : 0
            re += xr * yr - xi * yi
            im += xr * yi + xi * yr
          }
          m.data[r * o.cols + c] = re
          outIm[r * o.cols + c] = im
        }
      m.imag = finalizeImag(outIm)
      return m
    }
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < o.cols; c++) { let s = 0; for (let k = 0; k < this.cols; k++) s += this.get(r, k) * o.get(k, c); m.set(r, c, s) }
    return m
  }

  elementMul(o: Matrix): Matrix {
    const [rr, cc] = this.broadcastSize(o)
    const m = new Matrix(rr, cc)
    const hasIm = !!(this.imag || o.imag)
    const im = hasIm ? new Array<number>(rr * cc) : undefined
    for (let r = 0; r < rr; r++) for (let c = 0; c < cc; c++) {
      const ar = this.getWithBroadcast(r, c), br = o.getWithBroadcast(r, c)
      const ai = this.imag ? this.getImWithBroadcast(r, c) : 0
      const bi = o.imag ? o.getImWithBroadcast(r, c) : 0
      m.set(r, c, ar * br - ai * bi)
      if (im) im[r * cc + c] = ar * bi + ai * br
    }
    if (im) m.imag = finalizeImag(im)
    return m
  }

  elementDiv(o: Matrix): Matrix {
    const [rr, cc] = this.broadcastSize(o)
    const m = new Matrix(rr, cc)
    const hasIm = !!(this.imag || o.imag)
    if (!hasIm) {
      for (let r = 0; r < rr; r++)
        for (let c = 0; c < cc; c++)
          m.set(r, c, this.getWithBroadcast(r, c) / o.getWithBroadcast(r, c))
      return m
    }
    const im = new Array<number>(rr * cc)
    for (let r = 0; r < rr; r++) for (let c = 0; c < cc; c++) {
      const ar = this.getWithBroadcast(r, c), br = o.getWithBroadcast(r, c)
      const ai = this.imag ? this.getImWithBroadcast(r, c) : 0
      const bi = o.imag ? o.getImWithBroadcast(r, c) : 0
      const [qr, qi] = complexDiv(ar, ai, br, bi)
      m.set(r, c, qr)
      im[r * cc + c] = qi
    }
    m.imag = finalizeImag(im)
    return m
  }

  elementPow(o: Matrix): Matrix {
    const [rr, cc] = this.broadcastSize(o)
    const m = new Matrix(rr, cc)
    let hasIm = !!(this.imag || o.imag)
    if (!hasIm) {
      outer: for (let r = 0; r < rr; r++) for (let c = 0; c < cc; c++) {
        const br = o.getWithBroadcast(r, c)
        if (this.getWithBroadcast(r, c) < 0 && !Number.isInteger(br) && Number.isFinite(br)) { hasIm = true; break outer }
      }
    }
    if (!hasIm) {
      for (let r = 0; r < rr; r++)
        for (let c = 0; c < cc; c++)
          m.set(r, c, Math.pow(this.getWithBroadcast(r, c), o.getWithBroadcast(r, c)))
      return m
    }
    const im = new Array<number>(rr * cc)
    for (let r = 0; r < rr; r++) for (let c = 0; c < cc; c++) {
      const ar = this.getWithBroadcast(r, c), br = o.getWithBroadcast(r, c)
      const ai = this.imag ? this.getImWithBroadcast(r, c) : 0
      const bi = o.imag ? o.getImWithBroadcast(r, c) : 0
      const [pr, pi] = complexPow(ar, ai, br, bi)
      m.set(r, c, pr)
      im[r * cc + c] = pi
    }
    m.imag = finalizeImag(im)
    return m
  }

  neg(): Matrix {
    const m = new Matrix(this.rows, this.cols, this.data.map(v => v === 0 ? 0 : -v))
    if (this.imag) m.imag = finalizeImag(this.imag.map(v => v === 0 ? 0 : -v))
    return m
  }

  scalarOp(s: number, op: string): Matrix {
    if (op === '^') return this.elementPow(Matrix.scalar(s))
    const m = new Matrix(this.rows, this.cols, this.data.map(v => {
      switch (op) { case '+': return v + s; case '-': return v - s; case '*': return v * s; case '/': return v / s; default: return v }
    }))
    if (this.imag) {
      if (op === '*') m.imag = finalizeImag(this.imag.map(v => v * s))
      else if (op === '/') m.imag = finalizeImag(this.imag.map(v => v / s))
      else m.imag = [...this.imag]
    }
    return m
  }

  sum(): number { return this.data.reduce((a, b) => a + b, 0) }
  prod(): number { return this.data.reduce((a, b) => a * b, 1) }
  mean(): number { return this.sum() / this.numel() }
  minVal(): number {
    if (this.data.length === 0) return Infinity
    let mn = this.data[0]
    for (let i = 1; i < this.data.length; i++) if (this.data[i] < mn) mn = this.data[i]
    return mn
  }
  maxVal(): number {
    if (this.data.length === 0) return -Infinity
    let mx = this.data[0]
    for (let i = 1; i < this.data.length; i++) if (this.data[i] > mx) mx = this.data[i]
    return mx
  }
  norm(): number {
    if (this.imag) {
      let s = 0
      for (let i = 0; i < this.data.length; i++) {
        const re = this.data[i], im = this.imag[i]
        s += re * re + im * im
      }
      return Math.sqrt(s)
    }
    return Math.sqrt(this.data.reduce((s, v) => s + v * v, 0))
  }

  detComplex(): [number, number] {
    if (this.rows !== this.cols) throw new RuntimeError('det requires square matrix')
    const n = this.rows
    if (n === 0) return [1, 0]
    if (!this.imag) return [this.det(), 0]
    const re = [...this.data]
    const im = [...this.imag]
    let maxEntry = 0
    for (let i = 0; i < re.length; i++) {
      const mag = Math.hypot(re[i], im[i])
      if (mag > maxEntry) maxEntry = mag
    }
    if (maxEntry === 0) return [0, 0]
    const tol = 1e-14 * maxEntry
    let dr = 1, di = 0
    for (let i = 0; i < n; i++) {
      let max = i, best = Math.hypot(re[i * n + i], im[i * n + i])
      for (let j = i + 1; j < n; j++) {
        const mag = Math.hypot(re[j * n + i], im[j * n + i])
        if (mag > best) { best = mag; max = j }
      }
      if (max !== i) {
        for (let k = i; k < n; k++) {
          const tr = re[i * n + k]; re[i * n + k] = re[max * n + k]; re[max * n + k] = tr
          const ti = im[i * n + k]; im[i * n + k] = im[max * n + k]; im[max * n + k] = ti
        }
        dr = -dr; di = -di
      }
      if (best <= tol) return [0, 0]
      const pr = re[i * n + i], pi = im[i * n + i]
      ;[dr, di] = complexMul(dr, di, pr, pi)
      for (let j = i + 1; j < n; j++) {
        const [fr, fi] = complexDiv(re[j * n + i], im[j * n + i], pr, pi)
        if (fr === 0 && fi === 0) continue
        for (let k = i + 1; k < n; k++) {
          const [mr, mi] = complexMul(fr, fi, re[i * n + k], im[i * n + k])
          re[j * n + k] -= mr
          im[j * n + k] -= mi
        }
      }
    }
    return [dr, di]
  }

  det(): number {
    if (this.rows !== this.cols) throw new RuntimeError('det requires square matrix')
    const n = this.rows
    if (n === 0) return 1
    if (n === 1) return this.data[0]
    if (n === 2) return this.data[0] * this.data[3] - this.data[1] * this.data[2]
    const a = this.clone().data
    let maxEntry = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > maxEntry) maxEntry = Math.abs(a[i])
    if (maxEntry === 0) return 0
    const tol = 1e-14 * maxEntry
    let d = 1
    for (let i = 0; i < n; i++) {
      let max = i
      for (let j = i + 1; j < n; j++) if (Math.abs(a[j * n + i]) > Math.abs(a[max * n + i])) max = j
      if (max !== i) { for (let k = 0; k < n; k++) { const t = a[i * n + k]; a[i * n + k] = a[max * n + k]; a[max * n + k] = t }; d = -d }
      if (Math.abs(a[i * n + i]) <= tol) return 0
      d *= a[i * n + i]
      for (let j = i + 1; j < n; j++) { const f = a[j * n + i] / a[i * n + i]; for (let k = i; k < n; k++) a[j * n + k] -= f * a[i * n + k] }
    }
    return d
  }

  inv(): Matrix {
    if (this.rows !== this.cols) throw new RuntimeError('inv requires square matrix')
    const n = this.rows
    if (n === 0) return new Matrix(0, 0)
    if (this.imag) {
      const augRe = new Array<number>(n * 2 * n).fill(0)
      const augIm = new Array<number>(n * 2 * n).fill(0)
      let maxEntry = 0
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const re = this.get(r, c), im = this.getIm(r, c)
          augRe[r * 2 * n + c] = re
          augIm[r * 2 * n + c] = im
          const mag = Math.hypot(re, im)
          if (mag > maxEntry) maxEntry = mag
        }
        augRe[r * 2 * n + r + n] = 1
      }
      if (maxEntry === 0) throw new RuntimeError('Matrix is singular')
      const tol = 1e-14 * maxEntry
      for (let i = 0; i < n; i++) {
        let max = i, best = Math.hypot(augRe[i * 2 * n + i], augIm[i * 2 * n + i])
        for (let j = i + 1; j < n; j++) {
          const mag = Math.hypot(augRe[j * 2 * n + i], augIm[j * 2 * n + i])
          if (mag > best) { best = mag; max = j }
        }
        if (best <= tol) throw new RuntimeError('Matrix is singular')
        if (max !== i) {
          for (let k = 0; k < 2 * n; k++) {
            const tr = augRe[i * 2 * n + k]; augRe[i * 2 * n + k] = augRe[max * 2 * n + k]; augRe[max * 2 * n + k] = tr
            const ti = augIm[i * 2 * n + k]; augIm[i * 2 * n + k] = augIm[max * 2 * n + k]; augIm[max * 2 * n + k] = ti
          }
        }
        const pr = augRe[i * 2 * n + i], pi = augIm[i * 2 * n + i]
        for (let k = 0; k < 2 * n; k++) {
          const [qr, qi] = complexDiv(augRe[i * 2 * n + k], augIm[i * 2 * n + k], pr, pi)
          augRe[i * 2 * n + k] = qr
          augIm[i * 2 * n + k] = qi
        }
        for (let j = 0; j < n; j++) {
          if (j === i) continue
          const fr = augRe[j * 2 * n + i], fi = augIm[j * 2 * n + i]
          if (fr === 0 && fi === 0) continue
          for (let k = 0; k < 2 * n; k++) {
            const [mr, mi] = complexMul(fr, fi, augRe[i * 2 * n + k], augIm[i * 2 * n + k])
            augRe[j * 2 * n + k] -= mr
            augIm[j * 2 * n + k] -= mi
          }
        }
      }
      const outRe = new Array<number>(n * n)
      const outIm = new Array<number>(n * n)
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          outRe[r * n + c] = augRe[r * 2 * n + c + n]
          outIm[r * n + c] = augIm[r * 2 * n + c + n]
        }
      }
      return new Matrix(n, n, outRe, outIm)
    }
    let maxEntry = 0
    for (let i = 0; i < this.data.length; i++) if (Math.abs(this.data[i]) > maxEntry) maxEntry = Math.abs(this.data[i])
    if (maxEntry === 0) throw new RuntimeError('Matrix is singular')
    const tol = 1e-14 * maxEntry
    const aug = Matrix.zeros(n, 2 * n)
    for (let r = 0; r < n; r++) { for (let c = 0; c < n; c++) aug.set(r, c, this.get(r, c)); aug.set(r, r + n, 1) }
    for (let i = 0; i < n; i++) {
      let max = i
      for (let j = i + 1; j < n; j++) if (Math.abs(aug.get(j, i)) > Math.abs(aug.get(max, i))) max = j
      if (max !== i) for (let k = 0; k < 2 * n; k++) { const t = aug.get(i, k); aug.set(i, k, aug.get(max, k)); aug.set(max, k, t) }
      const pivot = aug.get(i, i); if (Math.abs(pivot) <= tol) throw new RuntimeError('Matrix is singular')
      for (let k = 0; k < 2 * n; k++) aug.set(i, k, aug.get(i, k) / pivot)
      for (let j = 0; j < n; j++) if (j !== i) { const f = aug.get(j, i); for (let k = 0; k < 2 * n; k++) aug.set(j, k, aug.get(j, k) - f * aug.get(i, k)) }
    }
    const result = Matrix.zeros(n, n)
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) result.set(r, c, aug.get(r, c + n))
    return result
  }

  traceComplex(): [number, number] {
    if (this.rows !== this.cols) throw new RuntimeError('trace requires square matrix')
    let sr = 0, si = 0
    for (let i = 0; i < this.rows; i++) {
      sr += this.get(i, i)
      if (this.imag) si += this.getIm(i, i)
    }
    return [sr, si]
  }

  trace(): number {
    if (this.rows !== this.cols) throw new RuntimeError('trace requires square matrix')
    let s = 0; for (let i = 0; i < this.rows; i++) s += this.get(i, i); return s
  }

  horzcat(o: Matrix): Matrix {
    if (this.rows === 0 && this.cols === 0) return o.clone()
    if (o.rows === 0 && o.cols === 0) return this.clone()
    if (this.rows !== o.rows) throw new RuntimeError('Dimensions of arrays being concatenated are not consistent.')
    const m = new Matrix(this.rows, this.cols + o.cols)
    const hasIm = !!(this.imag || o.imag)
    if (hasIm) m.imag = new Array((this.cols + o.cols) * this.rows).fill(0)
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        m.set(r, c, this.get(r, c))
        if (hasIm) m.imag![r * (this.cols + o.cols) + c] = this.imag ? this.imag[r * this.cols + c] : 0
      }
      for (let c = 0; c < o.cols; c++) {
        m.set(r, this.cols + c, o.get(r, c))
        if (hasIm) m.imag![r * (this.cols + o.cols) + this.cols + c] = o.imag ? o.imag[r * o.cols + c] : 0
      }
    }
    if (this.logical && o.logical) m.logical = true
    return m
  }

  vertcat(o: Matrix): Matrix {
    if (this.rows === 0 && this.cols === 0) return o.clone()
    if (o.rows === 0 && o.cols === 0) return this.clone()
    if (this.cols !== o.cols) throw new RuntimeError('Dimensions of arrays being concatenated are not consistent.')
    const m = new Matrix(this.rows + o.rows, this.cols)
    const hasIm = !!(this.imag || o.imag)
    if (hasIm) m.imag = new Array(this.cols * (this.rows + o.rows)).fill(0)
    for (let r = 0; r < this.rows; r++) for (let c = 0; c < this.cols; c++) {
      m.set(r, c, this.get(r, c))
      if (hasIm) m.imag![r * this.cols + c] = this.imag ? this.imag[r * this.cols + c] : 0
    }
    for (let r = 0; r < o.rows; r++) for (let c = 0; c < this.cols; c++) {
      m.set(this.rows + r, c, o.get(r, c))
      if (hasIm) m.imag![(this.rows + r) * this.cols + c] = o.imag ? o.imag[r * this.cols + c] : 0
    }
    if (this.logical && o.logical) m.logical = true
    return m
  }

  /** MATLAB reshape: elements keep their column-major order. */
  reshape(r: number, c: number): Matrix {
    if (r * c !== this.numel()) {
      throw new RuntimeError(`Number of elements must not change. Use [] as one of the size inputs to automatically calculate the appropriate size for that dimension.`)
    }
    const m = Matrix.fromColumnMajor(r, c, this.columnMajor(), this.columnMajorImag())
    if (this.logical) m.logical = true
    return m
  }

  toString(): string {
    if (this.numel() === 0) return '[]'
    if (this.chars) {
      const lines: string[] = []
      for (let r = 0; r < this.rows; r++) {
        let row = ''
        for (let c = 0; c < this.cols; c++) row += String.fromCharCode(this.get(r, c))
        lines.push(row)
      }
      return lines.join('\n')
    }
    if (this.isScalar()) return formatComplex(this.data[0], this.imag ? this.imag[0] : 0)
    const lines: string[] = []
    for (let r = 0; r < this.rows; r++) {
      const vals: string[] = []
      for (let c = 0; c < this.cols; c++) {
        const re = this.get(r, c), im = this.imag ? this.getImWithBroadcast(r, c) : 0
        vals.push(formatComplex(re, im).padStart(12))
      }
      lines.push('  ' + vals.join('  '))
    }
    return lines.join('\n')
  }

  broadcastDims(o: Matrix): [number, number] {
    return this.broadcastSize(o)
  }

  private broadcastSize(o: Matrix): [number, number] {
    if (this.rows === 0 && this.cols === 0 && o.rows === 0 && o.cols === 0) return [0, 0]
    const rr = (this.rows === 0 || o.rows === 0) ? 0 : Math.max(this.rows, o.rows)
    const cc = (this.cols === 0 || o.cols === 0) ? 0 : Math.max(this.cols, o.cols)
    if (this.rows !== o.rows && this.rows !== 1 && o.rows !== 1) throw new RuntimeError('Matrix dimensions not compatible')
    if (this.cols !== o.cols && this.cols !== 1 && o.cols !== 1) throw new RuntimeError('Matrix dimensions not compatible')
    return [rr, cc]
  }
}

function formatNum(v: number): string {
  if (Number.isNaN(v)) return 'NaN'
  if (!Number.isFinite(v)) return v > 0 ? 'Inf' : '-Inf'
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return v.toString()
  const s = v.toPrecision(4)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}

function formatComplex(re: number, im: number): string {
  if (im === 0 || (!Number.isNaN(im) && Number.isFinite(im) && Math.abs(im) < 1e-15)) return formatNum(re)
  if (Number.isNaN(im)) return `${formatNum(re)} + NaNi`
  if (re === 0 || (!Number.isNaN(re) && Number.isFinite(re) && Math.abs(re) < 1e-15)) {
    if (Math.abs(im - 1) < 1e-12) return 'i'
    if (Math.abs(im + 1) < 1e-12) return '-i'
    return formatNum(im) + 'i'
  }
  const sign = im >= 0 ? ' + ' : ' - '
  const imAbs = Math.abs(im)
  if (Math.abs(imAbs - 1) < 1e-12) return formatNum(re) + sign.trim() + 'i'
  return formatNum(re) + sign + formatNum(imAbs) + 'i'
}

// Value types
export type FuncHandle = { type: 'builtin'; name: string } | { type: 'anonymous'; params: string[]; body: any; closure: any }
export type CellArray = { rows: number; cols: number; data: Value[] }
export type MFStruct = { [key: string]: Value }

export type ValueType = 'matrix' | 'string' | 'cell' | 'struct' | 'funcHandle' | 'logical' | 'empty'

export class Value {
  private constructor(
    public readonly type: ValueType,
    private _matrix?: Matrix,
    private _string?: string,
    private _cell?: CellArray,
    private _struct?: MFStruct,
    private _funcHandle?: FuncHandle,
  ) {}

  static fromMatrix(m: Matrix): Value { return new Value('matrix', m) }
  static fromScalar(v: number): Value { return new Value('matrix', Matrix.scalar(v)) }
  static fromComplex(re: number, im: number): Value { return new Value('matrix', Matrix.complexScalar(re, im)) }
  static fromString(s: string): Value { return new Value('string', undefined, s) }
  static fromLogical(b: boolean): Value { return new Value('matrix', Matrix.logicalFrom(1, 1, [b ? 1 : 0])) }
  static fromCell(c: CellArray): Value { return new Value('cell', undefined, undefined, c) }
  static fromStruct(s: MFStruct): Value { return new Value('struct', undefined, undefined, undefined, s) }
  static fromFuncHandle(f: FuncHandle): Value { return new Value('funcHandle', undefined, undefined, undefined, undefined, f) }
  static empty(): Value { return new Value('empty') }

  isMatrix(): boolean { return this.type === 'matrix' }
  isString(): boolean { return this.type === 'string' }
  isCell(): boolean { return this.type === 'cell' }
  isStruct(): boolean { return this.type === 'struct' }
  isFuncHandle(): boolean { return this.type === 'funcHandle' }
  isEmpty(): boolean { return this.type === 'empty' }

  matrix(): Matrix {
    if (this._matrix) return this._matrix
    throw new RuntimeError('Value is not a matrix')
  }

  string(): string {
    if (this._string !== undefined) return this._string
    throw new RuntimeError('Value is not a string')
  }

  cell(): CellArray {
    if (this._cell) return this._cell
    throw new RuntimeError('Value is not a cell array')
  }

  struct(): MFStruct {
    if (this._struct) return this._struct
    throw new RuntimeError('Value is not a struct')
  }

  funcHandle(): FuncHandle {
    if (this._funcHandle) return this._funcHandle
    throw new RuntimeError('Value is not a function handle')
  }

  toScalar(): number {
    if (this.isMatrix()) return this.matrix().scalarValue()
    if (this.isString()) return this._string!.length === 1 ? this._string!.charCodeAt(0) : NaN
    throw new RuntimeError('Cannot convert to scalar')
  }

  /** Truthiness: non-empty and every element nonzero (real or imaginary). */
  toBool(): boolean {
    if (this.isMatrix()) {
      const m = this.matrix()
      const d = m.data, im = m.imag
      return d.length > 0 && d.every((v, i) => v !== 0 || (im ? im[i] !== 0 : false))
    }
    if (this.isString()) return this._string!.length > 0 && [...this._string!].every(c => c.charCodeAt(0) !== 0)
    return false
  }

  toMatrix(): Matrix {
    if (this.isMatrix()) return this.matrix()
    if (this.isString()) {
      const d = [...this._string!].map(c => c.charCodeAt(0))
      return new Matrix(d.length === 0 ? 0 : 1, d.length, d)
    }
    if (this.isEmpty()) return new Matrix(0, 0)
    if (this.isCell()) throw new RuntimeError('Conversion to double from cell is not possible.')
    if (this.isStruct()) throw new RuntimeError('Conversion to double from struct is not possible.')
    throw new RuntimeError('Conversion to double from function_handle is not possible.')
  }

  /** [rows, cols] as MATLAB's size() reports them. */
  dims(): [number, number] {
    if (this.isMatrix()) return [this._matrix!.rows, this._matrix!.cols]
    if (this.isString()) return this._string!.length === 0 ? [0, 0] : [1, this._string!.length]
    if (this.isCell()) return [this._cell!.rows, this._cell!.cols]
    if (this.isEmpty()) return [0, 0]
    return [1, 1]
  }

  /** MATLAB class name. */
  className(): string {
    switch (this.type) {
      case 'matrix': return this._matrix!.chars ? 'char' : this._matrix!.logical ? 'logical' : 'double'
      case 'string': return 'char'
      case 'cell': return 'cell'
      case 'struct': return 'struct'
      case 'funcHandle': return 'function_handle'
      default: return 'double'
    }
  }

  display(name?: string): string {
    const label = name ?? 'ans'
    if (this.isMatrix()) {
      const m = this.matrix()
      if (m.isScalar()) {
        const im = m.imag ? m.imag[0] : 0
        return `${label} = ${formatComplex(m.scalarValue(), im)}\n`
      }
      if (m.numel() === 0) return `${label} = []\n`
      return `${label} =\n${m.toString()}\n`
    }
    if (this.isString()) return `${label} = '${this._string}'\n`
    if (this.isStruct()) {
      const s = this._struct!
      const lines = Object.keys(s).map(k => `    ${k}: ${s[k].display().trim()}`)
      return `${label} =\n  struct with fields:\n${lines.join('\n')}\n`
    }
    if (this.isCell()) {
      const c = this._cell!
      if (c.data.length === 0) return `${label} =\n  ${c.rows}x${c.cols} empty cell array\n`
      const lines: string[] = []
      for (let r = 0; r < c.rows; r++) {
        const items: string[] = []
        for (let k = 0; k < c.cols; k++) items.push(`{${cellElementSummary(c.data[r * c.cols + k])}}`)
        lines.push('    ' + items.join('    '))
      }
      return `${label} =\n  ${c.rows}x${c.cols} cell array\n${lines.join('\n')}\n`
    }
    if (this.isFuncHandle()) return `${label} = @function_handle\n`
    return `${label} = []\n`
  }
}

/** How a value appears inside braces when a cell array is displayed. */
function cellElementSummary(v: Value | undefined): string {
  if (!v || v.isEmpty()) return '0x0 double'
  if (v.isString()) return `'${v.string()}'`
  if (v.isMatrix()) {
    const m = v.matrix()
    const cls = m.logical ? 'logical' : 'double'
    if (m.numel() === 0) return `${m.rows}x${m.cols} ${cls}`
    if (m.rows === 1 && m.cols <= 10) return `[${m.data.map((re, i) => formatComplex(re, m.imag ? m.imag[i] : 0)).join(' ')}]`
    return `${m.rows}x${m.cols} ${cls}`
  }
  if (v.isCell()) { const c = v.cell(); return `${c.rows}x${c.cols} cell` }
  if (v.isStruct()) return '1x1 struct'
  return '@function_handle'
}
