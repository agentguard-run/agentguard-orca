// The clipboard helper: fixed system paths on macOS and Windows, and the answer comes from the
// program's exit, so a program that leaves a background copy holding its output (as xclip does)
// still answers at once instead of timing out.
import { assert, test } from 'orca/testing'
import { clipboardPrograms, copyWith } from './clipboard.ts'

test('macOS and Windows use the clipboard program at its system path, never one found on PATH', () => {
  assert.deepEqual(clipboardPrograms('darwin', undefined), [['/usr/bin/pbcopy', []]])
  assert.deepEqual(clipboardPrograms('win32', 'D:\\Windows'), [['D:\\Windows\\System32\\clip.exe', []]])
  // A strange SystemRoot falls back to the usual folder instead of naming another program.
  assert.deepEqual(clipboardPrograms('win32', 'relative\\dir'), [['C:\\Windows\\System32\\clip.exe', []]])
  assert.deepEqual(clipboardPrograms('win32', undefined), [['C:\\Windows\\System32\\clip.exe', []]])
})

test('a program that exits 0 after leaving a background child holding its output answers at once', async () => {
  // The child reads its input, starts a grandchild that inherits stdout and lives 5 s, then exits 0.
  const script =
    "process.stdin.resume();process.stdin.on('end',()=>{require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},5000)'],{stdio:['ignore','inherit','inherit'],detached:true}).unref();process.exit(0)})"
  const started = Date.now()
  const ok = await copyWith([[process.execPath, ['-e', script]]], 'claude plugin install x', 3000)
  assert.equal(ok, true)
  assert.ok(Date.now() - started < 2500, 'answered from the exit, not after the background child')
})

test('a failing or missing program moves on to the next, and none working answers false', async () => {
  const ok = await copyWith(
    [
      ['/nonexistent/agentguard-no-such-program', []],
      [process.execPath, ['-e', 'process.exit(3)']],
      [process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]],
    ],
    'text',
  )
  assert.equal(ok, true)
  assert.equal(await copyWith([[process.execPath, ['-e', 'process.exit(1)']]], 'text'), false)
})

test('a program that never exits is stopped at the time limit and answers false', async () => {
  const started = Date.now()
  const ok = await copyWith([[process.execPath, ['-e', 'setInterval(()=>{},1000)']]], 'text', 300)
  assert.equal(ok, false)
  assert.ok(Date.now() - started < 2000)
})
