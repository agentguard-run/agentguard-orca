// The worker's logic against a stand-in runner: every way the AgentGuard plugin can be present,
// absent or failing, the stop flow, the record jobs, and the rule that nothing about a person
// reaches the model.
import { assert, test } from 'orca/testing'
import { STOP_ARM_MS, STOP_MIN_GAP_MS, TODAY_EVERY_MS } from './constants.ts'
import { Monitor } from './monitor.ts'
import { NOW, agent, checkReport, deps, finished, fullStatus, growthItem, install, machineStatus, missing, notStarted, timedOut } from './testing/fixtures.ts'
import { assertNothingPersonal, generator, nasty, poison } from './testing/hostile.ts'

const settle = async () => {
  for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve))
}
const growing = (over = {}) => machineStatus({ growth: { at: NOW - 2000, findings: [growthItem(over)] } })
const flagged = (name: string) => '-'.repeat(2) + name

test('not installed: says so, runs nothing', async () => {
  const d = deps({ installs: [missing('claude-code'), missing('codex')] })
  const model = await new Monitor(d).refresh()
  assert.equal(model.state, 'not_installed')
  assert.equal(model.bar.text, 'AgentGuard: not installed')
  assert.deepEqual(model.installs.map((item) => item.installed), [false, false])
  assert.equal(d.calls.length, 0)
  assert.equal(model.record.installed, false)
})

test('installed, never run: no rows, no record tools, machine readings still shown', async () => {
  const d = deps({ installs: [install({ hasData: false }), missing('codex')], answers: { status: () => finished(machineStatus({ ledger: { ledger: { entries: 0 }, recorded: 0, asked: 0, stopped: 0, decisions: [] }, growth: undefined })) } })
  const monitor = new Monitor(d)
  monitor.touchPanel()
  const model = await monitor.refresh()
  assert.equal(model.state, 'ok')
  assert.equal(model.installs[0].hasRecord, false)
  assert.equal(model.installs[0].rowsSigned, null)
  assert.equal(model.record.canRecord, false)
  assert.equal(model.machine?.memoryFreePercent, 61)
  // No data folder: the reader for today's counts is not run at all.
  assert.ok(!d.calls.some((call) => call.args[0].endsWith('reader-child.cjs')))
  assert.equal(model.today, null)
})

test('full status: machine, rows, watch, today, per host', async () => {
  const d = deps({ installs: [install(), install({ host: 'codex' })], answers: { status: (session, request) => finished(machineStatus({ ledger: { ledger: { entries: request.host === 'codex' ? 90 : 433210 }, recorded: 0, asked: 0, stopped: 0, decisions: [] } })) } })
  const monitor = new Monitor(d)
  monitor.touchPanel()
  const model = await monitor.refresh()
  assert.equal(model.state, 'ok')
  assert.deepEqual(model.installs.map((item) => [item.host, item.version, item.rowsSigned, item.statusRead]), [['claude-code', '0.7.13', 433210, true], ['codex', '0.7.13', 90, true]])
  assert.equal(model.watch, 'quiet')
  assert.deepEqual(model.today?.map((view) => [view.host, view.decisions, view.asked, view.stopped, view.atLeast]), [['claude-code', 212, 3, 1, false], ['codex', 212, 3, 1, false]])
  assert.equal(model.bar.text, 'AgentGuard · 61% memory free · 433K signed')
  assert.equal(model.bar.tone, 'neutral')
  // Each host's program is told where that host keeps its data, and only that.
  const machineCalls = d.calls.filter((call) => call.args.includes('orca-machine-view'))
  assert.deepEqual(machineCalls.map((call) => [call.host, call.dataDir === call.args[call.args.indexOf(flagged('data')) + 1], call.timeoutMs]), [['claude-code', true, 2000], ['codex', true, 2000]])
  assert.ok(d.calls.filter((call) => call.args[0].endsWith('reader-child.cjs')).every((call) => call.timeoutMs === 5000))
})

