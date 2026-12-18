<h1 align="center"><img src="docs/media/logo.svg" alt="Tussle" width="384" height="96"></h1>

<p align="center"><strong>Claude Code, Codex and Antigravity CLI in one terminal.</strong><br>
Give them a shared goal, watch them review each other’s work, and settle the calls that need you.</p>

<p align="center">
  <a href="https://github.com/hillock-tech/tussle/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/hillock-tech/tussle/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Node.js 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-3c873a">
  <img alt="macOS and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555">
</p>

<p align="center">
  <a href="https://hillock-tech.github.io/tussle/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#one-conversation-separate-contexts">How it works</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="docs/guide.md">Full guide</a>
</p>

![Animated Tussle demo showing Claude, Codex and Antigravity fixing keyboard navigation, updating the task board and asking the user to settle a review](docs/media/tussle.gif)

<p align="center"><em>18-second simulated session rendered with Tussle’s terminal UI.</em><br>
Still frames &nbsp; <a href="docs/media/chat.png">Chat</a> · <a href="docs/media/board.png">Board</a> · <a href="docs/media/decision.png">Decision</a></p>

**Tussle is for developers who already use Claude Code, Codex or Antigravity CLI** and want a second opinion built into the work: one agent builds, another reviews, and you only step in when they disagree. Run any two, or all three.

- **One prompt, up to three agents.** Send to All, or address one with `@claude`, `@codex` or `@agy`. One agent reports back, so you read one answer.
- **A shared task board.** Every task has an owner, a checklist and an independent reviewer. Done means reviewed and verified.
- **Shared folder or separate branches.** Share one folder by default or use <code>tussle --worktree</code> for separate Git branches. `/preview` shows each diff and whether the branches merge cleanly.
- **You settle disagreements.** After two rounds of requested changes, Tussle stops and asks you to decide.
- **Pick up where you left off.** `tussle -c` reopens every agent's conversation, the board and the decisions.

## Quick start

On macOS or Linux, install **Node.js 22.13+** and Git. Install at least two of Claude Code, Codex and Antigravity CLI (`agy`), and sign in to each with your subscription. Antigravity needs a Google login. Tussle doesn't support API key logins.

