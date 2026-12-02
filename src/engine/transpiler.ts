// MatFree Engine - Code Transpiler
// Converts MatFree AST to Python (NumPy/SciPy) and Julia

import type { Expr, Stmt, Program } from './ast'
import { TokenType } from './token'
import { Lexer } from './lexer'
import { Parser } from './parser'

interface PyScope {
  vars: Set<string>
  funcs: Set<string>
}

function collectScopeFromStmts(stmts: Stmt[], scope: PyScope): void {
  for (const s of stmts) {
    switch (s.kind) {
      case 'assign':
        if (s.target.kind === 'identifier') {
          if (s.value.kind === 'anonFunc' || s.value.kind === 'funcHandle') scope.funcs.add(s.target.name)
          else scope.vars.add(s.target.name)
        } else if (s.target.kind === 'call' && s.target.callee.kind === 'identifier') {
          scope.vars.add(s.target.callee.name)
        }
        break
      case 'multiAssign':
        for (const t of s.targets) scope.vars.add(t)
        break
      case 'for':
        scope.vars.add(s.variable)
        collectScopeFromStmts(s.body, scope)
        break
      case 'while':
        collectScopeFromStmts(s.body, scope)
        break
      case 'if':
        for (const b of s.branches) collectScopeFromStmts(b.body, scope)
        break
      case 'switch':
        for (const c of s.cases) collectScopeFromStmts(c.body, scope)
        break
      case 'tryCatch':
        if (s.catchVar) scope.vars.add(s.catchVar)
        collectScopeFromStmts(s.tryBody, scope)
        collectScopeFromStmts(s.catchBody, scope)
        break
      case 'global':
        for (const v of s.variables) scope.vars.add(v)
        break
    }
  }
}

function buildProgramScope(program: Program): PyScope {
  const scope: PyScope = { vars: new Set(), funcs: new Set() }
  for (const fn of program.functions) scope.funcs.add(fn.name)
  collectScopeFromStmts(program.statements, scope)
  return scope
}

function exprHasSliceOrEnd(e: Expr): boolean {
  switch (e.kind) {
    case 'colon':
    case 'end':
      return true
    case 'binary':
      return exprHasSliceOrEnd(e.left) || exprHasSliceOrEnd(e.right)
    case 'unary':
      return exprHasSliceOrEnd(e.operand)
    default:
      return false
  }
}

// ═══════════════════════════════════════════════════════════════
// Python (NumPy/SciPy) Transpiler
// ═══════════════════════════════════════════════════════════════

export function toPython(code: string): string {
  const tokens = new Lexer(code).tokenize()
  const program = new Parser(tokens).parse()
  const scope = buildProgramScope(program)
  const lines: string[] = [
    'import numpy as np',
    'from numpy.linalg import det, inv, eig, svd, norm, solve',
    'import matplotlib.pyplot as plt',
    '',
  ]
  for (const fn of program.functions) lines.push(funcToPy(fn, scope))
  for (const stmt of program.statements) lines.push(stmtPy(stmt, 0, scope))
  return lines.join('\n')
}

function ind(n: number): string { return '    '.repeat(n) }

function stmtPy(s: Stmt, lvl: number, scope: PyScope): string {
  const I = ind(lvl)
  switch (s.kind) {
    case 'expr': return `${I}${exPy(s.expression, scope)}`
    case 'assign': {
      const lhs = s.target.kind === 'call'
        ? formatPyIndexing(s.target.callee, s.target.args, scope)
        : exPy(s.target, scope)
      return `${I}${lhs} = ${exPy(s.value, scope)}`
    }
    case 'multiAssign': return `${I}${s.targets.join(', ')} = ${exPy(s.value, scope)}`
    case 'if': {
      let out = ''
      for (let i = 0; i < s.branches.length; i++) {
        const b = s.branches[i]
        if (i === 0) out += `${I}if ${b.condition ? exPy(b.condition, scope) : 'True'}:\n`
        else if (b.condition) out += `${I}elif ${exPy(b.condition, scope)}:\n`
        else out += `${I}else:\n`
        for (const st of b.body) out += stmtPy(st, lvl + 1, scope) + '\n'
      }
      return out.trimEnd()
    }
    case 'for': return `${I}for ${s.variable} in ${rangePy(s.range, scope)}:\n` + s.body.map(b => stmtPy(b, lvl + 1, scope)).join('\n')
    case 'while': return `${I}while ${exPy(s.condition, scope)}:\n` + s.body.map(b => stmtPy(b, lvl + 1, scope)).join('\n')
    case 'return': return `${I}return`
    case 'break': return `${I}break`
    case 'continue': return `${I}continue`
    case 'functionDef': return ''
    case 'tryCatch': {
      let out = `${I}try:\n`
      for (const b of s.tryBody) out += stmtPy(b, lvl + 1, scope) + '\n'
      out += `${I}except Exception as ${s.catchVar || 'e'}:\n`
      for (const b of s.catchBody) out += stmtPy(b, lvl + 1, scope) + '\n'
      return out.trimEnd()
    }
    case 'switch': {
      let out = ''
      for (let i = 0; i < s.cases.length; i++) {
        const c = s.cases[i]
        const kw = i === 0 ? 'if' : 'elif'
        if (c.value) out += `${I}${kw} ${exPy(s.expression, scope)} == ${exPy(c.value, scope)}:\n`
        else out += `${I}else:\n`
        for (const b of c.body) out += stmtPy(b, lvl + 1, scope) + '\n'
      }
      return out.trimEnd()
    }
    case 'global': return `${I}global ${s.variables.join(', ')}`
    default: return `${I}# unsupported: ${(s as any).kind}`
  }
}

