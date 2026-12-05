// Finding the installed AgentGuard plugin by folder names, against made-up folder trees.
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { locateHost, locateInstalls, type Probe } from './locate.ts'

const HOME = path.join(path.sep, 'fixture-home')

/** A folder tree given as a list of files; folders are whatever the files imply. */
function tree(files: string[], folders: string[] = []): Probe {
  const all = new Set<string>()
  const fileSet = new Set(files.map((file) => path.join(HOME, file)))
  for (const entry of [...files.map((file) => path.dirname(path.join(HOME, file))), ...folders.map((folder) => path.join(HOME, folder))]) {
    let current = entry
    while (current.length > 1 && !all.has(current)) {
      all.add(current)
      current = path.dirname(current)
    }
  }
  return {
    listFolders: (dir) => [...all].filter((folder) => path.dirname(folder) === dir).map((folder) => path.basename(folder)),
    isFile: (file) => fileSet.has(file),
    isFolder: (dir) => all.has(dir)
  }
}

const runtime = (base: string, names: string[]) => names.map((name) => `${base}/runtime/${name}`)
const ALL = ['mod-status.cjs', 'growth-watch.cjs', 'growth-stop.cjs', 'verify.cjs', 'mcp.cjs']

test('not installed: no cache folder at all', () => {
  const installs = locateInstalls({}, HOME, tree([]))
  assert.deepEqual(installs.map((install) => [install.host, install.installed, install.version]), [['claude-code', false, null], ['codex', false, null]])
})

test('the newest version wins by number, not by spelling', () => {
  const cache = '.claude/plugins/cache/agentguard/agentguard'
  const probe = tree([...runtime(`${cache}/0.7.9`, ALL), ...runtime(`${cache}/0.7.13`, ALL), ...runtime(`${cache}/0.7.2`, ALL), ...runtime(`${cache}/0.4.0`, ['mcp.cjs'])], ['.claude/plugins/data/agentguard-agentguard'])
  const install = locateHost('claude-code', {}, HOME, probe)
  assert.equal(install.version, '0.7.13')
  assert.equal(install.root, path.join(HOME, cache, '0.7.13'))
  assert.equal(install.dataDir, path.join(HOME, '.claude/plugins/data/agentguard-agentguard'))
  assert.deepEqual([install.hasData, install.canStatus, install.canWatch, install.canStop, install.canRecord, install.canRead], [true, true, true, true, true, true])
})

test('installed and never run: no data folder', () => {
  const cache = '.claude/plugins/cache/agentguard/agentguard'
  const install = locateHost('claude-code', {}, HOME, tree(runtime(`${cache}/0.7.13`, ALL)))
  assert.equal(install.installed, true)
  assert.equal(install.hasData, false)
})

test('an older AgentGuard: no status reader, no memory watch, no record tools', () => {
  const cache = '.claude/plugins/cache/agentguard/agentguard'
  const oldest = locateHost('claude-code', {}, HOME, tree(runtime(`${cache}/0.4.0`, ['mcp.cjs'])))
  assert.deepEqual([oldest.installed, oldest.version, oldest.canStatus, oldest.canWatch, oldest.canStop, oldest.canRecord], [true, '0.4.0', false, false, false, false])
  const before = locateHost('claude-code', {}, HOME, tree(runtime(`${cache}/0.7.12`, ALL)))
  assert.deepEqual([before.canStatus, before.canWatch, before.canStop, before.canRecord], [true, true, true, false])
})

test('Codex is found in its own folder, with its own data folder', () => {
  const cache = '.codex/plugins/cache/agentguard/agentguard'
  const installs = locateInstalls({}, HOME, tree(runtime(`${cache}/0.7.13`, ALL), ['.codex/plugins/data/agentguard-agentguard']))
  assert.deepEqual(installs.map((install) => install.installed), [false, true])
  assert.equal(installs[1].dataDir, path.join(HOME, '.codex/plugins/data/agentguard-agentguard'))
})

test('a private marketplace is found, and its data folder carries its name', () => {
  const install = locateHost('claude-code', {}, HOME, tree(runtime('.claude/plugins/cache/acme-tools/agentguard/0.7.13', ALL), ['.claude/plugins/data/agentguard-acme-tools']))
  assert.equal(install.dataDir, path.join(HOME, '.claude/plugins/data/agentguard-acme-tools'))
  assert.equal(install.hasData, true)
})

test('folders that are not versions, and empty marketplaces, are not an install', () => {
  const probe = tree(['.codex/plugins/cache/agentguard/agentguard/local/runtime/mcp.cjs'], ['.codex/plugins/cache/ag-canary-1', '.codex/plugins/cache/openai-curated/other/1.0.0'])
  assert.equal(locateHost('codex', {}, HOME, probe).installed, false)
})

test('the host folders can be moved by their own variables', () => {
  const probe = tree(runtime('elsewhere/plugins/cache/agentguard/agentguard/0.7.13', ALL))
  assert.equal(locateHost('claude-code', { CLAUDE_CONFIG_DIR: path.join(HOME, 'elsewhere') }, HOME, probe).installed, true)
  assert.equal(locateHost('codex', { CODEX_HOME: path.join(HOME, 'elsewhere') }, HOME, probe).installed, true)
})
