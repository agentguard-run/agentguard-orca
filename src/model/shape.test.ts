// Shaping against fixtures: what the plugin's programs print, and what must never pass.
import { assert, test } from 'orca/testing'
import { MARKERS, NOW, checkReport, fullStatus, growthItem, machineStatus } from '../testing/fixtures.ts'
import { compareVersions, looksPersonal, safeLabel, safeName, safeWords } from './safe-text.ts'
import { reasonWords, shapeAgent, shapeBand, shapeCheck, shapeExport, shapeGrowth, shapeHostStatus, shapeMachine, shapeStopAnswer, shapeToday } from './shape.ts'

test('machine: memory always, swap and disk only when the plugin reports them', () => {
  assert.deepEqual(shapeMachine(fullStatus()), { memoryFreePercent: 61, memoryLevel: 'ok', swapUsedBytes: null, diskFreeBytes: null, diskLevel: null })
  const heavy = shapeMachine(fullStatus({ machine: { memory: { availablePercent: 9, level: 'crit' }, disk: { freeBytes: 12e9, level: 'warn' }, swap: { usedBytes: 3.2e9 } } }))
  assert.deepEqual(heavy, { memoryFreePercent: 9, memoryLevel: 'crit', swapUsedBytes: 3.2e9, diskFreeBytes: 12e9, diskLevel: 'warn' })
  assert.deepEqual(shapeMachine(fullStatus({ machine: { memory: { availablePercent: null, level: 'unknown' } } })), { memoryFreePercent: null, memoryLevel: 'unknown', swapUsedBytes: null, diskFreeBytes: null, diskLevel: null })
})

test('machine: fields of the wrong type are not shown as readings', () => {
  for (const machine of [null, 7, 'x', [], { memory: { availablePercent: '61', level: 'ok' } }, { memory: { availablePercent: 140, level: 'ok' } }, { memory: { availablePercent: 50, level: 'fine' } }, { disk: { freeBytes: -1, level: 'warn' } }, { swap: { usedBytes: 'lots' } }]) {
    assert.equal(shapeMachine(fullStatus({ machine })), null)
  }
  assert.equal(shapeMachine(null), null)
  assert.equal(shapeMachine('junk'), null)
})

test('growth: a fresh list is shown exactly as the plugin reports it', () => {
  const status = fullStatus({ growth: { at: NOW - 1000, findings: [growthItem(), growthItem({ id: 'ffffffffffff', pid: 99, name: 'python3 train.py', status: 'holding', origin: 'large', sizeBytes: 5e9 })] } })
  const shaped = shapeGrowth(status, 'claude-code', NOW, MARKERS)
  assert.equal(shaped.fresh, true)
  assert.deepEqual(shaped.processes.map((item) => [item.id, item.name, item.pid, item.status, item.origin]), [
    ['0123456789ab', 'node server.js', 4821, 'growing', 'grew'],
    ['ffffffffffff', 'python3 train.py', 99, 'holding', 'large']
  ])
})

test('growth: a list older than 90 seconds, or from the future, is not shown', () => {
  assert.deepEqual(shapeGrowth(fullStatus({ growth: { at: NOW - 91_000, findings: [growthItem()] } }), 'claude-code', NOW, MARKERS), { fresh: false, processes: [] })
  assert.deepEqual(shapeGrowth(fullStatus({ growth: { at: NOW + 6000, findings: [growthItem()] } }), 'claude-code', NOW, MARKERS), { fresh: false, processes: [] })
  assert.deepEqual(shapeGrowth(fullStatus({ growth: undefined }), 'claude-code', NOW, MARKERS), { fresh: false, processes: [] })
})