function funcToPy(f: Extract<Stmt, { kind: 'functionDef' }>, parentScope: PyScope): string {
  const fnScope: PyScope = {
    vars: new Set([...parentScope.vars, ...f.params]),
    funcs: new Set(parentScope.funcs),
  }
  collectScopeFromStmts(f.body, fnScope)
  let out = `def ${f.name}(${f.params.join(', ')}):\n`
  for (const s of f.body) out += stmtPy(s, 1, fnScope) + '\n'
  if (f.returns.length === 1) out += `    return ${f.returns[0]}\n`
  else if (f.returns.length > 1) out += `    return ${f.returns.join(', ')}\n`
  return out
}

function rangePy(e: Expr, scope: PyScope): string {
  if (e.kind === 'colon' && e.start && e.stop) {
    if (e.step) return `range(int(${exPy(e.start, scope)}), int(${exPy(e.stop, scope)})+1, int(${exPy(e.step, scope)}))`
    return `range(int(${exPy(e.start, scope)}), int(${exPy(e.stop, scope)})+1)`
  }
  return exPy(e, scope)
}

function isScalarLike(e: Expr): boolean {
  if (e.kind === 'number' || e.kind === 'bool') return true
  if (e.kind === 'identifier' && (e.name === 'pi' || e.name === 'inf' || e.name === 'Inf' || e.name === 'nan' || e.name === 'NaN' || e.name === 'eps')) return true
  if (e.kind === 'unary' && !e.postfix) return isScalarLike(e.operand)
  return false
}

function zeroBasedPy(e: Expr, scope: PyScope): string {
  if (e.kind === 'number' && !e.isComplex && Number.isInteger(e.value)) {
    return String(e.value - 1)
  }
  if (e.kind === 'end') return '-1'
  if (e.kind === 'binary' && e.op === TokenType.MINUS && e.left.kind === 'end' && e.right.kind === 'number' && Number.isInteger(e.right.value)) {
    return String(-1 - e.right.value)
  }
  return `${exPy(e, scope)} - 1`
}

function pySliceStop(e: Expr, scope: PyScope): string {
  // 1-based inclusive stop equals 0-based exclusive stop, EXCEPT for `end` (`:` -> empty stop) and `end - k` (`-k`).
  if (e.kind === 'end') return ''
  if (e.kind === 'binary' && e.op === TokenType.MINUS && e.left.kind === 'end' && e.right.kind === 'number' && Number.isInteger(e.right.value)) {
    return e.right.value === 0 ? '' : String(-e.right.value)
  }
  return exPy(e, scope)
}

function pySubscriptArg(e: Expr, scope: PyScope): string {
  if (e.kind === 'colon') {
    if (!e.start && !e.stop) return ':'
    if (e.start && e.stop) {
      const start = zeroBasedPy(e.start, scope)
      const stop = pySliceStop(e.stop, scope)
      if (e.step) return `${start}:${stop}:${exPy(e.step, scope)}`
      return `${start}:${stop}`
    }
    return ':'
  }
  return zeroBasedPy(e, scope)
}

function formatPyIndexing(callee: Expr, args: Expr[], scope: PyScope): string {
  const obj = exPy(callee, scope)
  const subs = args.map(a => pySubscriptArg(a, scope)).join(', ')
  return `${obj}[${subs}]`
}

