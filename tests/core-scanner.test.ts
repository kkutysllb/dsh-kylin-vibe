import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { DEFAULT_EXCLUDES, HARD_EXCLUDES, NOISE_EXCLUDES, resolveExcludes, scanRoots } from '../src/core/scanner.ts'

let dir: string

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-scan-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'a.md'), '甲服务使用乙服务。')
  mkdirSync(join(dir, 'build', 'frames'), { recursive: true })
  writeFileSync(join(dir, 'build', 'frames', 'x.png'), 'png')
  writeFileSync(join(dir, 'build', 'a.ts'), 'export {}')
  writeFileSync(join(dir, 'a.mp3'), 'audio')
  writeFileSync(join(dir, 'b.log'), 'log')
  writeFileSync(join(dir, 'c.md.bak-1'), 'bak')
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'x.js'), 'dep')
  writeFileSync(join(dir, '.env'), 'SECRET=1')
  writeFileSync(join(dir, '.env.local'), 'SECRET=2')
})

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

function paths(excludes?: readonly string[]): string[] {
  return scanRoots([dir], [dir], excludes).files.map(f => f.path).sort()
}

describe('scanRoots 默认排除（F1）', () => {
  test('噪音与安全层默认不入结果，普通文档入结果', () => {
    const got = paths()
    assert.ok(got.includes('docs/a.md'), JSON.stringify(got))
    assert.ok(!got.includes('build/frames/x.png'))
    assert.ok(!got.includes('build/a.ts'))
    assert.ok(!got.includes('a.mp3'))
    assert.ok(!got.includes('b.log'))
    assert.ok(!got.includes('c.md.bak-1'))
    assert.ok(!got.includes('node_modules/x.js'))
    assert.ok(!got.includes('.env'))
    assert.ok(!got.includes('.env.local'))
  })

  test('excludes: !build 撤销噪音层目录排除', () => {
    const got = paths(['!build'])
    assert.ok(got.includes('build/a.ts'), JSON.stringify(got))
    assert.ok(got.includes('docs/a.md'))
  })

  test('excludes: !node_modules 对安全层无效', () => {
    const got = paths(['!node_modules'])
    assert.ok(!got.includes('node_modules/x.js'), JSON.stringify(got))
  })

  test('excludes: !*.log 日志可撤销，.env 始终排除', () => {
    const got = paths(['!*.log', '!.env'])
    assert.ok(got.includes('b.log'), JSON.stringify(got))
    assert.ok(!got.includes('.env'))
    assert.ok(!got.includes('.env.local'))
  })
})

describe('resolveExcludes', () => {
  test('默认调用返回 DEFAULT_EXCLUDES 等价集合（无重复）', () => {
    const got = resolveExcludes()
    assert.deepEqual(got, [...new Set(got)])
    assert.equal(got.length, DEFAULT_EXCLUDES.length)
    for (const p of [...HARD_EXCLUDES, ...NOISE_EXCLUDES]) assert.ok(got.includes(p))
  })

  test('去重：重复追加只保留一份', () => {
    const got = resolveExcludes(['build', 'build', '*.log'])
    assert.equal(got.filter(p => p === 'build').length, 1)
    assert.equal(got.filter(p => p === '*.log').length, 1)
  })

  test('撤销只移除噪音层默认，安全层原样保留', () => {
    const got = resolveExcludes(['!build', '!*.log'])
    assert.ok(!got.includes('build'))
    assert.ok(!got.includes('*.log'))
    for (const p of HARD_EXCLUDES) assert.ok(got.includes(p), '安全层 ' + p + ' 不应被移除')
  })

  test('撤销不存在的模式是幂等空操作', () => {
    assert.deepEqual(resolveExcludes(['!nope']), DEFAULT_EXCLUDES)
  })
})
