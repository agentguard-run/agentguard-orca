// Puts one fixed install command on the clipboard with the system's own clipboard program.
// macOS and Windows use the program at its fixed system path, never one found on PATH.
// The answer is the program's exit, not the closing of its output: xclip stays in the
// background holding the clipboard, and waiting for its output to close would time out.
import { spawn } from 'node:child_process'
import path from 'node:path'

export type ClipboardProgram = [program: string, args: string[]]

export function clipboardPrograms(platform: NodeJS.Platform, systemRoot: string | undefined): ClipboardProgram[] {
  if (platform === 'darwin') return [['/usr/bin/pbcopy', []]]
  if (platform === 'win32') {
    const root = systemRoot && /^[A-Za-z]:\\[^"<>|?*]*$/.test(systemRoot) ? systemRoot : 'C:\\Windows'
    return [[path.win32.join(root, 'System32', 'clip.exe'), []]]
  }
  return [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
  ]
}

export function copyWith(programs: ClipboardProgram[], text: string, timeoutMs = 2000): Promise<boolean> {
  const attempt = (index: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (index >= programs.length) return resolve(false)
      const [program, args] = programs[index]
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (ok) resolve(true)
        else attempt(index + 1).then(resolve)
      }
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(program, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
      } catch {
        return attempt(index + 1).then(resolve)
      }
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        finish(false)
      }, timeoutMs)
      child.on('error', () => finish(false))
      child.on('exit', (code) => finish(code === 0))
      child.stdin?.on('error', () => {})
      child.stdin?.end(text)
    })
  return attempt(0)
}

export function copyToClipboard(text: string): Promise<boolean> {
  return copyWith(clipboardPrograms(process.platform, process.env.SystemRoot), text)
}
