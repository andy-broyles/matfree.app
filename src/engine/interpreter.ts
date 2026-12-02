// MatFree Engine - Tree-walking Interpreter

import { Lexer } from './lexer'
import { Parser } from './parser'
import { Expr, Stmt, Program } from './ast'
import { TokenType } from './token'
import { Value, Matrix, RuntimeError, FuncHandle, assertAllocSize, complexPow } from './value'
import { COLON, toSubscript, indexValue, assignIndexed, assignBraced, braceValues, type Subscript } from './indexing'
import { mldivide, matrixPower } from './linalg'
import type { Debugger } from './debugger'
import { Environment } from './environment'
import { getBuiltin, hasBuiltin } from './builtins'
import type { PlotFigure, PlotCallback } from './plot'
import { createFigure, PALETTE } from './plot'

class BreakSignal { _brand = 'break' as const }
class ContinueSignal { _brand = 'continue' as const }
class ReturnSignal { value?: Value; constructor(v?: Value) { this.value = v } }

export type OutputCallback = (text: string) => void
export type FunctionDef = Extract<Stmt, { kind: 'functionDef' }>
export interface DownloadRequest { name: string; mime: string; content: string }
export type DownloadCallback = (file: DownloadRequest) => void

export class Interpreter {
  private globalEnv = Environment.createGlobal()
  private env: Environment
  private userFunctions: Map<string, FunctionDef> = new Map()
  private functionsVersion = 0
  private output: OutputCallback = () => {}
  private downloadCallback: DownloadCallback | null = null
  private tickCallback: (() => void) | null = null
  // Plotting state
  private plotCallback: PlotCallback = () => {}
  private figures: Map<number, PlotFigure> = new Map()
  private currentFigureId = 1
  // Execution guards: wall-clock budget per execute() call and recursion depth cap.
  // The engine runs on the UI thread, so a runaway `while true` would otherwise
  // freeze the tab — and playground code can arrive from shared ?code= URLs.
  private maxExecutionMs = 10_000
  private deadline = 0
  private callDepth = 0
  private static readonly MAX_CALL_DEPTH = 200
  // Multi-output support: [a, b] = f(...) sets nargoutHint before evaluating the
  // RHS call; the call consumes it and exposes it to builtins via getNargout().
  private nargoutHint = 1
  private activeNargout = 1
  // Optional debugger attachment (non-breaking; null when not debugging)
  private debugger: Debugger | null = null
  private debugStep = 0

  constructor() {
    this.env = this.globalEnv
    // Constants
    this.globalEnv.set('pi', Value.fromScalar(Math.PI))
    this.globalEnv.set('inf', Value.fromScalar(Infinity))
    this.globalEnv.set('Inf', Value.fromScalar(Infinity))
    this.globalEnv.set('nan', Value.fromScalar(NaN))
    this.globalEnv.set('NaN', Value.fromScalar(NaN))
    this.globalEnv.set('eps', Value.fromScalar(2.220446049250313e-16))
    // Complex units: 0 + 1i
    const oneImag = new Matrix(1, 1, [0], [1])
    this.globalEnv.set('i', Value.fromMatrix(oneImag))
    this.globalEnv.set('j', Value.fromMatrix(new Matrix(1, 1, [0], [1])))
  }

  setOutput(cb: OutputCallback) { this.output = cb }
  /** Set the wall-clock budget for a single execute() call. 0 disables the limit. */
  setExecutionLimitMs(ms: number) { this.maxExecutionMs = ms }
  /** Number of outputs requested from the builtin currently executing (1 unless destructured). */
  getNargout(): number { return this.activeNargout }
  setPlotCallback(cb: PlotCallback) { this.plotCallback = cb }
  /** Attach (or clear) a Debugger for step/breakpoint support. Non-breaking when null. */
  setDebugger(d: Debugger | null) { this.debugger = d }
  print(text: string) { this.output(text) }
  currentEnv(): Environment { return this.env }
  getGlobalEnv(): Environment { return this.globalEnv }
  injectVariable(name: string, value: Value): void { this.globalEnv.set(name, value) }

  getUserFunctions(): FunctionDef[] { return [...this.userFunctions.values()] }
  defineFunction(fn: FunctionDef): void { this.userFunctions.set(fn.name, fn); this.functionsVersion++ }
  /** Changes whenever variables or user functions change. */
  stateVersion(): string { return `${Environment.version}:${this.functionsVersion}` }

