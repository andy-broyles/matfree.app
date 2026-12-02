// MatFree Engine - Dense linear solves behind the \ and / operators, and matrix powers.

import { Matrix, RuntimeError, complexMul, complexDiv } from './value'

const EPS = 2.220446049250313e-16

export interface SolveResult { x: Matrix; warning?: string }

/**
 * Dense mldivide (A\B): LU with partial pivoting for square systems,
 * column-pivoted Householder QR (least squares / basic solution) otherwise.
 */
export function mldivide(A: Matrix, B: Matrix): SolveResult {
  if (A.rows !== B.rows) throw new RuntimeError('Matrix dimensions must agree.')
  if (A.numel() === 0 || B.numel() === 0) return { x: new Matrix(A.cols, B.cols) }
  if (A.imag || B.imag) {
    return A.rows === A.cols ? solveSquareComplex(A, B) : solveLeastSquaresComplex(A, B)
  }
  return A.rows === A.cols ? solveSquare(A, B) : solveLeastSquares(A, B)
}

function solveSquareComplex(A: Matrix, B: Matrix): SolveResult {
  const n = A.rows, k = B.cols
  const luRe = A.data.slice()
  const luIm = A.imag ? A.imag.slice() : new Array<number>(n * n).fill(0)
  const perm = Array.from({ length: n }, (_, i) => i)

  for (let col = 0; col < n; col++) {
    let p = col, best = Math.hypot(luRe[col * n + col], luIm[col * n + col])
    for (let r = col + 1; r < n; r++) {
      const v = Math.hypot(luRe[r * n + col], luIm[r * n + col])
      if (v > best) { best = v; p = r }
    }
    if (best === 0) continue
    if (p !== col) {
      for (let c = 0; c < n; c++) {
        const tr = luRe[col * n + c]; luRe[col * n + c] = luRe[p * n + c]; luRe[p * n + c] = tr
        const ti = luIm[col * n + c]; luIm[col * n + c] = luIm[p * n + c]; luIm[p * n + c] = ti
      }
      const t = perm[col]; perm[col] = perm[p]; perm[p] = t
    }
    const pr = luRe[col * n + col], pi = luIm[col * n + col]
    for (let r = col + 1; r < n; r++) {
      const [fr, fi] = complexDiv(luRe[r * n + col], luIm[r * n + col], pr, pi)
      luRe[r * n + col] = fr
      luIm[r * n + col] = fi
      if (fr === 0 && fi === 0) continue
      for (let c = col + 1; c < n; c++) {
        const [mr, mi] = complexMul(fr, fi, luRe[col * n + c], luIm[col * n + c])
        luRe[r * n + c] -= mr
        luIm[r * n + c] -= mi
      }
    }
  }

  let minPivot = Infinity, maxPivot = 0
  for (let i = 0; i < n; i++) {
    const v = Math.hypot(luRe[i * n + i], luIm[i * n + i])
    if (v < minPivot) minPivot = v
    if (v > maxPivot) maxPivot = v
  }

  const xRe = new Array<number>(n * k).fill(0)
  const xIm = new Array<number>(n * k).fill(0)
  const yRe = new Array<number>(n)
  const yIm = new Array<number>(n)
  for (let j = 0; j < k; j++) {
    for (let i = 0; i < n; i++) {
      let sr = B.get(perm[i], j), si = B.getIm(perm[i], j)
      for (let c = 0; c < i; c++) {
        const [mr, mi] = complexMul(luRe[i * n + c], luIm[i * n + c], yRe[c], yIm[c])
        sr -= mr; si -= mi
      }
      yRe[i] = sr; yIm[i] = si
    }
    for (let i = n - 1; i >= 0; i--) {
      let sr = yRe[i], si = yIm[i]
      for (let c = i + 1; c < n; c++) {
        const [mr, mi] = complexMul(luRe[i * n + c], luIm[i * n + c], xRe[c * k + j], xIm[c * k + j])
        sr -= mr; si -= mi
      }
      const [qr, qi] = complexDiv(sr, si, luRe[i * n + i], luIm[i * n + i])
      xRe[i * k + j] = qr; xIm[i * k + j] = qi
    }
  }

  let warning: string | undefined
  if (minPivot === 0) warning = 'Matrix is singular to working precision.'
  else if (minPivot / maxPivot < EPS) warning = 'Matrix is close to singular or badly scaled. Results may be inaccurate.'
  return { x: new Matrix(n, k, xRe, xIm), warning }
}

function solveLeastSquaresComplex(A: Matrix, B: Matrix): SolveResult {
  // Normal-equations / SVD-like QR for complex rectangular systems via real block embedding:
  // [Re(A), -Im(A); Im(A), Re(A)] [Re(X); Im(X)] = [Re(B); Im(B)]
  const m = A.rows, n = A.cols, k = B.cols
  const Ar = new Matrix(2 * m, 2 * n)
  const Br = new Matrix(2 * m, k)
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < n; c++) {
      const re = A.get(r, c), im = A.getIm(r, c)
      Ar.set(r, c, re); Ar.set(r, n + c, -im)
      Ar.set(m + r, c, im); Ar.set(m + r, n + c, re)
    }
    for (let j = 0; j < k; j++) {
      Br.set(r, j, B.get(r, j))
      Br.set(m + r, j, B.getIm(r, j))
    }
  }
  const solved = solveLeastSquares(Ar, Br)
  const xRe = new Array<number>(n * k)
  const xIm = new Array<number>(n * k)
  for (let r = 0; r < n; r++) {
    for (let j = 0; j < k; j++) {
      xRe[r * k + j] = solved.x.get(r, j)
      xIm[r * k + j] = solved.x.get(n + r, j)
    }
  }
  return { x: new Matrix(n, k, xRe, xIm), warning: solved.warning }
}

