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
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const SEPARATOR = /[\\/~]/

/**
 * The text as it would be compared: compatibility forms folded (fullwidth letters and slashes
 * become plain ones) and invisible format characters (zero-width spaces, joiners) removed.
 */
export function folded(text: string): string {
  // Invisible characters go first, so one cannot keep a letter and its accent apart.
  return text.replace(/\p{Cf}/gu, '').normalize('NFKC')
}

/** A token of 20 or more letters, digits and underscores that mixes letters and digits. */
function hasLongToken(text: string): boolean {
  for (const token of text.match(/[A-Za-z0-9_]{20,}/g) ?? []) {
    if (/[0-9]/.test(token) && /[A-Za-z]/.test(token)) return true
  }
  return false
}

/** True when the text could carry a path, the person's name or a long id. */
export function looksPersonal(text: string, markers: readonly string[]): boolean {
  const plain = folded(text)
  if (SEPARATOR.test(plain) || LONG_HEX.test(plain) || UUID.test(plain) || hasLongToken(plain)) return true
  // An id split by spaces, dots, colons, dashes or underscores is still an id.
  if (LONG_HEX.test(plain.replace(/[\s._:-]/g, ''))) return true
  const lower = plain.toLowerCase()
  const squeezed = lower.replace(/[\s._-]+/g, '')
  return markers.some((marker) => {
    const mark = folded(marker).toLowerCase()
    const markSqueezed = mark.replace(/[\s._-]+/g, '')
    return lower.includes(mark) || (markSqueezed.length >= 3 && squeezed.includes(markSqueezed))
  })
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
  const whole = value.replace(/\s+/g, ' ').trim()
  // The whole answer is judged before it is shortened, so a cut cannot hide part of an id or name.
  if (!whole || looksPersonal(whole, markers)) return null
  const text = whole.slice(0, max).trim()
  if (!text || !/^[A-Za-z0-9 .,:;'()?!-]+$/.test(text) || /-{2}/.test(text)) return null
  return text
}

/** A workspace name Orca already shows. Anything doubtful becomes a plain word. */
export function safeLabel(value: unknown, markers: readonly string[], fallback = 'a workspace'): string {
  if (typeof value !== 'string') return fallback
  // A name with a separator could be a path, and one with an id or the person's name is not
  // shown: judged on the whole name, folded, before anything is tidied or shortened.
  if (looksPersonal(value, markers)) return fallback
  const whole = folded(value)
    .replace(/[^\p{L}\p{N} ._+@#-]/gu, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
  if (!whole || looksPersonal(whole, markers)) return fallback
  return whole.slice(0, 40).trim()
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