function isArrayIndexingCall(callee: Expr, args: Expr[], scope: PyScope): boolean {
  if (args.length === 0) return false
  if (callee.kind === 'identifier') {
    const name = callee.name
    if (name in PY_FUNCS || KNOWN_ENGINE_FUNCS.has(name) || scope.funcs.has(name)) return false
    if (scope.vars.has(name)) return true
    if (args.some(exprHasSliceOrEnd)) return true
    // Uppercase matrix names (e.g. A(1), X(i, j)) in standalone snippets
    if (/^[A-Z][A-Za-z0-9_]*$/.test(name)) return true
    return false
  }
  return args.some(exprHasSliceOrEnd)
}

function exPy(e: Expr, scope: PyScope): string {
  switch (e.kind) {
    case 'number': return e.isComplex ? `complex(${e.value}, ${e.imagValue})` : e.value.toString()
    case 'string': return `'${e.value}'`
    case 'bool': return e.value ? 'True' : 'False'
    case 'identifier': return pyName(e.name)
    case 'binary': {
      if (e.op === TokenType.BACKSLASH) {
        return isScalarLike(e.left) ? `(${exPy(e.right, scope)} / ${exPy(e.left, scope)})` : `np.linalg.solve(${exPy(e.left, scope)}, ${exPy(e.right, scope)})`
      }
      if (e.op === TokenType.DOT_BACKSLASH) {
        return `(${exPy(e.right, scope)} / ${exPy(e.left, scope)})`
      }
      if (e.op === TokenType.STAR && (isScalarLike(e.left) || isScalarLike(e.right))) {
        return `(${exPy(e.left, scope)} * ${exPy(e.right, scope)})`
      }
      return `(${exPy(e.left, scope)} ${pyOp(e.op)} ${exPy(e.right, scope)})`
    }
    case 'unary': {
      if (e.postfix) {
        return e.op === TokenType.DOT_TRANSPOSE ? `${exPy(e.operand, scope)}.T` : `${exPy(e.operand, scope)}.conj().T`
      }
      if (e.op === TokenType.PLUS) return `(+${exPy(e.operand, scope)})`
      if (e.op === TokenType.NOT) return `np.logical_not(${exPy(e.operand, scope)})`
      return `(-${exPy(e.operand, scope)})`
    }
    case 'call': {
      if (isArrayIndexingCall(e.callee, e.args, scope)) {
        return formatPyIndexing(e.callee, e.args, scope)
      }
      const name = e.callee.kind === 'identifier' ? e.callee.name : exPy(e.callee, scope)
      const args = e.args.map(a => exPy(a, scope)).join(', ')
      const mapped = PY_FUNCS[name]
      return mapped ? `${mapped}(${args})` : `${name}(${args})`
    }
    case 'cellIndex': return `${exPy(e.object, scope)}[${e.indices.map(i => zeroBasedPy(i, scope)).join(', ')}]`
    case 'dot': return `${exPy(e.object, scope)}.${e.field}`
    case 'matrix': {
      const rows = e.rows.map(r => `[${r.map(c => exPy(c, scope)).join(', ')}]`)
      return rows.length === 1 ? `np.array(${rows[0]})` : `np.array([${rows.join(', ')}])`
    }
    case 'cellArray': return `[${e.rows.flat().map(c => exPy(c, scope)).join(', ')}]`
    case 'colon': {
      if (e.start && e.stop) {
        if (e.step) return `np.arange(${exPy(e.start, scope)}, ${exPy(e.stop, scope)}+1, ${exPy(e.step, scope)})`
        return `np.arange(${exPy(e.start, scope)}, ${exPy(e.stop, scope)}+1)`
      }
      return ':'
    }
    case 'end': return '-1'
    case 'anonFunc': {
      const subScope: PyScope = { vars: new Set(scope.vars), funcs: new Set(scope.funcs) }
      for (const p of e.params) subScope.vars.delete(p)
      return `lambda ${e.params.join(', ')}: ${exPy(e.body, subScope)}`
    }
    case 'funcHandle': return PY_FUNCS[e.name] ?? e.name
    default: return `# ${(e as any).kind}`
  }
}

function pyName(n: string): string {
  if (n === 'pi') return 'np.pi'
  if (n === 'inf' || n === 'Inf') return 'np.inf'
  if (n === 'nan' || n === 'NaN') return 'np.nan'
  if (n === 'eps') return 'np.finfo(float).eps'
  return n
}