  /** Called from every loop iteration and function call while code runs. */
  setTickCallback(cb: (() => void) | null) { this.tickCallback = cb }

  /** Route file downloads (writematrix, save, ...) somewhere other than the DOM, e.g. from a Web Worker. */
  setDownloadCallback(cb: DownloadCallback | null) { this.downloadCallback = cb }
  requestDownload(name: string, mime: string, content: string): void {
    if (this.downloadCallback) { this.downloadCallback({ name, mime, content }); return }
    if (typeof document === 'undefined') return
    const url = URL.createObjectURL(new Blob([content], { type: mime }))
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    URL.revokeObjectURL(url)
  }

  // Plotting API
  getCurrentFigure(): PlotFigure {
    if (!this.figures.has(this.currentFigureId)) {
      this.figures.set(this.currentFigureId, createFigure(this.currentFigureId))
    }
    return this.figures.get(this.currentFigureId)!
  }

  setCurrentFigure(id: number): void {
    this.currentFigureId = id
    if (!this.figures.has(id)) this.figures.set(id, createFigure(id))
  }

  emitPlot(): void {
    const fig = this.getCurrentFigure()
    const clonedSubplots = fig.subplots
      ? Object.fromEntries(
          Object.entries(fig.subplots).map(([k, cell]) => [Number(k), { ...cell, series: [...cell.series] }])
        )
      : undefined
    this.plotCallback({
      ...fig,
      series: [...fig.series],
      subplotLayout: fig.subplotLayout ? [...fig.subplotLayout] as [number, number] : undefined,
      subplots: clonedSubplots,
    })
  }

  private checkDeadline(): void {
    if (this.tickCallback) this.tickCallback()
    if (this.deadline > 0 && Date.now() > this.deadline) {
      throw new RuntimeError(
        `Execution time limit exceeded (${this.maxExecutionMs / 1000}s). ` +
        'Check for infinite loops, or reduce the problem size.'
      )
    }
  }

  execute(code: string): Value {
    this.deadline = this.maxExecutionMs > 0 ? Date.now() + this.maxExecutionMs : 0
    this.callDepth = 0
    this.debugStep = 0
    const lexer = new Lexer(code)
    const tokens = lexer.tokenize()
    const parser = new Parser(tokens)
    const program = parser.parse()
    // Register top-level functions
    for (const fn of program.functions) this.defineFunction(fn)
    let result = Value.empty()
    for (const stmt of program.statements) {
      if (stmt.kind === 'functionDef') continue // already registered
      if (this.debugger && this.debugger.shouldPause(this.debugStep + 1)) {
        try { this.debugger.createSnapshot(this.env) } catch {}
      }
      this.debugStep++
      result = this.execStmt(stmt)
    }
    if (this.debugger) {
      try { this.debugger.createSnapshot(this.env) } catch {}
    }
    return result
  }

  callBuiltin(name: string, args: Value[], nargout = 1): Value {
    const fn = getBuiltin(name)
    if (!fn) throw new RuntimeError(`Unknown function '${name}'`)
    const saved = this.activeNargout
    this.activeNargout = nargout
    try { return fn(args, this) }
    finally { this.activeNargout = saved }
  }

  callFuncHandle(fh: FuncHandle, args: Value[], nargout = 1): Value {
    if (fh.type === 'builtin') {
      // @name handles to user functions are also stored with type 'builtin';
      // user functions shadow builtins, matching call-by-name resolution.
      const userFn = this.userFunctions.get(fh.name)
      if (userFn) return this.callUserFunc(userFn, args, nargout)
      return this.callBuiltin(fh.name, args, nargout)
    }
    this.checkDeadline()
    // Anonymous function
    const child = (fh.closure as Environment).createChild()
    for (let i = 0; i < fh.params.length; i++) child.set(fh.params[i], args[i] ?? Value.empty())
    const saved = this.env; this.env = child
    try { return this.evalExpr(fh.body as Expr) }
    finally { this.env = saved }
  }

