// Hostile input for the tests: values that carry a path, a user name, a home folder name or a
// long id, placed anywhere in an answer, and the check that none of it reaches what is shown.
import { assert } from 'orca/testing'
import type { PanelModel } from '../protocol.ts'
import { MARKERS } from './fixtures.ts'

export function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]
  return { next, pick }
}

const HEX = '0123456789abcdef'
export function nasty(random: ReturnType<typeof generator>): unknown {
  const hex = (length: number) => Array.from({ length }, () => random.pick([...HEX])).join('')
  const word = () => random.pick(['node', 'server.js', 'python3', 'build', 'riverstone', 'Riverstone', 'sample-home', 'SAMPLE-HOME', 'Users', 'home', 'x'])
  return random.pick([
    () => '/Users/riverstone/dev/' + word() + '/secret.txt',
    () => '/home/sample-home/.ssh/id_ed25519',
    () => 'C:\\Users\\riverstone\\AppData\\' + word(),
    () => '~/' + word(),
    () => 'node /Users/riverstone/app/' + word(),
    () => word() + '/' + word(),
    () => 'Users/' + word(),
    () => 'riverstone',
    () => 'the Riverstone laptop',
    () => word() + ' sample-home ' + word(),
    () => hex(32),
    () => hex(64),
    () => 'session ' + hex(40).toUpperCase(),
    () => word() + ' ' + word(),
    () => word(),
    () => 'file:///Users/riverstone/x',
    () => 'https://example.com/' + hex(8),
    () => '../'.repeat(3) + word(),
    () => word() + '\n/Users/riverstone',
    () => '',
    () => null,
    () => 42,
    () => -1,
    () => Number.NaN,
    () => true,
    () => [word(), '/Users/riverstone'],
    () => ({ path: '/Users/riverstone', name: 'riverstone' })
  ])()
}

/** A copy of the value with some of its fields, at any depth, replaced by hostile values. */
export function poison(value: unknown, random: ReturnType<typeof generator>, rate: number): unknown {
  if (random.next() < rate) return nasty(random)
  if (Array.isArray(value)) return value.map((item) => poison(item, random, rate))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[random.next() < rate / 4 ? String(nasty(random)) : key] = poison(item, random, rate)
    return out
  }
  return value
}

export function strings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') found.push(value)
  else if (Array.isArray(value)) for (const item of value) strings(item, found)
  else if (value !== null && typeof value === 'object') for (const [key, item] of Object.entries(value)) { found.push(key); strings(item, found) }
  return found
}

/** A path separator, "Users" before one, a home folder or user name, or an id of 32 or more hex characters. */
export const FORBIDDEN = [/[\\/~]/, /users[\\/:]/i, /[a-f0-9]{32,}/i, ...MARKERS.map((marker) => new RegExp(marker, 'i'))]
export function assertNothingPersonal(model: PanelModel, label: string): void {
  for (const text of strings(model)) {
    for (const pattern of FORBIDDEN) assert.ok(!pattern.test(text), `${label}: ${JSON.stringify(text)} matches ${pattern}`)
  }
}
