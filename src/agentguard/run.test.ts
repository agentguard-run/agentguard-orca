// The real runner against tiny programs written to a temporary folder: an answer, a refusal,
// a program that hangs, one that does not exist, and a cancel.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { childEnvironment, flag, parseJsonLine, runNode } from './run.ts'

function program(source: string): { file: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentguard-orca-test-'))
  const file = path.join(dir, 'program.cjs')
  fs.writeFileSync(file, source)
  return { file, dir }
}
const clean = (dir: string) => fs.rmSync(dir, { recursive: true, force: true })

test('a program that answers', async () => {
  const { file, dir } = program('process.stdout.write(JSON.stringify({ok: true, data: process.env.CLAUDE_PLUGIN_DATA, quiet: process.env.AGENTGUARD_NOTIFY_SUPPRESS}) + "\\n")')
  const result = await runNode({ args: [file], cwd: dir, timeoutMs: 5000, host: 'claude-code', dataDir: '/fixture/data' })
  clean(dir)
  assert.equal(result.finished, true)
  assert.deepEqual(parseJsonLine(result.stdout), { ok: true, data: '/fixture/data', quiet: '1' })
})

test('a program that says no with its exit code still has its answer read', async () => {
  const { file, dir } = program('process.stdout.write(JSON.stringify({ok: false, outcome: "refused"}) + "\\n"); process.exitCode = 1')
  const result = await runNode({ args: [file], cwd: dir, timeoutMs: 5000, host: 'codex', dataDir: null })
  clean(dir)
  assert.deepEqual([result.finished, result.exitCode, result.timedOut], [true, 1, false])
  assert.deepEqual(parseJsonLine(result.stdout), { ok: false, outcome: 'refused' })
})

test('a program that hangs is ended at the limit, and nothing it printed is used', async () => {
  const { file, dir } = program('process.stdout.write("{\\"ok\\":true}\\n"); setInterval(() => {}, 1000)')
  const started = Date.now()
  const result = await runNode({ args: [file], cwd: dir, timeoutMs: 400, host: 'claude-code', dataDir: null })
  clean(dir)
  assert.deepEqual([result.finished, result.timedOut, result.stdout], [false, true, ''])
  assert.ok(Date.now() - started < 4000)
})

test('a program that is not there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentguard-orca-test-'))
  const result = await runNode({ args: [path.join(dir, 'missing.cjs')], cwd: dir, timeoutMs: 5000, host: 'claude-code', dataDir: null })
  clean(dir)
  assert.equal(result.finished, true)
  assert.notEqual(result.exitCode, 0)
  assert.equal(parseJsonLine(result.stdout), null)
})

test('a cancel ends the program', async () => {
  const { file, dir } = program('setInterval(() => {}, 1000)')
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 150)
  const result = await runNode({ args: [file], cwd: dir, timeoutMs: 10000, host: 'claude-code', dataDir: null, signal: controller.signal })
  clean(dir)
  assert.deepEqual([result.finished, result.cancelled], [false, true])
})

test('the child gets a small environment, never tokens', () => {
  const env = childEnvironment('codex', '/fixture/data', { PATH: '/bin', HOME: '/fixture-home', GITHUB_TOKEN: 'secret', ANTHROPIC_API_KEY: 'secret', NODE_OPTIONS: 'x' })
  assert.deepEqual(env, { PATH: '/bin', HOME: '/fixture-home', PLUGIN_DATA: '/fixture/data', AGENTGUARD_NOTIFY_SUPPRESS: '1' })
  assert.equal(childEnvironment('claude-code', '/d', {}).CLAUDE_PLUGIN_DATA, '/d')
})

test('output that is not JSON is read as no answer', () => {
  assert.equal(parseJsonLine(''), null)
  assert.equal(parseJsonLine('Segmentation fault\n'), null)
  assert.equal(parseJsonLine('[1,2]\n'), null)
  assert.deepEqual(parseJsonLine('warning: x\n{"ok":true}\n'), { ok: true })
  assert.equal(flag('session').length, 9)
})