test('a status program that throws, hangs, cannot start or prints junk: not available, never a number', async () => {
  const cases = [
    () => { throw new Error('boom') },
    () => timedOut(),
    () => notStarted(),
    () => finished('Segmentation fault\n'),
    () => finished('{"v":1,"ok":false,"error":"status_unavailable"}\n'),
    () => finished('[]'),
    () => finished({ v: 1, ok: true, machine: 'x', ledger: 7, burn: [], growth: 'y', worker: 3 })
  ]
  for (const [index, status] of cases.entries()) {
    const d = deps({ answers: { status, today: () => timedOut() } })
    const monitor = new Monitor(d)
    monitor.touchPanel()
    const model = await monitor.refresh()
    assert.equal(model.machine, null, `case ${index}`)
    assert.equal(model.installs[0].rowsSigned, null, `case ${index}`)
    assert.equal(model.today, null, `case ${index}`)
    assert.equal(model.todayAsked, true, `case ${index}`)
    assert.ok(!/\d+% memory/.test(model.bar.text), `case ${index}`)
    if (index < 6) {
      assert.equal(model.state, 'unavailable', `case ${index}`)
      assert.equal(model.bar.text, 'AgentGuard: status not available', `case ${index}`)
      assert.equal(model.installs[0].statusRead, false, `case ${index}`)
    }
  }
})

test('fields of the wrong type are dropped one by one, the rest still shows', async () => {
  const d = deps({ answers: { status: () => finished(machineStatus({ machine: { memory: { availablePercent: '61', level: 'ok' }, disk: { freeBytes: 9e9, level: 'crit' } }, ledger: { ledger: { entries: '433210' } }, growth: { at: 'now', findings: [growthItem()] } })) } })
  const model = await new Monitor(d).refresh()
  assert.deepEqual(model.machine, { memoryFreePercent: null, memoryLevel: 'unknown', swapUsedBytes: null, diskFreeBytes: 9e9, diskLevel: 'crit' })
  assert.equal(model.installs[0].rowsSigned, null)
  assert.equal(model.watch, 'off')
  assert.deepEqual(model.processes, [])
})

test('an older AgentGuard: no status reader means nothing is run for it', async () => {
  const d = deps({ installs: [install({ version: '0.4.0', canStatus: false, canWatch: false, canStop: false, canRecord: false }), missing('codex')] })
  const model = await new Monitor(d).refresh()
  assert.equal(d.calls.filter((call) => call.args[0].endsWith('mod-status.cjs')).length, 0)
  assert.equal(model.state, 'unavailable')
  assert.equal(model.watch, 'not_available')
  assert.equal(model.installs[0].version, '0.4.0')
  assert.equal(model.record.canRecord, false)
})

test('an older AgentGuard without the memory watch says so', async () => {
  const d = deps({ installs: [install({ version: '0.7.5', canWatch: false, canStop: false, canRecord: false }), missing('codex')], answers: { status: () => finished(machineStatus({ growth: { at: NOW, findings: [growthItem()] } })) } })
  const model = await new Monitor(d).refresh()
  assert.equal(model.watch, 'not_available')
  assert.deepEqual(model.processes, [])
})

test('today is read only while the panel is open, and at most once a minute', async () => {
  const d = deps({})
  const monitor = new Monitor(d)
  const reads = () => d.calls.filter((call) => call.args[0].endsWith('reader-child.cjs')).length
  await monitor.refresh()
  assert.equal(reads(), 0)
  assert.equal(monitor.model().todayAsked, false)
  monitor.touchPanel()
  await monitor.refresh()
  assert.equal(reads(), 1)
  d.clock.now += 20_000
  monitor.touchPanel()
  await monitor.refresh()
  assert.equal(reads(), 1)
  d.clock.now += TODAY_EVERY_MS
  monitor.touchPanel()
  await monitor.refresh()
  assert.equal(reads(), 2)
  // The panel closed: no more reads, and the old counts are dropped, not kept on show.
  d.clock.now += 3 * TODAY_EVERY_MS
  const closed = await monitor.refresh()
  assert.equal(reads(), 2)
  assert.equal(closed.today, null)
})

test('one refresh at a time: callers share the one in flight', async () => {
  const d = deps({})
  const monitor = new Monitor(d)
  const [first, second] = await Promise.all([monitor.refresh(), monitor.refresh()])
  assert.equal(first, second)
  assert.equal(d.calls.filter((call) => call.args.includes('orca-machine-view')).length, 1)
})