  private execStmt(stmt: Stmt): Value {
    switch (stmt.kind) {
      case 'expr': return this.execExprStmt(stmt)
      case 'assign': return this.execAssign(stmt)
      case 'multiAssign': return this.execMultiAssign(stmt)
      case 'if': return this.execIf(stmt)
      case 'for': return this.execFor(stmt)
      case 'while': return this.execWhile(stmt)
      case 'switch': return this.execSwitch(stmt)
      case 'tryCatch': return this.execTryCatch(stmt)
      case 'return': throw new ReturnSignal()
      case 'break': throw new BreakSignal()
      case 'continue': throw new ContinueSignal()
      case 'global': stmt.variables.forEach(v => this.env.declareGlobal(v)); return Value.empty()
      case 'functionDef': this.defineFunction(stmt); return Value.empty()
    }
  }

  private execExprStmt(stmt: Extract<Stmt, { kind: 'expr' }>): Value {
    const val = this.evalExpr(stmt.expression)
    if (stmt.printResult && !val.isEmpty()) {
      this.print(val.display('ans'))
      this.env.set('ans', val)
    }
    return val
  }

  private execAssign(stmt: Extract<Stmt, { kind: 'assign' }>): Value {
    const val = this.evalExpr(stmt.value)
    this.assignTarget(stmt.target, val)
    if (stmt.printResult && !val.isEmpty()) {
      const name = stmt.target.kind === 'identifier' ? stmt.target.name : 'ans'
      this.print(val.display(name))
    }
    return val
  }

  private assignTarget(target: Expr, val: Value): void {
    this.store(target, val)
  }

  /** Write next into target, including A(i)=, c{i}=, and nested s.a(i)=. */
  private store(target: Expr, next: Value): void {
    if (target.kind === 'identifier') { this.env.set(target.name, next); return }
    if (target.kind === 'dot') {
      const parent = this.loadBase(target.object)
      const s = parent && parent.isStruct() ? { ...parent.struct() } : {}
      s[target.field] = next
      this.store(target.object, Value.fromStruct(s))
      return
    }
    if (target.kind === 'call') {
      const parent = this.loadBase(target.callee)
      this.store(target.callee, assignIndexed(parent, this.subscripts(parent, target.args), next, true))
      return
    }
    if (target.kind === 'cellIndex') {
      const parent = this.loadBase(target.object)
      this.store(target.object, assignBraced(parent, this.subscripts(parent, target.indices), next, true))
      return
    }
    throw new RuntimeError('Invalid assignment target')
  }

  /** The value currently stored at an assignment base, or undefined if it does not exist yet. */
  private loadBase(expr: Expr): Value | undefined {
    if (expr.kind === 'identifier') return this.env.get(expr.name)
    if (expr.kind === 'dot') {
      const parent = this.loadBase(expr.object)
      if (!parent || !parent.isStruct()) return undefined
      return parent.struct()[expr.field]
    }
    if (expr.kind === 'cellIndex') {
      const parent = this.loadBase(expr.object)
      if (!parent) return undefined
      const vals = braceValues(parent, this.subscripts(parent, expr.indices))
      return vals.length === 1 ? vals[0] : undefined
    }
    if (expr.kind === 'call') {
      const parent = this.loadBase(expr.callee)
      if (!parent) return undefined
      return indexValue(parent, this.subscripts(parent, expr.args))
    }
    return undefined
  }

  /** Evaluate index expressions. `end` is the length of its own dimension; a bare colon selects all. */
  private subscripts(base: Value | undefined, args: Expr[]): Subscript[] {
    const [rows, cols] = base ? base.dims() : [0, 0]
    return args.map((arg, i) => {
      if (arg.kind === 'colon' && !arg.start && !arg.stop) return COLON
      const extent = args.length === 1 ? rows * cols : (i === 0 ? rows : cols)
      return toSubscript(this.resolveEnd(arg, extent), i + 1)
    })
  }

  private execMultiAssign(stmt: Extract<Stmt, { kind: 'multiAssign' }>): Value {
    const n = stmt.targets.length
    // Request n outputs only when the RHS is a direct call — `[a,b] = 2 + f(x)`
    // should not propagate the hint into the subexpression.
    if (stmt.value.kind === 'call') this.nargoutHint = n
    let val: Value
    try { val = this.evalExpr(stmt.value) }
    finally { this.nargoutHint = 1 }
    if (n === 1) {
      if (stmt.targets[0] !== '~') this.env.set(stmt.targets[0], val)
      return val
    }
    // Multi-output functions return a cell of outputs; distribute across targets.
    if (val.isCell()) {
      const c = val.cell()
      if (c.data.length < n) {
        throw new RuntimeError(`Too many output arguments: requested ${n}, function returned ${c.data.length}`)
      }
      for (let i = 0; i < n; i++) {
        if (stmt.targets[i] !== '~') this.env.set(stmt.targets[i], c.data[i])
      }
      return c.data[0]
    }
    throw new RuntimeError(`Too many output arguments: requested ${n}, function returned 1`)
  }

