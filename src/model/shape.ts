// Pure shaping: what the AgentGuard plugin's programs printed, turned into the panel model.
// Every value is read once, checked, and copied into a fresh object. A field of the wrong type is
// left out or read as "not available". Nothing here runs a program or opens a file.
import type {
  AgentView,
  BandView,
  BarView,
  HostId,
  InstallView,
  JobView,
  MachineView,
  PanelModel,
  ProcessView,
  StopView,
  TodayView
} from '../protocol.ts'
import { looksPersonal, safeCount, safeLabel, safeName, safeVersion, safeWords } from './safe-text.ts'

type Raw = Record<string, unknown>
const part = (value: unknown): Raw | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null

export const HOST_NAME: Record<HostId, 'Claude Code' | 'Codex'> = { 'claude-code': 'Claude Code', codex: 'Codex' }
export const MEMORY_FRESH_MS = 90_000

/** The machine readings the plugin's band shows (runtime/mod-status.cjs, machineShape). */
export function shapeMachine(status: unknown): MachineView | null {
  const machine = part(part(status)?.machine)
  if (!machine) return null
  const memory = part(machine.memory)
  const disk = part(machine.disk)
  const swap = part(machine.swap)
  const out: MachineView = { memoryFreePercent: null, memoryLevel: 'unknown', swapUsedBytes: null, diskFreeBytes: null, diskLevel: null }
  let any = false
  if (memory) {
    const share = safeCount(memory.availablePercent, 100)
    const level = memory.level
    if (share !== null && (level === 'ok' || level === 'warn' || level === 'crit')) {
      out.memoryFreePercent = share
      out.memoryLevel = level
      any = true
    } else if (memory.availablePercent === null && level === 'unknown') {
      any = true
    }
  }
  if (disk) {
    const free = safeCount(disk.freeBytes)
    if (free !== null && (disk.level === 'warn' || disk.level === 'crit')) {
      out.diskFreeBytes = free
      out.diskLevel = disk.level
      any = true
    }
  }
  if (swap) {
    const used = safeCount(swap.usedBytes)
    if (used !== null && used > 0) {
      out.swapUsedBytes = used
      any = true
    }
  }
  return any ? out : null
}

/** The memory list as the worker's watch last wrote it (runtime/growth-watch.cjs, readGrowth). */
export function shapeGrowth(
  status: unknown,
  host: HostId,
  now: number,
  markers: readonly string[]
): { fresh: boolean; processes: ProcessView[] } {
  const growth = part(part(status)?.growth)
  if (!growth) return { fresh: false, processes: [] }
  const at = growth.at
  const list = growth.findings
  if (typeof at !== 'number' || !Number.isFinite(at) || now - at > MEMORY_FRESH_MS || at - now > 5000 || !Array.isArray(list)) {
    return { fresh: false, processes: [] }
  }
  const processes: ProcessView[] = []
  for (const value of list.slice(0, 12)) {
    const item = part(value)
    if (!item) continue
    const id = item.id
    const name = safeName(item.name, markers)
    const pid = item.pid
    const size = safeCount(item.sizeBytes)
    if (typeof id !== 'string' || !/^[a-f0-9]{12}$/.test(id) || name === null || size === null) continue
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 2) continue
    // One listing per id: the panel keys its Stop buttons by id.
    if (processes.some((other) => other.id === id)) continue
    processes.push({
      id,
      host,
      name,
      pid,
      sizeBytes: size,
      grewBytes: safeCount(item.grewBytes) ?? 0,
      grewOverMs: safeCount(item.grewOverMs, 3_600_000) ?? 0,
      status: item.status === 'stop_sent' ? 'stop_sent' : item.status === 'growing' ? 'growing' : 'holding',
      origin: item.origin === 'grew' ? 'grew' : 'large'
    })
  }
  return { fresh: true, processes }
}

