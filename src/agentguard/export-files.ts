// The file actions an export needs. The plugin writes into a private folder this file makes in
// the system's temporary folder; only a finished, verified file is then placed in Downloads,
// under a name that is free. Nothing existing is ever replaced.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExportFiles } from '../monitor.ts'

const PREFIX = 'agentguard-orca-export-'

/** Owner read and write only. Some drives (exFAT, network shares) refuse modes; the file stays. */
function restrict(file: string): void {
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    // The copy is complete; a drive that cannot hold modes keeps its own.
  }
}

/** True when something, even a broken link, already has this name. */
function taken(file: string): boolean {
  try {
    fs.lstatSync(file)
    return true
  } catch {
    return false
  }
}

/** Removes a partial copy only if it is a plain file (never a link someone placed there). */
function removeOurCopy(file: string): void {
  try {
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file)
  } catch {
    // Nothing was created.
  }
}

/**
 * Copies a regular file to a new destination created atomically with mode 0600 from byte 0
 * (never world-readable before chmod). Throws EEXIST if destination already exists.
 */
export function copyExclusiveOwnerOnly(source: string, destination: string): void {
  const srcFd = fs.openSync(source, fs.constants.O_RDONLY)
  let dstFd: number | null = null
  let created = false
  try {
    if (!fs.fstatSync(srcFd).isFile()) {
      const err = new Error('EISDIR: source is not a regular file') as NodeJS.ErrnoException
      err.code = 'EISDIR'
      throw err
    }
    const flags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW ?? 0)
    dstFd = fs.openSync(destination, flags, 0o600)
    created = true
    const buf = Buffer.allocUnsafe(64 * 1024)
    for (;;) {
      const n = fs.readSync(srcFd, buf, 0, buf.length, null)
      if (n === 0) break
      let offset = 0
      while (offset < n) {
        offset += fs.writeSync(dstFd, buf, offset, n - offset)
      }
    }
    // Close the destination here so a flush error at close removes our copy and fails the export.
    const fdToClose = dstFd
    dstFd = null
    fs.closeSync(fdToClose)
  } catch (err) {
    if (dstFd !== null) {
      const fdToClose = dstFd
      dstFd = null
      try {
        fs.closeSync(fdToClose)
      } catch {
        // ignore close error during cleanup
      }
    }
    if (created) removeOurCopy(destination)
    throw err
  } finally {
    try {
      fs.closeSync(srcFd)
    } catch {
      // ignore
    }
  }
}

export const realExportFiles: ExportFiles = {
  downloadsFolder() {
    const folder = path.join(os.homedir(), 'Downloads')
    try {
      return fs.statSync(folder).isDirectory() ? folder : null
    } catch {
      return null
    }
  },
  freeBytes(folder) {
    try {
      const stats = fs.statfsSync(folder)
      return Number(stats.bavail) * Number(stats.bsize)
    } catch {
      return null
    }
  },
  makePrivateFolder() {
    // mkdtemp makes the folder for this user only (mode 0700).
    return fs.mkdtempSync(path.join(os.tmpdir(), PREFIX))
  },
  moveNoOverwrite(source, folder, name) {
    const extension = path.extname(name)
    const stem = name.slice(0, name.length - extension.length)
    for (let attempt = 1; attempt <= 20; attempt++) {
      const candidate = attempt === 1 ? name : `${stem}-${attempt}${extension}`
      const destination = path.join(folder, candidate)
      try {
        // The finished file is made owner-only before it gets a name in Downloads.
        restrict(source)
        // link refuses a name that exists, so nothing is ever replaced.
        fs.linkSync(source, destination)
        return candidate
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST') continue
        if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOTSUP') {
          // A name that is taken is skipped before the copy, and O_EXCL creates the file
          // with mode 0600 from the start so it is never world-readable before chmod.
          if (taken(destination)) continue
          try {
            copyExclusiveOwnerOnly(source, destination)
          } catch (copyError) {
            if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue
            return null
          }
          restrict(destination)
          return candidate
        }
        return null
      }
    }
    return null
  },
  removePrivateFolder(folder) {
    // Only a folder this file made: its name and its parent are checked first.
    if (!path.basename(folder).startsWith(PREFIX)) return
    if (path.resolve(path.dirname(folder)) !== path.resolve(os.tmpdir())) return
    fs.rmSync(folder, { recursive: true, force: true })
  }
}
