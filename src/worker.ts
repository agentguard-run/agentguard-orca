// The plugin's worker. Orca starts it when the plugin is enabled and keeps it running for the
// status bar item. It reads the AgentGuard plugin installed for Claude Code and Codex through that
// plugin's own programs, and asks Orca which agents are running. It opens no network connection.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { MIN_GAP_MS, REFRESH_MS } from './constants.ts'
import { realExportFiles } from './agentguard/export-files.ts'
import { locateInstalls } from './agentguard/locate.ts'
import { runNode } from './agentguard/run.ts'
import { personMarkers } from './model/safe-text.ts'
import { Monitor, type OrcaAgent, type OrcaAgents } from './monitor.ts'
import type { HostId, PanelModel } from './protocol.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST_CALL_MS = 1500
const MAX_WORKSPACES = 8

/** Orca's agent ids for the two hosts AgentGuard works in. */
const KIND: Record<string, HostId> = { claude: 'claude-code', 'claude-agent-teams': 'claude-code', codex: 'codex' }

function limited(ms: number): AbortSignal {
  return AbortSignal.timeout(ms)
}

/** Which agents Orca is running, with the workspace name Orca shows. Titles are never read. */
async function listAgents(orca: OrcaWorkerApi): Promise<OrcaAgents> {
  const granted = orca.grantedCapabilities
  if (!granted.includes('agent:read') || !orca.host.has('agents.list')) return { scope: 'none', agents: [], other: 0 }
  const agents: OrcaAgent[] = []
  let other = 0
  const take = (list: { terminalId: string | null; agent: string | null; state: string; sessionId?: string | null }[], workspaceId: string | null, workspaceName: unknown) => {
    for (const item of list) {
      const kind = typeof item.agent === 'string' ? KIND[item.agent] : undefined
      if (!kind) {
        other++
        continue
      }
      agents.push({ workspaceId, workspaceName, terminalId: item.terminalId ?? null, kind, state: item.state, sessionId: typeof item.sessionId === 'string' ? item.sessionId : null })
    }
  }
  const everyWorkspace = granted.includes('workspace:read') && orca.host.has('workspace.list') && orca.api.minor >= 10
  if (everyWorkspace) {
    const { workspaces } = await orca.host.call('workspace.list', { includeStatus: true }, { signal: limited(HOST_CALL_MS) })
    // AgentGuard runs on this computer: agents on SSH or paired hosts are not read.
    const local = workspaces
      .filter((workspace) => (workspace.hostId === null || workspace.hostId === 'local') && (workspace.status?.terminalCount ?? 0) > 0)
      .slice(0, MAX_WORKSPACES)
    await Promise.all(
      local.map(async (workspace) => {
        try {
          const answer = await orca.host.call('agents.list', { workspaceId: workspace.id }, { signal: limited(HOST_CALL_MS) })
          take(answer.agents, workspace.id, workspace.name)
        } catch {
          /* a workspace that cannot be listed adds no agents */
        }
      })
    )
    return { scope: 'all', agents, other }
  }
  const [context, answer] = await Promise.all([
    granted.includes('workspace:read') ? orca.host.call('workspace.readContext', {}, { signal: limited(HOST_CALL_MS) }).catch(() => null) : Promise.resolve(null),
    orca.host.call('agents.list', {}, { signal: limited(HOST_CALL_MS) })
  ])
  take(answer.agents, context?.workspaceId ?? null, context?.displayName)
  return { scope: 'focused', agents, other }
}

/** Shows the agent's terminal, as clicking it in Orca does. */
async function focus(orca: OrcaWorkerApi, agent: OrcaAgent): Promise<boolean> {
  if (!orca.grantedCapabilities.includes('workspace:write')) return false
  if (agent.terminalId && orca.host.has('terminal.focus')) {
    const answer = await orca.host.call('terminal.focus', { terminalId: agent.terminalId }, { signal: limited(HOST_CALL_MS) })
    if (answer.focused) return true
  }
  if (agent.workspaceId && orca.host.has('workspace.open')) {
    const answer = await orca.host.call('workspace.open', { workspaceId: agent.workspaceId }, { signal: limited(HOST_CALL_MS) })
    return answer.opened === true
  }
  return false
}

