// The panel's named states, each built by the real worker logic from fixture answers. Used by
// `orca plugin check`, `orca plugin shot` with a scenario (see panel.check.ts) and the tests.
import { Monitor } from '../monitor.ts'
import type { PanelModel } from '../protocol.ts'
import { NOW, agent, deps, finished, fullStatus, growthItem, install, machineStatus, missing, timedOut } from './fixtures.ts'

const settle = async () => {
  for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve))
}
const asked = () => fullStatus({ ledger: { ...(fullStatus().ledger as object), asked: 3, decisions: [{ sequence: 433209, tool: 'Task', result: 'asked you' }] } })
const growing = () => machineStatus({ machine: { memory: { availablePercent: 14, level: 'warn' }, swap: { usedBytes: 3.2e9 } }, growth: { at: NOW - 2000, findings: [growthItem(), growthItem({ id: 'ffffffffffff', pid: 5120, name: 'python3 train.py', sizeBytes: 6.4e9, status: 'holding', origin: 'large' })] } })

async function open(options: Parameters<typeof deps>[0]): Promise<{ monitor: Monitor; model: PanelModel }> {
  const monitor = new Monitor(deps(options))
  monitor.touchPanel()
  return { monitor, model: await monitor.refresh() }
}

export const SCENARIOS: Record<string, () => Promise<PanelModel>> = {
  /** AgentGuard is installed for neither host. */
  notInstalled: async () => (await open({ installs: [missing('claude-code'), missing('codex')] })).model,
  /** Installed for both, two agents at work, nothing needs the person. */
  healthy: async () =>
    (
      await open({
        installs: [install(), install({ host: 'codex' })],
        agents: { scope: 'all', agents: [agent({ workspaceName: 'checkout-flow', sessionId: 'session-a' }), agent({ workspaceName: 'billing-api', kind: 'codex', sessionId: 'session-b', state: 'done' })], other: 0 },
        answers: { status: (session) => finished(session === 'orca-machine-view' ? machineStatus() : session === 'session-b' ? fullStatus({ burn: { ...(fullStatus().burn as object), burst: { count: 2, limit: 15, windowActiveMinutes: 15 }, sustained: { count: 3, limit: 40, windowActiveMinutes: 120 }, tokens: { used: 310e6, limit: 5e9 }, spawns: 3 } }) : fullStatus()) }
      })
    ).model,
  /** AgentGuard holds a sub-agent launch for the person's yes. */
  launchWaiting: async () =>
    (
      await open({
        agents: { scope: 'all', agents: [agent({ workspaceName: 'checkout-flow', sessionId: 'session-a', state: 'waiting' }), agent({ workspaceName: 'billing-api', sessionId: 'session-b', terminalId: 'term-2' })], other: 1 },
        answers: { status: (session) => finished(session === 'orca-machine-view' ? machineStatus() : session === 'session-a' ? asked() : fullStatus()) }
      })
    ).model,
  /** A session past its token ceiling. */
  pastLimit: async () =>
    (
      await open({
        agents: { scope: 'all', agents: [agent({ workspaceName: 'data-import', sessionId: 'session-a' })], other: 0 },
        answers: { status: (session) => finished(session === 'orca-machine-view' ? machineStatus() : fullStatus({ burn: { ...(fullStatus().burn as object), tokens: { used: 24e9, limit: 5e9 } } })) }
      })
    ).model,
  /** A process under an agent session keeps growing. */
  processGrowing: async () => (await open({ answers: { status: () => finished(growing()) } })).model,
  /** The same, after one press of Stop. */
  stopArmed: async () => {
    const { monitor } = await open({ answers: { status: () => finished(growing()) } })
    return monitor.pressStop('0123456789ab', 'node server.js')
  },
  /** The same, after the second press. */
  stopSent: async () => {
    const { monitor } = await open({ answers: { status: () => finished(growing()) } })
    await monitor.pressStop('0123456789ab', 'node server.js')
    return monitor.pressStop('0123456789ab', 'node server.js')
  },
  /** The status program does not answer in time. */
  statusNotAvailable: async () => (await open({ answers: { status: () => timedOut(), today: () => timedOut() } })).model,
  /** Installed, never run: no data folder yet. */
  neverRun: async () => (await open({ installs: [install({ hasData: false }), missing('codex')], answers: { status: () => finished(machineStatus({ growth: undefined, ledger: { ledger: { entries: 0 }, recorded: 0, asked: 0, stopped: 0, decisions: [] } })) } })).model,
  /** An AgentGuard from before the status reader, the memory watch and the record tools. */
  olderAgentGuard: async () => (await open({ installs: [install({ version: '0.4.0', canStatus: false, canWatch: false, canStop: false, canRecord: false }), missing('codex')] })).model,
  /** After a check of the record and an export. */
  recordChecked: async () => {
    const { monitor } = await open({})
    monitor.startCheck()
    monitor.startExport()
    await settle()
    return monitor.model()
  },
  /** A check of the record in progress. */
  recordChecking: async () => {
    const { monitor } = await open({ answers: { check: () => new Promise(() => {}) as never } })
    return monitor.startCheck()
  }
}