  private execIf(stmt: Extract<Stmt, { kind: 'if' }>): Value {
    for (const branch of stmt.branches) {
      if (!branch.condition || this.evalExpr(branch.condition).toBool()) {
        return this.execBlock(branch.body)
      }
    }
    return Value.empty()
  }

  private execFor(stmt: Extract<Stmt, { kind: 'for' }>): Value {
    const range = this.evalExpr(stmt.range)
    const m = range.toMatrix()
    // Iterate over columns
    for (let c = 0; c < m.cols; c++) {
      if (m.rows === 1) {
        this.env.set(stmt.variable, Value.fromComplex(m.get(0, c), m.getIm(0, c)))
      } else {
        const colRe = new Array<number>(m.rows)
        const colIm = m.imag ? new Array<number>(m.rows) : undefined
        for (let r = 0; r < m.rows; r++) {
          colRe[r] = m.get(r, c)
          if (colIm) colIm[r] = m.getIm(r, c)
        }
        this.env.set(stmt.variable, Value.fromMatrix(new Matrix(m.rows, 1, colRe, colIm)))
      }
      try { this.checkDeadline(); this.execBlock(stmt.body) }
      catch (e) {
        if (e instanceof BreakSignal) break
        if (e instanceof ContinueSignal) continue
        throw e
      }
    }
    return Value.empty()
  }

  private execWhile(stmt: Extract<Stmt, { kind: 'while' }>): Value {
    while (this.evalExpr(stmt.condition).toBool()) {
      try { this.checkDeadline(); this.execBlock(stmt.body) }
      catch (e) {
        if (e instanceof BreakSignal) break
        if (e instanceof ContinueSignal) continue
        throw e
      }
    }
    return Value.empty()
  }

  private execSwitch(stmt: Extract<Stmt, { kind: 'switch' }>): Value {
    const expr = this.evalExpr(stmt.expression)
    for (const c of stmt.cases) {
      if (!c.value) return this.execBlock(c.body)
      if (this.switchMatches(expr, this.evalExpr(c.value))) return this.execBlock(c.body)
    }
    return Value.empty()
  }

  /** A cell case matches when any element matches. */
  private switchMatches(expr: Value, candidate: Value): boolean {
    if (candidate.isCell()) return candidate.cell().data.some(item => !!item && this.switchMatches(expr, item))
    if (expr.isString() && candidate.isString()) return expr.string() === candidate.string()
    if (expr.isString() || candidate.isString()) return false
    if (expr.isMatrix() && candidate.isMatrix()) {
      const a = expr.matrix(), b = candidate.matrix()
      if (!a.isScalar() || !b.isScalar()) return false
      return a.data[0] === b.data[0] && a.getIm(0, 0) === b.getIm(0, 0)
    }
    return expr.toScalar() === candidate.toScalar()
  }

  private execTryCatch(stmt: Extract<Stmt, { kind: 'tryCatch' }>): Value {
    try { return this.execBlock(stmt.tryBody) }
    catch (e: any) {
      if (e instanceof BreakSignal || e instanceof ContinueSignal || e instanceof ReturnSignal) throw e
      if (stmt.catchVar) {
        const msg = e instanceof Error ? e.message : String(e)
        this.env.set(stmt.catchVar, Value.fromStruct({ message: Value.fromString(msg), identifier: Value.fromString('MatFree:error') }))
      }
      return this.execBlock(stmt.catchBody)
    }
  }

  private execBlock(stmts: Stmt[]): Value {
    let result = Value.empty()
    for (const stmt of stmts) result = this.execStmt(stmt)
    return result
  }