Install [Tussle from npm](https://www.npmjs.com/package/tussle) and check your agent profiles.

```sh
npm install -g tussle
tussle profiles
```

`tussle profiles` lists each agent's binary, version and login. A session starts with every agent that has a verified plan login, as long as there are at least two.

Run `tussle` in a trusted project directory. Auto approvals are on by default. Use `tussle --no-auto` to review requests manually. To upgrade later, run `npm install -g tussle@latest`.

In your shell, run `tussle --help` (or `tussle -h`) for launch options, `tussle profiles --help` for sign-in checks and `tussle profiles add --help` for setup. In chat, type `/help` for session commands.

Try giving **All** a specific goal and a way to divide it.

```text
Add keyboard navigation to search. Claude, own the UI. Codex, test what
happens when the results change. Antigravity, check screen reader focus.
Claim tasks and review each other’s work.
```

Press **Ctrl+B** to watch the board. Press **I** or **Ctrl+B** to return to chat and write a message. When you come back later, run `tussle -c` in the same directory to reopen the session.

> **Before you start**  
> Every agent edits your current files, including uncommitted changes. Coordinate who edits each file. To isolate their edits, run `tussle --worktree` in a Git repo with a commit. Each agent gets its own branch starting at HEAD. Use `/paths` to see their directories. Resuming a session preserves its original workspace.

## One conversation, separate contexts

**Tab** cycles **All → Claude → Codex → Antigravity**. You can also address one message without changing the selection.

| You type | What happens |
| --- | --- |
| `@all Find the cause and add a regression test.` | Every active agent receives the prompt immediately. One reports back in chat. |
| `@claude What happens if the list is empty?` | Only Claude receives the question. |
| `@codex Review the commit Claude just sent.` | Codex uses its own session and the shared reference. |
| `@agy Check the empty state.` | Only Antigravity receives it. `@antigravity` works too. |
| `!git status` or `!/bin/pwd` | Run directly in your launch directory. Esc stops the command. No agent receives it. |
| `/sessions` or ← on an empty input | Search with /, rename with R, or move any session to Trash with D. T opens Trash. |
| `/artifacts` | See shared sources and how many parts each agent opened. |
| `/context` | Compare token usage and see Claude’s breakdown when available. |
| `/handoff codex` | The selected agent sends Codex a short handoff when every agent is idle. |

Use `/settings` to give each agent a nickname and color, or to turn an agent on or off. Saving applies right away: an agent you turn off stops its turn, and its open tasks go back to the board or to the next active agent. At least two agents stay on. Agents that aren't installed show as **Unavailable**. Type `@` and press Tab to complete a nickname. The original handles still work.

Each agent keeps its own conversation, context meter, model and effort setting. They exchange short notes, paths, task IDs and commit references through a local MCP server. Chat shows task names instead of IDs. You can follow the exchange in `/comms`. A message sent to All consumes capacity on every active agent's plan.

### When only one agent has a tool

Try `@codex Investigate TEST-42 and compare the ticket with this branch.` If only Claude has the issue tracker, the other agents can discover Claude’s tools, request a lookup and continue with the reply. Use `/capabilities` to see connected MCP servers and tools, or `/capabilities jira` to search. Watch requests and replies in `/comms`.

For a joint document review, try `@all Review this document independently, including the screenshots.` The agent with access can share its original MCP result. The other agents read it in parts on demand. Check `/artifacts` to see what each agent opened. Linked images need a separate fetch.

### Follow the work

![Task board with one open task, two in progress, one in review and one done, plus messages from all three agents](docs/media/board.png)

A task has one owner. The next active agent reviews it, and any other agent can approve or request changes. **Approved** records the review. **Done** means the owner also reported the outcome and satisfied the recorded checklist and dependencies. Press **Enter** on a card for its criteria, artifacts, observations and review history. Press **Esc**, then **U** to see what triggered each agent’s recent actions and which reviews are pending.

The board works without Git or a connected service. Try `@all Compare three travel options and draft an itinerary. Track sources, costs and review as separate tasks.` Tussle can remind idle agents to update the board. These reminders use plan capacity. `/bell` pauses them along with peer messaging.

### Settle a disagreement

If a reviewer asks for changes twice, Tussle interrupts work and puts the decision above your input.

![Decision panel comparing Claude’s proposal with Codex’s objection and offering three clickable choices](docs/media/decision.png)

- **Accept the owner’s work** to approve the review and continue with the completion checks.
- **Request the reviewer’s changes** to send the task back for revision and another review.
- **Give your own instructions** to specify a different fix. You can also type `/resolve Keep focus by item ID. Clear it only if the item disappears.`

Resolving the last disagreement sends the decision to every agent when they’re ready. It doesn’t merge or deploy anything. If you closed Tussle before the decision reached the agents, reopen the session and type `/continue`.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| **Tab** / **Shift+Tab** | Cycle recipients. Tab completes an open suggestion. |
| **↑** / **↓** | Recall sent messages in chat. Return to the newest position to restore your draft. |
| **←** on empty input | Open saved sessions. |
| **Ctrl+B** | Switch between chat and the task board. |
| **Ctrl+F** · **Ctrl+T** · **Ctrl+G** | Find text, jump to the top, or return to the latest message. |
| **Wheel** / **PgUp** / **PgDn** | Scroll without moving your draft. |
| **Ctrl+Y** / **Ctrl+N** | Allow or deny the current tool request. |
| **Esc** | Interrupt the selected agent, or every agent when All is selected. |
| **Ctrl+C** | Clear the draft. Press twice with empty input to exit and restore the shell screen. |

Type `/` to browse commands. The [full guide](docs/guide.md) covers [profiles](docs/guide.md#profiles), [session linking](docs/guide.md#sessions), [models and effort](docs/guide.md#controls), [subagents](docs/guide.md#board-and-subagents) and [peer messaging](docs/guide.md#collaboration).

## What runs on your machine

Tussle starts Claude through Anthropic’s Agent SDK, Codex through its app server and Antigravity through `agy acp`, all over stdio. It uses the existing CLI logins. You can select separate profiles with `tussle --claude work --codex regular --antigravity regular`. Keep credentials out of `~/.config/tussle/config.json`.

- **Permissions.** Auto starts **on** for every agent, including peer turns. Start with `tussle --no-auto` or use `/auto off` to switch to manual approvals. CLI rules, hooks and external tools may allow actions without a Tussle prompt even with Auto off. Auto can allow commands, file edits and external tools on user and peer turns. Use Auto only in a workspace you trust.
- **Peer messages.** Communication starts on. `/bell` pauses it and `/resume` enables it. Rate limits recover automatically. Agents can keep using plan capacity while they collaborate.
- **Storage.** Sessions, decisions, worktrees and redacted logs live under `.tussle/` in the launch directory. Treat that folder as private. Each agent still communicates with its own service. Tussle threads can appear in Codex’s own session list under the same profile.
- **Git.** Git commands follow ordinary shell permissions. Auto can approve pulls, merges and pushes on user and peer turns.

## Troubleshooting

**“needs a verified plan login.”** Run `tussle profiles` to see which agent is missing a login. Sign in with that agent's own CLI, then run `tussle` again. API keys don't count. A session still starts without one agent if two others are signed in.

**The agents edit the same files.** This is the default. Use `tussle -w` for a new session with separate worktrees. The session picker labels each session Shared or Worktrees.

**An agent can't see my latest edits.** Check `/paths`. Separate worktrees start at your last commit. Run `tussle` to start a new session in the launch checkout.

**Agents stopped talking to each other.** Messaging is paused. Type `/resume`. `/bell` pauses it again.

**Antigravity doesn't join.** Install `agy` and sign in with your Google account. Check `/settings`: it may be turned off, or **Unavailable** if `agy` isn't on your PATH. Turning it on adds it to the current session.

**A task is stuck in review.** Press **Ctrl+B**, then **Esc** and **U** to see pending reviews. `/reconcile` asks idle agents to check the board.

**“Open tussle in an interactive terminal.”** Tussle needs a TTY. Run it directly in your terminal, not through a pipe or a script.

## Contributing

To work on Tussle itself, build from source.

```sh
git clone https://github.com/hillock-tech/tussle.git
cd tussle
npm ci
npm test        # typechecks src, tests and checks, then runs the tests
npm run build
npx tsx checks/composer.ts
```

The tests use fake agents and don't use plan capacity. The terminal check also needs tmux. [Live checks](docs/guide.md#checks) use real plan capacity, so run them only when you change an agent adapter. CI runs `npm test`, the build and a package dry run on macOS and Linux for each push to main and each pull request.

Please open an issue before a large change. Keep pull requests to one change with a test.

## License

Tussle is released under the [MIT License](LICENSE). Copyright (c) 2026 Hillock Tech.

Tussle is an independent project. It is not affiliated with Anthropic, OpenAI or Google.
