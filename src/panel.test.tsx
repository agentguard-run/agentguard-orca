// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses. The panel
// is mounted on a stand-in host whose worker answers come from the scenarios.
import { assert, mockHost, mount, test, type TreeSnapshot } from 'orca/testing'
import { INSTALL_COMMANDS, ORCA_HOOKS_SENTENCE } from './constants.ts'
import { Monitor } from './monitor.ts'
import * as panel from './panel'
import type { PanelModel } from './protocol.ts'
import { NOW, agent, checkReport, deps, finished, fullStatus, growthItem, install, machineStatus, notStarted } from './testing/fixtures.ts'
import { FORBIDDEN, generator, nasty, poison } from './testing/hostile.ts'
import { SCENARIOS } from './testing/scenarios.ts'

async function open(model: PanelModel | (() => PanelModel | Promise<PanelModel>), more: Record<string, unknown> = {}) {
  const host = mockHost({ requests: { 'status.get': typeof model === 'function' ? model : () => model, 'agent.focus': { focused: true }, copy: { copied: true }, ...more } })
  const view = await mount(panel, { host })
  return { host, view }
}

/** Every string Orca would draw: text children and the props that hold words. */
function drawn(node: TreeSnapshot | string | null, found: string[] = []): string[] {
  if (node === null) return found
  if (typeof node === 'string') {
    found.push(node)
    return found
  }
  const walk = (value: unknown) => {
    if (typeof value === 'string') found.push(value)
    else if (Array.isArray(value)) value.forEach(walk)
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(node.props)
  for (const child of node.children ?? []) drawn(child, found)
  return found
}

const requests = (host: ReturnType<typeof mockHost>) => (host.callsOf('plugin.request') as { name: string; input?: unknown }[]).map((call) => [call.name, call.input])

test('every scenario draws without an error, a dropped prop or a refused call', async () => {
  for (const [name, build] of Object.entries(SCENARIOS)) {
    const { view } = await open(await build())
    assert.deepEqual(view.errors, [], name)
    assert.deepEqual(view.warnings, [], name)
    assert.deepEqual(view.refusals, [], name)
    await view.unmount()
  }
})

test('not installed: says so and gives the install commands, character for character', async () => {
  const { host, view } = await open(await SCENARIOS.notInstalled())
  assert.equal(view.find({ role: 'status' })?.text, 'Not installed')
  const codes = view.findAll({ type: 'CodeView' }).map((element) => element.props.code)
  assert.deepEqual(codes, [
    'claude plugin marketplace add agentguard-run/agentguard-codex-plugin',
    'claude plugin install agentguard@agentguard',
    'codex plugin marketplace add agentguard-run/agentguard-codex-plugin',
    'codex plugin add agentguard@agentguard',
    'cd ~/.codex/plugins/cache/agentguard/agentguard/*/ && npm ci'
  ])
  const copies = view.findAll({ type: 'Button', text: 'Copy' })
  assert.equal(copies.length, 5)
  await view.press(copies[1])
  assert.deepEqual(requests(host).at(-1), ['copy', { target: 'claude-install' }])
  assert.equal(view.findAll({ type: 'Button', text: 'Copied' }).length, 1)
  // Nothing to stop, check or export when nothing is installed.
  assert.equal(view.find({ text: 'Check the record' }), null)
  assert.equal(view.find({ text: /^Stop / }), null)
  await view.unmount()
})

test('healthy: a band per agent, machine, today per host, rows signed', async () => {
  const { view } = await open(await SCENARIOS.healthy())
  assert.equal(view.find({ role: 'status' })?.text, 'Watching')
  const text = drawn(view.tree()).join('\n')
  for (const expected of ['checkout-flow', 'Claude Code, working', 'billing-api', 'Codex, finished', '12 of 15 in 15 active minutes', '1.2B of 5B', '61%', 'Claude Code: signed decisions', 'Codex: signed decisions', '212', '433,210', 'AgentGuard 0.7.13', 'Matched by the session id Orca reports for this agent.']) {
    assert.ok(text.includes(expected), expected)
  }
  assert.equal(view.find({ type: 'Callout' }), null)
  await view.unmount()
})

test('a launch waiting: the headline names the workspace, and Go to agent asks the worker', async () => {
  const { host, view } = await open(await SCENARIOS.launchWaiting())
  assert.equal(view.find({ role: 'status' })?.text, 'Needs you')
  const callout = view.find({ type: 'Callout' })
  assert.equal(callout?.props.title, 'Needs you: checkout-flow')
  assert.equal(callout?.props.tone, 'accent')
  await view.press({ type: 'Button', text: 'Go to agent' })
  assert.deepEqual(requests(host).at(-1), ['agent.focus', { key: 'a1' }])
  await view.unmount()
})

test('past the ceiling: the plugin\'s own words', async () => {
  const { view } = await open(await SCENARIOS.pastLimit())
  assert.ok(drawn(view.tree()).includes('past the 5B limit: sub-agents wait for your yes'))
  assert.equal(view.find({ type: 'Callout' })?.props.title, 'Needs you: data-import')
  await view.unmount()
})

test('a process growing: listed as the plugin reports it, with a Stop that takes two presses', async () => {
  const d = deps({ answers: { status: () => finished(machineStatus({ growth: { at: NOW - 2000, findings: [growthItem()] } })) } })
  const monitor = new Monitor(d)
  monitor.touchPanel()
  const { host, view } = await open(() => monitor.refresh(), { 'stop.press': (input: { id: string; name: string }) => monitor.pressStop(input.id, input.name) })
  assert.equal(view.find({ role: 'status' })?.text, 'Memory growing')
  assert.ok(drawn(view.tree()).includes('node server.js (process 4821)'))
  await view.press({ type: 'Button', text: 'Stop node server.js' })
  // The panel sends the listing's id and shown name, and nothing else.
  assert.deepEqual(requests(host).at(-1), ['stop.press', { id: '0123456789ab', name: 'node server.js' }])
  assert.equal(d.calls.filter((call) => call.args[0].endsWith('growth-stop.cjs')).length, 0)
  // A second press straight away (a double click) is not a decision: nothing is sent.
  await view.press({ type: 'Button', text: 'Press again to stop node server.js' })
  assert.equal(d.calls.filter((call) => call.args[0].endsWith('growth-stop.cjs')).length, 0)
  d.clock.now += 1000
  await view.press({ type: 'Button', text: 'Press again to stop node server.js' })
  assert.equal(d.calls.filter((call) => call.args[0].endsWith('growth-stop.cjs')).length, 1)
  assert.ok(drawn(view.tree()).includes('Asked node server.js to stop.'))
  await view.unmount()
})

test('a process already asked to stop, or an AgentGuard without the stop program, has no Stop button', async () => {
  const sent = deps({ answers: { status: () => finished(machineStatus({ growth: { at: NOW - 2000, findings: [growthItem({ status: 'stop_sent' })] } })) } })
  const first = await open(await new Monitor(sent).refresh())
  assert.equal(first.view.find({ type: 'Button', text: /^Stop / }), null)
  assert.ok(drawn(first.view.tree()).some((text) => text.includes('was asked to stop and is still running')))
  await first.view.unmount()
  const old = deps({ installs: [install({ canStop: false })], answers: { status: () => finished(machineStatus({ growth: { at: NOW - 2000, findings: [growthItem()] } })) } })
  const second = await open(await new Monitor(old).refresh())
  assert.equal(second.view.find({ type: 'Button', text: /^Stop / }), null)
  await second.view.unmount()
})

test('status not available: says so and shows no reading', async () => {
  const { view } = await open(await SCENARIOS.statusNotAvailable())
  assert.equal(view.find({ role: 'status' })?.text, 'Not available')
  assert.equal(view.find({ type: 'Callout' })?.props.title, 'Status not available')
  const text = drawn(view.tree()).join('\n')
  assert.ok(!/\d+%/.test(text))
  assert.ok(text.includes('not available'))
  await view.unmount()
})

test('the worker not answering at all', async () => {
  const host = mockHost({ requests: {} })
  const view = await mount(panel, { host })
  // Says what may have happened and gives a way to try again (Neon AG99c): never a dead end.
  assert.equal(view.find({ type: 'Callout' })?.props.title, "The panel's worker did not answer")
  assert.ok(view.find({ type: 'Button', text: 'Refresh' }))
  await view.unmount()
})

test('the record: both buttons with 0.7.13, only the update line before it', async () => {
  const { host, view } = await open(await SCENARIOS.healthy(), { 'record.check': () => SCENARIOS.recordChecking(), 'record.export': () => SCENARIOS.recordChecked(), 'record.cancel': () => SCENARIOS.healthy() })
  await view.press({ type: 'Button', text: 'Check the record' })
  assert.equal(requests(host).at(-1)?.[0], 'record.check')
  assert.ok(drawn(view.tree()).includes('Checking every signature and link. This can take several minutes on a long record.'))
  await view.press({ type: 'Button', text: 'Cancel the check' })
  assert.deepEqual(requests(host).at(-1), ['record.cancel', { kind: 'check' }])
  await view.press({ type: 'Button', text: 'Export the record' })
  const text = drawn(view.tree()).join('\n')
  assert.ok(text.includes('Verified: 2 ledgers, 433,300 rows. Every signature and every link checked.'))
  assert.ok(/Exported and verified: agentguard-machine-record-\d{8}-\d{6}\.json in your Downloads folder\./.test(text))
  await view.unmount()

  const older = await open(await new Monitor(deps({ installs: [install({ version: '0.7.12', canRecord: false })] })).refresh())
  assert.equal(older.view.find({ type: 'Button', text: 'Check the record' }), null)
  assert.equal(older.view.find({ type: 'Button', text: 'Export the record' }), null)
  assert.ok(drawn(older.view.tree()).includes('Update AgentGuard to 0.7.13 to check or export the record from here.'))
  await older.view.unmount()
})

test('the record: a finished job uses success, a failed or refused job uses warning, and cancelled stays neutral', async () => {
  const { view } = await open(await SCENARIOS.recordChecked())
  assert.equal(view.find({ type: 'Text', text: 'Verified: 2 ledgers, 433,300 rows. Every signature and every link checked.' })?.props.tone, 'success')
  assert.equal(view.find({ type: 'Text', text: 'Claude Code: 300,100 decisions.' })?.props.tone, 'neutral')
  assert.equal(view.find({ type: 'Text', text: /^Exported and verified: agentguard-machine-record-/ })?.props.tone, 'success')
  assert.equal(view.find({ type: 'Text', text: '2 ledgers, 433,300 rows. The file holds no folder name and no user name.' })?.props.tone, 'neutral')

  const refusedMonitor = new Monitor(deps({ answers: { check: () => notStarted(), exported: () => finished({ ok: false, reason: 'machine_record_not_verified' }, 0) } }))
  await refusedMonitor.refresh()
  refusedMonitor.startCheck()
  refusedMonitor.startExport()
  for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve))
  const refusedModel = refusedMonitor.model()
  assert.equal(refusedModel.record.check.state, 'failed')
  assert.equal(refusedModel.record.export.state, 'failed')
  await view.post('status.changed', refusedModel)
  assert.equal(view.find({ type: 'Text', text: 'The check could not start. Is node on your PATH?' })?.props.tone, 'warning')
  assert.equal(view.find({ type: 'Text', text: 'Not exported: the record did not verify, so nothing was exported. Nothing was written.' })?.props.tone, 'warning')

  // Even if ok were true on a failed job, success stays reserved for done and ok; later lines stay neutral.
  await view.post('status.changed', {
    ...refusedModel,
    record: {
      ...refusedModel.record,
      check: { state: 'cancelled', startedAt: NOW, finishedAt: NOW, ok: null, lines: ['Cancelled. Nothing was changed.'] },
      export: { state: 'failed', startedAt: NOW, finishedAt: NOW, ok: true, lines: ['Not exported: failed part way.', 'Second detail line.'] }
    }
  })
  assert.equal(view.find({ type: 'Text', text: 'Cancelled. Nothing was changed.' })?.props.tone, 'neutral')
  assert.equal(view.find({ type: 'Text', text: 'Not exported: failed part way.' })?.props.tone, 'warning')
  assert.equal(view.find({ type: 'Text', text: 'Second detail line.' })?.props.tone, 'neutral')
  await view.unmount()
})

