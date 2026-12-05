// Every string that reaches the panel, the status bar or a log goes through one of these.
// Nothing about a person may pass: no path, no user name, no home folder name, no long id.
import os from 'node:os'
import path from 'node:path'

/** Names that identify the person on this machine, lower case, three characters or more. */
export function personMarkers(
  userName: string | null = readUserName(),
  home: string | null = readHome()
): string[] {
  const markers = new Set<string>()
  for (const value of [userName, home ? path.basename(home) : null]) {
    if (typeof value === 'string' && value.trim().length >= 3) markers.add(value.trim().toLowerCase())
  }
  return [...markers]
}

function readUserName(): string | null {
  try {
    return os.userInfo().username
  } catch {
    return null
  }
}

function readHome(): string | null {
  try {
    return os.homedir()
  } catch {
    return null
  }
}

const LONG_HEX = /[a-f0-9]{32,}/i
const SEPARATOR = /[\\/~]/

/** True when the text could carry a path, the person's name or a long id. */
export function looksPersonal(text: string, markers: readonly string[]): boolean {
  if (SEPARATOR.test(text) || LONG_HEX.test(text)) return true
  const lower = text.toLowerCase()
  return markers.some((marker) => lower.includes(marker))
}

/** A process name exactly as the plugin lists it (its own short name), or null. */
export function safeName(value: unknown, markers: readonly string[]): string | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._@+ -]{1,90}$/.test(value)) return null
  // The name is passed back to the plugin's stop program exactly as listed, so it is never
  // altered here: a name that would need tidying is left off the list instead.
  if (value !== value.trim() || / {2}/.test(value) || /-{2}/.test(value)) return null
  return looksPersonal(value, markers) ? null : value
}

/** A sentence the plugin answered with (a stop reason, for example), or null. */
export function safeWords(value: unknown, markers: readonly string[], max = 200): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim().slice(0, max)
  if (!text || !/^[A-Za-z0-9 .,:;'()?!-]+$/.test(text) || /-{2}/.test(text)) return null
  return looksPersonal(text, markers) ? null : text
}

/** A workspace name Orca already shows. Anything doubtful becomes a plain word. */
export function safeLabel(value: unknown, markers: readonly string[], fallback = 'a workspace'): string {
  if (typeof value !== 'string') return fallback
  // A name with a separator could be a path: it is not shown at all.
  if (SEPARATOR.test(value) || LONG_HEX.test(value)) return fallback
  const text = value
    .replace(/[^\p{L}\p{N} ._+@#-]/gu, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim()
  if (!text || looksPersonal(text, markers)) return fallback
  return text
}

/** A plugin version such as 0.7.13, or null. */
export function safeVersion(value: unknown): string | null {
  return typeof value === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value) ? value : null
}

/** A whole, finite count that is not negative, or null. */
export function safeCount(value: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max
    ? Math.floor(value)
    : null
}

/** Compares two versions; negative when a is older than b. Both must be plain x.y.z. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}
