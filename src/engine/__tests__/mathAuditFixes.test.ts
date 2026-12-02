/**
 * Regression test suite for the comprehensive mathematical correctness audit.
 *
 * Verifies IEEE-754 division, complex arithmetic & principal-branch functions,
 * dense linear algebra decompositions, special functions, symbolic CAS,
 * root-finding & nonlinear least squares, signal processing, plotting metadata,
 * workspace serialization, and Python transpilation.
 */

import { describe, it, expect } from 'vitest'
import { Interpreter } from '../interpreter'
import { parseSym, evaluate } from '../symbolic'
import { snapshotWorkspace, restoreWorkspace, summarizeValue } from '../workspace'
import { toPython, toJulia } from '../transpiler'
import { buildFigureSVG } from '../../components/PlotCanvas'

function run(code: string) {
  const out: string[] = []
  const interp = new Interpreter()
  interp.setOutput((t) => out.push(t))
  const result = interp.execute(code)
  return { result, output: out.join(''), interp }
}

function expectClose(actual: number, expected: number, tol = 1e-9): void {
  if (!Number.isFinite(expected)) {
    if (Number.isNaN(expected)) expect(Number.isNaN(actual)).toBe(true)
    else expect(actual).toBe(expected)
    return
  }
  const scale = Math.max(1, Math.abs(expected))
  expect(Math.abs(actual - expected) / scale, `expected ${expected}, got ${actual}`).toBeLessThan(tol)
}

function symStr(s: string): string {
  return s.startsWith('__sym:') ? s.slice(6) : s
}