function solveSquare(A: Matrix, B: Matrix): SolveResult {
  const n = A.rows, k = B.cols
  const lu = A.data.slice()
  const perm = Array.from({ length: n }, (_, i) => i)
  for (let col = 0; col < n; col++) {
    let p = col, best = Math.abs(lu[col * n + col])
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(lu[r * n + col])
      if (v > best) { best = v; p = r }
    }
    if (best === 0) continue
    if (p !== col) {
      for (let c = 0; c < n; c++) { const t = lu[col * n + c]; lu[col * n + c] = lu[p * n + c]; lu[p * n + c] = t }
      const t = perm[col]; perm[col] = perm[p]; perm[p] = t
    }
    const pivot = lu[col * n + col]
    for (let r = col + 1; r < n; r++) {
      const f = lu[r * n + col] / pivot
      lu[r * n + col] = f
      if (f === 0) continue
      for (let c = col + 1; c < n; c++) lu[r * n + c] -= f * lu[col * n + c]
    }
  }

  let minPivot = Infinity, maxPivot = 0
  for (let i = 0; i < n; i++) {
    const v = Math.abs(lu[i * n + i])
    if (v < minPivot) minPivot = v
    if (v > maxPivot) maxPivot = v
  }

  const x = new Matrix(n, k)
  const y = new Array<number>(n)
  for (let j = 0; j < k; j++) {
    for (let i = 0; i < n; i++) {
      let s = B.data[perm[i] * k + j]
      for (let c = 0; c < i; c++) s -= lu[i * n + c] * y[c]
      y[i] = s
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = y[i]
      for (let c = i + 1; c < n; c++) s -= lu[i * n + c] * x.data[c * k + j]
      x.data[i * k + j] = s / lu[i * n + i]
    }
  }

  let warning: string | undefined
  if (minPivot === 0) warning = 'Matrix is singular to working precision.'
  else if (minPivot / maxPivot < EPS) warning = 'Matrix is close to singular or badly scaled. Results may be inaccurate.'
  return { x, warning }
}

function solveLeastSquares(A: Matrix, B: Matrix): SolveResult {
  const m = A.rows, n = A.cols, k = B.cols
  // Column-major working copies: a[c][r], b[j][r].
  const a: number[][] = []
  for (let c = 0; c < n; c++) {
    const col = new Array<number>(m)
    for (let r = 0; r < m; r++) col[r] = A.data[r * n + c]
    a.push(col)
  }
  const b: number[][] = []
  for (let j = 0; j < k; j++) {
    const col = new Array<number>(m)
    for (let r = 0; r < m; r++) col[r] = B.data[r * k + j]
    b.push(col)
  }
  const perm = Array.from({ length: n }, (_, i) => i)
  const steps = Math.min(m, n)
  const diag: number[] = []

  for (let s = 0; s < steps; s++) {
    let p = s, best = -1
    for (let c = s; c < n; c++) {
      let v = 0
      for (let r = s; r < m; r++) v += a[c][r] * a[c][r]
      if (v > best) { best = v; p = c }
    }
    if (p !== s) {
      const t = a[s]; a[s] = a[p]; a[p] = t
      const q = perm[s]; perm[s] = perm[p]; perm[p] = q
    }
    const col = a[s]
    let alpha = 0
    for (let r = s; r < m; r++) alpha += col[r] * col[r]
    alpha = Math.sqrt(alpha)
    if (alpha === 0) { diag.push(0); continue }
    if (col[s] > 0) alpha = -alpha
    const v = new Array<number>(m - s)
    for (let r = s; r < m; r++) v[r - s] = col[r]
    v[0] -= alpha
    let vv = 0
    for (const t of v) vv += t * t
    const reflect = (x: number[]) => {
      let dot = 0
      for (let r = s; r < m; r++) dot += v[r - s] * x[r]
      const f = (2 * dot) / vv
      for (let r = s; r < m; r++) x[r] -= f * v[r - s]
    }
    if (vv > 0) {
      for (let c = s; c < n; c++) reflect(a[c])
      for (const bj of b) reflect(bj)
    }
    diag.push(a[s][s])
  }

  const tol = Math.max(m, n) * EPS * Math.abs(diag[0] ?? 0)
  let rank = 0
  while (rank < diag.length && Math.abs(diag[rank]) > tol) rank++

  const x = new Matrix(n, k)
  const z = new Array<number>(rank)
  for (let j = 0; j < k; j++) {
    for (let i = rank - 1; i >= 0; i--) {
      let sum = b[j][i]
      for (let c = i + 1; c < rank; c++) sum -= a[c][i] * z[c]
      z[i] = sum / a[i][i]
    }
    for (let i = 0; i < rank; i++) x.data[perm[i] * k + j] = z[i]
  }
  const warning = rank < steps ? `Rank deficient, rank = ${rank}, tol = ${tol.toExponential(6)}.` : undefined
  return { x, warning }
}

/** A^p for a square matrix and integer p (negative powers invert first). */
export function matrixPower(A: Matrix, p: number): Matrix {
  if (A.rows !== A.cols) {
    throw new RuntimeError('Incorrect dimensions for raising a matrix to a power. Check that the matrix is square and the power is a scalar. To operate on each element of the matrix individually, use POWER (.^) for elementwise power.')
  }
  let base = p < 0 ? A.inv() : A
  let e = Math.abs(p)
  let result = Matrix.eye(A.rows)
  while (e > 0) {
    if (e % 2 === 1) result = result.mul(base)
    e = Math.floor(e / 2)
    if (e > 0) base = base.mul(base)
  }
  return result
}

/** Full Householder QR factorization: A = Q * R with Q (m x m) orthogonal and R (m x n) upper-triangular. */
export function householderQR(A: Matrix): { Q: Matrix; R: Matrix } {
  const m = A.rows, n = A.cols
  const Q = Matrix.eye(m)
  const R = A.clone()
  const steps = Math.min(m - 1, n)
  for (let k = 0; k < steps; k++) {
    let norm2 = 0
    for (let i = k; i < m; i++) {
      const v = R.get(i, k)
      norm2 += v * v
    }
    const norm = Math.sqrt(norm2)
    if (norm === 0) continue
    const x0 = R.get(k, k)
    const alpha = x0 >= 0 ? -norm : norm
    const v = new Array<number>(m - k)
    v[0] = x0 - alpha
    let vv = v[0] * v[0]
    for (let i = k + 1; i < m; i++) {
      const val = R.get(i, k)
      v[i - k] = val
      vv += val * val
    }
    if (vv === 0) continue
    const beta = 2 / vv
    // Apply reflector on the left to R(k:m-1, k:n-1)
    for (let j = k; j < n; j++) {
      let dot = 0
      for (let i = k; i < m; i++) dot += v[i - k] * R.get(i, j)
      const scale = beta * dot
      for (let i = k; i < m; i++) R.set(i, j, R.get(i, j) - scale * v[i - k])
    }
    for (let i = k + 1; i < m; i++) R.set(i, k, 0)
    // Apply reflector on the right to Q(:, k:m-1)
    for (let r = 0; r < m; r++) {
      let dot = 0
      for (let i = k; i < m; i++) dot += Q.get(r, i) * v[i - k]
      const scale = beta * dot
      for (let i = k; i < m; i++) Q.set(r, i, Q.get(r, i) - scale * v[i - k])
    }
  }
  return { Q, R }
}