/** One host's total signed rows and worker, from its status answer. */
export function shapeHostStatus(status: unknown): { read: boolean; rowsSigned: number | null; olderWorker: string | null } {
  const answer = part(status)
  if (!answer || answer.ok !== true) return { read: false, rowsSigned: null, olderWorker: null }
  const ledger = part(part(answer.ledger)?.ledger)
  const worker = part(answer.worker)
  const version = worker && worker.older === true ? safeVersion(worker.version) : null
  return {
    read: true,
    rowsSigned: ledger ? safeCount(ledger.entries) : null,
    olderWorker: worker && worker.older === true ? (version ?? 'an earlier version') : null
  }
}

function shapeWindow(value: unknown): { count: number; limit: number; windowActiveMinutes: number } | null {
  const window = part(value)
  if (!window) return null
  const count = safeCount(window.count)
  const limit = safeCount(window.limit)
  const minutes = safeCount(window.windowActiveMinutes, 100_000)
  return count === null || limit === null || minutes === null ? null : { count, limit, windowActiveMinutes: minutes }
}

/**
 * One session's band, from runtime/mod-status.cjs run with that session's id. Null when the
 * answer is unusable, or when AgentGuard has no state and no signed row for the session: a band
 * of zeros for a session the plugin never saw would look like a reading.
 */
export function shapeBand(status: unknown): { band: BandView | null; seen: boolean; read: boolean } {
  const answer = part(status)
  if (!answer || answer.ok !== true) return { band: null, seen: false, read: false }
  const burn = part(answer.burn)
  const ledger = part(answer.ledger)
  const recorded = ledger ? (safeCount(ledger.recorded) ?? 0) : 0
  const seen = (burn !== null && burn.seen === true) || recorded > 0
  if (!burn) return { band: null, seen, read: true }
  const burst = shapeWindow(burn.burst)
  const sustained = shapeWindow(burn.sustained)
  const tokens = part(burn.tokens)
  const used = tokens ? safeCount(tokens.used) : null
  const limit = tokens ? safeCount(tokens.limit) : null
  if (!burst || !sustained || used === null || limit === null) return { band: null, seen, read: true }
  if (!seen) return { band: null, seen: false, read: true }
  const ratio = (window: { count: number; limit: number }) => (window.limit ? window.count / window.limit : 0)
  const sustainedLeads = ratio(sustained) > ratio(burst)
  const decisions = ledger && Array.isArray(ledger.decisions) ? ledger.decisions : []
  const newest = part(decisions[0])
  return {
    seen: true,
    read: true,
    band: {
      mode: burn.mode === 'shadow' ? 'shadow' : 'enforce',
      subAgents: sustainedLeads ? sustained : burst,
      otherWindow: sustainedLeads ? burst : sustained,
      tokens: { used, limit, past: limit > 0 && used >= limit },
      launchesInAll: safeCount(burn.spawns) ?? 0,
      running: safeCount(burn.running) ?? 0,
      recorded,
      asked: ledger ? (safeCount(ledger.asked) ?? 0) : 0,
      stopped: ledger ? (safeCount(ledger.stopped) ?? 0) : 0,
      launchWaiting: newest !== null && newest.result === 'asked you'
    }
  }
}

/** Today's counts for one host, from src/agentguard/reader-child.cjs. */
export function shapeToday(answer: unknown, host: HostId): TodayView | null {
  const value = part(answer)
  if (!value || value.ok !== true || value.mode !== 'today') return null
  const day = typeof value.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.day) ? value.day : null
  const decisions = safeCount(value.decisions)
  const asked = safeCount(value.asked)
  const stopped = safeCount(value.stopped)
  if (day === null || decisions === null || asked === null || stopped === null) return null
  return { host, day, decisions, asked, stopped, atLeast: value.covered !== true }
}

