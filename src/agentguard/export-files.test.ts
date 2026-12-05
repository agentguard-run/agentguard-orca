// The real file actions of an export, on temporary folders: a finished file is placed under a
// free name and nothing that exists is replaced; only a folder this plugin made is removed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { realExportFiles } from './export-files.ts'

const made: string[] = []
const folder = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentguard-orca-files-test-'))
  made.push(dir)
  return dir
}
const clean = () => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
}

test('a finished file is placed under a free name and an existing file is never replaced', () => {
  try {
    const from = folder()
    const into = folder()
    const source = path.join(from, 'made.json')
    fs.writeFileSync(source, 'NEW')
    fs.writeFileSync(path.join(into, 'record.json'), 'KEEP')
    const first = realExportFiles.moveNoOverwrite(source, into, 'record.json')
    assert.equal(first, 'record-2.json')
    assert.equal(fs.readFileSync(path.join(into, 'record.json'), 'utf8'), 'KEEP')
    assert.equal(fs.readFileSync(path.join(into, 'record-2.json'), 'utf8'), 'NEW')
    const second = realExportFiles.moveNoOverwrite(source, into, 'record.json')
    assert.equal(second, 'record-3.json')
    assert.equal(fs.readFileSync(path.join(into, 'record-2.json'), 'utf8'), 'NEW')
  } finally {
    clean()
  }
})

test('the private working folder is made by this plugin, for this user, and only such a folder is removed', () => {
  try {
    const work = realExportFiles.makePrivateFolder()
    made.push(work)
    assert.equal(fs.statSync(work).mode & 0o077, 0)
    fs.writeFileSync(path.join(work, 'partial.json'), 'x')
    realExportFiles.removePrivateFolder(work)
    assert.equal(fs.existsSync(work), false)
    // A folder this plugin did not make is left alone, even in the temporary folder.
    const other = folder()
    realExportFiles.removePrivateFolder(other)
    assert.equal(fs.existsSync(other), true)
  } finally {
    clean()
  }
})

test('free space is read, and a missing folder is not a number', () => {
  const dir = folder()
  try {
    const free = realExportFiles.freeBytes(dir)
    assert.ok(free !== null && free > 0)
    assert.equal(realExportFiles.freeBytes(path.join(dir, 'missing')), null)
  } finally {
    clean()
  }
})

test('the placed file is readable by this user only, on the same drive too (Neon AG99a)', () => {
  try {
    const from = folder()
    const into = folder()
    const source = path.join(from, 'made.json')
    fs.writeFileSync(source, 'NEW', { mode: 0o644 })
    const name = realExportFiles.moveNoOverwrite(source, into, 'record.json')
    assert.equal(name, 'record.json')
    assert.equal(fs.statSync(path.join(into, 'record.json')).mode & 0o777, 0o600)
  } finally {
    clean()
  }
})

test('a copy that fails never removes a file that was already there (Neon AG99e)', () => {
  try {
    const from = folder()
    const into = folder()
    fs.writeFileSync(path.join(into, 'record.json'), 'KEEP')
    // A folder as the source: link refuses it and the copy fails, on any drive.
    const badSource = path.join(from, 'not-a-file')
    fs.mkdirSync(badSource)
    assert.equal(realExportFiles.moveNoOverwrite(badSource, into, 'record.json'), null)
    assert.equal(fs.readFileSync(path.join(into, 'record.json'), 'utf8'), 'KEEP')
    assert.deepEqual(fs.readdirSync(into), ['record.json'])
  } finally {
    clean()
  }
})