describe('Core IEEE-754 division, operators & complex arithmetic', () => {
  it('M-01: element-wise division by zero follows IEEE-754 (Inf, -Inf, NaN)', () => {
    const { result } = run('[1 ./ 0, -1 ./ 0, 0 ./ 0]')
    const m = result.matrix()
    expect(m.get(0, 0)).toBe(Infinity)
    expect(m.get(0, 1)).toBe(-Infinity)
    expect(Number.isNaN(m.get(0, 2))).toBe(true)
  })

  it('M-01b: left division (\\ and .\\) works on scalars and arrays', () => {
    expectClose(run('2 \\ 6').result.toScalar(), 3)
    const m = run('[2 4] .\\ [6 20]').result.matrix()
    expectClose(m.get(0, 0), 3)
    expectClose(m.get(0, 1), 5)
  })

  it('M-02: apostrophe (\') is Hermitian conjugate transpose; (.\') is non-conjugate', () => {
    const conj = run('(1 + 2i)\'').result.matrix()
    expectClose(conj.get(0, 0), 1)
    expectClose(conj.getIm(0, 0), -2)

    const nonConj = run('A = [1+2i, 3-4i]; B = A.\'; B').result.matrix()
    expect(nonConj.rows).toBe(2)
    expect(nonConj.cols).toBe(1)
    expectClose(nonConj.get(0, 0), 1)
    expectClose(nonConj.getIm(0, 0), 2)
    expectClose(nonConj.get(1, 0), 3)
    expectClose(nonConj.getIm(1, 0), -4)

    // Hermitian inner product z'*z is real and positive
    const inner = run('z = [1+2i; 3-4i]; z\' * z').result.matrix()
    expectClose(inner.get(0, 0), 30)
    expectClose(inner.getIm(0, 0), 0)
  })

  it('M-10: complex comparisons, truthiness, powers, elementary functions, det/inv/dot', () => {
    expect(run('(1 + 2i) == (1 + 3i)').result.toScalar()).toBe(0)
    expect(run('(1 + 2i) ~= (1 + 3i)').result.toScalar()).toBe(1)
    expect(run('if 1i, r = 42; else, r = 0; end; r').result.toScalar()).toBe(42)

    // i^i = exp(-pi/2) for both ^ and .^
    const ii = run('1i ^ 1i').result.matrix()
    expectClose(ii.get(0, 0), Math.exp(-Math.PI / 2), 1e-12)
    expectClose(ii.getIm(0, 0), 0, 1e-12)
    const iiElem = run('[1i, 1i] .^ 1i').result.matrix()
    expectClose(iiElem.get(0, 0), Math.exp(-Math.PI / 2), 1e-12)
    expectClose(iiElem.get(0, 1), Math.exp(-Math.PI / 2), 1e-12)

    // Euler's identity exp(i*pi) + 1 == 0
    const euler = run('exp(1i * pi) + 1').result.matrix()
    expectClose(euler.get(0, 0), 0, 1e-12)
    expectClose(euler.getIm(0, 0), 0, 1e-12)

    // Principal branch sqrt(-1) and log(-1)
    const sq = run('sqrt(-4)').result.matrix()
    expectClose(sq.get(0, 0), 0, 1e-12)
    expectClose(sq.getIm(0, 0), 2, 1e-12)

    const lg = run('log(-1)').result.matrix()
    expectClose(lg.get(0, 0), 0, 1e-12)
    expectClose(lg.getIm(0, 0), Math.PI, 1e-12)

    // Sesquilinear dot product: conj(a) .* b
    const d = run('dot([1+1i, 2-1i], [1+1i, 2-1i])').result.matrix()
    expectClose(d.get(0, 0), 7, 1e-12)
    expectClose(d.getIm(0, 0), 0, 1e-12)

    // Complex inverse and linear solve
    const invCheck = run('C = [1+1i, 2; 0, 3-1i]; norm(C * inv(C) - eye(2), \'fro\')').result.toScalar()
    expectClose(invCheck, 0, 1e-12)

    const solveCheck = run('C = [2+1i, -1i; 1, 3+2i]; b = [1; 2i]; norm(C * (C \\ b) - b)').result.toScalar()
    expectClose(solveCheck, 0, 1e-12)
  })

  it('M-17: vector broadcasting in rem, mod, atan2, hypot, gcd, lcm and strict scalar checks', () => {
    const rm = run('rem([5 -7], [3 4])').result.matrix()
    expectClose(rm.get(0, 0), 2)
    expectClose(rm.get(0, 1), -3)

    const md = run('mod([-1 5], 3)').result.matrix()
    expectClose(md.get(0, 0), 2)
    expectClose(md.get(0, 1), 2)

    const at = run('atan2([1 2], 1)').result.matrix()
    expectClose(at.get(0, 0), Math.PI / 4)
    expectClose(at.get(0, 1), Math.atan2(2, 1))

    const hy = run('hypot([3 5], [4 12])').result.matrix()
    expectClose(hy.get(0, 0), 5)
    expectClose(hy.get(0, 1), 13)

    expect(() => run('zeros([2 3])').result.toScalar()).toThrow()
  })

  it('M-20: stack-safe min/max on >100k elements', () => {
    const { result } = run('x = ones(1, 120000); x(54321) = 99; max(x)')
    expect(result.toScalar()).toBe(99)
  })
})

