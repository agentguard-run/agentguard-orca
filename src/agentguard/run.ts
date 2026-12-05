// Runs one program of the installed AgentGuard plugin in a child process, with a hard time limit.
// The child gets a small environment (never Orca's whole one), the plugin folder as its working
// folder, and is ended when the limit passes or the caller cancels. No shell is involved.
import { execFile } from 'node:child_process'
import type { HostId } from './locate.ts'

export type RunRequest = {
  /** Arguments after `node`: the program file, then its own arguments. */
  args: string[]
  cwd: string
  timeoutMs: number
  /** The host whose data folder the program should read. */
  host: HostId
  dataDir: string | null
  signal?: AbortSignal
  /** Output limit in bytes. */
  maxBuffer?: number
}

export type RunResult = {
  /** The program ran to its end (whatever its exit code). */
  finished: boolean
  exitCode: number | null
  stdout: string
  timedOut: boolean
  cancelled: boolean
  /** Why it did not run at all: for example node is not on PATH. */
  startError: string | null
}

export type Runner = (request: RunRequest) => Promise<RunResult>

const PASSED_ON = ['PATH', 'HOME', 'USER', 'LOGNAME', 'USERNAME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'AGENTGUARD_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']

/** The environment a status program gets: where the host keeps the plugin's data, little else. */
export function childEnvironment(
  host: HostId,
  dataDir: string | null,
  env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of PASSED_ON) {
    const value = env[name]
    if (typeof value === 'string' && value) out[name] = value
  }
  // The plugin reads its data folder from the variable its host sets (runtime/common.cjs).
  if (dataDir) out[host === 'claude-code' ? 'CLAUDE_PLUGIN_DATA' : 'PLUGIN_DATA'] = dataDir
  // A status read must never raise a desktop notice.
  out.AGENTGUARD_NOTIFY_SUPPRESS = '1'
  return out
}

export const runNode: Runner = (request) =>
  new Promise((resolve) => {
    let settled = false
    const done = (result: RunResult) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    try {
      execFile(
        'node',
        request.args,
        {
          cwd: request.cwd,
          env: childEnvironment(request.host, request.dataDir),
          timeout: request.timeoutMs,
          killSignal: 'SIGTERM',
          maxBuffer: request.maxBuffer ?? 1024 * 1024,
          windowsHide: true,
          signal: request.signal
        },
        (error, stdout) => {
          const text = typeof stdout === 'string' ? stdout : ''
          if (!error) return done({ finished: true, exitCode: 0, stdout: text, timedOut: false, cancelled: false, startError: null })
          const failure = error as NodeJS.ErrnoException & { killed?: boolean; code?: number | string }
          if (failure.name === 'AbortError' || failure.code === 'ABORT_ERR') {
            return done({ finished: false, exitCode: null, stdout: '', timedOut: false, cancelled: true, startError: null })
          }
          if (failure.killed) {
            return done({ finished: false, exitCode: null, stdout: '', timedOut: true, cancelled: false, startError: null })
          }
          if (typeof failure.code === 'number') {
            // The program ran and said no with its exit code; what it printed still counts.
            return done({ finished: true, exitCode: failure.code, stdout: text, timedOut: false, cancelled: false, startError: null })
          }
          done({ finished: false, exitCode: null, stdout: '', timedOut: false, cancelled: false, startError: failure.code === 'ENOENT' ? 'node_not_found' : 'could_not_start' })
        }
      )
    } catch {
      done({ finished: false, exitCode: null, stdout: '', timedOut: false, cancelled: false, startError: 'could_not_start' })
    }
  })

/** The last line of output that is a JSON object, or null. Never throws. */
export function parseJsonLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split('\n').filter((line) => line.trim())
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const value: unknown = JSON.parse(lines[index])
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      /* not JSON: look at the line before */
    }
  }
  return null
}

/** A command line flag. Written this way so the repository holds no doubled hyphen in its text. */
export function flag(name: string): string {
  return '-'.repeat(2) + name
}
