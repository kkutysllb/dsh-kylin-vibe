/** 确定性代码抽取器（纯本地、零新依赖）。
 *
 * 对代码文件做轻量正则/逐行扫描，产出与 LLM 抽取相同形状的 ExtractedItem：
 * 文件实体 + 声明实体（function/class/type）+ defines/imports/calls 关系。
 * 永不抛错：任何坏输入返回空结果。输出顺序确定、去重、有规模上限。
 */

import { posix } from 'node:path'
import type { EntityType, ExtractedItem, RelationType } from './types.js'

/** 支持确定性抽取的扩展名集合。 */
export const CODE_EXTRACT_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
] as const

const TS_EXTS = new Set<string>([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])

const MAX_ENTITIES = 160
const MAX_RELATIONS = 400

const EMPTY: ExtractedItem = { entities: [], relations: [] }

interface RawEntity {
  n: string
  t: EntityType
  d: string | null
  c: number
}

interface RawRelation {
  s: string
  r: RelationType
  o: string
  d: string | null
  c: number
}

interface Decl {
  /** 实体名（类方法为 `Class.method`）。 */
  name: string
  t: EntityType
  line: number
  /** 声明体结束行（含），用于 calls 扫描。 */
  endLine: number
}

/** 判断路径是否属于确定性代码抽取范围（按扩展名，大小写不敏感）。 */
export function isCodeFile(path: string): boolean {
  try {
    const dot = path.lastIndexOf('.')
    if (dot < 0) return false
    const ext = path.slice(dot).toLowerCase()
    return (CODE_EXTRACT_EXTS as readonly string[]).includes(ext)
  } catch {
    return false
  }
}

// ── 行级注释/字符串掩码 ───────────────────────────────────────────────────

/** 把一行中的注释与字符串内容抹掉（保留结构符号），避免伪声明/伪调用误报。
 * 简单实现：不处理跨行模板字符串；单行内未闭合的引号视为到行尾都是字符串。 */
function maskLine(line: string, inBlockComment: boolean): { masked: string; stripped: string; inBlock: boolean } {
  let out = ''
  let kept = ''
  let block = inBlockComment
  let quote: string | null = null
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === undefined) break
    const next = i + 1 < line.length ? line[i + 1] : ""
    if (block) {
      if (ch === '*' && next === '/') {
        block = false
        i += 2
        continue
      }
      i += 1
      continue
    }
    if (quote === null && ch === '/' && next === '/') {
      break // 行注释：丢弃剩余
    }
    if (quote === null && ch === '/' && next === '*') {
      block = true
      i += 2
      continue
    }
    if (quote !== null) {
      if (ch === "\\") {
        kept += ch
        const nxt = i + 1 < line.length ? line[i + 1] : ""
        kept += nxt
        i += 2
        continue
      }
      kept += ch
      if (ch === quote) {
        quote = null
        i += 1
        continue
      }
      i += 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      out += " "
      kept += ch
      i += 1
      continue
    }
    out += ch
    kept += ch
    i += 1
  }
  return { masked: out, stripped: kept, inBlock: block || quote !== null }
}

interface MaskedDoc {
  masked: string[]
  stripped: string[]
}

function maskDoc(text: string): MaskedDoc {
  const lines = text.split(/\r?\n/)
  const masked: string[] = []
  const stripped: string[] = []
  let inBlock = false
  for (const line of lines) {
    const r = maskLine(line, inBlock)
    inBlock = r.inBlock
    masked.push(r.masked)
    stripped.push(r.stripped)
  }
  return { masked, stripped }
}

// ── TS/JS ────────────────────────────────────────────────────────────────

interface TsPattern {
  re: RegExp
  t: EntityType
  label: string
}