/** Partial-pivoted LU factorization: P * A = L_unit * U, plus L_perm = P^T * L_unit so L_perm * U = A. */
export function luDecomp(A: Matrix): { L: Matrix; Lperm: Matrix; U: Matrix; P: Matrix } {
  const m = A.rows, n = A.cols, k = Math.min(m, n)
  const work = A.clone()
  const perm = Array.from({ length: m }, (_, i) => i)

  for (let col = 0; col < k; col++) {
    let p = col, best = Math.abs(work.get(col, col))
    for (let r = col + 1; r < m; r++) {
      const v = Math.abs(work.get(r, col))
      if (v > best) { best = v; p = r }
    }
    if (p !== col) {
      for (let c = 0; c < n; c++) {
        const tmp = work.get(col, c)
        work.set(col, c, work.get(p, c))
        work.set(p, c, tmp)
      }
      const tp = perm[col]; perm[col] = perm[p]; perm[p] = tp
    }
    const pivot = work.get(col, col)
    if (pivot !== 0) {
      for (let r = col + 1; r < m; r++) {
        const f = work.get(r, col) / pivot
        work.set(r, col, f)
        if (f !== 0) {
          for (let c = col + 1; c < n; c++) {
            work.set(r, c, work.get(r, c) - f * work.get(col, c))
          }
        }
      }
    }
  }

  const L = Matrix.zeros(m, k)
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < Math.min(r, k); c++) L.set(r, c, work.get(r, c))
    if (r < k) L.set(r, r, 1)
  }
  const U = Matrix.zeros(k, n)
  for (let r = 0; r < k; r++) {
    for (let c = r; c < n; c++) U.set(r, c, work.get(r, c))
  }
  const P = Matrix.zeros(m, m)
  const Lperm = Matrix.zeros(m, k)
  for (let i = 0; i < m; i++) {
    P.set(i, perm[i], 1)
    for (let c = 0; c < k; c++) Lperm.set(perm[i], c, L.get(i, c))
  }
  return { L, Lperm, U, P }
}

/** Cholesky factorization with strict symmetry and positive-definiteness validation. */
export function cholDecomp(A: Matrix, upper = false): Matrix {
  if (A.rows !== A.cols) throw new RuntimeError('chol requires a square matrix')
  const n = A.rows
  if (n === 0) return new Matrix(0, 0)
  let maxAbs = 0
  for (let i = 0; i < A.data.length; i++) if (Math.abs(A.data[i]) > maxAbs) maxAbs = Math.abs(A.data[i])
  const symTol = 1e-10 * Math.max(1, maxAbs)
  for (let i = 0; i < n; i++) {
    if (Math.abs(A.getIm(i, i)) > symTol) throw new RuntimeError('chol: matrix must be Hermitian positive definite')
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(A.get(i, j) - A.get(j, i)) > symTol || Math.abs(A.getIm(i, j) + A.getIm(j, i)) > symTol) {
        throw new RuntimeError('chol: matrix must be symmetric positive definite')
      }
    }
  }
  const L = Matrix.zeros(n, n)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = 0
      for (let k = 0; k < j; k++) s += L.get(i, k) * L.get(j, k)
      const diff = A.get(i, i) - s
      if (i === j) {
        if (!(diff > 0) || !Number.isFinite(diff)) {
          throw new RuntimeError('chol: matrix must be positive definite')
        }
        L.set(i, i, Math.sqrt(diff))
      } else {
        L.set(i, j, (A.get(i, j) - s) / L.get(j, j))
      }
    }
  }
  return upper ? L.transpose() : L
}

/**
 * High-accuracy SVD via Householder QR preconditioning + One-Sided Hestenes Jacobi.
 * Avoids forming A'A (preserving small singular values without squaring kappa(A))
 * and guarantees strictly orthogonal U (m x m) and V (n x n) even for tall/wide/rank-deficient A.
 */
