// MatFree Engine - Symbolic Mathematics
// Full CAS: symbolic variables, differentiation, integration, solving, simplification

import { Value, Matrix, RuntimeError } from './value'
import { companionRoots } from './linalg'
import type { Interpreter } from './interpreter'

// ═══════════════════════════════════════════════════════════════
// Symbolic Expression Tree
// ═══════════════════════════════════════════════════════════════

export type SymExpr =
  | { kind: 'num'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'add'; left: SymExpr; right: SymExpr }
  | { kind: 'mul'; left: SymExpr; right: SymExpr }
  | { kind: 'pow'; base: SymExpr; exp: SymExpr }
  | { kind: 'neg'; arg: SymExpr }
  | { kind: 'div'; num: SymExpr; den: SymExpr }
  | { kind: 'fn'; name: string; arg: SymExpr }

// Constructors
const N = (v: number): SymExpr => ({ kind: 'num', value: v })
const V = (n: string): SymExpr => ({ kind: 'var', name: n })
const ADD = (a: SymExpr, b: SymExpr): SymExpr => ({ kind: 'add', left: a, right: b })
const MUL = (a: SymExpr, b: SymExpr): SymExpr => ({ kind: 'mul', left: a, right: b })
const POW = (b: SymExpr, e: SymExpr): SymExpr => ({ kind: 'pow', base: b, exp: e })
const NEG = (a: SymExpr): SymExpr => ({ kind: 'neg', arg: a })
const DIV = (n: SymExpr, d: SymExpr): SymExpr => ({ kind: 'div', num: n, den: d })
const FN = (name: string, arg: SymExpr): SymExpr => ({ kind: 'fn', name, arg })

function isNum(e: SymExpr, v?: number): boolean { return e.kind === 'num' && (v === undefined || e.value === v) }
function isVar(e: SymExpr, n?: string): boolean { return e.kind === 'var' && (n === undefined || e.name === n) }
function eq(a: SymExpr, b: SymExpr): boolean { return symToString(a) === symToString(b) }

// ═══════════════════════════════════════════════════════════════
// Pretty printer
// ═══════════════════════════════════════════════════════════════

export function symToString(e: SymExpr): string {
  switch (e.kind) {
    case 'num': return Number.isInteger(e.value) ? e.value.toString() : e.value.toPrecision(6).replace(/0+$/, '').replace(/\.$/, '')
    case 'var': return e.name
    case 'neg': return isNum(e.arg) || isVar(e.arg) ? `-${symToString(e.arg)}` : `-(${symToString(e.arg)})`
    case 'add': {
      if (e.right.kind === 'neg') {
        const inner = e.right.arg
        const s = symToString(inner)
        // Parenthesize subtracted sums: a - (b + c), never a - b + c
        return `${wrap(e.left, e)} - ${inner.kind === 'add' ? `(${s})` : s}`
      }
      if (e.right.kind === 'num' && e.right.value < 0) return `${wrap(e.left, e)} - ${Math.abs(e.right.value)}`
      return `${wrap(e.left, e)} + ${wrap(e.right, e)}`
    }
    case 'mul': {
      if (isNum(e.left, -1)) return `-${wrap(e.right, e)}`
      if (isNum(e.left) && e.right.kind !== 'num') return `${symToString(e.left)}*${wrap(e.right, e)}`
      return `${wrap(e.left, e)}*${wrap(e.right, e)}`
    }
    case 'div': return `${wrap(e.num, e)}/${wrap(e.den, e)}`
    case 'pow': {
      const base = wrap(e.base, e), exp = symToString(e.exp)
      return `${base}^${e.exp.kind === 'num' || e.exp.kind === 'var' ? exp : `(${exp})`}`
    }
    case 'fn': return `${e.name}(${symToString(e.arg)})`
  }
}

function wrap(inner: SymExpr, outer: SymExpr): string {
  const needsParens = (inner.kind === 'add' && (outer.kind === 'mul' || outer.kind === 'pow' || outer.kind === 'div')) ||
    (inner.kind === 'neg' && outer.kind === 'mul')
  const s = symToString(inner)
  return needsParens ? `(${s})` : s
}

// ═══════════════════════════════════════════════════════════════
// Parser: string -> SymExpr
// ═══════════════════════════════════════════════════════════════