test('growth: an entry with a bad id, name, number or size is left off', () => {
  const bad = [growthItem({ id: 'XYZ' }), growthItem({ id: 4 }), growthItem({ name: 'node /Users/riverstone/app.js' }), growthItem({ name: 'riverstone-tool' }), growthItem({ name: '' }), growthItem({ pid: 1 }), growthItem({ pid: '44' }), growthItem({ sizeBytes: -5 }), growthItem({ sizeBytes: 'big' }), null, 'x', 5]
  assert.deepEqual(shapeGrowth(fullStatus({ growth: { at: NOW, findings: bad } }), 'claude-code', NOW, MARKERS).processes, [])
})

test('growth: two entries with one id list once, so the panel never keys two buttons alike', () => {
  const twice = [growthItem(), growthItem({ pid: 4822, name: 'python3 train.py' })]
  const listed = shapeGrowth(fullStatus({ growth: { at: NOW, findings: twice } }), 'claude-code', NOW, MARKERS).processes
  assert.deepEqual(listed.map((item) => item.name), ['node server.js'])
})

test('growth: at most twelve entries', () => {
  const many = Array.from({ length: 30 }, (_, index) => growthItem({ id: index.toString(16).padStart(12, '0'), pid: 100 + index }))
  assert.equal(shapeGrowth(fullStatus({ growth: { at: NOW, findings: many } }), 'claude-code', NOW, MARKERS).processes.length, 12)
})

test('host status: rows signed and an older worker', () => {
  assert.deepEqual(shapeHostStatus(fullStatus()), { read: true, rowsSigned: 433210, olderWorker: null })
  assert.deepEqual(shapeHostStatus(fullStatus({ worker: { version: '0.7.10', plugin: '0.7.13', older: true } })), { read: true, rowsSigned: 433210, olderWorker: '0.7.10' })
  assert.deepEqual(shapeHostStatus(fullStatus({ worker: { version: null, plugin: '0.7.13', older: true } })), { read: true, rowsSigned: 433210, olderWorker: 'an earlier version' })
  assert.deepEqual(shapeHostStatus(fullStatus({ ledger: null, ledgerError: 'ledger_unavailable' })), { read: true, rowsSigned: null, olderWorker: null })
  assert.deepEqual(shapeHostStatus({ v: 1, ok: false, error: 'status_unavailable' }), { read: false, rowsSigned: null, olderWorker: null })
  assert.deepEqual(shapeHostStatus('junk'), { read: false, rowsSigned: null, olderWorker: null })
})

test('band: the window closer to its limit leads, tokens against the ceiling', () => {
  const { band } = shapeBand(fullStatus())
  assert.ok(band)
  assert.deepEqual(band.subAgents, { count: 12, limit: 15, windowActiveMinutes: 15 })
  assert.deepEqual(band.otherWindow, { count: 14, limit: 40, windowActiveMinutes: 120 })
  assert.deepEqual(band.tokens, { used: 1_200_000_000, limit: 5_000_000_000, past: false })
  assert.equal(band.launchWaiting, false)
  const long = shapeBand(fullStatus({ burn: { ...(fullStatus().burn as object), burst: { count: 1, limit: 15, windowActiveMinutes: 15 }, sustained: { count: 39, limit: 40, windowActiveMinutes: 120 } } })).band
  assert.deepEqual(long?.subAgents, { count: 39, limit: 40, windowActiveMinutes: 120 })
})

test('band: past the ceiling, and a launch waiting', () => {
  const past = shapeBand(fullStatus({ burn: { ...(fullStatus().burn as object), tokens: { used: 24e9, limit: 5e9 } } })).band
  assert.equal(past?.tokens.past, true)
  const asked = shapeBand(fullStatus({ ledger: { ...(fullStatus().ledger as object), decisions: [{ sequence: 9, tool: 'Task', result: 'asked you' }] } })).band
  assert.equal(asked?.launchWaiting, true)
  const answered = shapeBand(fullStatus({ ledger: { ...(fullStatus().ledger as object), decisions: [{ sequence: 9, tool: 'Task', result: 'allowed by you' }, { sequence: 8, tool: 'Task', result: 'asked you' }] } })).band
  assert.equal(answered?.launchWaiting, false)
})