export function svdDecomp(A: Matrix): { U: Matrix; S: Matrix; V: Matrix; s: number[] } {
  const m = A.rows, n = A.cols
  if (m === 0 || n === 0) {
    return { U: Matrix.eye(m), S: Matrix.zeros(m, n), V: Matrix.eye(n), s: [] }
  }
  if (m < n) {
    const tr = svdDecomp(A.transpose())
    return { U: tr.V, S: tr.S.transpose(), V: tr.U, s: tr.s }
  }

  // Now m >= n >= 1: A = Q0 * [W; 0] where Q0 is m x m orthogonal, W is n x n.
  const { Q: Q0, R: Rfull } = householderQR(A)
  const W = Matrix.zeros(n, n)
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) W.set(r, c, Rfull.get(r, c))
  const V = Matrix.eye(n)

  for (let sweep = 0; sweep < 45; sweep++) {
    let converged = true
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        let app = 0, aqq = 0, apq = 0
        for (let r = 0; r < n; r++) {
          const wp = W.get(r, p), wq = W.get(r, q)
          app += wp * wp
          aqq += wq * wq
          apq += wp * wq
        }
        if (Math.abs(apq) <= 1e-15 * Math.sqrt(app * aqq)) continue
        converged = false
        const tau = (aqq - app) / (2 * apq)
        const t = tau >= 0
          ? 1 / (tau + Math.hypot(1, tau))
          : -1 / (-tau + Math.hypot(1, tau))
        const c = 1 / Math.hypot(1, t)
        const s = t * c
        for (let r = 0; r < n; r++) {
          const wp = W.get(r, p), wq = W.get(r, q)
          W.set(r, p, c * wp - s * wq)
          W.set(r, q, s * wp + c * wq)
          const vp = V.get(r, p), vq = V.get(r, q)
          V.set(r, p, c * vp - s * vq)
          V.set(r, q, s * vp + c * vq)
        }
      }
    }
    if (converged) break
  }

  const rawS = new Array<number>(n)
  for (let j = 0; j < n; j++) {
    let sum2 = 0
    for (let r = 0; r < n; r++) { const v = W.get(r, j); sum2 += v * v }
    rawS[j] = Math.sqrt(sum2)
  }
  const order = Array.from({ length: n }, (_, j) => j).sort((a, b) => rawS[b] - rawS[a])
  const sSorted = order.map(j => rawS[j])
  const Vsorted = Matrix.zeros(n, n)
  for (let j = 0; j < n; j++) {
    const src = order[j]
    for (let r = 0; r < n; r++) Vsorted.set(r, j, V.get(r, src))
  }

  const maxS = sSorted[0] ?? 0
  const tol = n * EPS * maxS
  const Uhat = Matrix.zeros(n, n)
  let filled = 0
  for (let j = 0; j < n; j++) {
    const sj = sSorted[j]
    if (sj > tol) {
      const src = order[j]
      for (let r = 0; r < n; r++) Uhat.set(r, j, W.get(r, src) / sj)
      filled++
    }
  }
  // If rank-deficient, complete Uhat(:, filled..n-1) to a full n x n orthonormal basis
  // via two-pass Modified Gram-Schmidt on least-projected canonical basis vectors.
  for (let j = filled; j < n; j++) {
    let bestIdx = 0, bestProj = Infinity
    for (let e = 0; e < n; e++) {
      let proj2 = 0
      for (let k = 0; k < j; k++) { const uek = Uhat.get(e, k); proj2 += uek * uek }
      if (proj2 < bestProj) { bestProj = proj2; bestIdx = e }
    }
    const col = new Array<number>(n).fill(0)
    col[bestIdx] = 1
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < j; k++) {
        let dot = 0
        for (let r = 0; r < n; r++) dot += Uhat.get(r, k) * col[r]
        for (let r = 0; r < n; r++) col[r] -= dot * Uhat.get(r, k)
      }
    }
    let cn = 0
    for (let r = 0; r < n; r++) cn += col[r] * col[r]
    cn = Math.sqrt(cn) || 1
    for (let r = 0; r < n; r++) Uhat.set(r, j, col[r] / cn)
  }

  // U = Q0 * blkdiag(Uhat, I_{m-n})
  const U = Matrix.zeros(m, m)
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < n; c++) {
      let sum = 0
      for (let k = 0; k < n; k++) sum += Q0.get(r, k) * Uhat.get(k, c)
      U.set(r, c, sum)
    }
    for (let c = n; c < m; c++) {
      U.set(r, c, Q0.get(r, c))
    }
  }

  const S = Matrix.zeros(m, n)
  for (let j = 0; j < n; j++) S.set(j, j, sSorted[j])

  return { U, S, V: Vsorted, s: sSorted }
}

/** SVD-based Moore-Penrose pseudoinverse A^+ = V * Sigma^+ * U^T. */
export function pinvMatrix(A: Matrix, customTol?: number): Matrix {
  if (A.numel() === 0) return new Matrix(A.cols, A.rows)
  const { U, V, s } = svdDecomp(A)
  const maxS = s[0] ?? 0
  const tol = customTol ?? (Math.max(A.rows, A.cols) * EPS * maxS)
  const m = A.rows, n = A.cols, k = Math.min(m, n)
  const out = Matrix.zeros(n, m)
  for (let j = 0; j < k; j++) {
    if (s[j] <= tol) continue
    const invS = 1 / s[j]
    for (let r = 0; r < n; r++) {
      const vr = V.get(r, j) * invS
      for (let c = 0; c < m; c++) {
        out.data[r * m + c] += vr * U.get(c, j)
      }
    }
  }
  return out
}

/** Vector and matrix norms: p = 1, 2 (spectral for 2D), Inf, -Inf, 'fro'. */
export function matrixNorm(A: Matrix, p: number | string = 2): number {
  if (A.numel() === 0) return 0
  const isVec = A.rows === 1 || A.cols === 1
  const magAt = (i: number) => A.imag ? Math.hypot(A.data[i], A.imag[i]) : Math.abs(A.data[i])
  const magRC = (r: number, c: number) => A.imag ? Math.hypot(A.get(r, c), A.getIm(r, c)) : Math.abs(A.get(r, c))

  if (typeof p === 'string') {
    const ps = p.toLowerCase()
    if (ps === 'fro') return A.norm()
    if (ps === 'inf') return matrixNorm(A, Infinity)
    if (ps === '-inf') return matrixNorm(A, -Infinity)
    throw new RuntimeError(`Unsupported norm type '${p}'`)
  }

  if (isVec) {
    if (p === 2) return A.norm()
    if (p === 1) {
      let s = 0
      for (let i = 0; i < A.data.length; i++) s += magAt(i)
      return s
    }
    if (p === Infinity) {
      let mx = 0
      for (let i = 0; i < A.data.length; i++) { const v = magAt(i); if (v > mx) mx = v }
      return mx
    }
    if (p === -Infinity) {
      let mn = Infinity
      for (let i = 0; i < A.data.length; i++) { const v = magAt(i); if (v < mn) mn = v }
      return mn
    }
    if (p <= 0 || Number.isNaN(p)) throw new RuntimeError('Vector p-norm requires positive p')
    let s = 0
    for (let i = 0; i < A.data.length; i++) s += Math.pow(magAt(i), p)
    return Math.pow(s, 1 / p)
  }

  // 2D Matrix norms
  if (p === 2) {
    if (A.imag) {
      // Spectral norm of complex matrix via real block embedding [Re -Im; Im Re]
      const m = A.rows, n = A.cols
      const B = new Matrix(2 * m, 2 * n)
      for (let r = 0; r < m; r++) for (let c = 0; c < n; c++) {
        const re = A.get(r, c), im = A.getIm(r, c)
        B.set(r, c, re); B.set(r, n + c, -im)
        B.set(m + r, c, im); B.set(m + r, n + c, re)
      }
      return svdDecomp(B).s[0] ?? 0
    }
    return svdDecomp(A).s[0] ?? 0
  }
  if (p === 1) {
    let maxCol = 0
    for (let c = 0; c < A.cols; c++) {
      let s = 0
      for (let r = 0; r < A.rows; r++) s += magRC(r, c)
      if (s > maxCol) maxCol = s
    }
    return maxCol
  }
  if (p === Infinity) {
    let maxRow = 0
    for (let r = 0; r < A.rows; r++) {
      let s = 0
      for (let c = 0; c < A.cols; c++) s += magRC(r, c)
      if (s > maxRow) maxRow = s
    }
    return maxRow
  }
  throw new RuntimeError('Matrix norm supports p = 1, 2, Inf, or \'fro\'')
}