export function parseSym(input: string): SymExpr {
  // Support equation syntax 'lhs = rhs' by normalizing to '(lhs) - (rhs)'
  const eqIdx = input.indexOf('=')
  if (eqIdx >= 0 && input[eqIdx + 1] !== '=') {
    const lhs = input.slice(0, eqIdx).trim()
    const rhs = input.slice(eqIdx + 1).trim()
    if (!lhs || !rhs || rhs.includes('=')) {
      throw new RuntimeError(`Symbolic parser: invalid equation '${input}'`)
    }
    return ADD(parseSym(lhs), NEG(parseSym(rhs)))
  }

  let pos = 0
  const skip = () => { while (pos < input.length && /\s/.test(input[pos])) pos++ }
  const peek = () => input[pos] || ''
  const advance = () => input[pos++]

  function expr(): SymExpr { return addSub() }

  function addSub(): SymExpr {
    let left = mulDiv()
    skip()
    while (peek() === '+' || peek() === '-') {
      const op = advance(); skip()
      const right = mulDiv()
      left = op === '+' ? ADD(left, right) : ADD(left, NEG(right))
      skip()
    }
    return left
  }

  function mulDiv(): SymExpr {
    let left = unary()
    skip()
    while (true) {
      if (peek() === '*' || peek() === '/') {
        const op = advance(); skip()
        const right = unary()
        left = op === '*' ? MUL(left, right) : DIV(left, right)
        skip()
      } else if (peek() === '(' || /[a-zA-Z]/.test(peek())) {
        // Implicit multiplication via juxtaposition: 2x, 3(x+1), (x+1)(x-1), 2 sin(x)
        const right = power()
        left = MUL(left, right)
        skip()
      } else {
        break
      }
    }
    return left
  }

  function unary(): SymExpr {
    skip()
    if (peek() === '-') { advance(); skip(); return NEG(unary()) }
    if (peek() === '+') { advance(); skip(); return unary() }
    return power()
  }

  function power(): SymExpr {
    const base = atom()
    skip()
    if (peek() === '^') { advance(); skip(); return POW(base, unary()) }
    return base
  }

  function atom(): SymExpr {
    skip()
    if (peek() === '(') {
      advance()
      const e = expr()
      skip()
      if (peek() !== ')') throw new RuntimeError("Symbolic parser: expected ')'")
      advance()
      return e
    }
    if (/\d/.test(peek()) || (peek() === '.' && /\d/.test(input[pos + 1] || ''))) {
      let num = ''
      let hasDot = false
      while (/\d/.test(peek()) || (!hasDot && peek() === '.')) {
        if (peek() === '.') hasDot = true
        num += advance()
      }
      if ((peek() === 'e' || peek() === 'E') && /[\d+-]/.test(input[pos + 1] || '')) {
        const next2 = input[pos + 1] || ''
        if (/\d/.test(next2) || ((next2 === '+' || next2 === '-') && /\d/.test(input[pos + 2] || ''))) {
          num += advance()
          if (peek() === '+' || peek() === '-') num += advance()
          while (/\d/.test(peek())) num += advance()
        }
      }
      const parsed = Number(num)
      if (Number.isNaN(parsed)) throw new RuntimeError(`Symbolic parser: invalid number '${num}'`)
      return N(parsed)
    }
    if (/[a-zA-Z]/.test(peek())) {
      let name = ''
      while (/[a-zA-Z0-9_]/.test(peek())) name += advance()
      skip()
      // Constants
      if (name === 'pi') return N(Math.PI)
      if (name === 'e' && peek() !== '(') return N(Math.E)
      // Function call
      if (peek() === '(') {
        advance()
        const arg = expr()
        skip()
        if (peek() !== ')') throw new RuntimeError(`Symbolic parser: expected ')' after ${name}(...`)
        advance()
        return FN(name, arg)
      }
      return V(name)
    }
    throw new RuntimeError(`Symbolic parser: unexpected '${peek() || 'end of input'}'`)
  }

  const result = expr()
  skip()
  if (pos < input.length) {
    throw new RuntimeError(`Symbolic parser: unexpected '${input.slice(pos)}'`)
  }
  return result
}

// ═══════════════════════════════════════════════════════════════
// Simplification
// ═══════════════════════════════════════════════════════════════

export function simplify(e: SymExpr): SymExpr {
  // Apply rules iteratively until stable
  let prev = '', cur = symToString(e), expr = e
  for (let i = 0; i < 20 && prev !== cur; i++) {
    prev = cur
    expr = simplifyOnce(expr)
    cur = symToString(expr)
  }
  return expr
}