test('band: never a band of zeros for a session AgentGuard has not seen', () => {
  assert.deepEqual(shapeBand(machineStatus()), { band: null, seen: false, read: true })
  assert.deepEqual(shapeBand({ v: 1, ok: false, error: 'session_required' }), { band: null, seen: false, read: false })
  assert.deepEqual(shapeBand(null), { band: null, seen: false, read: false })
  assert.equal(shapeBand(fullStatus({ burn: { seen: true, burst: 'x' } })).band, null)
  assert.equal(shapeBand(fullStatus({ burn: null })).band, null)
})

test('agent: needs you only when Orca and AgentGuard both say so', () => {
  const asked = fullStatus({ ledger: { ...(fullStatus().ledger as object), decisions: [{ result: 'asked you' }] } })
  const raw = { workspaceName: 'checkout-flow', agent: 'claude-code' as const, hasSessionId: true, hostInstalled: true, canFocus: true }
  assert.equal(shapeAgent({ ...raw, state: 'waiting', status: asked }, 0, MARKERS).needsYou, 'launch_waiting')
  assert.equal(shapeAgent({ ...raw, state: 'blocked', status: asked }, 0, MARKERS).needsYou, 'launch_waiting')
  // An ask in the ledger while Orca says the agent is working: answered, or declined. Not held.
  assert.equal(shapeAgent({ ...raw, state: 'working', status: asked }, 0, MARKERS).needsYou, null)
  // Orca says waiting, but the newest launch decision is not an ask: something else is waiting.
  assert.equal(shapeAgent({ ...raw, state: 'waiting', status: fullStatus() }, 0, MARKERS).needsYou, null)
  const past = fullStatus({ burn: { ...(fullStatus().burn as object), tokens: { used: 6e9, limit: 5e9 } } })
  assert.equal(shapeAgent({ ...raw, state: 'working', status: past }, 0, MARKERS).needsYou, 'past_limit')
  assert.equal(shapeAgent({ ...raw, state: 'done', status: past }, 0, MARKERS).needsYou, null)
  const shadow = fullStatus({ burn: { ...(fullStatus().burn as object), mode: 'shadow', tokens: { used: 6e9, limit: 5e9 } } })
  assert.equal(shapeAgent({ ...raw, state: 'working', status: shadow }, 0, MARKERS).needsYou, null)
})

test('agent: no band without a session id, an install, a record or an answer', () => {
  const raw = { workspaceName: 'checkout-flow', agent: 'codex' as const, state: 'working', canFocus: false }
  assert.equal(shapeAgent({ ...raw, hasSessionId: false, hostInstalled: true, status: fullStatus() }, 0, MARKERS).note, 'no_session_id')
  assert.equal(shapeAgent({ ...raw, hasSessionId: true, hostInstalled: false, status: fullStatus() }, 0, MARKERS).note, 'not_installed')
  assert.equal(shapeAgent({ ...raw, hasSessionId: true, hostInstalled: true, status: machineStatus() }, 0, MARKERS).note, 'not_seen')
  assert.equal(shapeAgent({ ...raw, hasSessionId: true, hostInstalled: true, status: null }, 0, MARKERS).note, 'not_available')
  assert.equal(shapeAgent({ ...raw, hasSessionId: true, hostInstalled: true, status: null }, 2, MARKERS).band, null)
})

test('agent: a workspace name that could be a path or a person is not shown', () => {
  const raw = { agent: 'claude-code' as const, state: 'working', hasSessionId: true, hostInstalled: true, canFocus: true, status: fullStatus() }
  assert.equal(shapeAgent({ ...raw, workspaceName: 'checkout-flow' }, 0, MARKERS).workspace, 'checkout-flow')
  for (const name of ['/Users/riverstone/dev/app', 'feature/login', 'C:\\work\\app', '~/app', 'riverstone-fix', 'a'.repeat(32), '', null, 7, {}]) {
    assert.equal(shapeAgent({ ...raw, workspaceName: name }, 0, MARKERS).workspace, 'a workspace')
  }
})