const TS_DECL_PATTERNS: TsPattern[] = [
  { re: /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, t: 'function', label: 'function' },
  { re: /\b(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, t: 'class', label: 'class' },
  { re: /\b(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, t: 'type', label: 'interface' },
  { re: /\b(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, t: 'type', label: 'enum' },
  { re: /\b(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=\s*[^=]/, t: 'type', label: 'type alias' },
  { re: /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/, t: 'function', label: 'arrow/function expression' },
]

const TS_IMPORT_PATTERNS: RegExp[] = [
  /\bfrom\s*['"]([^'"]+)['"]/,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/,
  /\bimport\s*['"]([^'"]+)['"]/,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/,
]

/** 找到 fromLine 上声明之后的第一个 `{`，做括号配对返回结束行（含）。
 * 找不到开括号时返回声明行自身。 */
function braceBlockEnd(masked: string[], fromLine: number): number {
  let depth = 0
  let started = false
  for (let i = fromLine; i < masked.length && i < fromLine + 5000; i += 1) {
    for (const ch of masked[i] ?? "") {
      if (ch === '{') {
        depth += 1
        started = true
      } else if (ch === '}') {
        depth -= 1
        if (started && depth <= 0) return i
      }
    }
  }
  return fromLine
}

function extractTsDecls(masked: string[]): Decl[] {
  const decls: Decl[] = []
  const seen = new Set<string>()
  for (let i = 0; i < masked.length; i += 1) {
    const line = masked[i] ?? ""
    for (const p of TS_DECL_PATTERNS) {
      const m = p.re.exec(line)
      const name = m?.[1]
      if (!m || !name) continue
      const key = `${p.t}:${name}`
      if (seen.has(key)) break
      seen.add(key)
      decls.push({ name, t: p.t, line: i, endLine: braceBlockEnd(masked, i) })
      break
    }
    if (decls.length >= MAX_ENTITIES) break
  }
  return decls
}

function extractTsImports(masked: string[]): string[] {
  const specs: string[] = []
  const seen = new Set<string>()
  for (const line of masked) {
    for (const re of TS_IMPORT_PATTERNS) {
      const m = re.exec(line)
      if (m && m[1] && !seen.has(m[1])) {
        seen.add(m[1])
        specs.push(m[1])
      }
    }
    if (specs.length >= MAX_ENTITIES) break
  }
  return specs
}

function tsCallRanges(decls: Decl[]): { start: number; end: number }[] {
  return decls.map((d) => ({ start: d.line, end: d.endLine }))
}

// ── Python ───────────────────────────────────────────────────────────────

function indentOf(line: string): number {
  let n = 0
  for (const ch of line) {
    if (ch === ' ') n += 1
    else if (ch === '\t') n += 4
    else break
  }
  return n
}

function extractPyDecls(masked: string[]): Decl[] {
  const decls: Decl[] = []
  const seen = new Set<string>()
  /** 缩进栈：[indent, className]，顶层 indent = -1。 */
  const classStack: { indent: number; name: string }[] = [{ indent: -1, name: "" }]
  for (let i = 0; i < masked.length; i += 1) {
    const line = masked[i] ?? ""
    if (!line.trim()) continue
    const ind = indentOf(line)
    while (classStack.length > 1 && ind <= (classStack[classStack.length - 1]?.indent ?? -1)) {
      classStack.pop()
    }
    let m = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(line)
    const defName = m?.[1]
    if (m && defName) {
      const owner = classStack[classStack.length - 1] ?? { indent: -1, name: "" }
      const name = owner.name ? `${owner.name}.${defName}` : defName
      if (!seen.has(name)) {
        seen.add(name)
        decls.push({ name, t: 'function', line: i, endLine: pyBlockEnd(masked, i, ind) })
      }
      continue
    }
    m = /^\s*class\s+([A-Za-z_]\w*)/.exec(line)
    const className = m?.[1]
    if (m && className) {
      const name = className
      if (!seen.has(name)) {
        seen.add(name)
        decls.push({ name, t: 'class', line: i, endLine: pyBlockEnd(masked, i, ind) })
      }
      classStack.push({ indent: ind, name })
      continue
    }
    if (decls.length >= MAX_ENTITIES) break
  }
  return decls
}

/** Python 块结束行：其后所有缩进大于声明行缩进（或为空）的连续行。 */
function pyBlockEnd(masked: string[], fromLine: number, indent: number): number {
  let end = fromLine
  for (let i = fromLine + 1; i < masked.length; i += 1) {
    const line = masked[i] ?? ""
    if (!line.trim()) {
      continue // 空行不打断块，但不算作块内容
    }
    if (indentOf(line) > indent) end = i
    else break
  }
  return end
}

const PY_IMPORT_RE = /^\s*(?:import\s+([\w.]+(?:\s*,\s*[\w.]+)*)|from\s+([.\w]+)\s+import\s+[\w*,(\s.]+)$/m

function extractPyImports(masked: string[]): string[] {
  const specs: string[] = []
  const seen = new Set<string>()
  for (const line of masked) {
    // import a, b.c
    let m = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/.exec(line)
    if (m && m[1]) {
      for (const part of m[1].split(',')) {
        const mod = part.trim()
        if (mod && !seen.has(mod)) {
          seen.add(mod)
          specs.push(mod)
        }
      }
      continue
    }
    m = /^\s*from\s+([.\w]+)\s+import\s+(.+)$/.exec(line)
    if (m && m[1]) {
      const isRel = m[1].startsWith(".")
      if (!isRel) {
        if (!seen.has(m[1])) {
          seen.add(m[1])
          specs.push(m[1])
        }
      } else {
        // 相对导入：包本身或其中模块 → 以 "." 前缀标记为相对 spec
        const fromMod = m[1] ?? ""
        const rest = fromMod.slice(1) // 去掉首个点，剩余模块路径
        const names = (m[2] ?? "")
          .split(",")
          .map((s) => s.trim().split(/\s+as\s+/)[0]?.trim() ?? "")
          .filter((s) => /^[A-Za-z_]\w*$/.test(s))
        for (const n of names) {
          const spec = fromMod.replace(/\.+$/, "") + "." + (rest ? rest + "." : "") + n
          if (!seen.has(spec)) {
            seen.add(spec)
            specs.push(spec)
          }
        }
      }
    }
    if (specs.length >= MAX_ENTITIES) break
  }
  return specs
}

// ── import 解析 ──────────────────────────────────────────────────────────

/** 规范化 posix 相对路径（去掉 ./、折叠 .. 与多余段；不越出根）。 */
function normalizeRelPath(p: string): string {
  const parts = p.split("/")
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === ".") continue
    if (part === '..') {
      const last = out[out.length - 1]
      if (out.length > 0 && last !== "..") out.pop()
      else out.push("..")
      continue
    }
    out.push(part)
  }
  return out.join("/")
}

/** 可选：按已扫描路径集合把无扩展名的相对导入落成真实文件实体（ingest 提供）。 */
function pickKnown(base: string, known: ReadonlySet<string> | undefined, suffixes: readonly string[]): string {
  if (known === undefined) return base
  if (known.has(base)) return base
  for (const suffix of suffixes) {
    const candidate = base + suffix
    if (known.has(candidate)) return candidate
  }
  return base
}

const TS_IMPORT_SUFFIXES = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"] as const
const PY_IMPORT_SUFFIXES = [".py", "/__init__.py"] as const

interface ImportTarget {
  name: string
  t: EntityType
}

function resolveImport(spec: string, filePath: string, known?: ReadonlySet<string>): ImportTarget {
  const norm = spec.split("\\").join("/")
  if (norm.startsWith(".")) {
    const dir = posix.dirname(filePath.split(posix.sep).join("/"))
    const joined = dir === "." ? norm.slice(1).replace(/^\//, "") : `${dir}/${norm}`
    return { name: pickKnown(normalizeRelPath(joined), known, TS_IMPORT_SUFFIXES), t: "file" }
  }
  // 裸包：node:fs → node:fs；@scope/pkg/sub → @scope/pkg；pkg/sub → pkg
  const bare = spec.replace(/\?.*$/, "")
  if (bare.includes("://") || bare.startsWith("//")) return { name: bare, t: "external_dependency" }
  const segs = bare.split("/")
  const pkg = bare.startsWith("@") ? segs.slice(0, 2).join("/") : segs[0]
  return { name: pkg || bare, t: "external_dependency" }
}

function resolvePyImport(spec: string, filePath: string, known?: ReadonlySet<string>): ImportTarget {
  const level = spec.length - spec.replace(/^\.+/, "").length
  if (level === 0) return { name: spec, t: "external_dependency" }
  const rest = spec.slice(level).replace(/\./g, "/")
  const segs = filePath.split(posix.sep).join("/").split("/")
  segs.pop() // 文件名
  // level=1 → 当前包目录；每多一个点向上一级
  for (let i = 0; i < level - 1 && segs.length > 0; i += 1) segs.pop()
  const joined = [...segs, ...rest.split(".").filter(Boolean)].join("/")
  return { name: pickKnown(normalizeRelPath(joined), known, PY_IMPORT_SUFFIXES), t: "file" }
}

// ── 组装 ─────────────────────────────────────────────────────────────────

const REL_DEFINES_C = 0.95
const REL_IMPORTS_C = 0.95
const REL_CALLS_C = 0.9

/** 主入口：确定性抽取，永不抛错。 */
export function extractCodeDeterministic(path: string, text: string, knownPaths?: ReadonlySet<string>): ExtractedItem {
  try {
    if (typeof path !== "string" || typeof text !== "string") return EMPTY
    if (!path || !isCodeFile(path)) return EMPTY
    const { masked, stripped } = maskDoc(text)
    const isPy = path.toLowerCase().endsWith(".py")
    const decls = isPy ? extractPyDecls(masked) : extractTsDecls(masked)
    const specs = isPy ? extractPyImports(stripped) : extractTsImports(stripped)

    const entities: RawEntity[] = [
      { n: path, t: "file", d: "code file", c: 0.98 },
    ]
    const relations: RawRelation[] = []

    for (const d of decls) {
      entities.push({ n: d.name, t: d.t, d: `${isPy ? "python" : "ts/js"} ${d.t} declaration`, c: 0.95 })
      relations.push({ s: path, r: "defines", o: d.name, d: null, c: REL_DEFINES_C })
    }

    const importTargets = new Map<string, ImportTarget>()
    const importOrder: string[] = []
    for (const spec of specs) {
      if (importTargets.has(spec)) continue
      const target = isPy ? resolvePyImport(spec, path, knownPaths) : resolveImport(spec, path, knownPaths)
      if (!target.name) continue
      importTargets.set(spec, target)
      importOrder.push(spec)
    }
    for (const spec of importOrder) {
      const target = importTargets.get(spec)
      if (!target) continue
      entities.push({
        n: target.name,
        t: target.t,
        d: target.t === "file" ? "imported source file" : "external dependency (imported)",
        c: 0.95,
      })
      relations.push({ s: path, r: "imports", o: target.name, d: null, c: REL_IMPORTS_C })
    }

    // calls：同文件已声明符号间的调用（跳过自调用；按声明名建索引，类方法按
    // 全名匹配，也允许裸方法名命中其所在类方法）。
    const nameSet = new Set(decls.map((d) => d.name))
    const bareToDecl = new Map<string, Decl>()
    for (const d of decls) {
      const dot = d.name.lastIndexOf(".")
      if (dot > 0) bareToDecl.set(d.name.slice(dot + 1), d)
    }
    const declLineSet = new Set(decls.map((d) => d.line))
    const callKeySeen = new Set<string>()
    for (const caller of decls) {
      for (let ln = caller.line; ln <= caller.endLine && ln < masked.length; ln += 1) {
        if (declLineSet.has(ln) && ln !== caller.line) continue // 跳过嵌套声明行
        const line = masked[ln] ?? ""
        const callRe = /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g
        let m: RegExpExecArray | null
        while ((m = callRe.exec(line)) !== null) {
          const called = m[1] ?? ""
          if (!called) continue
          let calleeName: string | null = null
          if (nameSet.has(called)) calleeName = called
          else {
            const dot = called.lastIndexOf(".")
            const bare = dot > 0 ? called.slice(dot + 1) : called
            const bd = bareToDecl.get(bare)
            if (bd && nameSet.has(bd.name)) calleeName = bd.name
          }
          if (!calleeName || calleeName === caller.name) continue
          const key = `${caller.name}->${calleeName}`
          if (callKeySeen.has(key)) continue
          callKeySeen.add(key)
          relations.push({ s: caller.name, r: "calls", o: calleeName, d: null, c: REL_CALLS_C })
        }
      }
    }

    // 去重 + 上限 + 稳定排序
    const eSeen = new Set<string>()
    const ents = entities.filter((e) => {
      const key = `${e.t}:${e.n}`
      if (eSeen.has(key)) return false
      eSeen.add(key)
      return true
    }).slice(0, MAX_ENTITIES)
    const rSeen = new Set<string>()
    const rels = relations
      .filter((r) => {
        const key = `${r.r}:${r.s}->${r.o}`
        if (rSeen.has(key)) return false
        rSeen.add(key)
        return true
      })
      .slice(0, MAX_RELATIONS)

    const entNames = new Set(ents.map((e) => e.n))
    const finalRels = rels.filter((r) => entNames.has(r.s) && entNames.has(r.o))

    return { entities: ents, relations: finalRels }
  } catch {
    return EMPTY
  }
}