function simplifyOnce(e: SymExpr): SymExpr {
  switch (e.kind) {
    case 'num': case 'var': return e
    case 'neg': {
      const a = simplifyOnce(e.arg)
      if (isNum(a)) return N(-(a as any).value)
      if (a.kind === 'neg') return a.arg
      return NEG(a)
    }
    case 'add': {
      const l = simplifyOnce(e.left), r = simplifyOnce(e.right)
      if (isNum(l, 0)) return r
      if (isNum(r, 0)) return l
      if (isNum(l) && isNum(r)) return N((l as any).value + (r as any).value)
      // Flatten subtracted sums: a - (b + c) = (a - b) - c (signs preserved;
      // double negation inside collapses via the 'neg' rule)
      if (r.kind === 'neg' && r.arg.kind === 'add') {
        return simplifyOnce(ADD(ADD(l, NEG(r.arg.left)), NEG(r.arg.right)))
      }
      // Do NOT convert add(l, neg(r)) to add(l, r) - that would flip the sign of r
      if (eq(l, r)) return simplifyOnce(MUL(N(2), l))
      // Collect like terms: a*x + b*x = (a+b)*x
      const lCoeff = getCoeff(l), rCoeff = getCoeff(r)
      if (lCoeff && rCoeff && eq(lCoeff.term, rCoeff.term))
        return simplifyOnce(MUL(N(lCoeff.coeff + rCoeff.coeff), lCoeff.term))
      return ADD(l, r)
    }
    case 'mul': {
      const l = simplifyOnce(e.left), r = simplifyOnce(e.right)
      if (isNum(l, 0) || isNum(r, 0)) return N(0)
      if (isNum(l, 1)) return r
      if (isNum(r, 1)) return l
      if (isNum(l, -1)) return simplifyOnce(NEG(r))
      if (isNum(l) && isNum(r)) return N((l as any).value * (r as any).value)
      // Hoist negation out of products: a*(-b) = -(a*b), (-a)*b = -(a*b)
      if (r.kind === 'neg') return simplifyOnce(NEG(MUL(l, r.arg)))
      if (l.kind === 'neg') return simplifyOnce(NEG(MUL(l.arg, r)))
      if (eq(l, r)) return simplifyOnce(POW(l, N(2)))
      // x^a * x^b = x^(a+b)
      if (l.kind === 'pow' && r.kind === 'pow' && eq(l.base, r.base))
        return simplifyOnce(POW(l.base, simplifyOnce(ADD(l.exp, r.exp))))
      // Distribute numbers: 2*(3*x) = 6*x
      if (isNum(l) && r.kind === 'mul' && isNum(r.left))
        return simplifyOnce(MUL(N((l as any).value * (r.left as any).value), r.right))
      return MUL(l, r)
    }
    case 'div': {
      const n = simplifyOnce(e.num), d = simplifyOnce(e.den)
      if (isNum(n, 0)) return N(0)
      if (isNum(d, 1)) return n
      if (eq(n, d)) return N(1)
      if (isNum(n) && isNum(d)) return N((n as any).value / (d as any).value)
      // (a/b)/c = a/(b*c)
      if (n.kind === 'div') return simplifyOnce(DIV(n.num, MUL(n.den, d)))
      // x^a / x^b = x^(a-b)
      if (n.kind === 'pow' && d.kind === 'pow' && eq(n.base, d.base))
        return simplifyOnce(POW(n.base, simplifyOnce(ADD(n.exp, NEG(d.exp)))))
      return DIV(n, d)
    }
    case 'pow': {
      const b = simplifyOnce(e.base), ex = simplifyOnce(e.exp)
      if (isNum(ex, 0)) return N(1)
      if (isNum(ex, 1)) return b
      if (isNum(b, 0)) return N(0)
      if (isNum(b, 1)) return N(1)
      if (isNum(b) && isNum(ex)) return N(Math.pow((b as any).value, (ex as any).value))
      // (x^a)^b = x^(a*b)
      if (b.kind === 'pow') return simplifyOnce(POW(b.base, simplifyOnce(MUL(b.exp, ex))))
      return POW(b, ex)
    }
    case 'fn': {
      const a = simplifyOnce(e.arg)
      // Known values
      if (isNum(a)) {
        const v = (a as any).value
        switch (e.name) {
          case 'sin': if (v === 0) return N(0); break
          case 'cos': if (v === 0) return N(1); break
          case 'ln': case 'log': if (v === 1) return N(0); if (v === Math.E) return N(1); break
          case 'exp': if (v === 0) return N(1); break
          case 'sqrt': return POW(a, DIV(N(1), N(2)))
        }
      }
      if (e.name === 'sqrt') return simplifyOnce(POW(a, DIV(N(1), N(2))))
      return FN(e.name, a)
    }
  }
}

function getCoeff(e: SymExpr): { coeff: number; term: SymExpr } | null {
  if (e.kind === 'mul' && e.left.kind === 'num') return { coeff: e.left.value, term: e.right }
  if (e.kind === 'neg') { const inner = getCoeff(e.arg); return inner ? { coeff: -inner.coeff, term: inner.term } : { coeff: -1, term: e.arg } }
  if (e.kind === 'var' || e.kind === 'pow' || e.kind === 'fn') return { coeff: 1, term: e }
  return null
}

// ═══════════════════════════════════════════════════════════════
// Differentiation (d/dx)
// ═══════════════════════════════════════════════════════════════

export function differentiate(e: SymExpr, x: string): SymExpr {
  return simplify(diffRaw(e, x))
}

function diffRaw(e: SymExpr, x: string): SymExpr {
  switch (e.kind) {
    case 'num': return N(0)
    case 'var': return e.name === x ? N(1) : N(0)
    case 'neg': return NEG(diffRaw(e.arg, x))
    case 'add': return ADD(diffRaw(e.left, x), diffRaw(e.right, x))
    case 'mul': // Product rule: (fg)' = f'g + fg'
      return ADD(MUL(diffRaw(e.left, x), e.right), MUL(e.left, diffRaw(e.right, x)))
    case 'div': // Quotient rule: (f/g)' = (f'g - fg') / g^2
      return DIV(ADD(MUL(diffRaw(e.num, x), e.den), NEG(MUL(e.num, diffRaw(e.den, x)))), POW(e.den, N(2)))
    case 'pow': {
      const hasX_base = containsVar(e.base, x), hasX_exp = containsVar(e.exp, x)
      if (!hasX_base && !hasX_exp) return N(0)
      if (hasX_base && !hasX_exp) {
        // Power rule: (f^n)' = n*f^(n-1)*f'
        return MUL(MUL(e.exp, POW(e.base, ADD(e.exp, N(-1)))), diffRaw(e.base, x))
      }
      if (!hasX_base && hasX_exp) {
        // Exponential: (a^g)' = a^g * ln(a) * g'
        return MUL(MUL(e, FN('ln', e.base)), diffRaw(e.exp, x))
      }
      // General: f^g = e^(g*ln(f))
      return diffRaw(FN('exp', MUL(e.exp, FN('ln', e.base))), x)
    }
    case 'fn': {
      const du = diffRaw(e.arg, x) // Chain rule
      switch (e.name) {
        case 'sin': return MUL(FN('cos', e.arg), du)
        case 'cos': return MUL(NEG(FN('sin', e.arg)), du)
        case 'tan': return MUL(POW(FN('cos', e.arg), N(-2)), du)
        case 'exp': return MUL(e, du)
        case 'ln': case 'log': return MUL(DIV(N(1), e.arg), du)
        case 'sqrt': return MUL(DIV(N(1), MUL(N(2), FN('sqrt', e.arg))), du)
        case 'asin': return MUL(DIV(N(1), FN('sqrt', ADD(N(1), NEG(POW(e.arg, N(2)))))), du)
        case 'acos': return MUL(NEG(DIV(N(1), FN('sqrt', ADD(N(1), NEG(POW(e.arg, N(2))))))), du)
        case 'atan': return MUL(DIV(N(1), ADD(N(1), POW(e.arg, N(2)))), du)
        case 'sinh': return MUL(FN('cosh', e.arg), du)
        case 'cosh': return MUL(FN('sinh', e.arg), du)
        case 'tanh': return MUL(ADD(N(1), NEG(POW(FN('tanh', e.arg), N(2)))), du)
        case 'abs': return MUL(DIV(e.arg, FN('abs', e.arg)), du)
        default: throw new RuntimeError(`Cannot differentiate '${e.name}'`)
      }
    }
  }
}