test('today: counts, and floors when the day has more rows than were read', () => {
  assert.deepEqual(shapeToday({ v: 1, ok: true, mode: 'today', day: '2026-12-05', covered: true, decisions: 212, asked: 3, stopped: 1 }, 'claude-code'), { host: 'claude-code', day: '2026-12-05', decisions: 212, asked: 3, stopped: 1, atLeast: false })
  assert.equal(shapeToday({ v: 1, ok: true, mode: 'today', day: '2026-12-05', covered: false, decisions: 4000, asked: 3, stopped: 1 }, 'codex')?.atLeast, true)
  for (const answer of [null, 'x', { ok: false, mode: 'today', error: 'reader_too_old' }, { ok: true, mode: 'check' }, { ok: true, mode: 'today', day: 'today', decisions: 1, asked: 0, stopped: 0 }, { ok: true, mode: 'today', day: '2026-12-05', decisions: '1', asked: 0, stopped: 0 }]) {
    assert.equal(shapeToday(answer, 'claude-code'), null)
  }
})

test('check: ok with counts, or the plugin\'s reason in plain words', () => {
  const good = shapeCheck({ v: 1, ok: true, mode: 'check', answer: checkReport() }, MARKERS)
  assert.equal(good.ok, true)
  assert.equal(good.lines[0], 'Verified: 2 ledgers, 433,300 rows. Every signature and every link checked.')
  assert.ok(good.lines.includes('Claude Code: 300,100 decisions.'))
  assert.ok(good.lines.includes('Codex: 61 decisions.'))
  assert.ok(good.lines.includes('Cross anchors verified: 8.'))
  assert.ok(good.lines.includes('Rows no other ledger has anchored yet: 209.'))
  const bad = shapeCheck({ v: 1, ok: true, mode: 'check', answer: { ok: false, reason: 'chain_truncated_or_rolled_back', targetChain: 'aaaaaaaaaaaaaaaa' } }, MARKERS)
  assert.deepEqual(bad, { ok: false, lines: ['Not verified: a ledger is shorter than another ledger recorded it to be.'] })
  assert.deepEqual(shapeCheck({ v: 1, ok: true, mode: 'check', answer: { ok: false, reason: 'chain_invalid', failedAtSequence: 17 } }, MARKERS).lines, ['Not verified: a row of one ledger failed its signature or link check.', 'First failing row: number 17.'])
  assert.equal(shapeCheck({ v: 1, ok: true, mode: 'check', answer: { ok: false, reason: 'incomplete_machine_record' } }, MARKERS).ok, false)
  assert.equal(shapeCheck({ v: 1, ok: false, mode: 'check', error: 'check_failed' }, MARKERS).ok, false)
  assert.equal(shapeCheck(null, MARKERS).ok, false)
})

test('check: an unknown reason is shown as its own words, never as raw text', () => {
  assert.equal(reasonWords('some_new_reason', MARKERS), 'some new reason')
  assert.equal(reasonWords('/Users/riverstone/ledger', MARKERS), 'the plugin gave no reason')
  assert.equal(reasonWords(42, MARKERS), 'the plugin gave no reason')
  // Found by the generated-input property: a code is text from outside and may name the person.
  assert.equal(reasonWords('riverstone', MARKERS), 'the plugin gave a reason this panel cannot show')
  assert.equal(reasonWords('constructor', MARKERS), 'constructor')
})