const CHECK_REASONS: Record<string, string> = {
  machine_record_unreadable: 'the record on this computer could not be read',
  incomplete_machine_record: 'one of the registered ledgers could not be read, so the record is incomplete',
  chain_invalid: 'a row of one ledger failed its signature or link check',
  chain_summary_mismatch: 'one ledger does not match its own summary',
  chain_unreadable: 'one ledger could not be read',
  invalid_bundle: 'the record is not in the expected form',
  invalid_chain_key: 'one ledger has an unusable public key',
  duplicate_chain_fingerprint: 'two ledgers carry the same key',
  invalid_anchor_schema: 'a cross anchor row is not in the expected form',
  invalid_anchor_self_reference: 'a cross anchor row names its own ledger',
  missing_anchored_chain: 'a ledger that another ledger anchored is missing',
  anchor_key_mismatch: 'a cross anchor names a different key than the ledger has',
  chain_truncated_or_rolled_back: 'a ledger is shorter than another ledger recorded it to be',
  anchor_hash_mismatch_or_fork: 'a ledger row differs from what another ledger recorded',
  anchor_sequence_regressed: 'a cross anchor goes backwards',
  causal_cycle_detected: 'the cross anchors contradict each other',
  machine_record_not_verified: 'the record did not verify, so nothing was exported',
  chain_changed_during_export: 'a ledger changed while it was being written out. Try again'
}

/**
 * A reason code of the plugin in plain words. A code this panel does not know is shown as its own
 * words, unless it could name the person: a code is still text that came from outside.
 */
export function reasonWords(reason: unknown, markers: readonly string[]): string {
  if (typeof reason !== 'string' || !/^[a-z][a-z_]{2,60}$/.test(reason)) return 'the plugin gave no reason'
  if (Object.hasOwn(CHECK_REASONS, reason)) return CHECK_REASONS[reason]
  return looksPersonal(reason, markers) ? 'the plugin gave a reason this panel cannot show' : reason.replace(/_/g, ' ')
}

const hostWord = (name: string): string =>
  name === 'claude-code' ? 'Claude Code' : name === 'codex' ? 'Codex' : 'another host'

/** The plugin's answer to verify_machine_record, as lines a person reads. */
export function shapeCheck(answer: unknown, markers: readonly string[]): { ok: boolean; lines: string[] } {
  const outer = part(answer)
  if (!outer || outer.ok !== true || outer.mode !== 'check') {
    return { ok: false, lines: ['The check did not finish: the plugin gave no answer. Nothing was changed.'] }
  }
  const report = part(outer.answer)
  if (!report) return { ok: false, lines: ['The check did not finish: the plugin gave no answer. Nothing was changed.'] }
  if (report.ok !== true) {
    const lines = [`Not verified: ${reasonWords(report.reason, markers)}.`]
    const failed = safeCount(report.failedAtSequence)
    if (failed !== null) lines.push(`First failing row: number ${failed}.`)
    return { ok: false, lines }
  }
  const chains = Array.isArray(report.chains) ? report.chains : []
  let rows = 0
  let unanchored = 0
  for (const value of chains) {
    const chain = part(value)
    rows += chain ? (safeCount(chain.entries) ?? 0) : 0
    unanchored += chain ? (safeCount(chain.unanchoredTail) ?? 0) : 0
  }
  const lines = [
    `Verified: ${chains.length} ${chains.length === 1 ? 'ledger' : 'ledgers'}, ${rows.toLocaleString('en-US')} rows. Every signature and every link checked.`
  ]
  const hosts = part(report.hosts)
  if (hosts) {
    const tally = new Map<string, number>()
    for (const [name, value] of Object.entries(hosts)) {
      const count = safeCount(value)
      if (count !== null) tally.set(hostWord(name), (tally.get(hostWord(name)) ?? 0) + count)
    }
    for (const [name, count] of tally) lines.push(`${name}: ${count.toLocaleString('en-US')} decisions.`)
  }
  const anchors = safeCount(report.crossAnchorsVerified)
  if (anchors !== null) lines.push(`Cross anchors verified: ${anchors.toLocaleString('en-US')}.`)
  if (unanchored > 0) lines.push(`Rows no other ledger has anchored yet: ${unanchored.toLocaleString('en-US')}.`)
  const missing = safeCount(report.missingRegistrations)
  if (missing !== null && missing > 0) lines.push(`Registered ledger folders that are gone: ${missing}.`)
  const skew = safeCount(report.clockSkewWarnings)
  if (skew !== null && skew > 0) lines.push(`Clock warnings: ${skew}.`)
  return { ok: true, lines }
}