/**
 * Full eigenvalue/eigenvector decomposition for square matrices:
 * - Symmetric real: cyclic Jacobi (exact real eigenvalues + orthonormal V)
 * - General non-symmetric real: Householder Hessenberg + Francis double-shift Real Schur QR
 *   + quasi-triangular real/complex eigenvector back-substitution (A * V = V * D).
 */
export function eigDecomp(A: Matrix, computeVectors = true): { values: Matrix; V: Matrix; D: Matrix } {
  if (A.rows !== A.cols) throw new RuntimeError('eig requires square matrix')
  const n = A.rows
  if (n === 0) {
    return { values: new Matrix(0, 0), V: new Matrix(0, 0), D: new Matrix(0, 0) }
  }
  if (n === 1) {
    const val = A.clone()
    return { values: val, V: Matrix.eye(1), D: val.clone() }
  }

  // Check if real symmetric
  if (!A.imag) {
    let maxAbs = 0, symErr = 0
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const v = Math.abs(A.get(r, c))
        if (v > maxAbs) maxAbs = v
        if (c > r) {
          const d = Math.abs(A.get(r, c) - A.get(c, r))
          if (d > symErr) symErr = d
        }
      }
    }
    if (symErr <= 1e-14 * Math.max(1, maxAbs)) {
      return symmetricJacobiEig(A, computeVectors)
    }
  }

  return generalRealSchurEig(A, computeVectors)
}

function symmetricJacobiEig(A: Matrix, computeVectors: boolean): { values: Matrix; V: Matrix; D: Matrix } {
  const n = A.rows
  const T = A.clone()
  const V = computeVectors ? Matrix.eye(n) : Matrix.zeros(0, 0)

  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) off += Math.abs(T.get(p, q))
    }
    if (off <= 1e-15 * n) break

    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = T.get(p, q)
        if (Math.abs(apq) <= 1e-16 * (Math.abs(T.get(p, p)) + Math.abs(T.get(q, q)))) {
          T.set(p, q, 0); T.set(q, p, 0)
          continue
        }
        const tau = (T.get(q, q) - T.get(p, p)) / (2 * apq)
        const t = tau >= 0
          ? 1 / (tau + Math.hypot(1, tau))
          : -1 / (-tau + Math.hypot(1, tau))
        const c = 1 / Math.hypot(1, t)
        const s = t * c

        const app = T.get(p, p), aqq = T.get(q, q)
        T.set(p, p, app - t * apq)
        T.set(q, q, aqq + t * apq)
        T.set(p, q, 0)
        T.set(q, p, 0)

        for (let k = 0; k < n; k++) {
          if (k === p || k === q) continue
          const akp = T.get(k, p), akq = T.get(k, q)
          const nkp = c * akp - s * akq
          const nkq = s * akp + c * akq
          T.set(k, p, nkp); T.set(p, k, nkp)
          T.set(k, q, nkq); T.set(q, k, nkq)
        }
        if (computeVectors) {
          for (let k = 0; k < n; k++) {
            const vkp = V.get(k, p), vkq = V.get(k, q)
            V.set(k, p, c * vkp - s * vkq)
            V.set(k, q, s * vkp + c * vkq)
          }
        }
      }
    }
  }

  const vals = new Array<number>(n)
  const D = Matrix.zeros(n, n)
  for (let i = 0; i < n; i++) {
    vals[i] = T.get(i, i)
    D.set(i, i, vals[i])
  }
  return { values: new Matrix(n, 1, vals), V, D }
}