  evalExpr(expr: Expr): Value {
    switch (expr.kind) {
      case 'number':
        if (expr.isComplex) {
          const im = (expr as any).imagValue ?? 0
          return Value.fromMatrix(new Matrix(1, 1, [0], [im]))
        }
        return Value.fromScalar(expr.value)
      case 'string': return Value.fromString(expr.value)
      case 'bool': return Value.fromLogical(expr.value)
      case 'identifier': return this.evalIdentifier(expr.name)
      case 'unary': return this.evalUnary(expr)
      case 'binary': return this.evalBinary(expr)
      case 'matrix': return this.evalMatrixLiteral(expr)
      case 'cellArray': return this.evalCellLiteral(expr)
      case 'call': return this.evalCall(expr)
      case 'cellIndex': return this.evalCellIndex(expr)
      case 'dot': return this.evalDot(expr)
      case 'colon': return this.evalColon(expr)
      case 'end': return Value.fromScalar(NaN) // resolved in context
      case 'anonFunc': return Value.fromFuncHandle({ type: 'anonymous', params: expr.params, body: expr.body, closure: this.env })
      case 'funcHandle': return this.evalFuncHandle(expr.name)
    }
  }

  private evalIdentifier(name: string): Value {
    const v = this.env.get(name)
    if (v !== undefined) return v
    if (hasBuiltin(name)) return this.callBuiltin(name, [])
    throw new RuntimeError(`Undefined variable or function '${name}'`)
  }

  private evalFuncHandle(name: string): Value {
    if (hasBuiltin(name)) return Value.fromFuncHandle({ type: 'builtin', name })
    const fn = this.userFunctions.get(name)
    if (fn) return Value.fromFuncHandle({ type: 'builtin', name })
    throw new RuntimeError(`Undefined function '${name}'`)
  }

  private evalUnary(expr: Extract<Expr, { kind: 'unary' }>): Value {
    const val = this.evalExpr(expr.operand)
    switch (expr.op) {
      case TokenType.MINUS: return val.isMatrix() ? Value.fromMatrix(val.matrix().neg()) : Value.fromScalar(-val.toScalar())
      case TokenType.PLUS: return val
      case TokenType.NOT: {
        if (!val.isMatrix()) return Value.fromLogical(!val.toBool())
        const m = val.matrix()
        const im = m.imag
        return Value.fromMatrix(Matrix.logicalFrom(m.rows, m.cols, m.data.map((v, i) => (v === 0 && (!im || im[i] === 0)) ? 1 : 0)))
      }
      case TokenType.TRANSPOSE: {
        if (val.isString()) {
          const codes = [...val.string()].map(ch => ch.charCodeAt(0))
          const m = new Matrix(codes.length, codes.length ? 1 : 0, codes)
          m.chars = true
          return Value.fromMatrix(m)
        }
        const transposed = val.toMatrix().ctranspose()
        if (val.isMatrix() && val.matrix().chars) transposed.chars = true
        return Value.fromMatrix(transposed)
      }
      case TokenType.DOT_TRANSPOSE: {
        if (val.isString()) {
          const codes = [...val.string()].map(ch => ch.charCodeAt(0))
          const m = new Matrix(codes.length, codes.length ? 1 : 0, codes)
          m.chars = true
          return Value.fromMatrix(m)
        }
        const transposed = val.toMatrix().transpose()
        if (val.isMatrix() && val.matrix().chars) transposed.chars = true
        return Value.fromMatrix(transposed)
      }
      default: throw new RuntimeError(`Unknown unary op`)
    }
  }