test('export: the file name only, never where it is', () => {
  const good = shapeExport({ ok: true, exported: '/private/tmp/x/agentguard-machine-record-20261205-100000.json', chains: 2, entries: 433300 }, 'agentguard-machine-record-20261205-100000.json', MARKERS)
  assert.equal(good.ok, true)
  assert.equal(good.lines[0], 'Exported and verified: agentguard-machine-record-20261205-100000.json in your Downloads folder.')
  assert.ok(!good.lines.join(' ').includes('/'))
  assert.deepEqual(shapeExport({ ok: false, reason: 'machine_record_not_verified', verification: { ok: false } }, 'x.json', MARKERS), { ok: false, lines: ['Not exported: the record did not verify, so nothing was exported. Nothing was written.'] })
  assert.equal(shapeExport(null, 'x.json', MARKERS).ok, false)
})

// Every answer the plugin's stop program, its worker and Burn can give (AgentGuard 0.7.13:
// runtime/growth-stop.cjs, runtime/growth-watch.cjs stopProcess, Burn growth.js).
const REFUSALS = [
  'The worker is not running. Nothing was sent.',
  'The memory watch is not running.',
  'The list is out of date. Look at the list again. Nothing was sent.',
  'That process is not on the list. Nothing was sent.',
  'That process changed since the list was shown. Look at the list again. Nothing was sent.',
  'The stop could not be carried out. Nothing was sent.',
  'The watch is not running.',
  'That process is no longer listed.',
  'It was already asked to stop. Nothing stronger is sent.',
  'That process changed since the list was shown. Look at the list again.',
  'This process ancestry could not be verified.',
  'That process is part of what runs this session.',
  'The process could not be read again.',
  'The process already exited.',
  'A different program now has that process number. Nothing was sent.',
  'That process is an agent session.',
  'It is already being asked to stop.'
]

test('stop answer: every refusal the plugin can return is shown in its own words', () => {
  for (const reason of REFUSALS) {
    assert.deepEqual(shapeStopAnswer({ ok: false, outcome: 'refused', reason, name: 'node server.js', pid: 4821, id: '0123456789ab' }, 'node server.js', MARKERS), { tone: 'refused', text: 'Not stopped: ' + reason })
  }
  assert.deepEqual(shapeStopAnswer({ ok: false, outcome: 'signal_failed', reason: 'The stop request could not be sent. Nothing stronger was tried.' }, 'node', MARKERS), { tone: 'refused', text: 'Not stopped: The stop request could not be sent. Nothing stronger was tried.' })
})

test('stop answer: sent, and not known', () => {
  assert.deepEqual(shapeStopAnswer({ ok: true, outcome: 'sent', reason: 'Asked it to stop.', name: 'node server.js', pid: 4821 }, 'node server.js', MARKERS), { tone: 'sent', text: 'Asked node server.js to stop.' })
  const unknown = 'The worker did not confirm. The process may or may not have been asked to stop: look at the list again.'
  assert.deepEqual(shapeStopAnswer({ ok: false, outcome: 'unknown', reason: unknown }, 'node', MARKERS), { tone: 'unknown', text: unknown })
  // No answer at all is never read as "nothing was sent".
  for (const answer of [null, 'x', {}, { ok: true }]) assert.equal(shapeStopAnswer(answer, 'node', MARKERS).tone, 'unknown')
  // "sent" must come with ok: an answer that says sent but not ok is not a confirmation.
  assert.equal(shapeStopAnswer({ ok: false, outcome: 'sent' }, 'node', MARKERS).tone, 'refused')
})

test('stop answer: a reason that could carry a path is replaced', () => {
  const shaped = shapeStopAnswer({ ok: false, outcome: 'refused', reason: 'Could not read /Users/riverstone/.claude/x' }, 'node', MARKERS)
  assert.equal(shaped.text, 'Not stopped: the plugin refused and gave no reason it could show.')
})

