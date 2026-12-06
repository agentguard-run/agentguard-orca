// The real file actions of an export, on temporary folders: a finished file is placed under a
// free name and nothing that exists is replaced; only a folder this plugin made is removed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { copyExclusiveOwnerOnly, realExportFiles } from './export-files.ts'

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

test('cross-filesystem EXDEV fallback creates the destination mode 0600 from byte 0 (no world-readable window)', () => {
  const from = folder()
  const into = folder()
  const origLinkSync = fs.linkSync
  const origChmodSync = fs.chmodSync
  let modeAtChmodTime: number | null = null
  try {
    const source = path.join(from, 'made.json')
    fs.writeFileSync(source, 'SECRET-RECORD', { mode: 0o644 })
    // Force the cross-filesystem EXDEV branch and inspect the destination mode BEFORE chmod runs.
    ;(fs as unknown as { linkSync: typeof fs.linkSync }).linkSync = () => {
      const err = new Error('EXDEV') as NodeJS.ErrnoException
      err.code = 'EXDEV'
      throw err
    }
    ;(fs as unknown as { chmodSync: typeof fs.chmodSync }).chmodSync = (file, mode) => {
      if (String(file).startsWith(into)) {
        modeAtChmodTime = fs.statSync(file).mode & 0o777
      }
      return origChmodSync(file, mode)
    }
    const placed = realExportFiles.moveNoOverwrite(source, into, 'record.json')
    assert.equal(placed, 'record.json')
    assert.equal(modeAtChmodTime, 0o600, 'destination must already be 0600 before chmodSync runs')
    assert.equal(fs.readFileSync(path.join(into, 'record.json'), 'utf8'), 'SECRET-RECORD')

    // copyExclusiveOwnerOnly refuses to overwrite an existing destination
    assert.throws(
      () => copyExclusiveOwnerOnly(source, path.join(into, 'record.json')),
      (err) => (err as NodeJS.ErrnoException)?.code === 'EEXIST',
    )
  } finally {
    ;(fs as unknown as { linkSync: typeof fs.linkSync }).linkSync = origLinkSync
    ;(fs as unknown as { chmodSync: typeof fs.chmodSync }).chmodSync = origChmodSync
    clean()
  }
})

test('cross-filesystem EXDEV copy that fails part way leaves no file under our name and never removes an existing file', () => {
  type WriteSyncFn = (
    fd: number,
    buffer: NodeJS.ArrayBufferView,
    offset?: number | null,
    length?: number | null,
    position?: number | null
  ) => number
  const from = folder()
  const into = folder()
  const origLinkSync = fs.linkSync
  const origOpenSync = fs.openSync
  const origWriteSync = fs.writeSync
  let watchedDestination = ''
  let watchedFd: number | null = null
  let wrotePartialChunk = false
  let sawDestinationCreated = false
  let raceTarget: string | null = null
  try {
    const source = path.join(from, 'made.json')
    fs.writeFileSync(source, 'PARTIAL-SECRET-RECORD', { mode: 0o600 })
    ;(fs as unknown as { linkSync: typeof fs.linkSync }).linkSync = () => {
      const err = new Error('EXDEV') as NodeJS.ErrnoException
      err.code = 'EXDEV'
      throw err
    }
    ;(fs as unknown as { openSync: typeof fs.openSync }).openSync = (file, flags, mode) => {
      if (raceTarget !== null && String(file) === source) {
        const raced = raceTarget
        raceTarget = null
        const racedFd = origOpenSync(raced, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600)
        origWriteSync(racedFd, Buffer.from('KEEP-RACED'))
        fs.closeSync(racedFd)
      }
      const fd = origOpenSync(file, flags, mode)
      if (String(file) === watchedDestination) watchedFd = fd
      return fd
    }
    ;(fs as unknown as { writeSync: WriteSyncFn }).writeSync = (fd, buffer, offset, length, position) => {
      if (watchedFd === null || fd !== watchedFd) {
        return origWriteSync(fd, buffer, offset ?? undefined, length ?? undefined, position ?? undefined)
      }
      if (!wrotePartialChunk) {
        wrotePartialChunk = true
        sawDestinationCreated = fs.existsSync(watchedDestination)
        return origWriteSync(fd, buffer, offset ?? 0, 6, position ?? null)
      }
      const err = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException
      err.code = 'ENOSPC'
      throw err
    }

    // 1. Fresh destination created by copyExclusiveOwnerOnly, then write fails part way: nothing remains.
    watchedDestination = path.join(into, 'record.json')
    watchedFd = null
    wrotePartialChunk = false
    sawDestinationCreated = false
    assert.equal(realExportFiles.moveNoOverwrite(source, into, 'record.json'), null)
    assert.equal(sawDestinationCreated, true, 'destination was created before the write failed')
    assert.equal(fs.existsSync(path.join(into, 'record.json')), false)
    assert.deepEqual(fs.readdirSync(into), [])

    // 2. Existing destinations (direct EEXIST and EEXIST race during EXDEV fallback) are never removed.
    watchedDestination = ''
    watchedFd = null
    const existingDirect = path.join(into, 'existing.json')
    fs.writeFileSync(existingDirect, 'KEEP-EXISTING', { mode: 0o600 })
    fs.writeFileSync(path.join(into, 'record.json'), 'KEEP-RECORD', { mode: 0o600 })

    assert.throws(
      () => copyExclusiveOwnerOnly(source, existingDirect),
      (err) => (err as NodeJS.ErrnoException)?.code === 'EEXIST'
    )
    assert.equal(fs.existsSync(existingDirect), true)
    assert.equal(fs.readFileSync(existingDirect, 'utf8'), 'KEEP-EXISTING')

    // record.json is skipped by taken(), record-2.json appears right before O_EXCL openSync (EEXIST),
    // and record-3.json is created by us, fails part way, and is removed without touching existing files.
    raceTarget = path.join(into, 'record-2.json')
    watchedDestination = path.join(into, 'record-3.json')
    watchedFd = null
    wrotePartialChunk = false
    sawDestinationCreated = false
    assert.equal(realExportFiles.moveNoOverwrite(source, into, 'record.json'), null)
    assert.equal(sawDestinationCreated, true, 'record-3.json was created before the write failed')
    assert.equal(fs.existsSync(path.join(into, 'record-3.json')), false)
    assert.equal(fs.readFileSync(existingDirect, 'utf8'), 'KEEP-EXISTING')
    assert.equal(fs.readFileSync(path.join(into, 'record.json'), 'utf8'), 'KEEP-RECORD')
    assert.equal(fs.readFileSync(path.join(into, 'record-2.json'), 'utf8'), 'KEEP-RACED')
    assert.deepEqual(fs.readdirSync(into).sort(), ['existing.json', 'record-2.json', 'record.json'])
  } finally {
    ;(fs as unknown as { linkSync: typeof fs.linkSync }).linkSync = origLinkSync
    ;(fs as unknown as { openSync: typeof fs.openSync }).openSync = origOpenSync
    ;(fs as unknown as { writeSync: typeof fs.writeSync }).writeSync = origWriteSync
    clean()
  }
})