test('where the limits act: Orca\'s sentence is quoted as Orca\'s', async () => {
  const { view } = await open(await SCENARIOS.healthy())
  const text = drawn(view.tree()).join(' ')
  assert.ok(text.includes('Orca\'s documentation says: "'))
  assert.ok(text.includes(ORCA_HOOKS_SENTENCE))
  await view.unmount()
})

test('the worker posts a new model and the panel redraws', async () => {
  const { view } = await open(await SCENARIOS.healthy())
  await view.post('status.changed', await SCENARIOS.launchWaiting())
  assert.equal(view.find({ role: 'status' })?.text, 'Needs you')
  await view.unmount()
})

test('property: across 150 hostile models, nothing about a person is drawn', async () => {
  // What the panel itself always says. Some of it holds a slash: an install command, a link.
  const fixed = new Set<string>([...Object.values(INSTALL_COMMANDS), ORCA_HOOKS_SENTENCE, 'agentguard.run/try', 'https://agentguard.run/try'])
  const allowed = (text: string) => fixed.has(text) || text.includes('type /agentguard in Claude Code')
  for (let seed = 1; seed <= 150; seed++) {
    const random = generator(seed * 7919)
    const rate = random.pick([0.05, 0.2, 0.4])
    const d = deps({
      installs: [install(), install({ host: 'codex' })],
      agents: { scope: 'all', agents: [agent({ workspaceName: nasty(random), sessionId: 'session-0', state: 'waiting' }), agent({ workspaceName: 'workspace', sessionId: 'session-1' })], other: 0 },
      answers: {
        status: (session) => finished(poison(session === 'orca-machine-view' ? machineStatus({ growth: { at: NOW - 1000, findings: [growthItem(), growthItem({ id: 'ffffffffffff', pid: 77, name: nasty(random) })] } }) : fullStatus(), random, rate)),
        today: () => finished(poison({ v: 1, ok: true, mode: 'today', day: '2026-12-05', covered: true, decisions: 3, asked: 1, stopped: 0 }, random, rate)),
        check: () => finished(poison({ v: 1, ok: true, mode: 'check', answer: random.next() < 0.5 ? checkReport() : { ok: false, reason: nasty(random) } }, random, rate)),
        stop: () => finished(poison({ ok: false, outcome: 'refused', reason: nasty(random), name: nasty(random) }, random, rate)),
        exported: () => finished(poison({ ok: false, reason: nasty(random) }, random, rate))
      }
    })
    const monitor = new Monitor(d)
    monitor.touchPanel()
    const first = await monitor.refresh()
    for (const item of first.processes.slice(0, 1)) {
      await monitor.pressStop(item.id, item.name)
      await monitor.pressStop(item.id, item.name)
    }
    monitor.startCheck()
    monitor.startExport()
    for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve))
    const { view } = await open(monitor.model())
    try {
      assert.deepEqual(view.errors, [], `seed ${seed}`)
      for (const text of drawn(view.tree())) {
        if (allowed(text)) continue
        for (const pattern of FORBIDDEN) assert.ok(!pattern.test(text), `seed ${seed}: ${JSON.stringify(text)} matches ${pattern}`)
      }
    } finally {
      await view.unmount()
    }
  }
})