function containsVar(e: SymExpr, x: string): boolean {
  switch (e.kind) {
    case 'num': return false
    case 'var': return e.name === x
    case 'neg': return containsVar(e.arg, x)
    case 'add': case 'mul': return containsVar(e.left, x) || containsVar(e.right, x)
    case 'div': return containsVar(e.num, x) || containsVar(e.den, x)
    case 'pow': return containsVar(e.base, x) || containsVar(e.exp, x)
    case 'fn': return containsVar(e.arg, x)
  }
}

// ═══════════════════════════════════════════════════════════════
// Integration (symbolic, for common forms)
// ═══════════════════════════════════════════════════════════════

export function integrate(e: SymExpr, x: string): SymExpr {
  return simplify(integrateRaw(simplify(e), x))
}

function integrateRaw(e: SymExpr, x: string): SymExpr {
  // Constant
  if (!containsVar(e, x)) return MUL(e, V(x))

  switch (e.kind) {
    case 'var':
      if (e.name === x) return DIV(POW(V(x), N(2)), N(2)) // x -> x^2/2
      return MUL(e, V(x)) // constant * x

    case 'neg': return NEG(integrateRaw(e.arg, x))

    case 'add': return ADD(integrateRaw(e.left, x), integrateRaw(e.right, x))

    case 'mul': {
      // c * f(x) -> c * int(f)
      if (!containsVar(e.left, x)) return MUL(e.left, integrateRaw(e.right, x))
      if (!containsVar(e.right, x)) return MUL(e.right, integrateRaw(e.left, x))
      // Polynomial * polynomial -> expand and integrate term-by-term
      const dl = polyDegree(e.left, x), dr = polyDegree(e.right, x)
      if (dl !== null && dr !== null) {
        const expd = expand(e)
        if (expd.kind !== 'mul') return integrateRaw(expd, x)
      }
      // Integration by parts: p(x) * g(x) where p is polynomial and g is repeatedly integrable
      if (dl !== null && dr === null) { const r = tryByParts(e.left, e.right, x); if (r) return r }
      if (dr !== null && dl === null) { const r = tryByParts(e.right, e.left, x); if (r) return r }
      break
    }

    case 'pow': {
      // (a*x + b)^n -> (a*x + b)^(n+1) / (a * (n+1)) when n != -1 (covers x^n when a=1, b=0)
      if (polyDegree(e.base, x) === 1 && !containsVar(e.exp, x)) {
        const aExpr = getLinearCoeffExpr(e.base, x)
        if (aExpr) {
          if (isNum(e.exp, -1)) return DIV(FN('ln', FN('abs', e.base)), aExpr)
          const n1 = simplify(ADD(e.exp, N(1)))
          return DIV(POW(e.base, n1), MUL(aExpr, n1))
        }
      }
      // Polynomial raised to positive integer power -> expand and integrate
      if (e.exp.kind === 'num' && Number.isInteger(e.exp.value) && e.exp.value > 1 && polyDegree(e.base, x) !== null) {
        const expd = expand(e)
        if (expd.kind !== 'pow') return integrateRaw(expd, x)
      }
      // a^(k*x + c) -> a^(k*x + c) / (k * ln(a))
      if (!containsVar(e.base, x) && polyDegree(e.exp, x) === 1) {
        const kExpr = getLinearCoeffExpr(e.exp, x)
        if (kExpr) return DIV(e, MUL(kExpr, FN('ln', e.base)))
      }
      break
    }

    case 'div': {
      // f(x)/c
      if (!containsVar(e.den, x)) return DIV(integrateRaw(e.num, x), e.den)
      // c / (a*x + b) -> (c / a) * ln|a*x + b|
      if (!containsVar(e.num, x) && polyDegree(e.den, x) === 1) {
        const aExpr = getLinearCoeffExpr(e.den, x)
        if (aExpr) return MUL(DIV(e.num, aExpr), FN('ln', FN('abs', e.den)))
      }
      break
    }

    case 'fn': {
      // Simple substitution: if arg is x directly
      if (isVar(e.arg, x)) {
        switch (e.name) {
          case 'sin': return NEG(FN('cos', V(x)))
          case 'cos': return FN('sin', V(x))
          case 'tan': return NEG(FN('ln', FN('abs', FN('cos', V(x)))))
          case 'exp': return FN('exp', V(x))
          case 'ln': case 'log': return ADD(MUL(V(x), FN('ln', V(x))), NEG(V(x)))
          case 'sinh': return FN('cosh', V(x))
          case 'cosh': return FN('sinh', V(x))
          case 'tanh': return FN('ln', FN('cosh', V(x)))
          case 'sec': return FN('ln', FN('abs', ADD(FN('sec', V(x)), FN('tan', V(x)))))
          case 'asin': return ADD(MUL(V(x), FN('asin', V(x))), FN('sqrt', ADD(N(1), NEG(POW(V(x), N(2))))))
          case 'acos': return ADD(MUL(V(x), FN('acos', V(x))), NEG(FN('sqrt', ADD(N(1), NEG(POW(V(x), N(2)))))))
          case 'atan': return ADD(MUL(V(x), FN('atan', V(x))), NEG(DIV(FN('ln', ADD(N(1), POW(V(x), N(2)))), N(2))))
          case 'sqrt': return MUL(DIV(N(2), N(3)), POW(V(x), DIV(N(3), N(2))))
        }
      }
      // Commutative affine substitution: f(a*x + b) -> F(a*x + b) / a for ANY degree-1 expression in x
      if (polyDegree(e.arg, x) === 1) {
        const aExpr = getLinearCoeffExpr(e.arg, x)
        if (aExpr) {
          const inner = integrateRaw(FN(e.name, V(x)), x)
          return DIV(substitute(inner, x, e.arg), aExpr)
        }
      }
      break
    }
  }

  // Fallback: can't integrate symbolically
  throw new RuntimeError(`Cannot symbolically integrate: ${symToString(e)}`)
}