test('copyExclusiveOwnerOnly treats a failed destination close as a failed copy, removes our copy, and keeps existing files', () => {
  const from = folder()
  const into = folder()
  const origCloseSync = fs.closeSync
  const origLinkSync = fs.linkSync
  try {
    const source = path.join(from, 'made.json')
    fs.writeFileSync(source, 'FLUSHED-AT-CLOSE', { mode: 0o600 })
    const sourceIno = fs.statSync(source).ino

    const existing = path.join(into, 'existing.json')
    fs.writeFileSync(existing, 'KEEP-EXISTING', { mode: 0o600 })
    fs.writeFileSync(path.join(into, 'record.json'), 'KEEP-RECORD', { mode: 0o600 })

    let watchedDestination = path.join(into, 'fresh.json')
    let sawDestinationAtClose = false
    let destinationCloses = 0

    ;(fs as unknown as { closeSync: typeof fs.closeSync }).closeSync = (fd) => {
      let isDestination = false
      try {
        isDestination = fs.fstatSync(fd).ino !== sourceIno
      } catch {
        isDestination = false
      }
      if (isDestination && watchedDestination !== '') {
        sawDestinationAtClose = fs.existsSync(watchedDestination)
      }
      origCloseSync(fd)
      if (isDestination) {
        destinationCloses++
        const err = new Error('ENOSPC: flush failed at close') as NodeJS.ErrnoException
        err.code = 'ENOSPC'
        throw err
      }
    }

    // 1. Direct reproduction: closing the destination fd closes it and throws ENOSPC.
    assert.throws(
      () => copyExclusiveOwnerOnly(source, watchedDestination),
      (err) => (err as NodeJS.ErrnoException)?.code === 'ENOSPC'
    )
    assert.equal(sawDestinationAtClose, true, 'destination existed right before close failed')
    assert.equal(destinationCloses, 1, 'destination fd is closed once')
    assert.equal(fs.existsSync(watchedDestination), false, 'incomplete destination copy is removed')

    // 2. A file that existed before the copy is never removed.
    watchedDestination = ''
    assert.throws(
      () => copyExclusiveOwnerOnly(source, existing),
      (err) => (err as NodeJS.ErrnoException)?.code === 'EEXIST'
    )
    assert.equal(fs.existsSync(existing), true)
    assert.equal(fs.readFileSync(existing, 'utf8'), 'KEEP-EXISTING')

    // 3. Through moveNoOverwrite on EXDEV: record.json stays, record-2.json fails at close and is removed.
    ;(fs as unknown as { linkSync: typeof fs.linkSync }).linkSync = () => {
      const err = new Error('EXDEV') as NodeJS.ErrnoException
      err.code = 'EXDEV'
      throw err
    }
    watchedDestination = path.join(into, 'record-2.json')
    sawDestinationAtClose = false
    destinationCloses = 0
    assert.equal(realExportFiles.moveNoOverwrite(source, into, 'record.json'), null)
    assert.equal(sawDestinationAtClose, true, 'record-2.json existed right before close failed')
    assert.equal(destinationCloses, 1)
    assert.equal(fs.existsSync(path.join(into, 'record-2.json')), false)
    assert.equal(fs.readFileSync(existing, 'utf8'), 'KEEP-EXISTING')
    assert.equal(fs.readFileSync(path.join(into, 'record.json'), 'utf8'), 'KEEP-RECORD')
    assert.deepEqual(fs.readdirSync(into).sort(), ['existing.json', 'record.json'])
  } finally {
    ;(fs as unknown as { closeSync: typeof fs.closeSync }).closeSync = origCloseSync
    ;(fs as unknown as { linkSync: typeof fs.linkSync }).linkSync = origLinkSync
    clean()
  }
})
