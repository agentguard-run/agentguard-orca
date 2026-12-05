// Fixed words and numbers. The install commands are the AgentGuard plugin's own, character for
// character (its README, "Install in Claude Code" and "Install in Codex").
import type { CopyTarget } from './protocol.ts'

export const INSTALL_COMMANDS: Record<CopyTarget, string> = {
  'claude-marketplace': 'claude plugin marketplace add agentguard-run/agentguard-codex-plugin',
  'claude-install': 'claude plugin install agentguard@agentguard',
  'codex-marketplace': 'codex plugin marketplace add agentguard-run/agentguard-codex-plugin',
  'codex-install': 'codex plugin add agentguard@agentguard',
  'codex-dependencies': 'cd ~/.codex/plugins/cache/agentguard/agentguard/*/ && npm ci'
}

/** Orca's own sentence about hooks, quoted as Orca's. */
export const ORCA_HOOKS_SENTENCE =
  'Orca reads each repo\'s .claude/ and .codex/ configuration. Hooks you already have will run when Orca launches the agent.'

export const TRY_URL = 'https://agentguard.run/try'

/** A status read for the bar may take this long, and no longer. */
export const BAR_CALL_MS = 2000
/** A read only the open panel asks for may take this long. */
export const PANEL_CALL_MS = 5000
/** The bar is refreshed this often. Never faster than every 15 seconds. */
export const REFRESH_MS = 20_000
/** An agent status event may bring the next refresh forward, but never closer than this (no read is ever started faster than every 15 seconds). */
export const MIN_GAP_MS = 15_000
/** The panel counts as open for this long after it last asked. */
export const PANEL_LEASE_MS = 45_000
/** Today's counts are read again at most this often. */
export const TODAY_EVERY_MS = 60_000
/** A second press of Stop sends only within this window after the first. */
export const STOP_ARM_MS = 10_000
/** The second press of a Stop counts only a second or more after the first. */
export const STOP_MIN_GAP_MS = 1_000
/** A list older than this cannot be acted on. */
export const STALE_MS = 45_000
/** The plugin's own stop program waits six seconds for its worker; it gets ten here, as in its pane. */
export const STOP_CALL_MS = 10_000
/** A check or an export of a long record can take minutes. It is ended after this long. */
export const JOB_LIMIT_MS = 45 * 60_000
/** At most this many agents get a band per refresh. */
export const MAX_AGENTS = 6
/** The session name used for a read that is about the machine, not a session. */
export const MACHINE_SESSION = 'orca-machine-view'
