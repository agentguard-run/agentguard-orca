// Finds the AgentGuard plugin installed for Claude Code and for Codex by reading folder names.
// Both hosts keep a plugin at <host folder>/plugins/cache/<marketplace>/agentguard/<version>/ and
// its data at <host folder>/plugins/data/agentguard-<marketplace>/ (the AgentGuard plugin's own
// runtime/mod-status.cjs and runtime/mcp-legacy.cjs use the same layout). Nothing is opened here
// except folder listings and "does this file exist".
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compareVersions, safeVersion } from '../model/safe-text.ts'

export type HostId = 'claude-code' | 'codex'

/** What one host has installed. Paths stay inside the worker and never reach the panel. */
export type Install = {
  host: HostId
  installed: boolean
  version: string | null
  root: string | null
  dataDir: string | null
  hasData: boolean
  /** runtime/mod-status.cjs: the plugin's read-only status program. */
  canStatus: boolean
  /** runtime/growth-watch.cjs: the memory watch (AgentGuard 0.7.10 and later). */
  canWatch: boolean
  /** runtime/growth-stop.cjs: the plugin's own stop program. */
  canStop: boolean
  /** AgentGuard 0.7.13 or later with runtime/verify.cjs: the machine check and the file export. */
  canRecord: boolean
  /** runtime/mcp.cjs: the read-only reader. */
  canRead: boolean
}

export type Probe = {
  listFolders(dir: string): string[]
  isFile(file: string): boolean
  isFolder(dir: string): boolean
}

export const realProbe: Probe = {
  listFolders(dir) {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    } catch {
      return []
    }
  },
  isFile(file) {
    try {
      return fs.statSync(file).isFile()
    } catch {
      return false
    }
  },
  isFolder(dir) {
    try {
      return fs.statSync(dir).isDirectory()
    } catch {
      return false
    }
  }
}

export const RECORD_SINCE = '0.7.13'

export function hostFolder(host: HostId, env: NodeJS.ProcessEnv, home: string): string {
  if (host === 'claude-code') return env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')
  return env.CODEX_HOME || path.join(home, '.codex')
}

function notInstalled(host: HostId): Install {
  return {
    host,
    installed: false,
    version: null,
    root: null,
    dataDir: null,
    hasData: false,
    canStatus: false,
    canWatch: false,
    canStop: false,
    canRecord: false,
    canRead: false
  }
}

/** The newest installed version of one host, by folder name. */
export function locateHost(
  host: HostId,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  probe: Probe = realProbe
): Install {
  const plugins = path.join(hostFolder(host, env, home), 'plugins')
  const cache = path.join(plugins, 'cache')
  let best: { marketplace: string; version: string } | null = null
  for (const marketplace of probe.listFolders(cache)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(marketplace)) continue
    for (const name of probe.listFolders(path.join(cache, marketplace, 'agentguard'))) {
      const version = safeVersion(name)
      if (!version) continue
      const newer = !best || compareVersions(version, best.version) > 0
      // The same version in two marketplaces: the public one, named agentguard, is preferred.
      const sameButPublic =
        best !== null && compareVersions(version, best.version) === 0 && marketplace === 'agentguard'
      if (newer || sameButPublic) best = { marketplace, version }
    }
  }
  if (!best) return notInstalled(host)
  const root = path.join(cache, best.marketplace, 'agentguard', best.version)
  const dataDir = path.join(plugins, 'data', `agentguard-${best.marketplace}`)
  const has = (name: string) => probe.isFile(path.join(root, 'runtime', name))
  const canRead = has('mcp.cjs')
  return {
    host,
    installed: true,
    version: best.version,
    root,
    dataDir,
    hasData: probe.isFolder(dataDir),
    canStatus: has('mod-status.cjs'),
    canWatch: has('growth-watch.cjs'),
    canStop: has('growth-stop.cjs'),
    canRecord: canRead && has('verify.cjs') && compareVersions(best.version, RECORD_SINCE) >= 0,
    canRead
  }
}

export function locateInstalls(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  probe: Probe = realProbe
): Install[] {
  return [locateHost('claude-code', env, home, probe), locateHost('codex', env, home, probe)]
}
