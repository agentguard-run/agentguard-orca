// Fixtures for the tests: answers shaped like the AgentGuard plugin's programs print them, with
// made-up values, and a stand-in for the program runner. No test touches a real AgentGuard.
import path from 'node:path'
import type { Install } from '../agentguard/locate.ts'
import type { RunRequest, RunResult, Runner } from '../agentguard/run.ts'
import type { ExportFiles, MonitorDeps, OrcaAgent, OrcaAgents } from '../monitor.ts'
import type { PanelModel } from '../protocol.ts'

export const NOW = Date.parse('2026-12-05T10:00:00.000Z')
export const MARKERS = ['riverstone', 'sample-home']

type Raw = Record<string, unknown>

export function growthItem(over: Raw = {}): Raw {
  return { id: '0123456789ab', pid: 4821, name: 'node server.js', sizeBytes: 2.1e9, grewBytes: 0.9e9, grewOverMs: 120000, status: 'growing', origin: 'grew', ...over }
}

/** What runtime/mod-status.cjs prints, in full. */
export function fullStatus(over: Raw = {}): Raw {
  return {
    v: 1,
    ok: true,
    sessionId: 'session-fixture',
    at: '2026-12-05T10:00:00.000Z',
    burn: { mode: 'enforce', burst: { count: 12, limit: 15, windowActiveMinutes: 15, enforced: true }, sustained: { count: 14, limit: 40, windowActiveMinutes: 120 }, tokens: { used: 1_200_000_000, limit: 5_000_000_000 }, spawns: 14, running: 2, seen: true },
    machine: { memory: { availablePercent: 61, level: 'ok' } },
    growth: { at: NOW - 5000, findings: [] },
    ledger: { license: { tier: 'free', paid: false, mode: 'enforce' }, ledger: { entries: 433210, verified: null }, receipt: null, launches: {}, recorded: 31, asked: 2, stopped: 1, decisions: [{ sequence: 433209, at: '2026-12-05T09:59:00.000Z', tool: 'Task', result: 'started', reason: null }] },
    worker: { version: '0.7.13', plugin: '0.7.13', older: false },
    workerSwitch: { requested: null, last: null },
    ...over
  }
}

/** The machine read: a session name no real session uses, so Burn has no state for it. */
export function machineStatus(over: Raw = {}): Raw {
  const base = fullStatus()
  return { ...base, burn: { ...(base.burn as Raw), burst: { count: 0, limit: 15, windowActiveMinutes: 15, enforced: true }, sustained: { count: 0, limit: 40, windowActiveMinutes: 120 }, tokens: { used: 0, limit: 5_000_000_000 }, spawns: 0, running: 0, seen: false }, ledger: { ...(base.ledger as Raw), recorded: 0, asked: 0, stopped: 0, decisions: [] }, ...over }
}

export function install(over: Partial<Install> = {}): Install {
  const host = over.host ?? 'claude-code'
  const base = host === 'claude-code' ? '/fixture-home/.claude/plugins' : '/fixture-home/.codex/plugins'
  return { host, installed: true, version: '0.7.13', root: base + '/cache/agentguard/agentguard/0.7.13', dataDir: base + '/data/agentguard-agentguard', hasData: true, canStatus: true, canWatch: true, canStop: true, canRecord: true, canRead: true, ...over }
}

export function missing(host: Install['host']): Install {
  return { host, installed: false, version: null, root: null, dataDir: null, hasData: false, canStatus: false, canWatch: false, canStop: false, canRecord: false, canRead: false }
}

export const finished = (value: unknown, exitCode = 0): RunResult => ({ finished: true, exitCode, stdout: typeof value === 'string' ? value : JSON.stringify(value) + '\n', timedOut: false, cancelled: false, startError: null })
export const timedOut = (): RunResult => ({ finished: false, exitCode: null, stdout: '', timedOut: true, cancelled: false, startError: null })
export const notStarted = (): RunResult => ({ finished: false, exitCode: null, stdout: '', timedOut: false, cancelled: false, startError: 'node_not_found' })

export type Answers = {
  /** By session name; `machine` answers the machine read. A function may throw. */
  status?: (session: string, request: RunRequest) => RunResult | Promise<RunResult>
  today?: (request: RunRequest) => RunResult | Promise<RunResult>
  check?: (request: RunRequest) => RunResult | Promise<RunResult>
  stop?: (request: RunRequest) => RunResult | Promise<RunResult>
  exported?: (request: RunRequest) => RunResult | Promise<RunResult>
}