test('safe text: the checks themselves', () => {
  assert.equal(looksPersonal('node server.js', MARKERS), false)
  assert.equal(looksPersonal('Riverstone', MARKERS), true)
  assert.equal(looksPersonal('a/b', MARKERS), true)
  assert.equal(looksPersonal('deadbeef'.repeat(4), MARKERS), true)
  assert.equal(safeName('node server.js', MARKERS), 'node server.js')
  assert.equal(safeName(' node', MARKERS), null)
  assert.equal(safeName('node  x', MARKERS), null)
  assert.equal(safeWords('That process is an agent session.', MARKERS), 'That process is an agent session.')
  assert.equal(safeWords('see <b>', MARKERS), null)
  assert.equal(safeLabel('checkout flow #2', MARKERS), 'checkout flow #2')
  assert.ok(compareVersions('0.7.9', '0.7.13') < 0)
  assert.ok(compareVersions('0.7.13', '0.7.13') === 0)
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0)
})

test('ids in other shapes, folded letters, invisible characters and a cut never let an id or a name through (Neon AG99b)', () => {
  const uuid = '550e8400-e29b-41d4-a716-446655440000'
  assert.equal(safeWords(`session ${uuid} failed`, MARKERS), null)
  assert.equal(safeName(uuid, MARKERS), null)
  assert.equal(safeLabel('ses_01J9X8Z7Q6W5E4R3T2Y1U0I9O8ABCDEF', MARKERS), 'a workspace')
  assert.equal(safeWords('id 0123 4567 89ab cdef 0123 4567 89ab cdef', MARKERS), null)
  // Fullwidth letters and slashes fold to plain ones; a zero-width space does not split a name.
  assert.equal(safeLabel('\uFF52\uFF49\uFF56\uFF45\uFF52\uFF53\uFF54\uFF4F\uFF4E\uFF45-repo', MARKERS), 'a workspace')
  assert.equal(safeLabel('river\u200bstone-repo', MARKERS), 'a workspace')
  assert.equal(safeLabel('C:\uFF3CProjects\uFF3CSecret', MARKERS), 'a workspace')
  assert.equal(safeLabel('\uFF0Fopt\uFF0Fsecret', MARKERS), 'a workspace')
  // A name or an id cut at the length limit is judged whole first.
  assert.equal(safeLabel('a'.repeat(35) + 'riverstone', MARKERS), 'a workspace')
  assert.equal(safeWords('a'.repeat(175) + ' 0123456789abcdef0123456789abcdef', MARKERS), null)
  // A name written with underscores is the same name.
  assert.equal(looksPersonal('failed_for_river_stone', MARKERS), true)
  assert.equal(reasonWords('failed_for_river_stone', MARKERS), 'the plugin gave a reason this panel cannot show')
  assert.equal(reasonWords('failed_for_john_doe', ['john doe']), 'the plugin gave a reason this panel cannot show')
  // Ordinary words still pass.
  assert.equal(safeLabel('checkout-flow', MARKERS), 'checkout-flow')
  assert.equal(safeWords('The process already exited.', MARKERS), 'The process already exited.')
  assert.equal(safeName('node server.js', MARKERS), 'node server.js')
  assert.equal(safeLabel('w'.repeat(50), MARKERS), 'w'.repeat(40))
})

test('the export line never shows a path, even if one were handed to it (Neon AG99b)', () => {
  const out = shapeExport({ ok: true, chains: 1, entries: 5 }, '/Users/riverstone/Downloads/record.json', MARKERS)
  assert.equal(out.lines[0], 'Exported and verified: the export file in your Downloads folder.')
  assert.equal(shapeExport({ ok: true, chains: 1, entries: 5 }, 'agentguard-machine-record-2026-12-05-1200.json', MARKERS).lines[0], 'Exported and verified: agentguard-machine-record-2026-12-05-1200.json in your Downloads folder.')
})

test('an invisible character between a letter and its accent does not hide a name (Neon AG99e)', () => {
  assert.equal(looksPersonal('jose​́-repo', ['josé']), true)
  assert.equal(safeLabel('jose​́-repo', ['josé']), 'a workspace')
})