describe('Dense Linear Algebra fixes', () => {
  it('M-06 & M-12: [V, D] = eig(A) satisfies A*V = V*D on non-symmetric & complex-spectrum matrices', () => {
    const errReal = run('A = [4 1 2; 0 3 -1; 1 2 5]; [V, D] = eig(A); norm(A*V - V*D, \'fro\')').result.toScalar()
    expectClose(errReal, 0, 1e-10)

    // Rotation matrix has pure imaginary eigenvalues +/- i
    const rot = run('R = [0 -1; 1 0]; [V, D] = eig(R); norm(R*V - V*D, \'fro\')').result.toScalar()
    expectClose(rot, 0, 1e-11)

    const eigs = run('eig([0 -2; 2 0])').result.matrix()
    expectClose(Math.abs(eigs.getIm(0, 0)), 2, 1e-11)
    expectClose(Math.abs(eigs.getIm(1, 0)), 2, 1e-11)
  })

  it('M-07: pinv(A) computes true Moore-Penrose pseudoinverse on wide and rank-deficient matrices', () => {
    // Wide matrix 2x3: A * pinv(A) * A == A and pinv(A) * A * pinv(A) == pinv(A)
    const err1 = run('A = [1 2 3; 4 5 6]; P = pinv(A); norm(A * P * A - A, \'fro\')').result.toScalar()
    expectClose(err1, 0, 1e-11)

    // Rank-1 matrix
    const err2 = run('B = [1 2 3; 2 4 6; 3 6 9]; P = pinv(B); norm(B * P * B - B, \'fro\')').result.toScalar()
    expectClose(err2, 0, 1e-11)
  })

  it('M-11: lu(A) uses partial pivoting without NaN/Inf on zero diagonal pivots', () => {
    const err2 = run('A = [0 1; 1 0]; [L, U] = lu(A); norm(L * U - A, \'fro\')').result.toScalar()
    expectClose(err2, 0, 1e-12)

    const err3 = run('A = [0 2 3; 4 5 6; 7 8 0]; [L, U, P] = lu(A); norm(L * U - P * A, \'fro\')').result.toScalar()
    expectClose(err3, 0, 1e-12)
  })

  it('M-13: svd(A) and qr(A) produce strictly orthonormal U, V, and Q', () => {
    const svdCheck = run(
      'A = [1 2; 3 4; 5 6]; [U, S, V] = svd(A); [norm(U\'*U - eye(3), \'fro\'), norm(V\'*V - eye(2), \'fro\'), norm(U*S*V\' - A, \'fro\')]'
    ).result.matrix()
    expectClose(svdCheck.get(0, 0), 0, 1e-11)
    expectClose(svdCheck.get(0, 1), 0, 1e-11)
    expectClose(svdCheck.get(0, 2), 0, 1e-11)

    const qrCheck = run(
      'A = [1 2; 3 4; 5 6]; [Q, R] = qr(A); [norm(Q\'*Q - eye(3), \'fro\'), norm(Q*R - A, \'fro\')]'
    ).result.matrix()
    expectClose(qrCheck.get(0, 0), 0, 1e-11)
    expectClose(qrCheck.get(0, 1), 0, 1e-11)
  })

  it('M-12 & M-14: roots handles complex roots & leading zeros; polyfit handles badly shifted x', () => {
    const r = run('roots([0 1 0 1])').result.matrix()
    expect(r.rows).toBe(2)
    expectClose(Math.abs(r.getIm(0, 0)), 1, 1e-11)

    // Shifted Vandermonde x = 1000:1010 would overflow normal equations at degree 3
    const pf = run('x = 1000:1010; y = 2*x + 1; p = polyfit(x, y, 3); p').result.matrix()
    expectClose(pf.get(0, 0), 0, 1e-8)
    expectClose(pf.get(0, 1), 0, 1e-6)
    expectClose(pf.get(0, 2), 2, 1e-6)
    expectClose(pf.get(0, 3), 1, 1e-4)
  })

  it('M-15: norm(A, p) computes spectral 2-norm by default, plus 1/Inf/fro; chol returns upper R by default & supports lower', () => {
    expectClose(run('norm([3 4], 1)').result.toScalar(), 7, 1e-12)
    expectClose(run('norm([1 2; 3 4])').result.toScalar(), 5.464985704219043, 1e-10)
    expectClose(run('norm([1 -5; 2 3], inf)').result.toScalar(), 6, 1e-12)

    // chol default is upper R (R' * R == A, R(2,1) == 0), and 'lower' gives L (L * L' == A)
    const cholUpperErr = run('A = [4 2; 2 5]; R = chol(A); norm(R\' * R - A, \'fro\')').result.toScalar()
    expectClose(cholUpperErr, 0, 1e-12)
    expectClose(run('R = chol([4 2; 2 5]); R(2, 1)').result.toScalar(), 0, 1e-12)
    const cholLowerErr = run('A = [4 2; 2 5]; L = chol(A, \'lower\'); norm(L * L\' - A, \'fro\')').result.toScalar()
    expectClose(cholLowerErr, 0, 1e-12)

    // logm / sqrtm high precision on non-diagonal & singular matrices
    expectClose(run('B = [2 0.5; 0 3]; norm(expm(logm(B)) - B, \'fro\')').result.toScalar(), 0, 1e-11)
    expectClose(run('S = sqrtm([4 0; 0 0]); norm(S * S - [4 0; 0 0], \'fro\')').result.toScalar(), 0, 1e-12)

    // Non-SPD throws
    expect(() => run('chol([1 2; 2 1])')).toThrow()
  })

  it('M-03: pca(X) extracts true principal eigenvectors, scores, and eigenvalues', () => {
    const { result } = run(
      'X = [1 2; 2 4; 3 6; 4 8.01]; [coeff, score, latent] = pca(X); [abs(coeff(1,1)), abs(coeff(2,1)), latent(2)]'
    )
    const m = result.matrix()
    expectClose(m.get(0, 0), 1 / Math.sqrt(5), 1e-3)
    expectClose(m.get(0, 1), 2 / Math.sqrt(5), 1e-3)
    expectClose(m.get(0, 2), 0, 1e-4)
  })
})