/** A runner that answers by which program was asked for, and remembers every call. */
export function fakeRunner(answers: Answers = {}): { run: Runner; calls: RunRequest[] } {
  const calls: RunRequest[] = []
  const run: Runner = async (request) => {
    calls.push(request)
    const program = path.basename(request.args[0])
    if (program === 'mod-status.cjs') {
      const session = request.args[request.args.indexOf('-'.repeat(2) + 'session') + 1]
      return answers.status ? answers.status(session, request) : finished(session === 'orca-machine-view' ? machineStatus() : fullStatus())
    }
    if (program === 'reader-child.cjs') {
      if (request.args[3] === 'check') return answers.check ? answers.check(request) : finished({ v: 1, ok: true, mode: 'check', answer: checkReport() })
      return answers.today ? answers.today(request) : finished({ v: 1, ok: true, mode: 'today', day: '2026-12-05', totalEntries: 433210, covered: true, decisions: 212, asked: 3, stopped: 1 })
    }
    if (program === 'growth-stop.cjs') return answers.stop ? answers.stop(request) : finished({ ok: true, outcome: 'sent', reason: 'Asked it to stop.', name: request.args[2], pid: 4821, id: request.args[1] })
    if (program === 'verify.cjs') return answers.exported ? answers.exported(request) : finished({ ok: true, exported: request.args[2], chains: 2, entries: 433300 })
    return notStarted()
  }
  return { run, calls }
}

export function checkReport(over: Raw = {}): Raw {
  return {
    complete: true,
    omittedChains: [],
    missingRegistrations: 0,
    ok: true,
    chains: [
      { signerFingerprint: 'aaaaaaaaaaaaaaaa', hosts: ['claude-code'], entries: 433210, decisions: 300100, crossAnchorRows: 4, highestAnchoredByPeers: 433000, unanchoredTail: 209 },
      { signerFingerprint: 'bbbbbbbbbbbbbbbb', hosts: ['codex'], entries: 90, decisions: 61, crossAnchorRows: 4, highestAnchoredByPeers: 89, unanchoredTail: 0 }
    ],
    hosts: { 'claude-code': 300100, codex: 61 },
    crossAnchorsVerified: 8,
    unanchoredTailByChain: { aaaaaaaaaaaaaaaa: 209, bbbbbbbbbbbbbbbb: 0 },
    clockSkewWarnings: 0,
    ...over
  }
}

export function fakeFiles(over: Partial<ExportFiles> = {}): ExportFiles & { moved: string[]; removed: string[] } {
  const moved: string[] = []
  const removed: string[] = []
  return {
    moved,
    removed,
    downloadsFolder: () => '/fixture-home/Downloads',
    freeBytes: () => 40e9,
    makePrivateFolder: () => '/fixture-tmp/agentguard-orca-export-abc',
    moveNoOverwrite: (_source, _folder, name) => {
      moved.push(name)
      return name
    },
    removePrivateFolder: (folder) => {
      removed.push(folder)
    },
    ...over
  }
}

export function agent(over: Partial<OrcaAgent> = {}): OrcaAgent {
  return { workspaceId: 'ws-1', workspaceName: 'checkout-flow', terminalId: 'term-1', kind: 'claude-code', state: 'working', sessionId: '6f1c2d3e-0000-4000-8000-aaaaaaaaaaaa', ...over }
}

export function deps(over: Partial<MonitorDeps> & { answers?: Answers; installs?: Install[]; agents?: OrcaAgents; clock?: { now: number } } = {}): MonitorDeps & { calls: RunRequest[]; changes: PanelModel[]; clock: { now: number }; files: ReturnType<typeof fakeFiles> } {
  const clock = over.clock ?? { now: NOW }
  const { run, calls } = fakeRunner(over.answers)
  const changes: PanelModel[] = []
  const files = fakeFiles()
  return {
    run,
    calls,
    changes,
    clock,
    files,
    locate: () => over.installs ?? [install(), missing('codex')],
    listAgents: async () => over.agents ?? { scope: 'all', agents: [], other: 0 },
    focus: async () => true,
    copy: async () => true,
    now: () => clock.now,
    markers: MARKERS,
    readerChild: '/plugin/src/agentguard/reader-child.cjs',
    onChange: (model) => {
      changes.push(model)
    },
    setTimer: () => undefined,
    ...Object.fromEntries(Object.entries(over).filter(([key]) => !['answers', 'installs', 'agents', 'clock'].includes(key)))
  } as MonitorDeps & { calls: RunRequest[]; changes: PanelModel[]; clock: { now: number }; files: ReturnType<typeof fakeFiles> }
}