test('agents: a band per session, matched by the session id Orca reports', async () => {
  const asked = fullStatus({ ledger: { ...(fullStatus().ledger as object), decisions: [{ result: 'asked you' }] } })
  const agents = [
    agent({ workspaceName: 'checkout-flow', state: 'waiting', sessionId: 'session-a' }),
    agent({ workspaceName: 'billing', state: 'working', sessionId: 'session-b', terminalId: 'term-2' }),
    agent({ workspaceName: 'docs', state: 'working', sessionId: null }),
    agent({ workspaceName: 'api', kind: 'codex', state: 'working', sessionId: 'session-c' })
  ]
  const d = deps({ agents: { scope: 'all', agents, other: 2 }, answers: { status: (session) => finished(session === 'session-a' ? asked : session === 'session-b' ? fullStatus() : machineStatus()) } })
  const model = await new Monitor(d).refresh()
  assert.deepEqual(model.agents.map((item) => [item.workspace, item.agent, item.state, item.band !== null, item.note, item.needsYou]), [
    ['checkout-flow', 'Claude Code', 'waiting', true, null, 'launch_waiting'],
    ['billing', 'Claude Code', 'working', true, null, null],
    ['docs', 'Claude Code', 'working', false, 'no_session_id', null],
    ['api', 'Codex', 'working', false, 'not_installed', null]
  ])
  assert.equal(model.state, 'needs_you')
  assert.equal(model.bar.text, 'AgentGuard: needs you in checkout-flow')
  assert.equal(model.bar.tone, 'accent')
  assert.equal(model.otherAgents, 2)
  // Each session's program was asked about exactly that session.
  const asks = d.calls.filter((call) => call.args[0].endsWith('mod-status.cjs')).map((call) => call.args[call.args.indexOf(flagged('session')) + 1]).sort()
  assert.deepEqual(asks, ['orca-machine-view', 'session-a', 'session-b'])
  // The session id itself is nowhere in the model.
  assert.ok(!JSON.stringify(model).includes('session-a'))
})

test('agents: a session id that is not a plain id is never passed to a program', async () => {
  const d = deps({ agents: { scope: 'all', agents: [agent({ sessionId: flagged('data') }), agent({ sessionId: '../../x' }), agent({ sessionId: 'a b' }), agent({ sessionId: '' })], other: 0 } })
  const model = await new Monitor(d).refresh()
  assert.deepEqual(model.agents.map((item) => item.note), ['no_session_id', 'no_session_id', 'no_session_id', 'no_session_id'])
  assert.equal(d.calls.filter((call) => call.args[0].endsWith('mod-status.cjs')).length, 1)
})

test('agents: at most six get a band, the ones waiting on a person first', async () => {
  const agents = Array.from({ length: 9 }, (_, index) => agent({ workspaceName: 'w' + index, sessionId: 'session-' + index, state: index === 8 ? 'blocked' : index < 3 ? 'done' : 'working' }))
  const d = deps({ agents: { scope: 'all', agents, other: 0 } })
  const model = await new Monitor(d).refresh()
  assert.equal(model.agents.length, 6)
  assert.equal(model.agents[0].workspace, 'w8')
  assert.equal(model.otherAgents, 3)
})

test('agents: Orca not answering leaves the machine view', async () => {
  const d = deps({ listAgents: () => new Promise(() => {}) })
  const started = Date.now()
  // The worker's own time limit does not keep a process alive by itself, so the test does.
  const keep = setInterval(() => {}, 100)
  const model = await new Monitor(d).refresh()
  clearInterval(keep)
  assert.ok(Date.now() - started < 4000)
  assert.deepEqual(model.agents, [])
  assert.equal(model.agentScope, 'none')
  assert.equal(model.state, 'ok')
})

test('a growing process is the headline when no agent needs the person', async () => {
  const d = deps({ answers: { status: () => finished(growing()) } })
  const model = await new Monitor(d).refresh()
  assert.equal(model.state, 'growing')
  assert.equal(model.watch, 'listed')
  assert.equal(model.bar.text, 'AgentGuard: node server.js growing, 2.1 GB')
  assert.equal(model.bar.tone, 'accent')
})

test('focus: only an agent the worker listed can be shown', async () => {
  const focused: unknown[] = []
  const d = deps({ agents: { scope: 'all', agents: [agent({ sessionId: 'session-a' })], other: 0 }, focus: async (item) => { focused.push(item.terminalId); return true } })
  const monitor = new Monitor(d)
  const model = await monitor.refresh()
  assert.equal(await monitor.focusAgent(model.agents[0].key), true)
  assert.equal(await monitor.focusAgent('a99'), false)
  assert.equal(await monitor.focusAgent({ key: 'a1' }), false)
  assert.deepEqual(focused, ['term-1'])
})