  private evalBinary(expr: Extract<Expr, { kind: 'binary' }>): Value {
    // Short circuit
    if (expr.op === TokenType.SHORT_AND) { return Value.fromLogical(this.evalExpr(expr.left).toBool() && this.evalExpr(expr.right).toBool()) }
    if (expr.op === TokenType.SHORT_OR) { return Value.fromLogical(this.evalExpr(expr.left).toBool() || this.evalExpr(expr.right).toBool()) }

    const left = this.evalExpr(expr.left), right = this.evalExpr(expr.right)

    // String concat
    if (expr.op === TokenType.PLUS && (left.isString() || right.isString())) {
      const ls = left.isString() ? left.string() : String(left.toScalar())
      const rs = right.isString() ? right.string() : String(right.toScalar())
      return Value.fromString(ls + rs)
    }

    const lm = left.toMatrix(), rm = right.toMatrix()
    switch (expr.op) {
      case TokenType.PLUS: return Value.fromMatrix(lm.add(rm))
      case TokenType.MINUS: return Value.fromMatrix(lm.sub(rm))
      case TokenType.STAR:
        // Complex-aware scalar multiply: if either side is 1x1 (scalar) and any imag present, use elementwise complex mul
        if (lm.isScalar() || rm.isScalar()) {
          const hasCplx = !!(lm.imag || rm.imag)
          if (hasCplx) return Value.fromMatrix(lm.elementMul(rm))
          if (lm.isScalar()) return Value.fromMatrix(rm.scalarOp(lm.scalarValue(), '*'))
          if (rm.isScalar()) return Value.fromMatrix(lm.scalarOp(rm.scalarValue(), '*'))
        }
        return Value.fromMatrix(lm.mul(rm))
      case TokenType.SLASH:
        if (rm.isScalar()) {
          if (lm.imag || rm.imag) return Value.fromMatrix(lm.elementDiv(rm))
          return Value.fromMatrix(lm.scalarOp(rm.scalarValue(), '/'))
        }
        return this.divideMatrices(rm.ctranspose(), lm.ctranspose(), true)
      case TokenType.BACKSLASH:
        if (lm.isScalar()) {
          if (lm.imag || rm.imag) return Value.fromMatrix(rm.elementDiv(lm))
          return Value.fromMatrix(rm.scalarOp(lm.scalarValue(), '/'))
        }
        return this.divideMatrices(lm, rm, false)
      case TokenType.CARET:
        if (!rm.isScalar()) throw new RuntimeError('Matrix power requires scalar exponent')
        {
          const nr = rm.scalarValue(), ni = rm.scalarImag()
          if (lm.isScalar()) {
            const [pr, pi] = complexPow(lm.scalarValue(), lm.scalarImag(), nr, ni)
            return Value.fromComplex(pr, pi)
          }
          if (ni !== 0 || !Number.isInteger(nr)) throw new RuntimeError('Matrix power requires an integer exponent')
          return Value.fromMatrix(matrixPower(lm, nr))
        }
      case TokenType.DOT_STAR: return Value.fromMatrix(lm.elementMul(rm))
      case TokenType.DOT_SLASH: return Value.fromMatrix(lm.elementDiv(rm))
      case TokenType.DOT_BACKSLASH: return Value.fromMatrix(rm.elementDiv(lm))
      case TokenType.DOT_CARET: return Value.fromMatrix(lm.elementPow(rm))
      case TokenType.EQ: return cmpComplexOp(lm, rm, true)
      case TokenType.NE: return cmpComplexOp(lm, rm, false)
      case TokenType.LT: return cmpOp(lm, rm, (a, b) => a < b ? 1 : 0)
      case TokenType.GT: return cmpOp(lm, rm, (a, b) => a > b ? 1 : 0)
      case TokenType.LE: return cmpOp(lm, rm, (a, b) => a <= b ? 1 : 0)
      case TokenType.GE: return cmpOp(lm, rm, (a, b) => a >= b ? 1 : 0)
      case TokenType.AND: return cmpBoolOp(lm, rm, (a, b) => (a && b) ? 1 : 0)
      case TokenType.OR: return cmpBoolOp(lm, rm, (a, b) => (a || b) ? 1 : 0)
      default: throw new RuntimeError(`Unknown binary op`)
    }
  }

  private divideMatrices(a: Matrix, b: Matrix, transposeResult: boolean): Value {
    const solved = mldivide(a, b)
    if (solved.warning) this.print('Warning: ' + solved.warning + '\n')
    return Value.fromMatrix(transposeResult ? solved.x.ctranspose() : solved.x)
  }

  private evalMatrixLiteral(expr: Extract<Expr, { kind: 'matrix' }>): Value {
    if (expr.rows.length === 0) return Value.fromMatrix(new Matrix(0, 0))
    const evaluated = expr.rows.map(row => row.map(e => this.evalExpr(e)))
    if (evaluated.every(row => row.length > 0 && row.every(v => v.isString()))) {
      const lines = evaluated.map(row => row.map(v => v.string()).join(''))
      if (lines.length === 1) return Value.fromString(lines[0])
      throw new RuntimeError('Character arrays with more than one row are not supported yet. Use a cell array of character vectors instead.')
    }
    const rows: Matrix[] = []
    for (const row of evaluated) {
      let combined: Matrix | null = null
      for (const v of row) {
        const m = v.toMatrix()
        combined = combined ? combined.horzcat(m) : m
      }
      if (combined) rows.push(combined)
    }
    if (rows.length === 0) return Value.fromMatrix(new Matrix(0, 0))
    let result = rows[0]
    for (let i = 1; i < rows.length; i++) result = result.vertcat(rows[i])
    return Value.fromMatrix(result)
  }

