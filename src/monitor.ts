// The worker's logic, free of Orca: it locates the AgentGuard plugin, runs its programs through
// an injected runner, and keeps the panel model. src/worker.ts wires it to Orca; the tests wire
// it to fixtures.
import path from 'node:path'
import {
  BAR_CALL_MS,
  INSTALL_COMMANDS,
  JOB_LIMIT_MS,
  MACHINE_SESSION,
  MAX_AGENTS,
  PANEL_CALL_MS,
  PANEL_LEASE_MS,
  STALE_MS,
  STOP_MIN_GAP_MS,
  STOP_ARM_MS,
  STOP_CALL_MS,
  TODAY_EVERY_MS
} from './constants.ts'
import type { Install } from './agentguard/locate.ts'
import { flag, parseJsonLine, type Runner } from './agentguard/run.ts'
import {
  buildModel,
  idleJob,
  shapeAgent,
  shapeCheck,
  shapeExport,
  shapeGrowth,
  shapeHostStatus,
  shapeMachine,
  shapeStopAnswer,
  shapeToday,
  type RawAgent
} from './model/shape.ts'
import type {
  AgentView,
  CopyTarget,
  HostId,
  InstallView,
  JobView,
  MachineView,
  PanelModel,
  ProcessView,
  StopView,
  TodayView
} from './protocol.ts'

/** One agent as Orca lists it. The ids stay in the worker. */
export type OrcaAgent = {
  workspaceId: string | null
  workspaceName: unknown
  terminalId: string | null
  kind: HostId
  state: unknown
  sessionId: string | null
}
export type OrcaAgents = { scope: 'all' | 'focused' | 'none'; agents: OrcaAgent[]; other: number }

/** The few file actions an export needs, each on a folder this plugin made or on Downloads. */
export type ExportFiles = {
  downloadsFolder(): string | null
  freeBytes(folder: string): number | null
  makePrivateFolder(): string
  /** Moves the finished file into the folder under a free name. Never replaces a file. */
  moveNoOverwrite(source: string, folder: string, name: string): string | null
  removePrivateFolder(folder: string): void
}