/** Degree of e as a polynomial in x, or null if e is not polynomial in x. */
function polyDegree(e: SymExpr, x: string): number | null {
  if (!containsVar(e, x)) return 0
  switch (e.kind) {
    case 'var': return e.name === x ? 1 : 0
    case 'neg': return polyDegree(e.arg, x)
    case 'add': {
      const l = polyDegree(e.left, x), r = polyDegree(e.right, x)
      return l === null || r === null ? null : Math.max(l, r)
    }
    case 'mul': {
      const l = polyDegree(e.left, x), r = polyDegree(e.right, x)
      return l === null || r === null ? null : l + r
    }
    case 'pow': {
      if (e.exp.kind === 'num' && Number.isInteger(e.exp.value) && e.exp.value >= 0) {
        const b = polyDegree(e.base, x)
        return b === null ? null : b * e.exp.value
      }
      return null
    }
    case 'div': {
      if (!containsVar(e.den, x)) return polyDegree(e.num, x)
      return null
    }
    default: return null
  }
}

/** Integration by parts: int(u * g) = u*v - int(u' * v), with v = int(g). */
function tryByParts(u: SymExpr, g: SymExpr, x: string): SymExpr | null {
  let v: SymExpr
  try { v = integrateRaw(g, x) } catch { return null }
  const du = differentiate(u, x)
  let rest: SymExpr
  try { rest = integrateRaw(simplify(MUL(du, v)), x) } catch { return null }
  return ADD(MUL(u, v), NEG(rest))
}

/**
 * Exact slope a of a degree-1 affine expression a*x + b (independent of term order,
 * negation, division by constants, or symbolic parameters).
 */
function getLinearCoeffExpr(e: SymExpr, x: string): SymExpr | null {
  if (polyDegree(e, x) !== 1) return null
  const da = simplify(differentiate(e, x))
  if (containsVar(da, x) || isNum(da, 0)) return null
  return da
}

// ═══════════════════════════════════════════════════════════════
// Substitution
// ═══════════════════════════════════════════════════════════════

export function substitute(e: SymExpr, varName: string, replacement: SymExpr): SymExpr {
  switch (e.kind) {
    case 'num': return e
    case 'var': return e.name === varName ? replacement : e
    case 'neg': return NEG(substitute(e.arg, varName, replacement))
    case 'add': return ADD(substitute(e.left, varName, replacement), substitute(e.right, varName, replacement))
    case 'mul': return MUL(substitute(e.left, varName, replacement), substitute(e.right, varName, replacement))
    case 'div': return DIV(substitute(e.num, varName, replacement), substitute(e.den, varName, replacement))
    case 'pow': return POW(substitute(e.base, varName, replacement), substitute(e.exp, varName, replacement))
    case 'fn': return FN(e.name, substitute(e.arg, varName, replacement))
  }
}

// ═══════════════════════════════════════════════════════════════
// Evaluation
// ═══════════════════════════════════════════════════════════════