function pyOp(op: TokenType): string {
  switch (op) {
    case TokenType.PLUS: return '+'
    case TokenType.MINUS: return '-'
    case TokenType.STAR: return '@'
    case TokenType.SLASH: return '/'
    case TokenType.CARET: return '**'
    case TokenType.DOT_STAR: return '*'
    case TokenType.DOT_SLASH: return '/'
    case TokenType.DOT_CARET: return '**'
    case TokenType.EQ: return '=='
    case TokenType.NE: return '!='
    case TokenType.LT: return '<'
    case TokenType.GT: return '>'
    case TokenType.LE: return '<='
    case TokenType.GE: return '>='
    case TokenType.AND: return '&'
    case TokenType.OR: return '|'
    case TokenType.SHORT_AND: return 'and'
    case TokenType.SHORT_OR: return 'or'
    default: return '?'
  }
}

const PY_FUNCS: Record<string, string> = {
  'zeros': 'np.zeros', 'ones': 'np.ones', 'eye': 'np.eye', 'rand': 'np.random.rand',
  'randn': 'np.random.randn', 'linspace': 'np.linspace', 'logspace': 'np.logspace',
  'sin': 'np.sin', 'cos': 'np.cos', 'tan': 'np.tan', 'asin': 'np.arcsin', 'acos': 'np.arccos', 'atan': 'np.arctan', 'atan2': 'np.arctan2',
  'sinh': 'np.sinh', 'cosh': 'np.cosh', 'tanh': 'np.tanh',
  'exp': 'np.exp', 'log': 'np.log', 'log2': 'np.log2', 'log10': 'np.log10',
  'sqrt': 'np.sqrt', 'abs': 'np.abs', 'angle': 'np.angle', 'real': 'np.real', 'imag': 'np.imag', 'conj': 'np.conj',
  'floor': 'np.floor', 'ceil': 'np.ceil', 'round': 'np.round', 'fix': 'np.trunc', 'mod': 'np.mod', 'rem': 'np.fmod',
  'sum': 'np.sum', 'prod': 'np.prod', 'min': 'np.min', 'max': 'np.max', 'cumsum': 'np.cumsum', 'cumprod': 'np.cumprod',
  'mean': 'np.mean', 'std': 'np.std', 'var': 'np.var', 'median': 'np.median',
  'det': 'np.linalg.det', 'inv': 'np.linalg.inv', 'eig': 'np.linalg.eig',
  'svd': 'np.linalg.svd', 'qr': 'np.linalg.qr', 'chol': 'np.linalg.cholesky', 'norm': 'np.linalg.norm', 'pinv': 'np.linalg.pinv',
  'dot': 'np.vdot', 'cross': 'np.cross',
  'size': 'np.shape', 'length': 'len', 'numel': 'np.size', 'reshape': 'np.reshape',
  'sort': 'np.sort', 'unique': 'np.unique', 'diag': 'np.diag', 'trace': 'np.trace',
  'fft': 'np.fft.fft', 'ifft': 'np.fft.ifft', 'fft2': 'np.fft.fft2', 'ifft2': 'np.fft.ifft2', 'fftshift': 'np.fft.fftshift', 'ifftshift': 'np.fft.ifftshift',
  'plot': 'plt.plot', 'scatter': 'plt.scatter', 'bar': 'plt.bar', 'hist': 'plt.hist', 'stem': 'plt.stem',
  'errorbar': 'plt.errorbar', 'quiver': 'plt.quiver', 'boxplot': 'plt.boxplot',
  'title': 'plt.title', 'xlabel': 'plt.xlabel', 'ylabel': 'plt.ylabel',
  'legend': 'plt.legend', 'grid': 'plt.grid', 'figure': 'plt.figure', 'subplot': 'plt.subplot',
  'disp': 'print', 'fprintf': 'print',
}

const KNOWN_ENGINE_FUNCS = new Set([
  'lu', 'linsolve', 'expm', 'logm', 'sqrtm', 'cond', 'rank', 'rref', 'null_space',
  'polyfit', 'polyval', 'roots', 'poly', 'conv', 'deconv',
  'ode45', 'integral', 'trapz', 'cumtrapz', 'diff', 'gradient', 'interp1',
  'fzero', 'fminbnd', 'fminsearch', 'lsqnonlin', 'lsqcurvefit', 'fsolve',
  'besselj', 'bessely', 'besseli', 'besselk', 'airy', 'legendre', 'ellipke',
  'gamma', 'gammaln', 'factorial', 'beta', 'erf', 'erfc', 'erfinv', 'erfcinv', 'psi',
  'pca', 'kmeans', 'regress', 'corrcoef', 'cov', 'histcounts', 'quantile', 'prctile',
  'symdiff', 'symint', 'symsolve', 'symsimplify', 'symexpand', 'symsubs', 'symtaylor',
])

