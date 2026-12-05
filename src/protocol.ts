// The panel and worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// Everything in PanelModel is a count, a reading, a fixed word or a string that passed
// src/model/safe-text.ts. It never holds a path, a session id, a prompt or a ledger row.

export type HostId = 'claude-code' | 'codex'

export type InstallView = {
  host: HostId
  installed: boolean
  version: string | null
  /** The plugin has run at least once: its data folder exists. */
  hasRecord: boolean
  canStatus: boolean
  canWatch: boolean
  canStop: boolean
  canRecord: boolean
  /** Total rows in this host's signed ledger, or null when it could not be read. */
  rowsSigned: number | null
  /** The worker that is deciding now, when it is older than the installed plugin. */
  olderWorker: string | null
  /** False when the status program failed, timed out or answered something unusable. */
  statusRead: boolean
}

export type MachineView = {
  memoryFreePercent: number | null
  memoryLevel: 'ok' | 'warn' | 'crit' | 'unknown'
  /** Reported by the plugin only while swap is in use. */
  swapUsedBytes: number | null
  /** Reported by the plugin only while the disk is low. */
  diskFreeBytes: number | null
  diskLevel: 'warn' | 'crit' | null
}

export type ProcessView = {
  /** The plugin's own id for this listing: twelve characters, not a process number. */
  id: string
  host: HostId
  name: string
  pid: number
  sizeBytes: number
  grewBytes: number
  grewOverMs: number
  status: 'growing' | 'holding' | 'stop_sent'
  origin: 'grew' | 'large'
}

export type BandView = {
  mode: 'enforce' | 'shadow'
  /** The window closer to its limit, as the plugin's band leads with it. */
  subAgents: { count: number; limit: number; windowActiveMinutes: number }
  otherWindow: { count: number; limit: number; windowActiveMinutes: number }
  tokens: { used: number; limit: number; past: boolean }
  launchesInAll: number
  running: number
  /** This session's signed rows among the newest rows of the ledger. */
  recorded: number
  asked: number
  stopped: number
  /** The newest launch decision is an ask that has not run yet. */
  launchWaiting: boolean
}

export type AgentView = {
  /** An index made by the worker. The session id and the terminal id stay in the worker. */
  key: string
  workspace: string
  agent: 'Claude Code' | 'Codex'
  state: 'working' | 'blocked' | 'waiting' | 'done'
  band: BandView | null
  /** Why there is no band, in fixed words. */
  note: 'no_session_id' | 'shared_session_id' | 'not_installed' | 'not_seen' | 'not_available' | null
  needsYou: 'launch_waiting' | 'past_limit' | null
  canFocus: boolean
}

export type TodayView = {
  host: HostId
  /** The UTC day the plugin's reader counts by. */
  day: string
  decisions: number
  asked: number
  stopped: number
  /** True when the day has more rows than were read: the counts are then floors. */
  atLeast: boolean
}

export type JobView = {
  state: 'idle' | 'running' | 'done' | 'cancelled' | 'failed'
  startedAt: number | null
  finishedAt: number | null
  ok: boolean | null
  /** The plugin's answer in plain lines. */
  lines: string[]
}

export type StopView = {
  /** The listing whose Stop was pressed once, and until when a second press sends. */
  armed: { id: string; name: string; until: number } | null
  sending: boolean
  answer: { tone: 'sent' | 'refused' | 'unknown'; text: string } | null
}

export type BarView = {
  text: string
  tooltip: string
  tone: 'neutral' | 'accent'
  icon: 'gauge' | 'bell' | 'warning' | 'info'
}

export type PanelModel = {
  v: 1
  at: number
  state: 'not_installed' | 'needs_you' | 'growing' | 'ok' | 'unavailable'
  installs: InstallView[]
  machine: MachineView | null
  /** listed: the watch names processes. quiet: it runs and names none. off: no fresh list. */
  watch: 'listed' | 'quiet' | 'off' | 'not_available'
  processes: ProcessView[]
  agents: AgentView[]
  /** How Orca's agents were read: all workspaces, the focused one only, or not at all. */
  agentScope: 'all' | 'focused' | 'none'
  otherAgents: number
  /** Null until the panel asked for it, or when the reader could not answer in time. */
  today: TodayView[] | null
  todayAsked: boolean
  record: { canRecord: boolean; installed: boolean; check: JobView; export: JobView }
  stop: StopView
  bar: BarView
}

export type CopyTarget =
  | 'claude-marketplace'
  | 'claude-install'
  | 'codex-marketplace'
  | 'codex-install'
  | 'codex-dependencies'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** The current model. `detail` asks for the panel-only parts (today's counts). */
    'status.get': { input: { detail?: boolean; fresh?: boolean }; output: PanelModel }
    /** One press of a Stop line: the first arms it, the second (same listing, in time) sends. */
    'stop.press': { input: { id: string; name: string }; output: PanelModel }
    'record.check': { output: PanelModel }
    'record.export': { output: PanelModel }
    'record.cancel': { input: { kind: 'check' | 'export' }; output: PanelModel }
    /** Shows the agent's terminal in Orca. */
    'agent.focus': { input: { key: string }; output: { focused: boolean } }
    /** Puts one of the fixed install commands on the clipboard. */
    'copy': { input: { target: CopyTarget }; output: { copied: boolean } }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after each refresh and each change of a job or a stop. */
    'status.changed': PanelModel
  }
}