export function evaluate(e: SymExpr, vars: Record<string, number> = {}): number {
  switch (e.kind) {
    case 'num': return e.value
    case 'var': if (e.name in vars) return vars[e.name]; throw new RuntimeError(`Undefined symbolic variable '${e.name}'`)
    case 'neg': return -evaluate(e.arg, vars)
    case 'add': return evaluate(e.left, vars) + evaluate(e.right, vars)
    case 'mul': return evaluate(e.left, vars) * evaluate(e.right, vars)
    case 'div': return evaluate(e.num, vars) / evaluate(e.den, vars)
    case 'pow': return Math.pow(evaluate(e.base, vars), evaluate(e.exp, vars))
    case 'fn': {
      const a = evaluate(e.arg, vars)
      const fns: Record<string, (x: number) => number> = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log, sqrt: Math.sqrt, abs: Math.abs, asin: Math.asin, acos: Math.acos, atan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh }
      if (e.name in fns) return fns[e.name](a)
      throw new RuntimeError(`Unknown symbolic function '${e.name}'`)
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// Expand / Factor
// ═══════════════════════════════════════════════════════════════

export function expand(e: SymExpr): SymExpr {
  return simplify(expandOnce(simplify(e)))
}

function expandOnce(e: SymExpr): SymExpr {
  switch (e.kind) {
    case 'mul': {
      const l = expandOnce(e.left), r = expandOnce(e.right)
      // a*(b+c) = a*b + a*c
      if (r.kind === 'add') return ADD(expandOnce(MUL(l, r.left)), expandOnce(MUL(l, r.right)))
      if (l.kind === 'add') return ADD(expandOnce(MUL(l.left, r)), expandOnce(MUL(l.right, r)))
      return MUL(l, r)
    }
    case 'pow': {
      const b = expandOnce(e.base), ex = e.exp
      if (ex.kind === 'num' && Number.isInteger(ex.value) && ex.value > 1 && ex.value <= 8 && b.kind === 'add') {
        let result: SymExpr = b
        for (let i = 1; i < ex.value; i++) result = expandOnce(MUL(result, b))
        return result
      }
      return POW(b, ex)
    }
    case 'neg': return NEG(expandOnce(e.arg))
    case 'add': return ADD(expandOnce(e.left), expandOnce(e.right))
    case 'div': return DIV(expandOnce(e.num), expandOnce(e.den))
    default: return e
  }
}

// ═══════════════════════════════════════════════════════════════
// Taylor Series
// ═══════════════════════════════════════════════════════════════

export function taylor(e: SymExpr, x: string, a: number, n: number): SymExpr {
  let result: SymExpr = N(0)
  let deriv = e
  let factorial = 1
  for (let k = 0; k <= n; k++) {
    if (k > 0) factorial *= k
    const coeff = evaluate(deriv, { [x]: a })
    if (Math.abs(coeff) > 1e-14) {
      const term = MUL(DIV(N(coeff), N(factorial)), POW(ADD(V(x), N(-a)), N(k)))
      result = ADD(result, term)
    }
    if (k < n) deriv = differentiate(deriv, x)
  }
  return simplify(result)
}

// ═══════════════════════════════════════════════════════════════
// Equation Solving (symbolic, for simple forms)
// ═══════════════════════════════════════════════════════════════

function cleanNum(v: number): number {
  const rounded = Math.round(v)
  if (Math.abs(v - rounded) < 1e-11 * Math.max(1, Math.abs(rounded))) return rounded === 0 ? 0 : rounded
  return Math.abs(v) < 1e-14 ? 0 : v
}

export function solveSymbolic(e: SymExpr, x: string): SymExpr[] {
  e = simplify(e)
  // Clear constant-free denominators if rational in x: N(x)/D(x) = 0 -> N(x) = 0 (filtering poles)
  let poleGuard: SymExpr | null = null
  if (e.kind === 'div') {
    poleGuard = e.den
    e = simplify(e.num)
  }

  const validRoot = (r: SymExpr): boolean => {
    if (!poleGuard) return true
    try {
      if (r.kind === 'num') return Math.abs(evaluate(poleGuard, { [x]: r.value })) > 1e-9
    } catch { }
    return true
  }

  const deg = polyDegree(e, x)

  if (deg === 0) return []

  // Structural degree 1: exact symbolic linear solve a*x + b = 0 -> x = -b/a
  if (deg === 1) {
    const a = simplify(differentiate(e, x))
    const b = simplify(substitute(e, x, N(0)))
    if (isNum(a, 0)) return []
    const r = simplify(DIV(NEG(b), a))
    if (r.kind === 'num') return validRoot(r) ? [N(cleanNum(r.value))] : []
    return validRoot(r) ? [r] : []
  }

  // Structural degree 2: exact quadratic formula when coefficients are numeric
  if (deg === 2) {
    const quad = extractExactPolyCoeffs(e, x, 2)
    if (quad) {
      const [a, b, c] = quad // a*x^2 + b*x + c
      if (Math.abs(a) > 1e-14) {
        const disc = b * b - 4 * a * c
        if (Math.abs(disc) < 1e-14 * (b * b + Math.abs(4 * a * c))) {
          const r = N(cleanNum(-b / (2 * a)))
          return validRoot(r) ? [r] : []
        }
        if (disc > 0) {
          const sq = Math.sqrt(disc)
          const q = -0.5 * (b + (b >= 0 ? sq : -sq))
          const r1 = cleanNum(q / a)
          const r2 = cleanNum(c / q)
          const out = [N(r1), N(r2)].filter(validRoot)
          return out
        }
        return [] // complex roots
      }
    }
    // Symbolic quadratic fallback: (-b +- sqrt(b^2 - 4ac)) / (2a)
    const d1 = simplify(differentiate(e, x))
    const aSym = simplify(DIV(differentiate(d1, x), N(2)))
    const bSym = simplify(substitute(d1, x, N(0)))
    const cSym = simplify(substitute(e, x, N(0)))
    const discSym = simplify(ADD(POW(bSym, N(2)), NEG(MUL(N(4), MUL(aSym, cSym)))))
    const r1 = simplify(DIV(ADD(NEG(bSym), FN('sqrt', discSym)), MUL(N(2), aSym)))
    const r2 = simplify(DIV(ADD(NEG(bSym), NEG(FN('sqrt', discSym))), MUL(N(2), aSym)))
    return [r1, r2].filter(validRoot)
  }

  // Structural polynomial of degree >= 3: exact companion matrix Schur eigenvalues + Newton polish!
  if (deg !== null && deg >= 3 && deg <= 64) {
    const coeffs = extractExactPolyCoeffs(e, x, deg)
    if (coeffs) {
      const compRoots = companionRoots(coeffs)
      const deriv = simplify(differentiate(e, x))
      const realRoots: number[] = []
      for (let idx = 0; idx < compRoots.numel(); idx++) {
        const cRe = compRoots.data[idx]
        const cIm = compRoots.imag ? compRoots.imag[idx] : 0
        if (Math.abs(cIm) > 1e-6 * Math.max(1, Math.abs(cRe))) continue
        let xr = cRe
        // Polish simple real roots via Newton-Raphson
        for (let it = 0; it < 8; it++) {
          const fx = evaluate(e, { [x]: xr })
          const dfx = evaluate(deriv, { [x]: xr })
          if (Math.abs(dfx) < 1e-13) break
          const step = fx / dfx
          xr -= step
          if (Math.abs(step) < 1e-15 * Math.max(1, Math.abs(xr))) break
        }
        xr = cleanNum(xr)
        if (!realRoots.some(prev => Math.abs(prev - xr) < 1e-7 * Math.max(1, Math.abs(xr)))) {
          realRoots.push(xr)
        }
      }
      realRoots.sort((a, b) => a - b)
      return realRoots.map(v => N(v)).filter(validRoot)
    }
  }

  // Transcendental / general nonlinear equations: bracketed bisection/secant + multi-start Newton
  const deriv = simplify(differentiate(e, x))
  const f = (v: number) => evaluate(e, { [x]: v })
  const df = (v: number) => evaluate(deriv, { [x]: v })
  const found: number[] = []
  const addRoot = (val: number) => {
    if (!Number.isFinite(val)) return
    const fv = f(val)
    if (!Number.isFinite(fv) || Math.abs(fv) > 1e-8) return
    const cleaned = cleanNum(val)
    if (!found.some(r => Math.abs(r - cleaned) < 1e-6 * Math.max(1, Math.abs(cleaned)))) {
      found.push(cleaned)
    }
  }

  // 1. Scan fine grid on [-20, 20] for sign changes (guaranteed roots via bisection + Newton)
  const NGRID = 400
  let prevX = -20
  let prevF = NaN
  try { prevF = f(prevX) } catch { prevF = NaN }
  for (let k = 1; k <= NGRID; k++) {
    const curX = -20 + (40 * k) / NGRID
    let curF = NaN
    try { curF = f(curX) } catch { curF = NaN }
    if (Number.isFinite(curF) && Math.abs(curF) < 1e-12) addRoot(curX)
    else if (Number.isFinite(prevF) && Number.isFinite(curF) && prevF * curF < 0) {
      // Safeguarded bisection + Newton on [prevX, curX]
      let lo = prevX, hi = curX, flo = prevF
      let mid = 0.5 * (lo + hi)
      for (let it = 0; it < 60; it++) {
        mid = 0.5 * (lo + hi)
        const fm = f(mid)
        if (Math.abs(fm) < 1e-14 || Math.abs(hi - lo) < 1e-14) break
        if (flo * fm <= 0) { hi = mid } else { lo = mid; flo = fm }
      }
      addRoot(mid)
    }
    prevX = curX
    prevF = curF
  }

  // 2. Multi-start Newton for even-multiplicity roots (touching zero without sign change) or wider roots
  for (const guess of [-100, -50, -25, -10, -5, -2, -1, -0.5, 0, 0.5, 1, 2, 5, 10, 25, 50, 100]) {
    try {
      let xn = guess
      for (let i = 0; i < 60; i++) {
        const fx = f(xn)
        if (Math.abs(fx) < 1e-12) { addRoot(xn); break }
        const dfx = df(xn)
        if (!Number.isFinite(dfx) || Math.abs(dfx) < 1e-14) break
        xn -= fx / dfx
      }
    } catch { }
  }

  found.sort((a, b) => a - b)
  return found.map(v => N(v)).filter(validRoot)
}

/**
 * Extract exact descending numeric polynomial coefficients [c_d, c_{d-1}, ..., c_0]
 * for a polynomial e(x) of degree d via Taylor derivatives at x = 0.
 * Returns null if e contains symbolic parameters other than x.
 */
function extractExactPolyCoeffs(e: SymExpr, x: string, deg: number): number[] | null {
  try {
    const asc = new Array<number>(deg + 1).fill(0)
    let cur = e
    let fact = 1
    for (let k = 0; k <= deg; k++) {
      if (k > 0) fact *= k
      const val = evaluate(cur, { [x]: 0 })
      if (!Number.isFinite(val)) return null
      asc[k] = val / fact
      if (k < deg) cur = simplify(differentiate(cur, x))
    }
    // Reverse to descending powers [c_deg, ..., c_0]
    return asc.reverse()
  } catch {
    return null
  }
}

// ═══════════════════════════════════════════════════════════════
// Built-in function registrations
// ═══════════════════════════════════════════════════════════════

type BFn = (args: Value[], interp: Interpreter) => Value
const builtins: Map<string, BFn> = new Map()
function reg(name: string, fn: BFn) { builtins.set(name, fn) }

// sym('expression') - create symbolic expression
reg('sym', (a) => Value.fromString(`__sym:${a[0].isString() ? a[0].string() : symToString(parseSym(String(a[0].toScalar())))}`))

// symdiff(expr, var) - symbolic differentiation
reg('symdiff', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const v = a.length > 1 ? a[1].string() : 'x'
  const n = a.length > 2 ? a[2].toScalar() : 1
  let expr = parseSym(exprStr)
  for (let i = 0; i < n; i++) expr = differentiate(expr, v)
  const result = symToString(expr)
  interp.print(`  ${result}\n`)
  return Value.fromString(`__sym:${result}`)
})

// symint(expr, var) - symbolic integration
reg('symint', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const v = a.length > 1 ? a[1].string() : 'x'
  const expr = integrate(parseSym(exprStr), v)
  const result = symToString(expr)
  interp.print(`  ${result}\n`)
  return Value.fromString(`__sym:${result}`)
})