/** The plugin's answer to its file export (runtime/verify.cjs machine-export). */
export function shapeExport(answer: unknown, fileName: string, markers: readonly string[]): { ok: boolean; lines: string[] } {
  const value = part(answer)
  if (!value) return { ok: false, lines: ['Not exported: the plugin could not finish. Nothing was written.'] }
  if (value.ok !== true) return { ok: false, lines: [`Not exported: ${reasonWords(value.reason, markers)}. Nothing was written.`] }
  const chains = safeCount(value.chains)
  const entries = safeCount(value.entries)
  return {
    ok: true,
    lines: [
      `Exported and verified: ${safeName(fileName, markers) ?? 'the export file'} in your Downloads folder.`,
      `${chains ?? 0} ${chains === 1 ? 'ledger' : 'ledgers'}, ${(entries ?? 0).toLocaleString('en-US')} rows. The file holds no folder name and no user name.`
    ]
  }
}

/** The plugin's answer to runtime/growth-stop.cjs, said the way its own pane says it. */
export function shapeStopAnswer(answer: unknown, shownName: string, markers: readonly string[]): NonNullable<StopView['answer']> {
  const value = part(answer)
  const unknownText = 'The request did not finish. The process may or may not have been asked to stop: look at the list again.'
  if (!value || typeof value.outcome !== 'string') return { tone: 'unknown', text: unknownText }
  const reason = safeWords(value.reason, markers)
  if (value.ok === true && value.outcome === 'sent') {
    return { tone: 'sent', text: `Asked ${safeName(value.name, markers) ?? shownName} to stop.` }
  }
  if (value.outcome === 'unknown') return { tone: 'unknown', text: reason ?? unknownText }
  return { tone: 'refused', text: `Not stopped: ${reason ?? 'the plugin refused and gave no reason it could show.'}` }
}

export const idleJob = (): JobView => ({ state: 'idle', startedAt: null, finishedAt: null, ok: null, lines: [] })

function gigabytes(bytes: number): string {
  const value = bytes / 1e9
  return (value >= 10 ? String(Math.round(value)) : value.toFixed(1)) + ' GB'
}

