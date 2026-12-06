// The AgentGuard panel. It draws what the worker shaped (src/protocol.ts) with Orca's own
// components, so it follows Orca's light and dark themes. It holds no logic of its own beyond
// asking the worker: every number here was read by the AgentGuard plugin's own programs.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  CodeView,
  Heading,
  KeyValue,
  Link,
  plugin,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Text,
  type KeyValueItem,
  type OrcaNode,
  type PanelContext
} from 'orca'
import { INSTALL_COMMANDS, ORCA_HOOKS_SENTENCE, TRY_URL } from './constants.ts'
import type { AgentView, CopyTarget, HostId, InstallView, JobView, PanelModel, ProcessView } from './protocol.ts'

/** What the worker last reported; null until it answers. */
const model = atom<PanelModel | null>(null)
/** True when the worker did not answer at all. */
const failed = atom(false)
/** The install command last copied, to confirm it on its button. */
const copied = atom<CopyTarget | null>(null)
const copyFailed = atom(false)

const HOST: Record<HostId, string> = { 'claude-code': 'Claude Code', codex: 'Codex' }

function compact(value: number): string {
  if (value >= 1e9) return (value / 1e9).toFixed(value >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B'
  if (value >= 1e6) return (value / 1e6).toFixed(value >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M'
  if (value >= 1e3) return (value / 1e3).toFixed(value >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K'
  return String(value)
}

/** Decimal gigabytes, the unit the plugin's own band uses. */
function gigabytes(bytes: number): string {
  const value = bytes / 1e9
  return (value >= 10 ? String(Math.round(value)) : value.toFixed(1)) + ' GB'
}

function minutes(ms: number): string {
  if (!(ms > 0)) return 'a few minutes'
  const count = Math.max(1, Math.round(ms / 60000))
  return count + (count === 1 ? ' minute' : ' minutes')
}

const whole = (value: number): string => value.toLocaleString('en-US')

async function load(fresh = false): Promise<void> {
  try {
    set(model, await plugin.request('status.get', { detail: true, fresh }, { timeoutMs: 15000 }))
    set(failed, false)
  } catch {
    set(failed, true)
  }
}

async function ask(name: 'record.check' | 'record.export'): Promise<void> {
  try {
    set(model, await plugin.request(name, undefined, { timeoutMs: 15000 }))
  } catch {
    set(failed, true)
  }
}

async function cancel(kind: 'check' | 'export'): Promise<void> {
  try {
    set(model, await plugin.request('record.cancel', { kind }, { timeoutMs: 15000 }))
  } catch {
    set(failed, true)
  }
}

let stopInFlight = false

async function pressStop(item: ProcessView): Promise<void> {
  // One press at a time: a press while the last one has no answer yet is dropped here.
  if (stopInFlight) return
  stopInFlight = true
  try {
    set(model, await plugin.request('stop.press', { id: item.id, name: item.name }, { timeoutMs: 20000 }))
  } catch {
    // No answer from the worker: what happened is not known, and the next refresh says so.
    await load(true)
  } finally {
    stopInFlight = false
  }
}

async function copy(target: CopyTarget): Promise<void> {
  try {
    const answer = await plugin.request('copy', { target }, { timeoutMs: 5000 })
    set(copied, answer.copied ? target : null)
    set(copyFailed, !answer.copied)
  } catch {
    set(copied, null)
    set(copyFailed, true)
  }
}

async function goTo(agent: AgentView): Promise<void> {
  try {
    await plugin.request('agent.focus', { key: agent.key }, { timeoutMs: 5000 })
  } catch {
    set(failed, true)
  }
}

function workerFailed(): OrcaNode {
  return (
    <Callout title="The panel's worker did not answer">
      <Stack gap="xs">
        <Text size="sm">The last action got no answer, so it may not have happened. Press Refresh. If it keeps failing, turn the AgentGuard plugin off and on in Orca's plugin settings. The limits still act in Claude Code and Codex.</Text>
        <Row>
          <Button size="sm" variant="outline" icon="refresh" onPress={() => void load(true)}>
            Refresh
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): () => void {
  ctx.subscriptions.push(plugin.on('status.changed', (payload) => set(model, payload)))
  void load()
  // While the panel is visible it asks every 30 seconds, which also tells the worker it is open.
  const timer = setInterval(() => {
    if (read(ctx.visible)) void load()
  }, 30000)
  return () => clearInterval(timer)
}

function stateBadge(current: PanelModel): OrcaNode {
  if (current.state === 'needs_you') return <Badge tone="accent">Needs you</Badge>
  if (current.state === 'growing') return <Badge tone="accent">Memory growing</Badge>
  if (current.state === 'not_installed') return <Badge>Not installed</Badge>
  if (current.state === 'unavailable') return <Badge>Not available</Badge>
  return <Badge>Watching</Badge>
}

function needsYou(current: PanelModel): OrcaNode {
  return current.agents
    .filter((agent) => agent.needsYou !== null)
    .map((agent) => (
      <Callout key={'need-' + agent.key} tone="accent" icon="bell" title={'Needs you: ' + agent.workspace}>
        <Stack gap="sm">
          <Text size="sm">
            {agent.needsYou === 'launch_waiting'
              ? 'AgentGuard is holding a sub-agent launch for your yes. Answer it in the agent itself.'
              : 'This session passed its token limit, so each new sub-agent waits for your yes.'}
          </Text>
          {agent.canFocus ? (
            <Button size="sm" tone="accent" icon="next" onPress={() => goTo(agent)}>
              Go to agent
            </Button>
          ) : null}
        </Stack>
      </Callout>
    ))
}

const AGENT_STATE: Record<AgentView['state'], string> = { working: 'working', blocked: 'waiting on you', waiting: 'waiting on you', done: 'finished' }

const AGENT_NOTE: Record<NonNullable<AgentView['note']>, string> = {
  no_session_id: 'Orca has not reported a session id for this agent yet, so no band is shown.',
  shared_session_id: 'Another agent in Orca reports the same session id, so no band is shown for either.',
  not_installed: 'AgentGuard is not installed for this agent host.',
  not_seen: 'AgentGuard has no record of this session yet. It appears after the first tool call it checks.',
  not_available: 'The AgentGuard status program did not answer in time. Not available.'
}

function agentCard(agent: AgentView): OrcaNode {
  const band = agent.band
  const items: KeyValueItem[] = []
  if (band) {
    items.push({ label: 'Sub-agents', value: `${band.subAgents.count} of ${band.subAgents.limit} in ${band.subAgents.windowActiveMinutes} active minutes`, code: true })
    items.push({ label: 'Other window', value: `${band.otherWindow.count} of ${band.otherWindow.limit} in ${band.otherWindow.windowActiveMinutes}`, code: true })
    items.push(
      band.tokens.past
        ? {
            label: 'Tokens',
            value: `past the ${compact(band.tokens.limit)} limit: ${band.mode === 'shadow' ? 'watching only, nothing waits' : 'sub-agents wait for your yes'}`,
            tone: band.mode === 'shadow' ? 'neutral' : 'accent'
          }
        : { label: 'Tokens', value: `${compact(band.tokens.used)} of ${compact(band.tokens.limit)}`, code: true }
    )
    items.push({ label: 'Signed rows', value: whole(band.recorded), code: true })
    items.push({ label: 'Asked of you', value: whole(band.asked), code: true, tone: band.launchWaiting ? 'accent' : 'neutral' })
    items.push({ label: 'Stopped', value: whole(band.stopped), code: true })
  }
  return (
    <Card key={agent.key} title={agent.workspace} description={`${agent.agent}, ${AGENT_STATE[agent.state]}`}>
      <Stack gap="xs">
        {band ? <KeyValue label={'AgentGuard band for ' + agent.workspace} items={items} /> : null}
        {band && band.mode === 'shadow' ? (
          <Text size="xs" muted>
            Watching only. Limits are recorded and nothing waits.
          </Text>
        ) : null}
        {band ? (
          <Text size="xs" muted>
            Matched by the session id Orca reports for this agent.
          </Text>
        ) : (
          <Text size="sm" muted>
            {AGENT_NOTE[agent.note ?? 'not_available']}
          </Text>
        )}
      </Stack>
    </Card>
  )
}

function agentsSection(current: PanelModel): OrcaNode {
  return (
    <Stack gap="sm">
      <Heading level={2}>Agents in Orca</Heading>
      {current.agents.length === 0 ? (
        <Text size="sm" muted>
          {current.agentScope === 'none'
            ? 'Orca listed no agents to this panel.'
            : 'No Claude Code or Codex agent is running in Orca on this computer.'}
        </Text>
      ) : (
        current.agents.map(agentCard)
      )}
      {current.agentScope === 'focused' && current.agents.length > 0 ? (
        <Text size="xs" muted>
          Showing the focused workspace only.
        </Text>
      ) : null}
      {current.otherAgents > 0 ? (
        <Text size="xs" muted>
          {current.otherAgents === 1 ? 'One other agent is' : `${current.otherAgents} other agents are`} not shown. AgentGuard works in Claude Code and Codex.
        </Text>
      ) : null}
      {current.agents.some((agent) => agent.band) ? (
        <Text size="xs" muted>
          Percent to auto-compact and the share of tokens going to sub-agents are read by Claude Code itself. They are in AgentGuard's own band there and are not shown here.
        </Text>
      ) : null}
    </Stack>
  )
}

function machineSection(current: PanelModel): OrcaNode {
  const machine = current.machine
  const items: KeyValueItem[] = []
  if (machine) {
    items.push(
      machine.memoryFreePercent === null
        ? { label: 'Memory free', value: 'could not be read' }
        : { label: 'Memory free', value: machine.memoryFreePercent + '%', code: true }
    )
    if (machine.swapUsedBytes !== null) items.push({ label: 'Swap in use', value: gigabytes(machine.swapUsedBytes), code: true })
    if (machine.diskFreeBytes !== null) items.push({ label: 'Disk free (low)', value: gigabytes(machine.diskFreeBytes), code: true })
  }
  return (
    <Stack gap="sm">
      <Heading level={2}>This machine</Heading>
      {machine ? (
        <KeyValue label="This machine" items={items} />
      ) : (
        <Text size="sm" muted>
          Not available.
        </Text>
      )}
      {machine && machine.swapUsedBytes === null && machine.diskFreeBytes === null ? (
        <Text size="xs" muted>
          Swap and disk appear here when the plugin reports swap in use or a low disk.
        </Text>
      ) : null}
    </Stack>
  )
}

function processLine(item: ProcessView): string {
  if (item.status === 'stop_sent') return 'was asked to stop and is still running. Nothing stronger is sent; close it yourself if it stays.'
  if (item.status === 'growing') return `is growing: up ${gigabytes(item.grewBytes)} in ${minutes(item.grewOverMs)}.`
  if (item.origin === 'grew') return 'grew fast earlier and is holding steady now.'
  return 'is large and steady. Listed because this computer is short of memory.'
}

function processCard(current: PanelModel, item: ProcessView): OrcaNode {
  const stop = current.stop
  const armed = stop.armed !== null && stop.armed.id === item.id && stop.armed.name === item.name
  const canStop = current.installs.some((install) => install.host === item.host && install.canStop)
  return (
    <Card key={item.id} title={`${item.name} (process ${item.pid})`} description={gigabytes(item.sizeBytes)}>
      <Stack gap="xs">
        <Text size="sm" tone={item.status === 'growing' ? 'accent' : 'neutral'}>
          {item.name} {processLine(item)}
        </Text>
        {item.status !== 'stop_sent' && canStop ? (
          <Button size="sm" variant={armed ? 'solid' : 'outline'} tone={armed ? 'accent' : 'neutral'} icon="stop" disabled={stop.sending} onPress={() => pressStop(item)}>
            {stop.sending ? 'Asking the worker' : armed ? `Press again to stop ${item.name}` : `Stop ${item.name}`}
          </Button>
        ) : null}
      </Stack>
    </Card>
  )
}

function memorySection(current: PanelModel): OrcaNode {
  const answer = current.stop.answer
  return (
    <Stack gap="sm">
      <Heading level={2}>Memory held under your agent sessions</Heading>
      {current.watch === 'not_available' ? (
        <Text size="sm" muted>
          This AgentGuard version has no memory watch. Update AgentGuard to 0.7.13 or later to get it.
        </Text>
      ) : current.watch === 'off' ? (
        <Text size="sm" muted>
          Nothing listed. The watch runs only while an agent session is open.
        </Text>
      ) : current.watch === 'quiet' ? (
        <Text size="sm" muted>
          The watch is running. No process is growing or holding a lot of memory.
        </Text>
      ) : (
        current.processes.map((item) => processCard(current, item))
      )}
      {answer ? (
        <Text size="sm" tone={answer.tone === 'sent' ? 'success' : 'warning'}>
          {answer.text}
        </Text>
      ) : null}
      {current.watch === 'listed' ? (
        <Text size="xs" muted>
          Nothing is stopped unless you press a Stop button twice within ten seconds. A stop is an ordinary quit request to that one process, sent by the AgentGuard plugin's own worker. You can also stop one from the plugin's own pane: type /agentguard in Claude Code.
        </Text>
      ) : null}
    </Stack>
  )
}

function todaySection(current: PanelModel): OrcaNode {
  const installed = current.installs.filter((install) => install.installed)
  const anyRecord = installed.some((install) => install.hasRecord)
  const rows: KeyValueItem[] = installed.map((install) => ({
    label: 'Rows signed, ' + HOST[install.host],
    value: install.rowsSigned === null ? (install.hasRecord ? 'not available' : 'none yet') : whole(install.rowsSigned),
    code: install.rowsSigned !== null
  }))
  return (
    <Stack gap="sm">
      <Heading level={2}>Today</Heading>
      {!anyRecord ? (
        <Text size="sm" muted>
          No record yet. It starts with the first agent session AgentGuard checks.
        </Text>
      ) : current.today ? (
        current.today.map((view) => (
          <KeyValue
            key={view.host}
            label={HOST[view.host] + ', ' + view.day + ' (UTC day)'}
            items={[
              { label: HOST[view.host] + ': signed decisions', value: whole(view.decisions) + (view.atLeast ? ' or more' : ''), code: true },
              { label: 'Asked of you', value: whole(view.asked) + (view.atLeast ? ' or more' : ''), code: true },
              { label: 'Stopped', value: whole(view.stopped) + (view.atLeast ? ' or more' : ''), code: true }
            ]}
          />
        ))
      ) : (
        <Text size="sm" muted>
          {current.todayAsked ? 'Not available: the reader did not answer in five seconds.' : 'Reading the newest rows.'}
        </Text>
      )}
      {current.today ? (
        <Text size="xs" muted>
          Counted by UTC day, as the plugin's reader counts.
        </Text>
      ) : null}
      {rows.length ? <KeyValue label="Rows signed" items={rows} /> : null}
      {rows.length ? (
        <Text size="xs" muted>
          Rows signed is a count of rows in the record on this computer. Check the record verifies them.
        </Text>
      ) : null}
    </Stack>
  )
}

function jobLines(job: JobView): OrcaNode {
  const firstTone = job.state === 'done' ? (job.ok ? 'success' : 'warning') : job.state === 'failed' ? 'warning' : 'neutral'
  return job.lines.map((line, index) => (
    <Text key={index} size="sm" tone={index === 0 ? firstTone : 'neutral'}>
      {line}
    </Text>
  ))
}

function recordSection(current: PanelModel): OrcaNode {
  const record = current.record
  if (!record.installed) return null
  if (!record.canRecord) {
    const neverRan = current.installs.some((install) => install.installed && install.canRecord && !install.hasRecord)
    return (
      <Stack gap="sm">
        <Heading level={2}>The record</Heading>
        <Text size="sm" muted>
          {neverRan ? 'There is no record yet. It starts with the first agent session AgentGuard checks.' : 'Update AgentGuard to 0.7.13 to check or export the record from here.'}
        </Text>
      </Stack>
    )
  }
  const checking = record.check.state === 'running'
  const exporting = record.export.state === 'running'
  return (
    <Stack gap="sm">
      <Heading level={2}>The record</Heading>
      <Row gap="xs" wrap>
        <Button size="sm" variant="outline" icon="check" disabled={checking} onPress={() => ask('record.check')}>
          Check the record
        </Button>
        <Button size="sm" variant="outline" icon="download" disabled={exporting} onPress={() => ask('record.export')}>
          Export the record
        </Button>
      </Row>
      {checking ? (
        <Stack gap="xs">
          <Row gap="xs" align="center">
            <Spinner label="Checking the record" labelHidden />
            <Text size="sm">Checking every signature and link. This can take several minutes on a long record.</Text>
          </Row>
          <Button size="sm" variant="ghost" icon="close" onPress={() => cancel('check')}>
            Cancel the check
          </Button>
        </Stack>
      ) : (
        jobLines(record.check)
      )}
      {exporting ? (
        <Stack gap="xs">
          <Row gap="xs" align="center">
            <Spinner label="Exporting the record" labelHidden />
            <Text size="sm">Verifying the record, then writing the file. This can take several minutes on a long record.</Text>
          </Row>
          <Button size="sm" variant="ghost" icon="close" onPress={() => cancel('export')}>
            Cancel the export
          </Button>
        </Stack>
      ) : (
        jobLines(record.export)
      )}
      <Text size="xs" muted>
        Both run the AgentGuard plugin's own programs on this computer. The export is written to your Downloads folder under a new name and never replaces a file. Nothing is sent anywhere.
      </Text>
    </Stack>
  )
}

function installsSection(current: PanelModel): OrcaNode {
  const items: KeyValueItem[] = current.installs.map((install) => ({
    label: HOST[install.host],
    value: !install.installed ? 'not installed' : install.version ? 'AgentGuard ' + install.version : 'installed',
    code: install.installed
  }))
  const older = current.installs.filter((install) => install.olderWorker !== null)
  const unread = current.installs.filter((install) => install.installed && !install.statusRead)
  const noReader = current.installs.filter((install) => install.installed && !install.canStatus)
  return (
    <Stack gap="sm">
      <Heading level={2}>Installed</Heading>
      <KeyValue label="AgentGuard by agent host" items={items} />
      {noReader.map((install) => (
        <Text key={'old-' + install.host} size="xs" muted>
          The AgentGuard installed for {HOST[install.host]} has no status reader. Update it to 0.7.13 or later to see its status here.
        </Text>
      ))}
      {unread
        .filter((install) => install.canStatus)
        .map((install) => (
          <Text key={'unread-' + install.host} size="xs" muted>
            {HOST[install.host]}: the status program did not answer in time. Not available.
          </Text>
        ))}
      {older.map((install) => (
        <Text key={'worker-' + install.host} size="xs" muted>
          {HOST[install.host]}: a worker from {install.olderWorker === 'an earlier version' ? 'an earlier version' : 'version ' + install.olderWorker} is still deciding for sessions opened before the update.
        </Text>
      ))}
    </Stack>
  )
}

function commandLine(target: CopyTarget): OrcaNode {
  const done = read(copied) === target
  return (
    <Stack key={target} gap="xs">
      <CodeView code={INSTALL_COMMANDS[target]} language="shell" label="Install command" wrap />
      <Button size="sm" variant="outline" icon={done ? 'check' : 'copy'} onPress={() => copy(target)}>
        {done ? 'Copied' : 'Copy'}
      </Button>
    </Stack>
  )
}

function installHelp(install: InstallView): OrcaNode {
  const targets: CopyTarget[] = install.host === 'claude-code' ? ['claude-marketplace', 'claude-install'] : ['codex-marketplace', 'codex-install', 'codex-dependencies']
  return (
    <Stack key={'install-' + install.host} gap="sm">
      <Heading level={3}>Install AgentGuard for {HOST[install.host]}</Heading>
      <Text size="sm" muted>
        AgentGuard is not installed for {HOST[install.host]}. Run {targets.length === 2 ? 'these two commands' : 'these three commands'} in a terminal, one after the other.
      </Text>
      {targets.map(commandLine)}
    </Stack>
  )
}

function whereSection(): OrcaNode {
  return (
    <Stack gap="xs">
      <Heading level={2}>Where the limits act</Heading>
      <Text size="sm">
        The limits act inside Claude Code and Codex, through AgentGuard's hooks there. This panel shows what they did and passes on your choices. It decides nothing.
      </Text>
      <Text size="sm" muted>
        Orca's documentation says: "{ORCA_HOOKS_SENTENCE}"
      </Text>
    </Stack>
  )
}

export default function Panel() {
  const current = read(model)
  if (!current) {
    return (
      <Stack gap="md">
        <Heading>AgentGuard</Heading>
        {read(failed) ? (
          workerFailed()
        ) : (
          <Row gap="xs" align="center">
            <Spinner label="Reading AgentGuard's status" labelHidden />
            <Text size="sm" muted>
              Reading AgentGuard's status.
            </Text>
          </Row>
        )}
      </Stack>
    )
  }
  const missing = current.installs.filter((install) => !install.installed)
  const anyInstalled = current.installs.some((install) => install.installed)
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>AgentGuard</Heading>
        {stateBadge(current)}
      </Row>
      {needsYou(current)}
      {read(failed) ? workerFailed() : null}
      {current.state === 'unavailable' ? (
        current.installs.some((install) => install.installed && install.canStatus) ? (
          <Callout title="Status not available">
            <Text size="sm">The AgentGuard status program did not answer in time. No number is shown in place of a reading. The limits still act in Claude Code and Codex.</Text>
          </Callout>
        ) : (
          <Callout title="Update AgentGuard">
            <Text size="sm">The AgentGuard installed here is from before its status reader, so there is nothing to show yet. Update it to 0.7.13 or later. Its limits still act in Claude Code and Codex.</Text>
          </Callout>
        )
      ) : null}
      {anyInstalled ? agentsSection(current) : null}
      {anyInstalled ? <Separator /> : null}
      {anyInstalled ? memorySection(current) : null}
      {anyInstalled ? machineSection(current) : null}
      {anyInstalled ? <Separator /> : null}
      {anyInstalled ? todaySection(current) : null}
      {recordSection(current)}
      <Separator />
      {installsSection(current)}
      {missing.map(installHelp)}
      {read(copyFailed) ? (
        <Text size="xs" tone="warning">
          The command could not be copied. Select it and copy it by hand.
        </Text>
      ) : null}
      <Separator />
      {whereSection()}
      <Text size="xs" muted>
        The AgentGuard plugin is free for individuals and for organizations of up to ten people. <Link href={TRY_URL}>agentguard.run/try</Link>
      </Text>
      <Button size="sm" variant="ghost" icon="refresh" onPress={() => load(true)}>
        Refresh
      </Button>
    </Stack>
  )
}