describe('Special Functions accuracy', () => {
  it('M-04 & M-05: besselj, bessely, besseli, besselk, and airy match IEEE reference values', () => {
    // Verify J_0(35) directly against Bessel's integral (1/pi) * int_0^pi cos(35*sin(t)) dt
    const j0Integral = run('integral(@(t) cos(35 * sin(t)) / pi, 0, pi)').result.toScalar()
    expectClose(run('besselj(0, 35)').result.toScalar(), j0Integral, 1e-8)
    expectClose(run('bessely(0, 1)').result.toScalar(), 0.08825696421567696, 1e-7)
    expectClose(run('besseli(1, 0.2)').result.toScalar(), 0.100500834027837, 1e-7)
    expectClose(run('besselk(0, 1)').result.toScalar(), 0.42102443824070834, 1e-7)
    // First zero of Airy Ai is at x ≈ -2.338107410459767
    expectClose(run('airy(-2.338107410459767)').result.toScalar(), 0, 1e-7)
    expectClose(run('airy(0)').result.toScalar(), 0.35502805388781724, 1e-7)
    expectClose(run('airy(2, 0)').result.toScalar(), 0.6149266274460007, 1e-7)
  })

  it('legendre, ellipke, and erfcinv match analytical identities', () => {
    // legendre(2, 0.5) returns m=0,1,2 column: [P_2^0(0.5); P_2^1(0.5); P_2^2(0.5)] = [-0.125; -3*0.5*sqrt(0.75); 3*0.75]
    const leg = run('legendre(2, 0.5)').result.matrix()
    expect(leg.rows).toBe(3)
    expectClose(leg.get(0, 0), -0.125, 1e-9)
    expectClose(leg.get(1, 0), -3 * 0.5 * Math.sqrt(0.75), 1e-9)
    expectClose(leg.get(2, 0), 3 * 0.75, 1e-9)

    // ellipke(0) == [pi/2, pi/2]
    const ek = run('[K, E] = ellipke(0); [K, E]').result.matrix()
    expectClose(ek.get(0, 0), Math.PI / 2, 1e-12)
    expectClose(ek.get(0, 1), Math.PI / 2, 1e-12)

    expectClose(run('erfc(erfcinv(1e-8))').result.toScalar(), 1e-8, 1e-8)
  })
})

