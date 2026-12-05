// The counting rule of the reader child, against made-up row summaries.
import { createRequire } from 'node:module'
import { assert, test } from 'orca/testing'

const require = createRequire(import.meta.url)
const { countToday } = require('./reader-child.cjs') as { countToday: (rows: unknown[], day: string) => { counts: { decisions: number; asked: number; stopped: number }; reachedEarlierDay: boolean } }

const row = (over: Record<string, unknown>) => ({ timestamp: '2026-12-05T09:00:00.000Z', entryType: 'decision', event: 'decision', action: 'allow', asked: false, ...over })

test('decisions, asks and stops are counted by the pane\'s own rule', () => {
  const rows = [
    row({ timestamp: '2026-12-04T23:59:59.000Z' }),
    row({}),
    row({ action: 'block', asked: true }),
    row({ action: 'block' }),
    row({ event: 'fail_closed' }),
    row({ event: 'fail_open' }),
    row({ entryType: 'outcome' }),
    row({ event: 'session_receipt' }),
    row({ event: 'integrity' }),
    row({ timestamp: 5 }),
    null
  ]
  assert.deepEqual(countToday(rows, '2026-12-05'), { counts: { decisions: 5, asked: 1, stopped: 2 }, reachedEarlierDay: true })
})

test('rows that do not reach back before today leave the day uncovered', () => {
  assert.equal(countToday([row({}), row({})], '2026-12-05').reachedEarlierDay, false)
})