  private evalCellLiteral(expr: Extract<Expr, { kind: 'cellArray' }>): Value {
    const data: Value[] = []
    let cols = 0, rowCount = 0
    for (const row of expr.rows) { cols = Math.max(cols, row.length); rowCount++ }
    for (const row of expr.rows) for (const e of row) data.push(this.evalExpr(e))
    return Value.fromCell({ rows: rowCount, cols, data })
  }

  private evalCall(expr: Extract<Expr, { kind: 'call' }>): Value {
    // Consume the multi-output hint; nested calls (in args) must not inherit it.
    const nargout = this.nargoutHint
    this.nargoutHint = 1
    // Check if callee is an identifier
    if (expr.callee.kind === 'identifier') {
      const name = expr.callee.name
      // Check if it's a variable (could be func handle or matrix)
      const variable = this.env.get(name)
      if (variable) {
        if (variable.isFuncHandle()) return this.callFuncHandle(variable.funcHandle(), expr.args.map(a => this.evalExpr(a)), nargout)
        if (variable.isMatrix() || variable.isString() || variable.isCell() || variable.isStruct()) {
          return indexValue(variable, this.subscripts(variable, expr.args))
        }
      }
      // Check user functions
      const fn = this.userFunctions.get(name)
      if (fn) return this.callUserFunc(fn, expr.args.map(a => this.evalExpr(a)), nargout)
      // Check builtins
      if (hasBuiltin(name)) return this.callBuiltin(name, expr.args.map(a => this.evalExpr(a)), nargout)
      throw new RuntimeError(`Undefined function '${name}'`)
    }
    // true/false are keywords, so true(m, n) arrives as a call on a bool literal.
    if (expr.callee.kind === 'bool') {
      return this.callBuiltin(expr.callee.value ? 'true' : 'false', expr.args.map(a => this.evalExpr(a)), nargout)
    }
    // Dynamic call (e.g., result of expression)
    const callee = this.evalExpr(expr.callee)
    if (callee.isFuncHandle()) return this.callFuncHandle(callee.funcHandle(), expr.args.map(a => this.evalExpr(a)), nargout)
    if (callee.isMatrix() || callee.isString() || callee.isCell() || callee.isStruct()) {
      return indexValue(callee, this.subscripts(callee, expr.args))
    }
    throw new RuntimeError('Cannot call non-function value')
  }

  private evalCellIndex(expr: Extract<Expr, { kind: 'cellIndex' }>): Value {
    const obj = this.evalExpr(expr.object)
    const vals = braceValues(obj, this.subscripts(obj, expr.indices))
    if (vals.length === 1) return vals[0]
    if (vals.length === 0) return Value.empty()
    throw new RuntimeError('Comma-separated lists from brace indexing are not supported yet.')
  }

  /** Substitute the keyword `end` before ordinary evaluation, so floor(end/2) sees a number. */
  private replaceEnd(expr: Expr, size: number): Expr {
    switch (expr.kind) {
      case 'end': return { kind: 'number', value: size, imagValue: 0, isComplex: false }
      case 'binary': return { ...expr, left: this.replaceEnd(expr.left, size), right: this.replaceEnd(expr.right, size) }
      case 'unary': return { ...expr, operand: this.replaceEnd(expr.operand, size) }
      case 'call': return { ...expr, callee: this.replaceEnd(expr.callee, size), args: expr.args.map(a => this.replaceEnd(a, size)) }
      case 'colon': return {
        ...expr,
        start: expr.start ? this.replaceEnd(expr.start, size) : null,
        stop: expr.stop ? this.replaceEnd(expr.stop, size) : null,
        step: expr.step ? this.replaceEnd(expr.step, size) : null,
      }
      default: return expr
    }
  }

  private resolveEnd(expr: Expr, size: number): Value {
    return this.evalExpr(this.replaceEnd(expr, size))
  }

  private evalDot(expr: Extract<Expr, { kind: 'dot' }>): Value {
    const obj = this.evalExpr(expr.object)
    if (obj.isStruct()) { return obj.struct()[expr.field] ?? Value.empty() }
    throw new RuntimeError(`Cannot access field '${expr.field}' on non-struct`)
  }