test('copy: only the fixed install commands, character for character', async () => {
  const copied: string[] = []
  const monitor = new Monitor(deps({ copy: async (text) => { copied.push(text); return true } }))
  for (const target of ['claude-marketplace', 'claude-install', 'codex-marketplace', 'codex-install', 'codex-dependencies']) assert.equal(await monitor.copy(target), true)
  assert.equal(await monitor.copy('rm'), false)
  assert.equal(await monitor.copy('__proto__'), false)
  assert.deepEqual(copied, [
    'claude plugin marketplace add agentguard-run/agentguard-codex-plugin',
    'claude plugin install agentguard@agentguard',
    'codex plugin marketplace add agentguard-run/agentguard-codex-plugin',
    'codex plugin add agentguard@agentguard',
    'cd ~/.codex/plugins/cache/agentguard/agentguard/*/ && npm ci'
  ])
})

// The stop flow

async function listed(over: Parameters<typeof deps>[0] = {}) {
  const d = deps({ answers: { status: () => finished(growing()), ...(over.answers ?? {}) }, ...Object.fromEntries(Object.entries(over).filter(([key]) => key !== 'answers')) })
  const monitor = new Monitor(d)
  await monitor.refresh()
  const stops = () => d.calls.filter((call) => call.args[0].endsWith('growth-stop.cjs'))
  return { d, monitor, stops }
}

test('stop: the first press arms, the second on the same listing sends through the plugin\'s own program', async () => {
  const { d, monitor, stops } = await listed()
  const first = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.deepEqual(first.stop, { armed: { id: '0123456789ab', name: 'node server.js', until: NOW + STOP_ARM_MS }, sending: false, answer: null })
  assert.equal(stops().length, 0)
  d.clock.now += 3000
  const second = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 1)
  const call = stops()[0]
  // Only the listing's id and its shown name: never a process number, never a signal from here.
  assert.deepEqual(call.args.slice(1), ['0123456789ab', 'node server.js'])
  assert.ok(!call.args.includes('4821'))
  assert.equal(call.host, 'claude-code')
  assert.equal(call.timeoutMs, 10000)
  assert.deepEqual(second.stop.answer, { tone: 'sent', text: 'Asked node server.js to stop.' })
  assert.equal(second.stop.armed, null)
})

test('stop: a second press sooner than a second after the first (a double click, a held key) sends nothing and stays armed', async () => {
  const { d, monitor, stops } = await listed()
  await monitor.pressStop('0123456789ab', 'node server.js')
  for (const step of [0, 50, 400, 949]) {
    d.clock.now = NOW + step
    const model = await monitor.pressStop('0123456789ab', 'node server.js')
    assert.equal(stops().length, 0)
    assert.equal(model.stop.armed?.until, NOW + STOP_ARM_MS, 'the first arming stands')
  }
  d.clock.now = NOW + STOP_MIN_GAP_MS
  await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 1)
})

test('stop: a second press after the window only arms again', async () => {
  const { d, monitor, stops } = await listed()
  await monitor.pressStop('0123456789ab', 'node server.js')
  d.clock.now += STOP_ARM_MS + 1
  // The press comes straight after the window, with no read of the model in between.
  const again = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 0)
  assert.equal(again.stop.armed?.until, d.clock.now + STOP_ARM_MS)
  assert.equal(monitor.model().stop.answer, null)
})