// ═══════════════════════════════════════════════════════════════
// Julia Transpiler
// ═══════════════════════════════════════════════════════════════

export function toJulia(code: string): string {
  const tokens = new Lexer(code).tokenize()
  const program = new Parser(tokens).parse()
  const scope = buildProgramScope(program)
  const lines: string[] = ['using LinearAlgebra', 'using Plots', 'using Statistics', '']
  for (const fn of program.functions) lines.push(funcToJl(fn, scope))
  for (const stmt of program.statements) lines.push(stmtJl(stmt, 0, scope))
  return lines.join('\n')
}

function stmtJl(s: Stmt, lvl: number, scope: PyScope): string {
  const I = ind(lvl)
  switch (s.kind) {
    case 'expr': return `${I}${exJl(s.expression, scope)}`
    case 'assign': {
      const lhs = s.target.kind === 'call'
        ? `${exJl(s.target.callee, scope)}[${s.target.args.map(a => exJl(a, scope)).join(', ')}]`
        : exJl(s.target, scope)
      return `${I}${lhs} = ${exJl(s.value, scope)}`
    }
    case 'multiAssign': return `${I}${s.targets.join(', ')} = ${exJl(s.value, scope)}`
    case 'if': {
      let out = ''
      for (let i = 0; i < s.branches.length; i++) {
        const b = s.branches[i]
        if (i === 0) out += `${I}if ${b.condition ? exJl(b.condition, scope) : 'true'}\n`
        else if (b.condition) out += `${I}elseif ${exJl(b.condition, scope)}\n`
        else out += `${I}else\n`
        for (const st of b.body) out += stmtJl(st, lvl + 1, scope) + '\n'
      }
      out += `${I}end`; return out
    }
    case 'for': {
      const range = s.range
      if (range.kind === 'colon' && range.start && range.stop) {
        const r = range.step ? `${exJl(range.start, scope)}:${exJl(range.step, scope)}:${exJl(range.stop, scope)}` : `${exJl(range.start, scope)}:${exJl(range.stop, scope)}`
        return `${I}for ${s.variable} in ${r}\n` + s.body.map(b => stmtJl(b, lvl + 1, scope)).join('\n') + `\n${I}end`
      }
      return `${I}for ${s.variable} in ${exJl(range, scope)}\n` + s.body.map(b => stmtJl(b, lvl + 1, scope)).join('\n') + `\n${I}end`
    }
    case 'while': return `${I}while ${exJl(s.condition, scope)}\n` + s.body.map(b => stmtJl(b, lvl + 1, scope)).join('\n') + `\n${I}end`
    case 'switch': {
      let out = ''
      for (let i = 0; i < s.cases.length; i++) {
        const c = s.cases[i]
        const kw = i === 0 ? 'if' : 'elseif'
        if (c.value) out += `${I}${kw} ${exJl(s.expression, scope)} == ${exJl(c.value, scope)}\n`
        else out += `${I}else\n`
        for (const b of c.body) out += stmtJl(b, lvl + 1, scope) + '\n'
      }
      out += `${I}end`
      return out
    }
    case 'return': return `${I}return`
    case 'break': return `${I}break`
    case 'continue': return `${I}continue`
    case 'functionDef': return ''
    case 'tryCatch': {
      let out = `${I}try\n`; for (const b of s.tryBody) out += stmtJl(b, lvl + 1, scope) + '\n'
      out += `${I}catch ${s.catchVar || 'e'}\n`; for (const b of s.catchBody) out += stmtJl(b, lvl + 1, scope) + '\n'
      out += `${I}end`; return out
    }
    case 'global': return `${I}global ${s.variables.join(', ')}`
    default: return `${I}# ${(s as any).kind}`
  }
}