  private evalColon(expr: Extract<Expr, { kind: 'colon' }>): Value {
    if (!expr.start && !expr.stop) return Value.empty() // bare :
    const start = expr.start ? this.evalExpr(expr.start).toScalar() : 0
    const stop = expr.stop ? this.evalExpr(expr.stop).toScalar() : 0
    const step = expr.step ? this.evalExpr(expr.step).toScalar() : 1
    if (step === 0) throw new RuntimeError('Range step cannot be zero')
    const count = Math.floor((stop - start) / step) + 1
    if (count > 0) assertAllocSize(count, 'Range') // empty/NaN ranges fall through harmlessly
    const vals: number[] = []
    if (step > 0) { for (let v = start; v <= stop + 1e-10; v += step) vals.push(v) }
    else if (step < 0) { for (let v = start; v >= stop - 1e-10; v += step) vals.push(v) }
    return Value.fromMatrix(new Matrix(1, vals.length, vals))
  }

  private callUserFunc(fn: Extract<Stmt, { kind: 'functionDef' }>, args: Value[], nargout = 1): Value {
    if (++this.callDepth > Interpreter.MAX_CALL_DEPTH) {
      this.callDepth--
      throw new RuntimeError(`Maximum recursion depth exceeded (${Interpreter.MAX_CALL_DEPTH}) in function '${fn.name}'`)
    }
    this.checkDeadline()
    const child = this.globalEnv.createChild()
    for (let i = 0; i < fn.params.length; i++) child.set(fn.params[i], args[i] ?? Value.empty())
    child.set('nargin', Value.fromScalar(args.length))
    child.set('nargout', Value.fromScalar(Math.max(1, Math.min(nargout, fn.returns.length))))
    const saved = this.env; this.env = child
    try { this.execBlock(fn.body) }
    catch (e) { if (!(e instanceof ReturnSignal)) throw e }
    finally { this.env = saved; this.callDepth-- }
    if (nargout > 1 && fn.returns.length > 1) {
      const k = Math.min(nargout, fn.returns.length)
      const outs = fn.returns.slice(0, k).map(r => child.get(r) ?? Value.empty())
      return Value.fromCell({ rows: 1, cols: k, data: outs })
    }
    if (fn.returns.length > 0) return child.get(fn.returns[0]) ?? Value.empty()
    return Value.empty()
  }
}

function cmpOp(a: Matrix, b: Matrix, fn: (x: number, y: number) => number): Value {
  const [rr, cc] = a.broadcastDims(b)
  const data = new Array<number>(rr * cc)
  for (let r = 0; r < rr; r++)
    for (let c = 0; c < cc; c++)
      data[r * cc + c] = fn(a.getWithBroadcast(r, c), b.getWithBroadcast(r, c))
  return Value.fromMatrix(Matrix.logicalFrom(rr, cc, data))
}

function cmpComplexOp(a: Matrix, b: Matrix, equal: boolean): Value {
  const [rr, cc] = a.broadcastDims(b)
  const data = new Array<number>(rr * cc)
  for (let r = 0; r < rr; r++)
    for (let c = 0; c < cc; c++) {
      const ar = a.getWithBroadcast(r, c), br = b.getWithBroadcast(r, c)
      const ai = a.getImWithBroadcast(r, c), bi = b.getImWithBroadcast(r, c)
      const same = ar === br && ai === bi
      data[r * cc + c] = (equal ? same : !same) ? 1 : 0
    }
  return Value.fromMatrix(Matrix.logicalFrom(rr, cc, data))
}

function cmpBoolOp(a: Matrix, b: Matrix, fn: (x: boolean, y: boolean) => number): Value {
  const [rr, cc] = a.broadcastDims(b)
  const data = new Array<number>(rr * cc)
  for (let r = 0; r < rr; r++)
    for (let c = 0; c < cc; c++) {
      const nzA = a.getWithBroadcast(r, c) !== 0 || a.getImWithBroadcast(r, c) !== 0
      const nzB = b.getWithBroadcast(r, c) !== 0 || b.getImWithBroadcast(r, c) !== 0
      data[r * cc + c] = fn(nzA, nzB)
    }
  return Value.fromMatrix(Matrix.logicalFrom(rr, cc, data))
}
