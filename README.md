# AgentGuard® for Orca

For anyone who runs Claude Code or Codex agents in Orca: stops a runaway agent process and keeps a signed record of what your agents did, inside Orca. It does not just display numbers. It lets you act on them.

- **Needs you first.** When AgentGuard holds a sub-agent launch for your yes, or a session is past its token ceiling, the status bar item and the top of the panel name the workspace (never a path) in one accent colour. The command "AgentGuard: go to the agent that needs you" shows that agent's terminal.
- **Stop a growing process.** The memory watch lists the processes it names (name, size, growing or holding). Press Stop twice, the second time within ten seconds and on the same listing, and the AgentGuard plugin's own stop program asks that one process to quit. The panel never signals a process itself.
- **Check and export the record.** "Check the record" runs the plugin's own check of every signed row in the background (this can take several minutes on a long record) and can be cancelled. "Export the record" writes the plugin's free export file and never replaces a file.

Each agent card also shows its band as the AgentGuard plugin reports it: sub-agents against the limit, tokens against the session ceiling (past it, the plugin's own words: "sub-agents wait for your yes"), signed rows, and what was asked of you.

Screenshots are not included in this first version. Orca can only draw a plugin panel in its desktop window, and this version was built and proven without opening that window. See "What is and is not verified".

## What it needs from AgentGuard

The AgentGuard plugin for Claude Code or Codex, version 0.7.10 or later for the memory watch, 0.7.13 or later for the record check and export. With an older version the panel says "update AgentGuard to 0.7.13" and shows nothing for the record. With none installed it shows the install commands.

The AgentGuard plugin is free for individuals and for organizations where up to ten people use it: https://agentguard.run/try

## The access it asks for, in plain words

It is a full-access ("trusted worker") plugin because it runs AgentGuard's own programs on your computer. Nothing is sent anywhere: the plugin makes no network request.

- **agent:read**: lists the Claude Code and Codex agents Orca is running, with their state and the session id Orca reports, so each agent can be matched to its AgentGuard session. Titles and prompts are never read.
- **workspace:read**: reads the workspace names Orca already shows, so the panel can say which workspace needs you. Paths are never shown.
- **workspace:write**: shows an agent's terminal or workspace when you press "Go to agent" or the status bar item. It is used for nothing else.
- It also runs, with `node`, only these programs from the AgentGuard plugin you installed: `runtime/mod-status.cjs` (read-only status), `runtime/growth-stop.cjs` (the stop, given an opaque id and the shown name, never a process number), `runtime/mcp.cjs` through a small reader of its own (today's counts and the record check), and `runtime/verify.cjs` (the export). It copies one of the plugin's install commands to the clipboard only when you press Copy.
- The export is written to your Downloads folder under a clear name (`agentguard-machine-record-<date>-<time>.json`), only when you press Export, after the plugin verified it. It is made first in a private temporary folder and moved without replacing any file. A real record is far larger than what Orca's save dialog can take from a panel, so the save dialog is not used.

## How agents are matched

By the session id that Orca reports for each agent, and nothing else. When Orca reports none, or AgentGuard has no record of that session, no band is shown for that agent: you see the machine view and a plain note, never a band for the wrong agent.

## What is and is not verified

Verified: the unit and property tests (90 tests, including 1,200 generated hostile answers that must never put a path, a user name, a home folder name or a long id on the panel or the bar), type checking, `orca plugin validate`, `check` and `inspect`, a run of the worker's data function against a real AgentGuard 0.7.13, and the worker running inside a headless Orca runtime and answering the panel's requests with that real data.

Not verified: how the panel and status bar item look in Orca's desktop window, the "go to agent" focus, matching a real running agent to its session (Orca launches Claude Code with permission prompts switched off from the command line, so that run was not done), Codex, and a Stop against a real growing process.

AgentGuard's percent to auto-compact is read by Claude Code itself and is not available to Orca, so it is not shown here. It stays in AgentGuard's own band in Claude Code.

## Where the limits act

The limits act inside Claude Code and Codex, through AgentGuard's hooks there. This plugin shows what they did and passes on your choices. It decides nothing.

Orca's documentation says: "Orca reads each repo's .claude/ and .codex/ configuration. Hooks you already have will run when Orca launches the agent."

Whether that applies to AgentGuard's hooks in agents launched by Orca has not been shown by this plugin.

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
