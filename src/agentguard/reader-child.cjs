#!/usr/bin/env node
'use strict';
// Runs in a short-lived child process of its own, never inside Orca's worker.
//   node reader-child.cjs <AgentGuard plugin folder> <its data folder> <today|check> [max rows]
// It loads the installed AgentGuard plugin's own read-only reader (runtime/mcp.cjs, createReader)
// and prints ONE line of JSON holding counts and the plugin's own answer. It prints no row, no
// session id, no path and no key. It writes nothing.
const path = require('node:path');

const [root, data, mode, limit] = process.argv.slice(2);
const print = value => process.stdout.write(JSON.stringify(value) + '\n');

// The rule the plugin's own pane uses (runtime/mod-status.cjs, ledgerStatus): a decision row is a
// row whose event is decision, fail_open or fail_closed and that is not an outcome row. It was
// asked of the person when `asked` is set. It was stopped when it was not asked and is a block or
// a fail_closed.
function countToday(rows, day) {
  const counts = {decisions: 0, asked: 0, stopped: 0};
  let reachedEarlierDay = false;
  for (const row of rows) {
    if (!row || typeof row.timestamp !== 'string') continue;
    const rowDay = row.timestamp.slice(0, 10);
    if (rowDay < day) { reachedEarlierDay = true; continue; }
    if (rowDay !== day) continue;
    if (row.entryType === 'outcome' || !['decision', 'fail_open', 'fail_closed'].includes(row.event)) continue;
    counts.decisions++;
    if (row.asked === true) counts.asked++;
    else if (row.action === 'block' || row.event === 'fail_closed') counts.stopped++;
  }
  return {counts, reachedEarlierDay};
}

async function main() {
  if (!root || !data || !['today', 'check'].includes(mode)) return print({v: 1, ok: false, error: 'usage'});
  let reader;
  try { reader = require(path.join(root, 'runtime', 'mcp.cjs')).createReader({dataDir: data}); }
  catch { return print({v: 1, ok: false, mode, error: 'reader_unavailable'}); }
  if (mode === 'check') {
    // The plugin's own check of every ledger on this computer (verify_machine_record): free,
    // offline and read-only. It answers ok or a reason, and never a folder path.
    let answer;
    try { answer = await reader.call('verify_machine_record', {}); }
    catch { return print({v: 1, ok: false, mode, error: 'check_failed'}); }
    return print({v: 1, ok: true, mode, answer});
  }
  if (typeof reader.tail !== 'function') return print({v: 1, ok: false, mode, error: 'reader_too_old'});
  const maxRows = Math.min(20000, Math.max(100, Number(limit) || 4000));
  let read;
  try { read = reader.tail(maxRows); }
  catch { return print({v: 1, ok: false, mode, error: 'ledger_unreadable'}); }
  const day = new Date().toISOString().slice(0, 10);
  const {counts, reachedEarlierDay} = countToday(Array.isArray(read.entries) ? read.entries : [], day);
  // The whole day is covered when the rows read reach back before today, or to the first row.
  print({v: 1, ok: true, mode, day, totalEntries: read.totalEntries, covered: reachedEarlierDay || read.complete === true, ...counts});
}

if (require.main === module) main().catch(() => print({v: 1, ok: false, mode, error: 'failed'}));
module.exports = {countToday};