function funcToJl(f: Extract<Stmt, { kind: 'functionDef' }>, parentScope: PyScope): string {
  const fnScope: PyScope = {
    vars: new Set([...parentScope.vars, ...f.params]),
    funcs: new Set(parentScope.funcs),
  }
  collectScopeFromStmts(f.body, fnScope)
  let out = `function ${f.name}(${f.params.join(', ')})\n`
  for (const s of f.body) out += stmtJl(s, 1, fnScope) + '\n'
  if (f.returns.length === 1) out += `    return ${f.returns[0]}\n`
  else if (f.returns.length > 1) out += `    return (${f.returns.join(', ')})\n`
  out += 'end\n'; return out
}

function exJl(e: Expr, scope: PyScope): string {
  switch (e.kind) {
    case 'number': {
      if (!e.isComplex) return e.value.toString()
      return e.value === 0 ? `${e.imagValue}im` : `(${e.value} + ${e.imagValue}im)`
    }
    case 'string': return `"${e.value}"`
    case 'bool': return e.value ? 'true' : 'false'
    case 'identifier': return e.name === 'pi' ? 'π' : e.name
    case 'binary': return `(${exJl(e.left, scope)} ${jlOp(e.op)} ${exJl(e.right, scope)})`
    case 'unary': {
      if (e.postfix) {
        return e.op === TokenType.DOT_TRANSPOSE ? `transpose(${exJl(e.operand, scope)})` : `${exJl(e.operand, scope)}'`
      }
      if (e.op === TokenType.PLUS) return `(+${exJl(e.operand, scope)})`
      if (e.op === TokenType.NOT) return `(.!${exJl(e.operand, scope)})`
      return `(-${exJl(e.operand, scope)})`
    }
    case 'call': {
      if (isArrayIndexingCall(e.callee, e.args, scope)) {
        return `${exJl(e.callee, scope)}[${e.args.map(a => exJl(a, scope)).join(', ')}]`
      }
      const name = e.callee.kind === 'identifier' ? e.callee.name : exJl(e.callee, scope)
      const args = e.args.map(a => exJl(a, scope)).join(', ')
      const mapped = JL_FUNCS[name]
      return mapped ? `${mapped}(${args})` : `${name}(${args})`
    }
    case 'cellIndex': return `${exJl(e.object, scope)}[${e.indices.map(i => exJl(i, scope)).join(', ')}]`
    case 'dot': return `${exJl(e.object, scope)}.${e.field}`
    case 'matrix': {
      const rows = e.rows.map(r => r.map(c => exJl(c, scope)).join(' '))
      return `[${rows.join('; ')}]`
    }
    case 'colon': {
      if (e.start && e.stop) {
        if (e.step) return `${exJl(rangeBoundJl(e.start), scope)}:${exJl(e.step, scope)}:${exJl(rangeBoundJl(e.stop), scope)}`
        return `${exJl(rangeBoundJl(e.start), scope)}:${exJl(rangeBoundJl(e.stop), scope)}`
      }
      return ':'
    }
    case 'end': return 'end'
    case 'anonFunc': return `(${e.params.join(', ')}) -> ${exJl(e.body, scope)}`
    case 'funcHandle': return e.name
    default: return `# ${(e as any).kind}`
  }
}

function rangeBoundJl(e: Expr): Expr { return e }

function jlOp(op: TokenType): string {
  switch (op) {
    case TokenType.PLUS: return '+'
    case TokenType.MINUS: return '-'
    case TokenType.STAR: return '*'
    case TokenType.SLASH: return '/'
    case TokenType.BACKSLASH: return '\\'
    case TokenType.CARET: return '^'
    case TokenType.DOT_STAR: return '.*'
    case TokenType.DOT_SLASH: return './'
    case TokenType.DOT_BACKSLASH: return '.\\'
    case TokenType.DOT_CARET: return '.^'
    case TokenType.EQ: return '=='
    case TokenType.NE: return '!='
    case TokenType.LT: return '<'
    case TokenType.GT: return '>'
    case TokenType.LE: return '<='
    case TokenType.GE: return '>='
    case TokenType.AND: return '.&'
    case TokenType.OR: return '.|'
    case TokenType.SHORT_AND: return '&&'
    case TokenType.SHORT_OR: return '||'
    default: return '?'
  }
}

const JL_FUNCS: Record<string, string> = {
  'zeros': 'zeros', 'ones': 'ones', 'rand': 'rand', 'randn': 'randn',
  'linspace': 'range', 'disp': 'println', 'fprintf': '@printf',
  'plot': 'plot', 'scatter': 'scatter', 'title': 'title!', 'xlabel': 'xlabel!', 'ylabel': 'ylabel!',
}