// symsolve(expr, var) - solve equation = 0
reg('symsolve', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const v = a.length > 1 ? a[1].string() : 'x'
  const roots = solveSymbolic(parseSym(exprStr), v)
  if (roots.length === 0) { interp.print('  No solutions found\n'); return Value.empty() }
  interp.print(`  Solutions for ${v}:\n`)
  for (const r of roots) interp.print(`    ${v} = ${symToString(r)}\n`)
  interp.print('\n')
  if (roots.length === 1 && roots[0].kind === 'num') return Value.fromScalar(roots[0].value)
  return Value.fromMatrix(new Matrix(1, roots.length, roots.map(r => r.kind === 'num' ? r.value : NaN)))
})

// symsimplify(expr) - simplify expression
reg('symsimplify', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const result = symToString(simplify(parseSym(exprStr)))
  interp.print(`  ${result}\n`)
  return Value.fromString(`__sym:${result}`)
})

// symexpand(expr) - expand expression
reg('symexpand', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const result = symToString(expand(parseSym(exprStr)))
  interp.print(`  ${result}\n`)
  return Value.fromString(`__sym:${result}`)
})

// symsubs(expr, var, value) - substitute
reg('symsubs', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const v = a[1].string()
  const val = a[2].isString() ? parseSym(a[2].string()) : N(a[2].toScalar())
  const result = simplify(substitute(parseSym(exprStr), v, val))
  const str = symToString(result)
  interp.print(`  ${str}\n`)
  if (result.kind === 'num') return Value.fromScalar(result.value)
  return Value.fromString(`__sym:${str}`)
})