export function compactCount(value: number): string {
  if (value >= 1e9) return (value / 1e9).toFixed(value >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B'
  if (value >= 1e6) return (value / 1e6).toFixed(value >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M'
  if (value >= 1e3) return (value / 1e3).toFixed(value >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K'
  return String(value)
}

export type RawAgent = {
  workspaceName: unknown
  agent: 'claude-code' | 'codex'
  state: unknown
  hasSessionId: boolean
  /** Another agent reports the same session id, so the band cannot be placed. */
  sharedSessionId?: boolean
  hostInstalled: boolean
  canFocus: boolean
  /** What the status program printed for this agent's session, or null when it did not answer. */
  status: unknown
}

export function shapeAgent(raw: RawAgent, index: number, markers: readonly string[]): AgentView {
  const state = raw.state === 'blocked' || raw.state === 'waiting' || raw.state === 'done' ? raw.state : 'working'
  const base = {
    key: `a${index + 1}`,
    workspace: safeLabel(raw.workspaceName, markers),
    agent: HOST_NAME[raw.agent],
    state,
    canFocus: raw.canFocus
  } as const
  if (!raw.hostInstalled) return { ...base, band: null, note: 'not_installed', needsYou: null }
  if (!raw.hasSessionId) return { ...base, band: null, note: 'no_session_id', needsYou: null }
  if (raw.sharedSessionId) return { ...base, band: null, note: 'shared_session_id', needsYou: null }
  const shaped = shapeBand(raw.status)
  if (!shaped.read) return { ...base, band: null, note: 'not_available', needsYou: null }
  if (!shaped.band) return { ...base, band: null, note: 'not_seen', needsYou: null }
  const band = shaped.band
  // A launch is held for the person only when both sides say so: Orca reports the agent waiting
  // on a person, and the plugin's newest launch decision for that session is an ask not yet run.
  const waitingOnPerson = state === 'blocked' || state === 'waiting'
  const needsYou = waitingOnPerson && band.launchWaiting ? 'launch_waiting' : band.tokens.past && band.mode === 'enforce' && state !== 'done' ? 'past_limit' : null
  return { ...base, band, note: null, needsYou }
}

export type ModelParts = {
  now: number
  installs: InstallView[]
  machine: MachineView | null
  watch: PanelModel['watch']
  processes: ProcessView[]
  agents: AgentView[]
  agentScope: PanelModel['agentScope']
  otherAgents: number
  today: TodayView[] | null
  todayAsked: boolean
  check: JobView
  export: JobView
  stop: StopView
}

export function shapeBar(parts: Pick<ModelParts, 'installs' | 'machine' | 'processes' | 'agents'>, state: PanelModel['state']): BarView {
  if (state === 'not_installed') {
    return { text: 'AgentGuard: not installed', tooltip: 'AgentGuard is not installed for Claude Code or Codex. Open the AgentGuard panel for the install commands.', tone: 'neutral', icon: 'info' }
  }
  if (state === 'needs_you') {
    const waiting = parts.agents.filter((agent) => agent.needsYou !== null)
    const first = waiting[0]
    const more = waiting.length > 1 ? ` (+${waiting.length - 1})` : ''
    const what = first.needsYou === 'launch_waiting' ? 'A sub-agent launch waits for your yes' : 'This session passed its token limit, so sub-agents wait for your yes'
    return { text: `AgentGuard: needs you in ${first.workspace}${more}`.slice(0, 64), tooltip: `${what}, in ${first.workspace}. Press to go to that agent.`, tone: 'accent', icon: 'bell' }
  }
  if (state === 'growing') {
    const growing = parts.processes.filter((item) => item.status === 'growing')
    const top = growing[0]
    const more = growing.length > 1 ? ` (+${growing.length - 1})` : ''
    return { text: `AgentGuard: ${top.name} growing, ${gigabytes(top.sizeBytes)}${more}`.slice(0, 64), tooltip: 'A process started under an agent session keeps taking memory. Nothing was stopped. Open the AgentGuard panel to decide.', tone: 'accent', icon: 'warning' }
  }
  if (state === 'unavailable' && !parts.installs.some((install) => install.installed && install.canStatus)) {
    return { text: 'AgentGuard: update to see status', tooltip: 'The AgentGuard installed here is from before its status reader. Its limits still act in Claude Code and Codex.', tone: 'neutral', icon: 'info' }
  }
  if (state === 'unavailable') {
    return { text: 'AgentGuard: status not available', tooltip: 'The AgentGuard status program did not answer in time. The limits still act in Claude Code and Codex.', tone: 'neutral', icon: 'info' }
  }
  const pieces = ['AgentGuard']
  if (parts.machine && parts.machine.memoryFreePercent !== null) pieces.push(`${parts.machine.memoryFreePercent}% memory free`)
  const rows = parts.installs.reduce<number | null>((sum, install) => (install.rowsSigned === null ? sum : (sum ?? 0) + install.rowsSigned), null)
  if (rows !== null) pieces.push(`${compactCount(rows)} signed`)
  return { text: pieces.join(' · ').slice(0, 64), tooltip: 'AgentGuard is watching. Rows signed is a count of rows in the record on this computer.', tone: 'neutral', icon: 'gauge' }
}

/** Puts the parts together and decides the one headline state. */
export function buildModel(parts: ModelParts): PanelModel {
  const installed = parts.installs.filter((install) => install.installed)
  const anyRead = installed.some((install) => install.statusRead)
  const state: PanelModel['state'] =
    installed.length === 0
      ? 'not_installed'
      : parts.agents.some((agent) => agent.needsYou !== null)
        ? 'needs_you'
        : parts.processes.some((item) => item.status === 'growing')
          ? 'growing'
          : anyRead
            ? 'ok'
            : 'unavailable'
  return {
    v: 1,
    at: parts.now,
    state,
    installs: parts.installs,
    machine: parts.machine,
    watch: parts.watch,
    processes: parts.processes,
    agents: parts.agents,
    agentScope: parts.agentScope,
    otherAgents: parts.otherAgents,
    today: parts.today,
    todayAsked: parts.todayAsked,
    record: {
      installed: installed.length > 0,
      canRecord: installed.some((install) => install.canRecord && install.hasRecord),
      check: parts.check,
      export: parts.export
    },
    stop: parts.stop,
    bar: shapeBar(parts, state)
  }
}