function generalRealSchurEig(A: Matrix, computeVectors: boolean): { values: Matrix; V: Matrix; D: Matrix } {
  const n = A.rows
  const H = A.clone()
  const Q = computeVectors ? Matrix.eye(n) : Matrix.zeros(0, 0)

  // 1. Reduce to Upper Hessenberg: A = Q * H * Q^T
  for (let k = 0; k < n - 2; k++) {
    let norm2 = 0
    for (let i = k + 1; i < n; i++) { const v = H.get(i, k); norm2 += v * v }
    const norm = Math.sqrt(norm2)
    if (norm === 0) continue
    const x0 = H.get(k + 1, k)
    const alpha = x0 >= 0 ? -norm : norm
    const m = n - (k + 1)
    const v = new Array<number>(m)
    v[0] = x0 - alpha
    let vv = v[0] * v[0]
    for (let i = 1; i < m; i++) { v[i] = H.get(k + 1 + i, k); vv += v[i] * v[i] }
    if (vv === 0) continue
    const beta = 2 / vv

    // Left: H(k+1:n-1, k:n-1)
    for (let j = k; j < n; j++) {
      let dot = 0
      for (let i = 0; i < m; i++) dot += v[i] * H.get(k + 1 + i, j)
      const s = beta * dot
      for (let i = 0; i < m; i++) H.set(k + 1 + i, j, H.get(k + 1 + i, j) - s * v[i])
    }
    for (let i = k + 2; i < n; i++) H.set(i, k, 0)
    // Right: H(0:n-1, k+1:n-1)
    for (let r = 0; r < n; r++) {
      let dot = 0
      for (let i = 0; i < m; i++) dot += H.get(r, k + 1 + i) * v[i]
      const s = beta * dot
      for (let i = 0; i < m; i++) H.set(r, k + 1 + i, H.get(r, k + 1 + i) - s * v[i])
    }
    if (computeVectors) {
      for (let r = 0; r < n; r++) {
        let dot = 0
        for (let i = 0; i < m; i++) dot += Q.get(r, k + 1 + i) * v[i]
        const s = beta * dot
        for (let i = 0; i < m; i++) Q.set(r, k + 1 + i, Q.get(r, k + 1 + i) - s * v[i])
      }
    }
  }

  let normH = 0
  for (let i = 0; i < H.data.length; i++) normH = Math.max(normH, Math.abs(H.data[i]))
  if (normH === 0) {
    return {
      values: Matrix.zeros(n, 1),
      V: computeVectors ? Matrix.eye(n) : Matrix.zeros(0, 0),
      D: Matrix.zeros(n, n),
    }
  }

  // Helper to apply Givens rotation in planes (i, i+1) to H and Q
  const applyGivens = (i: number, c: number, s: number) => {
    for (let j = 0; j < n; j++) {
      const h1 = H.get(i, j), h2 = H.get(i + 1, j)
      H.set(i, j, c * h1 + s * h2)
      H.set(i + 1, j, -s * h1 + c * h2)
    }
    for (let r = 0; r < n; r++) {
      const h1 = H.get(r, i), h2 = H.get(r, i + 1)
      H.set(r, i, c * h1 + s * h2)
      H.set(r, i + 1, -s * h1 + c * h2)
    }
    if (computeVectors) {
      for (let r = 0; r < n; r++) {
        const q1 = Q.get(r, i), q2 = Q.get(r, i + 1)
        Q.set(r, i, c * q1 + s * q2)
        Q.set(r, i + 1, -s * q1 + c * q2)
      }
    }
  }

  // Standardize a 2x2 block at (l, l+1): if eigenvalues are real, triangularize it!
  const standardize2x2 = (l: number) => {
    const a = H.get(l, l), b = H.get(l, l + 1)
    const c0 = H.get(l + 1, l), d = H.get(l + 1, l + 1)
    if (c0 === 0) return
    const p = 0.5 * (a - d)
    const disc = p * p + b * c0
    if (disc >= 0) {
      // Real eigenvalues: choose stable root z = p + sign(p)*sqrt(disc) so (a - lambda2) = z
      const z = p + (p >= 0 ? Math.sqrt(disc) : -Math.sqrt(disc))
      // Givens rotation zeroing (l+1, l): tan(theta) = c0 / z (or 1 if z=0)
      const csNorm = Math.hypot(z, c0)
      if (csNorm > 0) {
        applyGivens(l, z / csNorm, c0 / csNorm)
        H.set(l + 1, l, 0)
      }
    }
  }

  // 2. Francis Double-Shift Implicit QR Iteration
  let p = n - 1
  let iterOnP = 0
  let totalIter = 0
  const maxTotalIter = 60 * n

  while (p >= 0 && totalIter < maxTotalIter) {
    totalIter++
    // Deflate small subdiagonals
    for (let i = p; i >= 1; i--) {
      const scale = Math.abs(H.get(i - 1, i - 1)) + Math.abs(H.get(i, i))
      if (Math.abs(H.get(i, i - 1)) <= EPS * (scale > 0 ? scale : normH)) {
        H.set(i, i - 1, 0)
      }
    }

    // Find start l of unreduced trailing Hessenberg block l..p
    let l = p
    while (l > 0 && H.get(l, l - 1) !== 0) l--

    if (l === p) {
      p -= 1
      iterOnP = 0
      continue
    }
    if (l === p - 1) {
      standardize2x2(l)
      p -= 2
      iterOnP = 0
      continue
    }

    iterOnP++
    let sShift: number, dShift: number
    const a = H.get(p - 1, p - 1), b = H.get(p - 1, p)
    const c0 = H.get(p, p - 1), d = H.get(p, p)
    if (iterOnP === 15 || iterOnP === 30) {
      // Exceptional ad-hoc shift (LAPACK dlahqr style) to break cycles on symmetric/permutation blocks
      const w = Math.abs(H.get(p, p - 1)) + Math.abs(H.get(p - 1, p - 2))
      sShift = 1.5 * (w + Math.abs(d))
      dShift = (0.75 * w + Math.abs(d)) ** 2 - 0.4375 * w * w
    } else {
      sShift = a + d
      dShift = a * d - b * c0
    }

    const h00 = H.get(l, l), h01 = H.get(l, l + 1)
    const h10 = H.get(l + 1, l), h11 = H.get(l + 1, l + 1)
    const h21 = H.get(l + 2, l + 1)

    let x = h00 * h00 + h01 * h10 - sShift * h00 + dShift
    let y = h10 * (h00 + h11 - sShift)
    let z = h10 * h21

    for (let k = l; k <= p - 1; k++) {
      const nr = Math.min(3, p - k + 1)
      const norm = nr === 3 ? Math.hypot(x, y, z) : Math.hypot(x, y)
      if (norm > 0) {
        const alpha = x >= 0 ? -norm : norm
        const v0 = x - alpha, v1 = y, v2 = nr === 3 ? z : 0
        const vv = v0 * v0 + v1 * v1 + v2 * v2
        if (vv > 0) {
          const beta = 2 / vv
          const jStart = computeVectors ? 0 : Math.max(l, k - 1)
          // Left: rows k .. k+nr-1, cols jStart .. n-1
          for (let j = jStart; j < n; j++) {
            const dot = v0 * H.get(k, j) + v1 * H.get(k + 1, j) + (nr === 3 ? v2 * H.get(k + 2, j) : 0)
            const sc = beta * dot
            H.set(k, j, H.get(k, j) - sc * v0)
            H.set(k + 1, j, H.get(k + 1, j) - sc * v1)
            if (nr === 3) H.set(k + 2, j, H.get(k + 2, j) - sc * v2)
          }
          // Right: rows 0 .. min(p, k+3), cols k .. k+nr-1
          const rEnd = computeVectors ? n - 1 : Math.min(p, k + 3)
          for (let r = 0; r <= rEnd; r++) {
            const dot = H.get(r, k) * v0 + H.get(r, k + 1) * v1 + (nr === 3 ? H.get(r, k + 2) * v2 : 0)
            const sc = beta * dot
            H.set(r, k, H.get(r, k) - sc * v0)
            H.set(r, k + 1, H.get(r, k + 1) - sc * v1)
            if (nr === 3) H.set(r, k + 2, H.get(r, k + 2) - sc * v2)
          }
          if (computeVectors) {
            for (let r = 0; r < n; r++) {
              const dot = Q.get(r, k) * v0 + Q.get(r, k + 1) * v1 + (nr === 3 ? Q.get(r, k + 2) * v2 : 0)
              const sc = beta * dot
              Q.set(r, k, Q.get(r, k) - sc * v0)
              Q.set(r, k + 1, Q.get(r, k + 1) - sc * v1)
              if (nr === 3) Q.set(r, k + 2, Q.get(r, k + 2) - sc * v2)
            }
          }
        }
      }
      if (k > l) {
        H.set(k + 1, k - 1, 0)
        if (k + 2 <= p) H.set(k + 2, k - 1, 0)
      }
      if (k + 1 <= p - 1) {
        x = H.get(k + 1, k)
        y = H.get(k + 2, k)
        z = k + 3 <= p ? H.get(k + 3, k) : 0
      }
    }
  }

  // Final pass to standardize any remaining 2x2 blocks
  for (let i = 0; i < n - 1; i++) {
    if (H.get(i + 1, i) !== 0) {
      standardize2x2(i)
      if (H.get(i + 1, i) !== 0) i++
    }
  }

  // 3. Extract eigenvalues (and eigenvectors via quasi-triangular back-substitution on T = H)
  const valRe = new Array<number>(n).fill(0)
  const valIm = new Array<number>(n).fill(0)
  let idx = 0
  while (idx < n) {
    if (idx < n - 1 && H.get(idx + 1, idx) !== 0) {
      const a = H.get(idx, idx), b = H.get(idx, idx + 1)
      const c0 = H.get(idx + 1, idx), d = H.get(idx + 1, idx + 1)
      const mu = 0.5 * (a + d)
      const disc = 0.25 * (a - d) * (a - d) + b * c0
      const omega = Math.sqrt(Math.max(0, -disc))
      valRe[idx] = mu; valIm[idx] = omega
      valRe[idx + 1] = mu; valIm[idx + 1] = -omega
      idx += 2
    } else {
      valRe[idx] = H.get(idx, idx)
      valIm[idx] = 0
      idx += 1
    }
  }

  const values = new Matrix(n, 1, valRe, valIm)
  if (!computeVectors) {
    return { values, V: Matrix.zeros(0, 0), D: Matrix.zeros(0, 0) }
  }

  const dRe = new Array<number>(n * n).fill(0)
  const dIm = new Array<number>(n * n).fill(0)
  for (let i = 0; i < n; i++) {
    dRe[i * n + i] = valRe[i]
    dIm[i * n + i] = valIm[i]
  }
  const D = new Matrix(n, n, dRe, dIm)

  const vRe = new Array<number>(n * n).fill(0)
  const vIm = new Array<number>(n * n).fill(0)
  const smin = EPS * normH

  let k = 0
  while (k < n) {
    if (valIm[k] === 0) {
      // Real eigenvalue lambda = valRe[k]: solve (H - lambda*I) u = 0 for u[0..k]
      const lambda = valRe[k]
      const u = new Array<number>(n).fill(0)
      u[k] = 1
      let r = k - 1
      while (r >= 0) {
        if (r > 0 && H.get(r, r - 1) !== 0) {
          // 2x2 block at (r-1, r)
          let rhs0 = 0, rhs1 = 0
          for (let j = r + 1; j <= k; j++) {
            rhs0 -= H.get(r - 1, j) * u[j]
            rhs1 -= H.get(r, j) * u[j]
          }
          const a11 = H.get(r - 1, r - 1) - lambda, a12 = H.get(r - 1, r)
          const a21 = H.get(r, r - 1), a22 = H.get(r, r) - lambda
          let det = a11 * a22 - a12 * a21
          if (Math.abs(det) < smin) det = det >= 0 ? smin : -smin
          u[r - 1] = (rhs0 * a22 - a12 * rhs1) / det
          u[r] = (a11 * rhs1 - rhs0 * a21) / det
          r -= 2
        } else {
          let rhs = 0
          for (let j = r + 1; j <= k; j++) rhs -= H.get(r, j) * u[j]
          let denom = H.get(r, r) - lambda
          if (Math.abs(denom) < smin) denom = denom >= 0 ? smin : -smin
          u[r] = rhs / denom
          r -= 1
        }
      }
      // Multiply v = Q * u and normalize
      let norm2 = 0
      const col = new Array<number>(n)
      for (let i = 0; i < n; i++) {
        let s = 0
        for (let j = 0; j <= k; j++) s += Q.get(i, j) * u[j]
        col[i] = s
        norm2 += s * s
      }
      const invN = 1 / (Math.sqrt(norm2) || 1)
      for (let i = 0; i < n; i++) vRe[i * n + k] = col[i] * invN
      k += 1
    } else {
      // Complex conjugate pair mu +- i*omega at (k, k+1)
      const mu = valRe[k], omega = valIm[k]
      const zr = new Array<number>(n).fill(0)
      const zi = new Array<number>(n).fill(0)
      const a = H.get(k, k), b = H.get(k, k + 1)
      const c0 = H.get(k + 1, k), d = H.get(k + 1, k + 1)
      if (Math.abs(b) >= Math.abs(c0)) {
        zr[k] = b; zi[k] = 0
        zr[k + 1] = mu - a; zi[k + 1] = omega
      } else {
        zr[k] = mu - d; zi[k] = omega
        zr[k + 1] = c0; zi[k + 1] = 0
      }

      let r = k - 1
      while (r >= 0) {
        if (r > 0 && H.get(r, r - 1) !== 0) {
          // Complex 2x2 system: (H_{r-1..r, r-1..r} - (mu + i*omega)*I) z = rhs
          let rhs0r = 0, rhs0i = 0, rhs1r = 0, rhs1i = 0
          for (let j = r + 1; j <= k + 1; j++) {
            rhs0r -= H.get(r - 1, j) * zr[j]; rhs0i -= H.get(r - 1, j) * zi[j]
            rhs1r -= H.get(r, j) * zr[j]; rhs1i -= H.get(r, j) * zi[j]
          }
          const a11r = H.get(r - 1, r - 1) - mu, a11i = -omega, a12r = H.get(r - 1, r)
          const a21r = H.get(r, r - 1), a22r = H.get(r, r) - mu, a22i = -omega
          const [p1r, p1i] = complexMul(a11r, a11i, a22r, a22i)
          let detr = p1r - a12r * a21r, deti = p1i
          if (Math.hypot(detr, deti) < smin) detr = smin
          // num0 = rhs0 * a22 - a12 * rhs1
          const [m0r, m0i] = complexMul(rhs0r, rhs0i, a22r, a22i)
          const num0r = m0r - a12r * rhs1r, num0i = m0i - a12r * rhs1i
          // num1 = a11 * rhs1 - rhs0 * a21
          const [m1r, m1i] = complexMul(a11r, a11i, rhs1r, rhs1i)
          const num1r = m1r - a21r * rhs0r, num1i = m1i - a21r * rhs0i
          ;[zr[r - 1], zi[r - 1]] = complexDiv(num0r, num0i, detr, deti)
          ;[zr[r], zi[r]] = complexDiv(num1r, num1i, detr, deti)
          r -= 2
        } else {
          let rhsr = 0, rhsi = 0
          for (let j = r + 1; j <= k + 1; j++) {
            rhsr -= H.get(r, j) * zr[j]
            rhsi -= H.get(r, j) * zi[j]
          }
          let dr = H.get(r, r) - mu
          const di = -omega
          if (Math.hypot(dr, di) < smin) dr = smin
          ;[zr[r], zi[r]] = complexDiv(rhsr, rhsi, dr, di)
          r -= 1
        }
      }

      // v = Q * z, normalize to unit Euclidean norm, and store conjugate in k+1
      const colR = new Array<number>(n)
      const colI = new Array<number>(n)
      let norm2 = 0
      for (let i = 0; i < n; i++) {
        let sr = 0, si = 0
        for (let j = 0; j <= k + 1; j++) {
          const qij = Q.get(i, j)
          sr += qij * zr[j]
          si += qij * zi[j]
        }
        colR[i] = sr; colI[i] = si
        norm2 += sr * sr + si * si
      }
      const invN = 1 / (Math.sqrt(norm2) || 1)
      for (let i = 0; i < n; i++) {
        const re = colR[i] * invN, im = colI[i] * invN
        vRe[i * n + k] = re; vIm[i * n + k] = im
        vRe[i * n + k + 1] = re; vIm[i * n + k + 1] = -im
      }
      k += 2
    }
  }

  return { values, V: new Matrix(n, n, vRe, vIm), D }
}

