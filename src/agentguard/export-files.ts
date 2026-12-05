// The file actions an export needs. The plugin writes into a private folder this file makes in
// the system's temporary folder; only a finished, verified file is then placed in Downloads,
// under a name that is free. Nothing existing is ever replaced.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExportFiles } from '../monitor.ts'

const PREFIX = 'agentguard-orca-export-'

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
        // link refuses a name that exists, so nothing is ever replaced.
        fs.linkSync(source, destination)
        return candidate
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST') continue
        if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOTSUP') {
          try {
            fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL)
            fs.chmodSync(destination, 0o600)
            return candidate
          } catch (copyError) {
            if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue
            return null
          }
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