test('stop: pressing another listing arms that one and sends nothing', async () => {
  const two = machineStatus({ growth: { at: NOW - 2000, findings: [growthItem(), growthItem({ id: 'ffffffffffff', pid: 99, name: 'python3 train.py' })] } })
  const { monitor, stops } = await listed({ answers: { status: () => finished(two) } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  const other = await monitor.pressStop('ffffffffffff', 'python3 train.py')
  assert.equal(stops().length, 0)
  assert.equal(other.stop.armed?.id, 'ffffffffffff')
})

test('stop: the same id under another name is not the listing that was pressed', async () => {
  const { monitor, stops } = await listed()
  await monitor.pressStop('0123456789ab', 'node server.js')
  const model = await monitor.pressStop('0123456789ab', 'node other.js')
  assert.equal(stops().length, 0)
  assert.equal(model.stop.armed, null)
  assert.equal(model.stop.answer?.tone, 'refused')
})

test('stop: a refresh that no longer lists the process disarms', async () => {
  let list = growing()
  const { monitor, stops } = await listed({ answers: { status: () => finished(list) } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  list = machineStatus({ growth: { at: NOW - 1000, findings: [] } })
  assert.equal((await monitor.refresh()).stop.armed, null)
  const model = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 0)
  assert.equal(model.stop.answer?.text, 'Not stopped: that process is not on the list now. Look at the list again. Nothing was sent.')
})

test('stop: a failed refresh disarms, and the list cannot be acted on', async () => {
  let fail = false
  const { monitor, stops } = await listed({ answers: { status: () => (fail ? timedOut() : finished(growing())) } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  fail = true
  const refreshed = await monitor.refresh()
  assert.equal(refreshed.stop.armed, null)
  assert.deepEqual(refreshed.processes, [])
  await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 0)
})

test('stop: a list that went stale without a refresh cannot be acted on', async () => {
  const { d, monitor, stops } = await listed()
  d.clock.now += 46_000
  const model = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(model.stop.armed, null)
  assert.equal(model.stop.answer?.text, 'Not stopped: the list is out of date. Look at the list again. Nothing was sent.')
  assert.equal(stops().length, 0)
})

test('stop: a process already asked to stop has no stop to press', async () => {
  const { monitor, stops } = await listed({ answers: { status: () => finished(growing({ status: 'stop_sent' })) } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 0)
})

test('stop: an id or name that is not on the list is never passed on', async () => {
  const { monitor, stops } = await listed()
  for (const [id, name] of [['0123456789ab', 'rm'], ['aaaaaaaaaaaa', 'node server.js'], [4821, 'node server.js'], ['0123456789ab', null], [undefined, undefined], ['4821', 'node server.js']]) {
    await monitor.pressStop(id, name)
    await monitor.pressStop(id, name)
  }
  assert.equal(stops().length, 0)
})

test('stop: an older AgentGuard without the stop program', async () => {
  const { monitor, stops } = await listed({ installs: [install({ canStop: false }), missing('codex')] })
  const model = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(model.stop.answer?.text, 'Not stopped: this AgentGuard version has no stop program. Update AgentGuard to 0.7.13 or later.')
  assert.equal(stops().length, 0)
})

test('stop: every answer of the plugin is shown, and no answer is "not known"', async () => {
  const answers: [unknown, string, string][] = [
    [finished({ ok: false, outcome: 'refused', reason: 'The worker is not running. Nothing was sent.' }, 1), 'refused', 'Not stopped: The worker is not running. Nothing was sent.'],
    [finished({ ok: false, outcome: 'refused', reason: 'That process is an agent session.' }, 1), 'refused', 'Not stopped: That process is an agent session.'],
    [finished({ ok: false, outcome: 'refused', reason: 'The memory watch is not running.' }, 1), 'refused', 'Not stopped: The memory watch is not running.'],
    [finished({ ok: false, outcome: 'refused', reason: 'The list is out of date. Look at the list again. Nothing was sent.' }, 1), 'refused', 'Not stopped: The list is out of date. Look at the list again. Nothing was sent.'],
    [finished({ ok: false, outcome: 'refused', reason: 'That process is not on the list. Nothing was sent.' }, 1), 'refused', 'Not stopped: That process is not on the list. Nothing was sent.'],
    [finished({ ok: false, outcome: 'refused', reason: 'That process changed since the list was shown. Look at the list again. Nothing was sent.' }, 1), 'refused', 'Not stopped: That process changed since the list was shown. Look at the list again. Nothing was sent.'],
    [finished({ ok: false, outcome: 'refused', reason: 'The stop could not be carried out. Nothing was sent.' }, 1), 'refused', 'Not stopped: The stop could not be carried out. Nothing was sent.'],
    [finished({ ok: false, outcome: 'refused', reason: 'Usage: node runtime/growth-stop.cjs <id> <name>, both as the AgentGuard memory list gives them' }, 1), 'refused', 'Not stopped: the plugin refused and gave no reason it could show.'],
    [finished({ ok: false, outcome: 'refused', reason: 'The process already exited.' }, 1), 'refused', 'Not stopped: The process already exited.'],
    [finished({ ok: false, outcome: 'unknown', reason: 'The worker did not confirm. The process may or may not have been asked to stop: look at the list again.' }, 1), 'unknown', 'The worker did not confirm. The process may or may not have been asked to stop: look at the list again.'],
    [timedOut(), 'unknown', 'The request did not finish. The process may or may not have been asked to stop: look at the list again.'],
    [notStarted(), 'unknown', 'The request did not finish. The process may or may not have been asked to stop: look at the list again.'],
    [finished('garbage'), 'unknown', 'The request did not finish. The process may or may not have been asked to stop: look at the list again.']
  ]
  for (const [result, tone, text] of answers) {
    const { d, monitor } = await listed({ answers: { stop: () => result as never } })
    await monitor.pressStop('0123456789ab', 'node server.js')
    d.clock.now += STOP_MIN_GAP_MS
    const model = await monitor.pressStop('0123456789ab', 'node server.js')
    assert.deepEqual(model.stop.answer, { tone, text })
  }
  const { d, monitor } = await listed({ answers: { stop: () => { throw new Error('boom') } } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  d.clock.now += STOP_MIN_GAP_MS
  assert.equal((await monitor.pressStop('0123456789ab', 'node server.js')).stop.answer?.tone, 'unknown')
})

test('stop: a press while a request is in flight does nothing', async () => {
  let release: (value: unknown) => void = () => {}
  const { d, monitor, stops } = await listed({ answers: { stop: () => new Promise((resolve) => { release = () => resolve(finished({ ok: true, outcome: 'sent', name: 'node server.js' })) }) as never } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  d.clock.now += STOP_MIN_GAP_MS
  const sending = monitor.pressStop('0123456789ab', 'node server.js')
  await settle()
  assert.equal(monitor.model().stop.sending, true)
  await monitor.pressStop('0123456789ab', 'node server.js')
  await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 1)
  release(null)
  assert.equal((await sending).stop.sending, false)
})

// The record

test('record: needs AgentGuard 0.7.13 or later, else nothing runs', async () => {
  const d = deps({ installs: [install({ version: '0.7.12', canRecord: false }), missing('codex')] })
  const monitor = new Monitor(d)
  const model = await monitor.refresh()
  assert.equal(model.record.canRecord, false)
  monitor.startCheck()
  monitor.startExport()
  await settle()
  assert.equal(d.calls.filter((call) => call.args.includes('check') || call.args.includes('machine-export')).length, 0)
  assert.equal(monitor.model().record.check.state, 'idle')
})

test('record check: runs in the background and shows ok or the plugin\'s reason', async () => {
  const d = deps({})
  const monitor = new Monitor(d)
  await monitor.refresh()
  assert.equal(monitor.startCheck().record.check.state, 'running')
  await settle()
  const done = monitor.model().record.check
  assert.deepEqual([done.state, done.ok, done.lines[0]], ['done', true, 'Verified: 2 ledgers, 433,300 rows. Every signature and every link checked.'])
  const bad = deps({ answers: { check: () => finished({ v: 1, ok: true, mode: 'check', answer: { ok: false, reason: 'anchor_hash_mismatch_or_fork' } }) } })
  const second = new Monitor(bad)
  await second.refresh()
  second.startCheck()
  await settle()
  assert.deepEqual(second.model().record.check.lines, ['Not verified: a ledger row differs from what another ledger recorded.'])
  assert.equal(second.model().record.check.ok, false)
})

test('record check: can be cancelled, and only one runs at a time', async () => {
  let aborted = false
  const d = deps({ answers: { check: (request) => new Promise((resolve) => { request.signal?.addEventListener('abort', () => { aborted = true; resolve({ finished: false, exitCode: null, stdout: '', timedOut: false, cancelled: true, startError: null }) }) }) as never } })
  const monitor = new Monitor(d)
  await monitor.refresh()
  monitor.startCheck()
  monitor.startCheck()
  assert.equal(d.calls.filter((call) => call.args.includes('check')).length, 1)
  monitor.cancel('check')
  await settle()
  assert.equal(aborted, true)
  assert.deepEqual([monitor.model().record.check.state, monitor.model().record.check.lines[0]], ['cancelled', 'Cancelled. Nothing was changed.'])
})

test('record export: written to a private folder, then placed in Downloads under a new name', async () => {
  const d = deps({})
  const monitor = new Monitor(d)
  await monitor.refresh()
  monitor.startExport()
  await settle()
  const call = d.calls.find((item) => item.args.includes('machine-export'))
  assert.ok(call)
  assert.ok(call.args[2].startsWith('/fixture-tmp/agentguard-orca-export-abc/agentguard-machine-record-'))
  assert.deepEqual(d.files.moved.length, 1)
  assert.deepEqual(d.files.removed, ['/fixture-tmp/agentguard-orca-export-abc'])
  const job = monitor.model().record.export
  assert.deepEqual([job.state, job.ok], ['done', true])
  assert.equal(job.lines[0], `Exported and verified: ${d.files.moved[0]} in your Downloads folder.`)
  assert.ok(!job.lines.join(' ').includes('/'))
})

test('record export: refused by the plugin, cancelled, low disk, no place to put it', async () => {
  const refused = deps({ answers: { exported: () => finished({ ok: false, reason: 'machine_record_not_verified', verification: { ok: false, reason: 'chain_invalid' } }, 1) } })
  const one = new Monitor(refused)
  await one.refresh()
  one.startExport()
  await settle()
  assert.deepEqual([one.model().record.export.ok, one.model().record.export.lines[0]], [false, 'Not exported: the record did not verify, so nothing was exported. Nothing was written.'])
  assert.deepEqual(refused.files.moved, [])
  assert.deepEqual(refused.files.removed.length, 1)

  const crashed = deps({ answers: { exported: () => finished('', 1) } })
  const two = new Monitor(crashed)
  await two.refresh()
  two.startExport()
  await settle()
  assert.equal(two.model().record.export.lines[0], 'Not exported: the plugin could not finish. Nothing was written.')

  const low = deps({})
  low.files.freeBytes = () => 1e9
  const three = new Monitor(low)
  await three.refresh()
  assert.equal(three.startExport().record.export.lines[0], 'Not exported: less than 2 GB is free on this disk. Nothing was written.')
  assert.equal(low.calls.filter((item) => item.args.includes('machine-export')).length, 0)

  const taken = deps({})
  taken.files.moveNoOverwrite = () => null
  const four = new Monitor(taken)
  await four.refresh()
  four.startExport()
  await settle()
  assert.deepEqual([four.model().record.export.ok, four.model().record.export.state], [false, 'failed'])

  const cancelled = deps({ answers: { exported: (request) => new Promise((resolve) => { request.signal?.addEventListener('abort', () => resolve({ finished: false, exitCode: null, stdout: '', timedOut: false, cancelled: true, startError: null })) }) as never } })
  const five = new Monitor(cancelled)
  await five.refresh()
  five.startExport()
  five.cancel('export')
  await settle()
  assert.deepEqual([five.model().record.export.state, five.model().record.export.lines[0]], ['cancelled', 'Cancelled. Nothing was written.'])
  // The private folder, with whatever partial file the plugin left, is removed.
  assert.deepEqual(cancelled.files.removed, ['/fixture-tmp/agentguard-orca-export-abc'])

  // Non-zero exit code with ok:true JSON must fail and never report an export to Downloads.
  const badExit = deps({ answers: { exported: () => finished({ ok: true, chains: 2, entries: 9 }, 1) } })
  const six = new Monitor(badExit)
  await six.refresh()
  six.startExport()
  await settle()
  assert.equal(six.model().record.export.ok, false)
  assert.equal(six.model().record.export.state, 'failed')
  assert.equal(six.model().record.export.lines[0], 'Not exported: the plugin could not finish. Nothing was written.')
  assert.deepEqual(badExit.files.moved, [])
})

test('record export: refused by the plugin with exit code 0 ends in failed state and keeps the plugin\'s own lines', async () => {
  const unverified = deps({
    answers: {
      exported: () => finished({ ok: false, reason: 'machine_record_not_verified', verification: { ok: false, reason: 'chain_invalid' } }, 0)
    }
  })
  const first = new Monitor(unverified)
  await first.refresh()
  first.startExport()
  await settle()
  const firstExport = first.model().record.export
  assert.equal(firstExport.state, 'failed')
  assert.equal(firstExport.ok, false)
  assert.deepEqual(firstExport.lines, ['Not exported: the record did not verify, so nothing was exported. Nothing was written.'])
  assert.deepEqual(unverified.files.moved, [])
  assert.deepEqual(unverified.files.removed, ['/fixture-tmp/agentguard-orca-export-abc'])

  const changed = deps({
    answers: {
      exported: () => finished({ ok: false, reason: 'chain_changed_during_export' }, 0)
    }
  })
  const second = new Monitor(changed)
  await second.refresh()
  second.startExport()
  await settle()
  const secondExport = second.model().record.export
  assert.equal(secondExport.state, 'failed')
  assert.equal(secondExport.ok, false)
  assert.deepEqual(secondExport.lines, ['Not exported: a ledger changed while it was being written out. Try again. Nothing was written.'])
  assert.deepEqual(changed.files.moved, [])
})

// Nothing about a person reaches the model

test('property: across 1,200 generated answers, nothing about a person reaches the model', async () => {
  let shownNames = 0
  let shownReasons = 0
  for (let seed = 1; seed <= 1200; seed++) {
    const random = generator(seed)
    const rate = random.pick([0.05, 0.15, 0.4])
    const base = () => machineStatus({ machine: { memory: { availablePercent: 61, level: 'ok' }, disk: { freeBytes: 9e9, level: 'warn' }, swap: { usedBytes: 2e9 } }, growth: { at: NOW - 1000, findings: [growthItem(), growthItem({ id: 'ffffffffffff', pid: 77, name: 'python3 train.py' })] } })
    const agents = Array.from({ length: 1 + Math.floor(random.next() * 3) }, (_, index) => agent({ workspaceName: random.next() < 0.6 ? nasty(random) : 'workspace ' + index, sessionId: 'session-' + index, state: random.pick(['working', 'waiting', 'blocked', 'done', nasty(random)]) }))
    const d = deps({
      clock: { now: NOW },
      installs: [install(), install({ host: 'codex' })],
      agents: { scope: 'all', agents, other: 0 },
      answers: {
        status: (session) => finished(poison(session === 'orca-machine-view' ? base() : fullStatus({ ledger: { ...(fullStatus().ledger as object), decisions: [{ result: 'asked you', tool: nasty(random), reason: nasty(random) }] } }), random, rate)),
        today: () => finished(poison({ v: 1, ok: true, mode: 'today', day: '2026-12-05', covered: true, decisions: 3, asked: 1, stopped: 0 }, random, rate)),
        check: () => finished(poison({ v: 1, ok: true, mode: 'check', answer: random.next() < 0.5 ? checkReport() : { ok: false, reason: nasty(random), signerFingerprint: 'aaaaaaaaaaaaaaaa' } }, random, rate)),
        stop: () => finished(poison({ ok: random.next() < 0.3, outcome: random.pick(['sent', 'refused', 'unknown', nasty(random)]), reason: nasty(random), name: nasty(random), pid: 4821 }, random, rate)),
        exported: () => finished(poison({ ok: random.next() < 0.5, exported: '/Users/riverstone/Downloads/x.json', reason: nasty(random), chains: 2, entries: 9 }, random, rate))
      }
    })
    const monitor = new Monitor(d)
    monitor.touchPanel()
    const model = await monitor.refresh()
    for (const item of model.processes.slice(0, 1)) {
      await monitor.pressStop(item.id, item.name)
      d.clock.now += STOP_MIN_GAP_MS
      await monitor.pressStop(item.id, item.name)
      shownNames++
    }
    monitor.startCheck()
    monitor.startExport()
    await settle()
    if (monitor.model().stop.answer) shownReasons++
    assertNothingPersonal(monitor.model(), `seed ${seed}`)
    for (const change of d.changes) assertNothingPersonal(change, `seed ${seed} change`)
  }
  // The generator must not be so hostile that nothing is ever shown: then the property proves nothing.
  assert.ok(shownNames > 300, `process names shown in ${shownNames} cases`)
  assert.ok(shownReasons > 300, `stop answers shown in ${shownReasons} cases`)
})

// Pacing

test('pacing: nothing is read faster than every 15 seconds', async () => {
  const { MIN_GAP_MS, REFRESH_MS } = await import('./constants.ts')
  assert.ok(REFRESH_MS >= 15_000, 'the bar refresh')
  assert.ok(MIN_GAP_MS >= 15_000, 'an event or a Refresh press')
})

test('two agents reporting the same session id: neither gets a band, and the session is not read for them', async () => {
  const d = deps({
    installs: [install(), missing('codex')],
    agents: { scope: 'all', agents: [agent({ workspaceName: 'one', sessionId: 'session-same' }), agent({ workspaceName: 'two', sessionId: 'session-same' }), agent({ workspaceName: 'three', sessionId: 'session-own' })], other: 0 },
    answers: { status: () => finished(fullStatus()) }
  })
  const model = await new Monitor(d).refresh()
  assert.deepEqual(model.agents.map((item) => [item.workspace, item.note]), [['one', 'shared_session_id'], ['two', 'shared_session_id'], ['three', null]])
  assert.ok(!d.calls.some((call) => call.args.includes('session-same')))
})

test('stop: a refresh that shows the same id and name under another process number or agent disarms (Neon AG99b)', async () => {
  let list = growing()
  const { d, monitor, stops } = await listed({ answers: { status: () => finished(list) } })
  await monitor.pressStop('0123456789ab', 'node server.js')
  list = machineStatus({ growth: { at: NOW - 1000, findings: [growthItem({ pid: 9999 })] } })
  assert.equal((await monitor.refresh()).stop.armed, null)
  d.clock.now += STOP_MIN_GAP_MS
  const model = await monitor.pressStop('0123456789ab', 'node server.js')
  assert.equal(stops().length, 0, 'the press after the change only arms again')
  assert.equal(model.stop.armed?.id, '0123456789ab')
})