/** Puts one fixed install command on the clipboard with the system's own clipboard program. */
function copy(text: string): Promise<boolean> {
  const programs: [string, string[]][] =
    process.platform === 'darwin' ? [['pbcopy', []]] : process.platform === 'win32' ? [['clip', []]] : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']]]
  const attempt = (index: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (index >= programs.length) return resolve(false)
      const [program, args] = programs[index]
      try {
        const child = execFile(program, args, { timeout: 2000, windowsHide: true }, (error) => {
          if (error) attempt(index + 1).then(resolve)
          else resolve(true)
        })
        child.stdin?.on('error', () => {})
        child.stdin?.end(text)
      } catch {
        attempt(index + 1).then(resolve)
      }
    })
  return attempt(0)
}

type Running = { monitor: Monitor; timers: Set<ReturnType<typeof setTimeout>>; state: { stopped: boolean } }
let active: Running | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const state = { stopped: false }
  let lastBar = ''

  const updateBar = (model: PanelModel) => {
    const bar = model.bar
    const key = JSON.stringify(bar)
    if (key === lastBar || !orca.host.has('statusBar.update')) return
    lastBar = key
    orca.host.call('statusBar.update', { id: 'status', text: bar.text, tooltip: bar.tooltip, tone: bar.tone, icon: bar.icon }).catch(() => {
      lastBar = ''
    })
  }

  const monitor = new Monitor({
    run: runNode,
    locate: () => locateInstalls(),
    listAgents: () => listAgents(orca),
    focus: (agent) => focus(orca, agent),
    copy,
    files: realExportFiles,
    now: Date.now,
    markers: personMarkers(),
    readerChild: path.join(HERE, 'agentguard', 'reader-child.cjs'),
    onChange: (model) => {
      if (state.stopped) return
      updateBar(model)
      // Only an open panel is told. A post to no panel is dropped by Orca.
      if (monitor.panelOpen()) {
        try {
          orca.panels.post('status.changed', model)
        } catch {
          /* a post is fire and forget */
        }
      }
    }
  })
  active = { monitor, timers, state }

  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!state.stopped) fn()
    }, ms)
    // A timer never keeps the process alive by itself.
    timer.unref()
    timers.add(timer)
  }

  const refresh = () => monitor.refresh().catch(() => monitor.model())
  const tick = () => {
    void refresh().finally(() => later(tick, REFRESH_MS))
  }
  // The first read waits a moment so that starting Orca is never slowed by this plugin.
  later(tick, 1500)

  let eventPending = false
  orca.events.on('agent.status.changed', () => {
    // An agent that starts waiting should show soon, but never by reading faster than the gap.
    if (eventPending) return
    eventPending = true
    const wait = Math.max(1000, MIN_GAP_MS - (Date.now() - monitor.lastRefresh()))
    later(() => {
      eventPending = false
      void refresh()
    }, wait)
  })

  orca.panels.handle('status.get', async (input) => {
    // A panel that asks is open: the worker then also reads the parts only the panel shows.
    if (input?.detail !== false) monitor.touchPanel()
    const age = Date.now() - monitor.lastRefresh()
    const wantsFresh = input?.fresh === true && age >= MIN_GAP_MS
    if (wantsFresh || age >= REFRESH_MS || !monitor.model().todayAsked) return refresh()
    return monitor.model()
  })
  orca.panels.handle('stop.press', ({ id, name }) => monitor.pressStop(id, name))
  orca.panels.handle('record.check', () => monitor.startCheck())
  orca.panels.handle('record.export', () => monitor.startExport())
  orca.panels.handle('record.cancel', ({ kind }) => monitor.cancel(kind))
  orca.panels.handle('agent.focus', async ({ key }) => ({ focused: await monitor.focusAgent(key) }))
  orca.panels.handle('copy', async ({ target }) => ({ copied: await monitor.copy(target) }))

  orca.commands.register('attend', () => monitor.attend())
}

export function deactivate(): void {
  if (!active) return
  active.state.stopped = true
  for (const timer of active.timers) clearTimeout(timer)
  active.timers.clear()
  active.monitor.dispose()
  active = null
}
