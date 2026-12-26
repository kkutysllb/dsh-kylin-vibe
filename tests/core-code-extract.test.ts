import { test } from "node:test"
import assert from "node:assert/strict"
import {
  CODE_EXTRACT_EXTS,
  extractCodeDeterministic,
  isCodeFile,
} from "../src/core/code-extract.ts"
import type { ExtractedItem, RelationType } from "../src/core/types.ts"

function relsOf(item: ExtractedItem, r: RelationType) {
  return item.relations.filter((x: { r: string }) => x.r === r)
}

const TS_SRC = [
  'import { readFile } from \'node:fs\'',
  'import helper from \'./helpers/util.ts\'',
  'import \'react\'',
  '// const fake = () => 1   comment pseudo-decl',
  "export interface Options {",
  "  a: string",
  "}",
  'export type Maybe<T> = T | null',
  "enum Kind { A, B }",
  "export function main(opts: Options): void {",
  "  helper(opts.a)",
  "  sub()",
  "  sub()",
  "}",
  "function sub() {",
  "  main({ a: \"x\" })",
  "}",
  "const delayed = async () => {",
  "  sub()",
  "}",
].join("\n")

test("TS file: file entity, defines, imports, calls", () => {
  const item = extractCodeDeterministic("src/app/main.ts", TS_SRC)
  assert.ok(item.entities.some((e) => e.n === "src/app/main.ts" && e.t === "file"))
  const defines = relsOf(item, "defines")
  const names = defines.map((r) => r.o)
  for (const n of ["main", "sub", "delayed", "Options", "Maybe", "Kind"]) {
    assert.ok(names.includes(n), `defines ${n}`)
  }
  const imports = relsOf(item, "imports")
  assert.ok(imports.some((r) => r.o === "node:fs"))
  assert.ok(imports.some((r) => r.o === "react"))
  assert.ok(imports.some((r) => r.o === "src/app/helpers/util.ts"))
  assert.ok(item.entities.some((e) => e.n === "react" && e.t === "external_dependency"))
  assert.ok(item.entities.some((e) => e.n === "src/app/helpers/util.ts" && e.t === "file"))
  const calls = relsOf(item, "calls")
  assert.ok(calls.some((r) => r.s === "main" && r.o === "sub"))
  assert.ok(calls.some((r) => r.s === "sub" && r.o === "main"))
  assert.equal(calls.filter((r) => r.s === "main" && r.o === "sub").length, 1)
  const mainEnt = item.entities.find((e) => e.n === "main")
  assert.equal(mainEnt?.t, "function")
  assert.equal(mainEnt?.c, 0.95)
})

test("TS: interface/type alias/enum map to type entity", () => {
  const item = extractCodeDeterministic("a.ts", TS_SRC)
  assert.equal(item.entities.find((e) => e.n === "Options")?.t, "type")
  assert.equal(item.entities.find((e) => e.n === "Maybe")?.t, "type")
  assert.equal(item.entities.find((e) => e.n === "Kind")?.t, "type")
})

const PY_SRC = [
  'import os',
  'from utils.helpers import load',
  'from . import sibling',
  "class Engine:",
  "    def start(self):",
  "        return 1",
  "    def stop(self):",
  "        self.start()",
  "        return 0",
  "",
  "",
  "def run():",
  "    e = Engine()",
  "    e.start()",
  "    return os.name",
  "",
  "# def ghost(): pass",
].join("\n")

test("Python file: defines (incl. Class.method), imports, calls", () => {
  const item = extractCodeDeterministic("pkg/engine.py", PY_SRC)
  const defines = relsOf(item, "defines").map((r) => r.o)
  for (const n of ["Engine", "Engine.start", "Engine.stop", "run"]) {
    assert.ok(defines.includes(n), `defines ${n}`)
  }
  assert.ok(!defines.includes("ghost"))
  const imports = relsOf(item, "imports")
  assert.ok(imports.some((r) => r.o === "os"))
  assert.ok(imports.some((r) => r.o === "utils.helpers"))
  assert.ok(imports.some((r) => r.o === "pkg/sibling"))
  assert.equal(item.entities.find((e) => e.n === "os")?.t, "external_dependency")
  assert.equal(item.entities.find((e) => e.n === "utils.helpers")?.t, "external_dependency")
  assert.equal(item.entities.find((e) => e.n === "pkg/sibling")?.t, "file")
  const calls = relsOf(item, "calls")
  assert.ok(calls.some((r) => r.s === "run" && r.o === "Engine"))
  assert.ok(calls.some((r) => r.s === "Engine.stop" && r.o === "Engine.start"))
})

test("TSX/JSX and require variants", () => {
  const tsx = [
  "const Comp = (props) => (",
  "  <div>{helper(props)}</div>",
  ")",
  'import { helper } from \'./lib/helper\''
  ].join("\n")
  const item = extractCodeDeterministic("src/App.tsx", tsx)
  assert.ok(item.entities.some((e) => e.n === "Comp" && e.t === "function"))
  assert.ok(relsOf(item, "imports").some((r) => r.o === "src/lib/helper"))

  const cjs = [
    'const fs = require(\'node:fs\')',
    'const { util } = require(\'lodash/fp\')',
    "function use() { return util() }"
  ].join("\n")
  const item2 = extractCodeDeterministic("legacy/old.cjs", cjs)
  const imports = relsOf(item2, "imports")
  assert.ok(imports.some((r) => r.o === "node:fs"))
  assert.ok(imports.some((r) => r.o === "lodash"))
  assert.ok(item2.entities.some((e) => e.n === "lodash" && e.t === "external_dependency"))
  assert.ok(item2.entities.some((e) => e.n === "use" && e.t === "function"))
})

test("determinism: two runs deepEqual", () => {
  assert.deepEqual(extractCodeDeterministic("src/app/main.ts", TS_SRC), extractCodeDeterministic("src/app/main.ts", TS_SRC))
  assert.deepEqual(extractCodeDeterministic("pkg/engine.py", PY_SRC), extractCodeDeterministic("pkg/engine.py", PY_SRC))
})

test("bad input / empty text never throws", () => {
  const E = { entities: [], relations: [] }
  assert.deepEqual(extractCodeDeterministic("", "const x = () => 1"), E)
  assert.deepEqual(extractCodeDeterministic("a.txt", "const x = () => 1"), E)
  const emptyRes = extractCodeDeterministic("a.ts", "")
  assert.deepEqual(emptyRes.relations, [])
  assert.deepEqual(emptyRes.entities.filter((e) => e.t !== "file"), [])
  // @ts-expect-error intentionally bad input
  assert.deepEqual(extractCodeDeterministic(null, undefined), E)
})

test("relative import normalization from nested dirs", () => {
  const src = "import x from \'../../shared/util.ts\'\nimport y from \'./peer.js\'"
  const item = extractCodeDeterministic("src/a/b/mod.ts", src)
  const imports = relsOf(item, "imports").map((r) => r.o)
  assert.ok(imports.includes("src/shared/util.ts"))
  assert.ok(imports.includes("src/a/b/peer.js"))
  assert.equal(item.entities.find((e) => e.n === "src/shared/util.ts")?.t, "file")
})

test("CODE_EXTRACT_EXTS and isCodeFile", () => {
  assert.ok(CODE_EXTRACT_EXTS.includes(".ts"))
  assert.ok(CODE_EXTRACT_EXTS.includes(".py"))
  assert.equal(isCodeFile("x/y.PY"), true)
  assert.equal(isCodeFile("x/y.md"), false)
  assert.equal(isCodeFile("noext"), false)
})