/** Polynomial roots via leading/trailing zero deflation + balanced companion matrix Schur eigenvalues. */
export function companionRoots(coeffs: number[]): Matrix {
  let start = 0
  while (start < coeffs.length && coeffs[start] === 0) start++
  const p = coeffs.slice(start)
  if (p.length <= 1) return new Matrix(0, 1)

  // Deflate exact zero roots (trailing zeros)
  let trailingZeros = 0
  while (p.length - 1 - trailingZeros > 0 && p[p.length - 1 - trailingZeros] === 0) trailingZeros++
  const m = p.length - 1 - trailingZeros
  if (m === 0) return Matrix.zeros(trailingZeros, 1)

  let rootRe: number[] = []
  let rootIm: number[] = []

  if (m === 1) {
    rootRe = [-p[1] / p[0]]
    rootIm = [0]
  } else if (m === 2) {
    // Numerically stable Citardauq / quadratic formula avoiding catastrophic cancellation
    const a = p[0], b = p[1], c = p[2]
    const disc = b * b - 4 * a * c
    if (disc >= 0) {
      const sq = Math.sqrt(disc)
      if (b === 0) {
        rootRe = [sq / (2 * a), -sq / (2 * a)]
      } else {
        const q = -0.5 * (b + (b > 0 ? sq : -sq))
        rootRe = [q / a, c / q]
      }
      rootIm = [0, 0]
    } else {
      const re = -b / (2 * a), im = Math.sqrt(-disc) / (2 * Math.abs(a))
      rootRe = [re, re]
      rootIm = [im, -im]
    }
  } else {
    const C = Matrix.zeros(m, m)
    for (let j = 0; j < m; j++) C.set(0, j, -p[j + 1] / p[0])
    for (let i = 1; i < m; i++) C.set(i, i - 1, 1)
    // Parlett-Reinsch radix-2 diagonal balancing D^-1 * C * D
    for (let pass = 0; pass < 5; pass++) {
      let changed = false
      for (let i = 0; i < m; i++) {
        let rowNorm = 0, colNorm = 0
        for (let j = 0; j < m; j++) {
          if (j !== i) {
            rowNorm += Math.abs(C.get(i, j))
            colNorm += Math.abs(C.get(j, i))
          }
        }
        if (rowNorm === 0 || colNorm === 0) continue
        let f = 1
        let cN = colNorm
        const s = rowNorm + colNorm
        while (cN < rowNorm / 2) { f *= 2; cN *= 4 }
        while (cN > rowNorm * 2) { f /= 2; cN /= 4 }
        if ((rowNorm / f + colNorm * f) < 0.95 * s) {
          changed = true
          for (let j = 0; j < m; j++) C.set(i, j, C.get(i, j) / f)
          for (let j = 0; j < m; j++) C.set(j, i, C.get(j, i) * f)
        }
      }
      if (!changed) break
    }
    const { values } = eigDecomp(C, false)
    rootRe = [...values.data]
    rootIm = values.imag ? [...values.imag] : new Array<number>(m).fill(0)
  }

  for (let z = 0; z < trailingZeros; z++) {
    rootRe.push(0)
    rootIm.push(0)
  }
  return new Matrix(rootRe.length, 1, rootRe, rootIm)
}