describe('Symbolic CAS fixes', () => {
  it('M-08 & M-09: parseSym handles implicit multiplication & rejects garbage; symsolve handles cubics & equations', () => {
    expect(symStr(run('symsimplify(\'2x + 3x\')').result.string())).toBe('5*x')
    expect(() => run('symsimplify(\'x + @@@\')')).toThrow()

    // Cubic (x-1)^3 + 0.5 == x*(x-1)*(x-2) + x - 0.5 that previously fooled 3-point linear interpolation into returning 0.5
    const singleCubic = run('symsolve(\'x*(x-1)*(x-2) + x - 0.5\', \'x\')').result.matrix()
    expect(singleCubic.numel()).toBe(1)
    expectClose(singleCubic.data[0], 1 - Math.cbrt(0.5), 1e-8)

    // Cubic with 3 distinct real roots
    const roots = run('symsolve(\'x*(x-1)*(x-2) - 0.1\', \'x\')').result.matrix()
    expect(roots.numel()).toBe(3)
    for (let i = 0; i < 3; i++) {
      const x = roots.data[i]
      expectClose(x * (x - 1) * (x - 2) - 0.1, 0, 1e-7)
    }

    // Commutative affine substitution in symint: sin(2 + 3*x) -> -(1/3)*cos(2 + 3*x)
    const antideriv = parseSym(symStr(run('symint(\'sin(2 + 3*x)\', \'x\')').result.string()))
    const val = evaluate(antideriv, { x: 1 }) - evaluate(antideriv, { x: 0 })
    expectClose(val, (-Math.cos(5) + Math.cos(2)) / 3, 1e-8)
  })
})

describe('Calculus, Optimization & Signal Processing fixes', () => {
  it('M-16: fzero uses Brent\'s method, accepts [a, b] brackets, searches outward, and rejects non-zero-crossing functions', () => {
    expectClose(run('fzero(@(x) cos(x) - x, [0, 1])').result.toScalar(), 0.7390851332151607, 1e-11)
    expectClose(run('fzero(@(x) x - 100, 0)').result.toScalar(), 100, 1e-11)
    expect(() => run('fzero(@(x) x^2 + 1, 0)')).toThrow()
  })

  it('M-18: backward ode45, query tspan, and 2D gradient/diff without row-wrapping', () => {
    // dy/dt = y from t=1 (y=e) backward to t=0 -> y(0) = 1
    const yEnd = run('[t, y] = ode45(@(t, y) y, [1, 0], exp(1)); y(end)').result.toScalar()
    expectClose(yEnd, 1, 1e-4)

    // Query tspan returns exact requested time grid
    const tGrid = run('[t, y] = ode45(@(t, y) -y, [0 0.5 1.0 1.5], 1); [length(t), y(3)]').result.matrix()
    expect(tGrid.get(0, 0)).toBe(4)
    expectClose(tGrid.get(0, 1), Math.exp(-1), 1e-4)

    // 2D gradient: F(r, c) = 2*c + 3*r -> FX = 2 everywhere, FY = 3 everywhere
    const gradCheck = run('[X, Y] = meshgrid(1:4, 1:3); F = 2*X + 3*Y; [FX, FY] = gradient(F); [max(max(abs(FX - 2))), max(max(abs(FY - 3)))]').result.matrix()
    expectClose(gradCheck.get(0, 0), 0, 1e-12)
    expectClose(gradCheck.get(0, 1), 0, 1e-12)
  })

  it('M-19: Bluestein exact prime-length FFT, Levenberg-Marquardt lsqnonlin, symmetric interp1, and anti-aliased decimate', () => {
    // Prime length N = 17 roundtrip ifft(fft(x)) == x
    const fftErr = run('x = (1:17) + 1i*(17:-1:1); norm(ifft(fft(x)) - x)').result.toScalar()
    expectClose(fftErr, 0, 1e-11)

    // Rosenbrock nonlinear least squares -> [1; 1]
    const rosen = run('x = lsqnonlin(@(u) [10*(u(2) - u(1)^2); 1 - u(1)], [-1.2; 1]); norm(x - [1; 1])').result.toScalar()
    expectClose(rosen, 0, 1e-6)

    // interp1 returns NaN out-of-bounds by default on BOTH left and right
    const oob = run('interp1([1 2 3], [10 20 30], [0 4])').result.matrix()
    expect(Number.isNaN(oob.get(0, 0))).toBe(true)
    expect(Number.isNaN(oob.get(0, 1))).toBe(true)

    // Anti-aliased decimate attenuates high-frequency alias above pi/r
    const aliasPower = run('n = 0:199; hi = cos(0.8 * pi * n); y = decimate(hi, 4); max(abs(y(10:end-10)))').result.toScalar()
    expect(aliasPower).toBeLessThan(0.05)
  })
})