// symtaylor(expr, var, center, order) - Taylor series
reg('symtaylor', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const v = a.length > 1 ? a[1].string() : 'x'
  const center = a.length > 2 ? a[2].toScalar() : 0
  const order = a.length > 3 ? a[3].toScalar() : 5
  const result = taylor(parseSym(exprStr), v, center, order)
  const str = symToString(result)
  interp.print(`  ${str}\n`)
  return Value.fromString(`__sym:${str}`)
})

// symeval(expr, vars...) - evaluate symbolic expression
reg('symeval', (a) => {
  const exprStr = getSymStr(a[0])
  const vars: Record<string, number> = {}
  for (let i = 1; i + 1 < a.length; i += 2) vars[a[i].string()] = a[i + 1].toScalar()
  return Value.fromScalar(evaluate(parseSym(exprStr), vars))
})

// symplot(expr, var, [lo, hi]) - plot symbolic expression
reg('symplot', (a, interp) => {
  const exprStr = getSymStr(a[0])
  const v = a.length > 1 ? a[1].string() : 'x'
  const lo = a.length > 2 ? a[2].toMatrix().data[0] : -5
  const hi = a.length > 2 ? a[2].toMatrix().data[1] : 5
  const n = 200
  const expr = parseSym(exprStr)
  const xs: number[] = [], ys: number[] = []
  for (let i = 0; i < n; i++) {
    const x = lo + i * (hi - lo) / (n - 1)
    xs.push(x)
    try { ys.push(evaluate(expr, { [v]: x })) } catch { ys.push(NaN) }
  }
  // Use the plot system (respecting active subplot if set)
  const fig = interp.getCurrentFigure()
  const target = fig.activeSubplot !== undefined && fig.subplots && fig.subplots[fig.activeSubplot]
    ? fig.subplots[fig.activeSubplot]
    : fig
  if (!fig.hold) target.series = []
  target.series.push({ type: 'line', x: xs, y: ys, label: exprStr })
  target.title = target.title || exprStr
  interp.emitPlot()
  return Value.empty()
})

function getSymStr(v: Value): string {
  if (v.isString()) {
    const s = v.string()
    return s.startsWith('__sym:') ? s.slice(6) : s
  }
  return String(v.toScalar())
}

export function getSymbolicBuiltin(name: string): BFn | undefined { return builtins.get(name) }
export function hasSymbolicBuiltin(name: string): boolean { return builtins.has(name) }
export function allSymbolicNames(): string[] { return [...builtins.keys()] }
