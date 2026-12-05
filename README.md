# AgentGuard® for Orca

For anyone who runs Claude Code or Codex agents in Orca: shows each agent's AgentGuard limits, asks a runaway process to quit when you press Stop twice, and checks and exports the signed record AgentGuard keeps of what your agents did. It does not just display numbers. It lets you act on them.

- **Needs you first.** When AgentGuard holds a sub-agent launch for your yes, or a session is past its token ceiling, the status bar item and the top of the panel name the workspace (never a path) in one accent colour. The command "AgentGuard: go to the agent that needs you" shows that agent's terminal.
- **Stop a growing process.** The memory watch lists the processes it names (name, process number, size, growing or holding). Press Stop twice, the second time at least a second and at most ten seconds after the first, on the same listing, and the AgentGuard plugin's own stop program asks that one process to quit. Nothing stronger is sent: if it stays, close it yourself. The panel never signals a process itself.
- **Check and export the record.** "Check the record" runs the plugin's own check of every signed row in the background (this can take several minutes on a long record) and can be cancelled. "Export the record" writes the plugin's free export file and never replaces a file.

Each agent card also shows its band as the AgentGuard plugin reports it: sub-agents against the limit, tokens against the session ceiling (past it, the plugin's own words: "sub-agents wait for your yes"), signed rows, and what was asked of you.

![The AgentGuard panel in Orca with a Claude Code agent Orca launched: its sub-agent and token limits, one signed row, matched by the session id Orca reports](media/panel-agent.png)

![The AgentGuard status bar item in Orca: memory free and signed rows](media/status-bar.png)

Real captures from Orca 1.4.291 on Dec 5 2026, with AgentGuard 0.7.14 for Claude Code.

## What it needs from AgentGuard

The AgentGuard plugin for Claude Code or Codex, version 0.7.10 or later for the memory watch, 0.7.13 or later for the record check and export. With an older version the panel says "update AgentGuard to 0.7.13" and shows nothing for the record. With none installed it shows the install commands.

The AgentGuard plugin is free for individuals and for organizations where up to ten people use it: https://agentguard.run/try

## The access it asks for, in plain words

It is a full-access ("trusted worker") plugin because it runs AgentGuard's own programs on your computer. Nothing is sent anywhere: the plugin makes no network request.

- **agent:read**: lists the Claude Code and Codex agents Orca is running, with their state and the session id Orca reports, so each agent can be matched to its AgentGuard session. Titles and prompts are never read.
- **workspace:read**: reads the workspace names Orca already shows, so the panel can say which workspace needs you. Paths are never shown.
- **workspace:write**: shows an agent's terminal or workspace when you press "Go to agent" or the status bar item. It is used for nothing else.
- It also runs, with `node`, only these programs from the AgentGuard plugin you installed: `runtime/mod-status.cjs` (read-only status), `runtime/growth-stop.cjs` (the stop, given an opaque id and the shown name, never a process number), `runtime/mcp.cjs` through a small reader of its own (today's counts and the record check), and `runtime/verify.cjs` (the export). It copies one of the plugin's install commands to the clipboard only when you press Copy, with the system's own clipboard program (`/usr/bin/pbcopy` on macOS, `clip.exe` in the Windows system folder, `wl-copy` or `xclip` on Linux).
- The export is written to your Downloads folder under a clear name (`agentguard-machine-record-<date>-<time>.json`), only when you press Export, after the plugin verified it. It is made first in a private temporary folder and moved without replacing any file. A real record is far larger than what Orca's save dialog can take from a panel, so the save dialog is not used.

## How agents are matched

By the session id that Orca reports for each agent, and nothing else. When Orca reports none, or AgentGuard has no record of that session, no band is shown for that agent: you see the machine view and a plain note, never a band for the wrong agent.

## What is and is not verified

Verified: the unit and property tests (102 tests, including 1,200 generated hostile answers that must never put a path, a user name, a home folder name or a long id on the panel or the bar), type checking, `orca plugin validate`, `check` and `inspect`, the panel and the status bar item in Orca's desktop window with real data, and one real agent: a Claude Code chat started in Orca ran one shell command, AgentGuard's hook in that agent signed the decision, and the panel matched the agent to its AgentGuard session by the session id Orca reported and showed its limits and that one signed row.

Not verified: the "go to agent" focus, Codex (not installed on the test machine), and a Stop against a real growing process.

AgentGuard's percent to auto-compact is read by Claude Code itself and is not available to Orca, so it is not shown here. It stays in AgentGuard's own band in Claude Code.

## Where the limits act

The limits act inside Claude Code and Codex, through AgentGuard's hooks there. This plugin shows what they did and passes on your choices. It decides nothing.

Orca's documentation says: "Orca reads each repo's .claude/ and .codex/ configuration. Hooks you already have will run when Orca launches the agent."

On Dec 5 2026 a Claude Code agent launched from Orca's chat ran a shell command and AgentGuard signed that decision in the agent, so AgentGuard's hooks ran there. Codex agents launched by Orca have not been tried.

## Next

When Orca ships the planned hooks contribution point, AgentGuard can apply the same limits and signed record to every agent Orca launches.

## Develop

```sh
orca plugin types .
orca plugin test .
orca plugin validate .
orca plugin check .
```

## License

MIT, see LICENSE. AgentGuard® is a registered trademark of Dunecrest Ventures Inc.; the MIT license covers this code, not the name. This is a plugin for Orca. Orca did not make it and does not endorse it.