export type MonitorDeps = {
  run: Runner
  locate: () => Install[]
  listAgents: () => Promise<OrcaAgents>
  focus: (agent: OrcaAgent) => Promise<boolean>
  copy: (text: string) => Promise<boolean>
  files: ExportFiles
  now: () => number
  markers: readonly string[]
  /** Where src/agentguard/reader-child.cjs is. */
  readerChild: string
  onChange: (model: PanelModel) => void
  /** Timers, injected so tests can run without waiting. */
  setTimer?: (fn: () => void, ms: number) => unknown
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/
const MIN_FREE_BYTES = 2e9

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    if (typeof timer === 'object' && timer && 'unref' in timer) timer.unref()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function pool(tasks: (() => Promise<void>)[], width: number): Promise<void> {
  let next = 0
  const lane = async () => {
    while (next < tasks.length) {
      const task = tasks[next++]
      try {
        await task()
      } catch {
        /* one failed read leaves its part not available */
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, lane))
}

function stamp(now: number): string {
  const time = new Date(now)
  const two = (value: number) => String(value).padStart(2, '0')
  return `${time.getFullYear()}${two(time.getMonth() + 1)}${two(time.getDate())}-${two(time.getHours())}${two(time.getMinutes())}${two(time.getSeconds())}`
}

export class Monitor {
  private installs: Install[] = []
  private installViews: InstallView[] = []
  private machine: MachineView | null = null
  private watch: PanelModel['watch'] = 'not_available'
  private processes: ProcessView[] = []
  private agents: AgentView[] = []
  private agentByKey = new Map<string, OrcaAgent>()
  private agentScope: OrcaAgents['scope'] = 'none'
  private otherAgents = 0
  private today: TodayView[] | null = null
  private todayAt = 0
  private todayAsked = false
  private check: JobView = idleJob()
  private export: JobView = idleJob()
  private jobs: { check: AbortController | null; export: AbortController | null } = { check: null, export: null }
  private stop: StopView = { armed: null, sending: false, answer: null }
  /** The agent host and process number the armed Stop was pressed on; a change disarms it. */
  private armedOn: { host: string; pid: number } | null = null
  private refreshedAt = 0
  private panelSeenAt = 0
  private running: Promise<PanelModel> | null = null
  private readonly deps: MonitorDeps

  constructor(deps: MonitorDeps) {
    this.deps = deps
  }

  model(): PanelModel {
    const now = this.deps.now()
    // A press that was not followed in time no longer counts.
    if (this.stop.armed && now > this.stop.armed.until) this.stop = { ...this.stop, armed: null }
    return buildModel({
      now: this.refreshedAt,
      installs: this.installViews,
      machine: this.machine,
      watch: this.watch,
      processes: this.processes,
      agents: this.agents,
      agentScope: this.agentScope,
      otherAgents: this.otherAgents,
      // Counts older than two reads are not shown: not available is better than a stale number.
      today: now - this.todayAt <= 2 * TODAY_EVERY_MS ? this.today : null,
      todayAsked: this.todayAsked,
      check: this.check,
      export: this.export,
      stop: this.stop
    })
  }

  /** When the model was last refreshed, for callers that pace themselves. */
  lastRefresh(): number {
    return this.refreshedAt
  }

  /** A panel asked just now: for a while the worker also reads what only the panel shows. */
  touchPanel(): void {
    this.panelSeenAt = this.deps.now()
  }

  panelOpen(): boolean {
    return this.deps.now() - this.panelSeenAt <= PANEL_LEASE_MS
  }

  private emit(): PanelModel {
    const model = this.model()
    try {
      this.deps.onChange(model)
    } catch {
      /* a listener that fails must not break a refresh */
    }
    return model
  }

  /** One refresh at a time: a second caller gets the one in flight. */
  refresh(): Promise<PanelModel> {
    if (!this.running) {
      this.running = this.doRefresh().finally(() => {
        this.running = null
      })
    }
    return this.running
  }

  private async status(install: Install, session: string, timeoutMs: number): Promise<unknown> {
    if (!install.root) return null
    const args = [path.join(install.root, 'runtime', 'mod-status.cjs'), flag('session'), session]
    if (install.dataDir) args.push(flag('data'), install.dataDir)
    const result = await this.deps.run({ args, cwd: install.root, timeoutMs, host: install.host, dataDir: install.dataDir })
    return result.finished ? parseJsonLine(result.stdout) : null
  }

  private async doRefresh(): Promise<PanelModel> {
    const detail = this.panelOpen()
    let installs: Install[] = []
    try {
      installs = this.deps.locate()
    } catch {
      installs = []
    }
    const byHost = new Map(installs.map((install) => [install.host, install]))
    const hostStatus = new Map<HostId, unknown>()
    const tasks: (() => Promise<void>)[] = []
    for (const install of installs) {
      if (!install.installed || !install.canStatus) continue
      tasks.push(async () => {
        hostStatus.set(install.host, await this.status(install, MACHINE_SESSION, BAR_CALL_MS))
      })
    }

    let orca: OrcaAgents = { scope: 'none', agents: [], other: 0 }
    try {
      orca = await withTimeout(this.deps.listAgents(), BAR_CALL_MS)
    } catch {
      orca = { scope: 'none', agents: [], other: 0 }
    }
    // The agents that may need a person come first, then the ones at work, then the finished.
    const rank = (agent: OrcaAgent) => (agent.state === 'blocked' || agent.state === 'waiting' ? 0 : agent.state === 'done' ? 2 : 1)
    const shown = [...orca.agents].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_AGENTS)
    const agentStatus = new Map<OrcaAgent, unknown>()
    // A session id that more than one agent reports cannot say which agent it belongs to, so
    // neither of them gets a band.
    const sessionCount = new Map<string, number>()
    for (const agent of orca.agents) {
      if (typeof agent.sessionId === 'string') sessionCount.set(agent.sessionId, (sessionCount.get(agent.sessionId) ?? 0) + 1)
    }
    const uniqueSession = (agent: OrcaAgent): boolean =>
      typeof agent.sessionId === 'string' && SESSION_ID.test(agent.sessionId) && sessionCount.get(agent.sessionId) === 1
    for (const agent of shown) {
      const install = byHost.get(agent.kind)
      const session = agent.sessionId
      if (!install || !install.installed || !install.canStatus || typeof session !== 'string' || !uniqueSession(agent)) continue
      tasks.push(async () => {
        agentStatus.set(agent, await this.status(install, session, BAR_CALL_MS))
      })
    }

    const now = this.deps.now()
    const readToday = detail && now - this.todayAt >= TODAY_EVERY_MS
    const todayAnswers = new Map<HostId, unknown>()
    if (readToday) {
      for (const install of installs) {
        if (!install.installed || !install.canRead || !install.hasData || !install.root || !install.dataDir) continue
        const { root, dataDir, host } = install
        tasks.push(async () => {
          const result = await this.deps.run({ args: [this.deps.readerChild, root, dataDir, 'today'], cwd: root, timeoutMs: PANEL_CALL_MS, host, dataDir })
          todayAnswers.set(host, result.finished ? parseJsonLine(result.stdout) : null)
        })
      }
    }
    await pool(tasks, 3)

    const after = this.deps.now()
    const markers = this.deps.markers
    this.installs = installs
    this.installViews = installs.map((install) => {
      const shaped = shapeHostStatus(hostStatus.get(install.host))
      return {
        host: install.host,
        installed: install.installed,
        version: install.version,
        hasRecord: install.hasData,
        canStatus: install.canStatus,
        canWatch: install.canWatch,
        canStop: install.canStop,
        canRecord: install.canRecord,
        rowsSigned: install.hasData ? shaped.rowsSigned : null,
        olderWorker: shaped.olderWorker,
        statusRead: shaped.read
      }
    })
    this.machine = shapeMachine(hostStatus.get('claude-code')) ?? shapeMachine(hostStatus.get('codex'))

    const listed: ProcessView[] = []
    let anyFresh = false
    for (const install of installs) {
      if (!install.installed || !install.canWatch) continue
      const growth = shapeGrowth(hostStatus.get(install.host), install.host, after, markers)
      anyFresh = anyFresh || growth.fresh
      for (const item of growth.processes) {
        // Two hosts can list the same process: it is shown once.
        if (!listed.some((other) => other.id === item.id || (other.pid === item.pid && other.name === item.name))) listed.push(item)
      }
    }
    this.processes = listed
    this.watch = !installs.some((install) => install.installed && install.canWatch)
      ? 'not_available'
      : !anyFresh
        ? 'off'
        : listed.length
          ? 'listed'
          : 'quiet'

    this.agentByKey = new Map()
    this.agents = shown.map((agent, index) => {
      const install = byHost.get(agent.kind)
      const raw: RawAgent = {
        workspaceName: agent.workspaceName,
        agent: agent.kind,
        state: agent.state,
        hasSessionId: typeof agent.sessionId === 'string' && SESSION_ID.test(agent.sessionId),
        sharedSessionId: typeof agent.sessionId === 'string' && SESSION_ID.test(agent.sessionId) && !uniqueSession(agent),
        hostInstalled: Boolean(install && install.installed && install.canStatus),
        canFocus: agent.terminalId !== null || agent.workspaceId !== null,
        status: agentStatus.get(agent) ?? null
      }
      const view = shapeAgent(raw, index, markers)
      this.agentByKey.set(view.key, agent)
      return view
    })
    this.agentScope = orca.scope
    this.otherAgents = Math.max(0, Math.floor(Number(orca.other) || 0)) + Math.max(0, orca.agents.length - shown.length)

    if (readToday) {
      const views: TodayView[] = []
      for (const [host, answer] of todayAnswers) {
        const view = shapeToday(answer, host)
        if (view) views.push(view)
      }
      this.today = views.length ? views : null
      this.todayAt = after
      this.todayAsked = true
    }

    // A Stop that was pressed once stays armed only while that very listing is still shown.
    const armed = this.stop.armed
    const on = this.armedOn
    if (armed && !this.processes.some((item) => item.id === armed.id && item.name === armed.name && item.status !== 'stop_sent' && on !== null && item.host === on.host && item.pid === on.pid)) {
      this.stop = { ...this.stop, armed: null }
    }
    this.refreshedAt = after
    return this.emit()
  }

  /** One press of a Stop line. The first arms it; the second, on the same listing and in time, sends. */
  async pressStop(id: unknown, name: unknown): Promise<PanelModel> {
    if (this.stop.sending) return this.model()
    const now = this.deps.now()
    const refuse = (text: string): PanelModel => {
      this.stop = { armed: null, sending: false, answer: { tone: 'refused', text } }
      return this.emit()
    }
    const listing = typeof id === 'string' && typeof name === 'string'
      ? this.processes.find((item) => item.id === id && item.name === name && item.status !== 'stop_sent')
      : undefined
    if (!listing) return refuse('Not stopped: that process is not on the list now. Look at the list again. Nothing was sent.')
    const view = this.installViews.find((install) => install.host === listing.host)
    // A list that is old, or whose last read failed, cannot be acted on.
    if (now - this.refreshedAt > STALE_MS || !view || !view.statusRead) {
      return refuse('Not stopped: the list is out of date. Look at the list again. Nothing was sent.')
    }
    const install = this.installs.find((item) => item.host === listing.host)
    if (!install || !install.canStop || !install.root) {
      return refuse('Not stopped: this AgentGuard version has no stop program. Update AgentGuard to 0.7.13 or later.')
    }
    const armed = this.stop.armed
    // A second press sooner than a second after the first (a double click, a held key) is not
    // a decision: it is ignored and the Stop line stays armed for a deliberate press.
    const sameListing = armed !== null && armed.id === listing.id && armed.name === listing.name && this.armedOn !== null && this.armedOn.host === listing.host && this.armedOn.pid === listing.pid
    if (armed && sameListing && now <= armed.until && now < armed.until - STOP_ARM_MS + STOP_MIN_GAP_MS) {
      return this.model()
    }
    if (!armed || !sameListing || now > armed.until) {
      this.stop = { armed: { id: listing.id, name: listing.name, until: now + STOP_ARM_MS }, sending: false, answer: null }
      this.armedOn = { host: listing.host, pid: listing.pid }
      const setTimer = this.deps.setTimer ?? defaultTimer
      setTimer(() => {
        if (this.stop.armed && this.deps.now() > this.stop.armed.until) this.emit()
      }, STOP_ARM_MS + 50)
      return this.emit()
    }
    this.stop = { armed: null, sending: true, answer: null }
    this.emit()
    let answer: unknown = null
    try {
      // The plugin's own program, given only the listing's id and its shown name. Never a
      // process number, and never a signal from here.
      const result = await this.deps.run({
        args: [path.join(install.root, 'runtime', 'growth-stop.cjs'), listing.id, listing.name],
        cwd: install.root,
        timeoutMs: STOP_CALL_MS,
        host: install.host,
        dataDir: install.dataDir
      })
      answer = result.finished ? parseJsonLine(result.stdout) : null
    } catch {
      answer = null
    }
    this.stop = { armed: null, sending: false, answer: shapeStopAnswer(answer, listing.name, this.deps.markers) }
    this.emit()
    return this.refresh()
  }

  private recordInstall(): Install | null {
    const able = this.installs.filter((install) => install.installed && install.canRecord && install.hasData && install.root && install.dataDir)
    return able.find((install) => install.host === 'claude-code') ?? able[0] ?? null
  }

  /** Starts the plugin's machine check in the background. It can take minutes. */
  startCheck(): PanelModel {
    if (this.check.state === 'running') return this.model()
    const install = this.recordInstall()
    if (!install || !install.root || !install.dataDir) return this.model()
    const controller = new AbortController()
    this.jobs.check = controller
    this.check = { state: 'running', startedAt: this.deps.now(), finishedAt: null, ok: null, lines: [] }
    const { root, dataDir, host } = install
    void this.deps
      .run({ args: [this.deps.readerChild, root, dataDir, 'check'], cwd: root, timeoutMs: JOB_LIMIT_MS, host, dataDir, signal: controller.signal, maxBuffer: 8 * 1024 * 1024 })
      .then((result) => {
        const finishedAt = this.deps.now()
        if (result.cancelled) this.check = { ...this.check, state: 'cancelled', finishedAt, ok: null, lines: ['Cancelled. Nothing was changed.'] }
        else if (result.timedOut) this.check = { ...this.check, state: 'failed', finishedAt, ok: null, lines: ['The check was ended after 45 minutes. The plugin can check a record this long from a terminal.'] }
        else if (!result.finished) this.check = { ...this.check, state: 'failed', finishedAt, ok: null, lines: ['The check could not start. Is node on your PATH?'] }
        else {
          const shaped = shapeCheck(parseJsonLine(result.stdout), this.deps.markers)
          this.check = { ...this.check, state: 'done', finishedAt, ok: shaped.ok, lines: shaped.lines }
        }
      })
      .catch(() => {
        this.check = { ...this.check, state: 'failed', finishedAt: this.deps.now(), ok: null, lines: ['The check did not finish. Nothing was changed.'] }
      })
      .finally(() => {
        this.jobs.check = null
        this.emit()
      })
    return this.emit()
  }

  /** Starts the plugin's free file export in the background, into the Downloads folder. */
  startExport(): PanelModel {
    if (this.export.state === 'running') return this.model()
    const install = this.recordInstall()
    if (!install || !install.root || !install.dataDir) return this.model()
    const startedAt = this.deps.now()
    const fail = (line: string): PanelModel => {
      this.export = { state: 'failed', startedAt, finishedAt: this.deps.now(), ok: false, lines: [line] }
      return this.emit()
    }
    const files = this.deps.files
    const folder = files.downloadsFolder()
    if (!folder) return fail('Not exported: this computer has no Downloads folder to write to. Nothing was written.')
    const free = files.freeBytes(folder)
    if (free !== null && free < MIN_FREE_BYTES) return fail('Not exported: less than 2 GB is free on this disk. Nothing was written.')
    let work: string
    try {
      work = files.makePrivateFolder()
    } catch {
      return fail('Not exported: a private working folder could not be made. Nothing was written.')
    }
    const name = `agentguard-machine-record-${stamp(startedAt)}.json`
    const target = path.join(work, name)
    const controller = new AbortController()
    this.jobs.export = controller
    this.export = { state: 'running', startedAt, finishedAt: null, ok: null, lines: [] }
    const { root, dataDir, host } = install
    void this.deps
      .run({ args: [path.join(root, 'runtime', 'verify.cjs'), 'machine-export', target], cwd: root, timeoutMs: JOB_LIMIT_MS, host, dataDir, signal: controller.signal })
      .then((result) => {
        const finishedAt = this.deps.now()
        if (result.cancelled) this.export = { ...this.export, state: 'cancelled', finishedAt, ok: null, lines: ['Cancelled. Nothing was written.'] }
        else if (result.timedOut) this.export = { ...this.export, state: 'failed', finishedAt, ok: false, lines: ['The export was ended after 45 minutes. Nothing was written.'] }
        else if (!result.finished) this.export = { ...this.export, state: 'failed', finishedAt, ok: false, lines: ['The export could not start. Is node on your PATH?'] }
        else {
          const answer = parseJsonLine(result.stdout)
          if (answer && answer.ok === true && result.exitCode !== 0) {
            this.export = { ...this.export, state: 'failed', finishedAt, ok: false, lines: ['Not exported: the plugin could not finish. Nothing was written.'] }
            return
          }
          let saved: string | null = null
          if (answer && answer.ok === true && result.exitCode === 0) {
            try {
              saved = files.moveNoOverwrite(target, folder, name)
            } catch {
              saved = null
            }
            if (saved === null) {
              this.export = { ...this.export, state: 'failed', finishedAt, ok: false, lines: ['Not exported: the finished file could not be placed in your Downloads folder. Nothing was replaced.'] }
              return
            }
          }
          const shaped = shapeExport(answer, saved ?? name, this.deps.markers)
          const ok = shaped.ok && saved !== null
          this.export = { ...this.export, state: ok ? 'done' : 'failed', finishedAt, ok, lines: shaped.lines }
        }
      })
      .catch(() => {
        this.export = { ...this.export, state: 'failed', finishedAt: this.deps.now(), ok: false, lines: ['The export did not finish. Nothing was written.'] }
      })
      .finally(() => {
        this.jobs.export = null
        // Whatever the plugin left in the working folder (a partial file after a cancel) goes with it.
        try {
          files.removePrivateFolder(work)
        } catch {
          /* the folder is private and in the temporary folder */
        }
        this.emit()
      })
    return this.emit()
  }

  cancel(kind: unknown): PanelModel {
    if (kind === 'check' || kind === 'export') this.jobs[kind]?.abort()
    return this.model()
  }

  /** Ends background work when the worker stops. */
  dispose(): void {
    this.jobs.check?.abort()
    this.jobs.export?.abort()
  }

  async focusAgent(key: unknown): Promise<boolean> {
    const agent = typeof key === 'string' ? this.agentByKey.get(key) : undefined
    if (!agent) return false
    try {
      return await withTimeout(this.deps.focus(agent), BAR_CALL_MS)
    } catch {
      return false
    }
  }

  /** The status bar press: go to the agent that needs the person, or say the current line. */
  async attend(): Promise<string> {
    const waiting = this.agents.find((agent) => agent.needsYou !== null)
    if (waiting) {
      const focused = await this.focusAgent(waiting.key)
      return focused ? `AgentGuard: showing the agent in ${waiting.workspace}.` : `AgentGuard: needs you in ${waiting.workspace}.`
    }
    return (await this.refresh()).bar.text
  }

  async copy(target: unknown): Promise<boolean> {
    if (typeof target !== 'string' || !Object.hasOwn(INSTALL_COMMANDS, target)) return false
    try {
      return await withTimeout(this.deps.copy(INSTALL_COMMANDS[target as CopyTarget]), BAR_CALL_MS)
    } catch {
      return false
    }
  }
}

function defaultTimer(fn: () => void, ms: number): unknown {
  const timer = setTimeout(fn, ms)
  if (typeof timer === 'object' && timer && 'unref' in timer) timer.unref()
  return timer
}