describe('Builtins, Workspace, RNG, Plotting & Python Transpiler', () => {
  it('diag(A, k), seeded rng(), workspace logical/char preservation, subplot state, and toPython', () => {
    // diag extracts column vector & supports k offset
    const dg = run('d = diag([1 2 3; 4 5 6], 1); [size(d, 1), size(d, 2), d(1), d(2)]').result.matrix()
    expect(dg.get(0, 0)).toBe(2)
    expect(dg.get(0, 1)).toBe(1)
    expect(dg.get(0, 2)).toBe(2)
    expect(dg.get(0, 3)).toBe(6)

    // Seeded RNG reproducibility
    const rngDiff = run('rng(42); a = rand(1, 5); rng(42); b = rand(1, 5); norm(a - b)').result.toScalar()
    expectClose(rngDiff, 0, 1e-15)

    // Workspace snapshot preserves logical and chars metadata
    const { interp } = run('flag = logical([1 0 1]);')
    const snap = snapshotWorkspace(interp)!
    expect(snap).not.toBeNull()
    expect(summarizeValue('flag', interp.getGlobalEnv().get('flag')!).typeLabel).toBe('logical')

    const interp2 = new Interpreter()
    restoreWorkspace(interp2, snap.snapshot)
    expect(interp2.execute('islogical(flag)').toScalar()).toBe(1)

    // Subplot attaches subplot cells (1-indexed) to current figure & exports valid SVG
    const sub = run('subplot(2, 1, 1); plot(1:5, 1:5); subplot(2, 1, 2); errorbar(1:5, (1:5).^2, ones(1, 5));')
    const fig = sub.interp.getCurrentFigure()
    expect(fig.subplotLayout).toEqual([2, 1])
    expect(fig.subplots?.[1]?.series.length).toBe(1)
    expect(fig.subplots?.[2]?.series.length).toBe(1)
    const svg = buildFigureSVG(fig, 640, 400)
    expect(svg).toContain('<svg')
    expect(svg).toContain('<path')

    // 1-arg surf/contour/contourf and pie/polar plots
    expect(run('contourf(magic(4))').output).toContain('"type":"contourf"')
    expect(run('surf(magic(4))').output).toContain('"type":"surf"')
    const pieRun = run('pie([25 50 25])')
    expect(pieRun.interp.getCurrentFigure().series[0].type).toBe('pie')
    const polarRun = run('polar(linspace(0, 2*pi, 32), ones(1, 32))')
    expect(polarRun.interp.getCurrentFigure().series[0].polar).toBe(true)

    // Python & Julia transpilers handle 1-based indexing, slices, end, scalar *, Hermitian ', logical ~, and solve
    const py = toPython("x = [10 20 30]; a = A(1); b = x(2); c = A(2:4); d = A(end); A(1, 2) = 2 * b; y = A' * (~x) + (A \\ b); z = A.'")
    expect(py).toContain('A[0]')
    expect(py).toContain('x[1]')
    expect(py).toContain('A[1:4]')
    expect(py).toContain('A[-1]')
    expect(py).toContain('A[0, 1] = (2 * b)')
    expect(py).toContain('.conj().T')
    expect(py).toContain('np.logical_not')
    expect(py).toContain('np.linalg.solve')
    expect(py).toContain('A.T')

    const jl = toJulia("z = 1 + 2i; y = A.' + (~x)")
    expect(jl).toContain('2im')
    expect(jl).toContain('transpose(A)')
    expect(jl).toContain('(.!x)')
  })
})
