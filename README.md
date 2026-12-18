<h1 align="center">Tussle</h1>

<p align="center"><strong>Claude Code and Codex in one terminal.</strong><br>
Give them a shared goal, watch them review each other’s work, and settle the calls that need you.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#one-conversation-two-contexts">How it works</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="docs/guide.md">Full guide</a>
</p>

![Animated Tussle demo showing Claude and Codex fixing keyboard navigation, updating the task board and asking the user to settle a review](docs/media/tussle.gif)

<p align="center"><em>18-second simulated session rendered with Tussle’s terminal UI.</em><br>
Still frames &nbsp; <a href="docs/media/chat.png">Chat</a> · <a href="docs/media/board.png">Board</a> · <a href="docs/media/decision.png">Decision</a></p>

## Quick start

You'll need **Node.js 22.13+**, macOS or Linux, and working plan logins for both Claude Code and Codex. Run these commands from the Tussle source checkout.

```sh
npm ci
npm run build
npm link
tussle profiles
```

In a trusted project directory, run `tussle`. Try giving **Both** a specific goal and a way to divide it.

```text
Add keyboard navigation to search. Claude, own the UI. Codex, test what
happens when the results change. Claim tasks and review each other’s work.
```

Press **Ctrl+B** to watch the board. You can keep typing there. When you come back later, run `tussle -c` in the same directory to reopen both sessions.

> **Before you start**  
> In a Git repo with a commit, each agent gets a separate branch and worktree starting at HEAD. Uncommitted changes stay in your original checkout. Without a commit, both agents edit the same files. The header shows which mode you're in, and chat warns you when uncommitted changes are left out. Use `/paths` to see exactly where they’re working and `/preview` to compare each agent’s branch with where it started.

## One conversation, two contexts

**Tab** cycles **Both → Claude → Codex**. You can also address one message without changing the selection.

| You type | What happens |
| --- | --- |
| `@both Find the cause and add a regression test.` | Both receive the prompt immediately. One reports back in chat. |
| `@claude What happens if the list is empty?` | Only Claude receives the question. |
| `@codex Review the commit Claude just sent.` | Codex uses its own session and the shared reference. |
| `!git status` or `!/bin/pwd` | Run directly in your launch directory. Esc stops the command. Neither agent receives it. |
| `/sessions` or ← on an empty input | Search with /, rename with R, or move any session to Trash with D. T opens Trash. |
| `/artifacts` | See shared sources and how many parts each agent opened. |
| `/context` | Compare token usage and see Claude’s breakdown when available. |
| `/handoff codex` | Claude sends Codex a short handoff when both are idle. |

Use `/settings` to give each agent a nickname and color. Type `@` and press Tab to complete a nickname. The original handles still work.

Each agent keeps its own conversation, context meter, model and effort setting. They exchange short notes, paths, task IDs and commit references through a local MCP server. You can follow the exchange in `/comms`. A message sent to Both consumes capacity on both plans.

### When only one agent has a tool

Try `@codex Investigate TEST-42 and compare the ticket with this branch.` If only Claude has the issue tracker, Codex can discover Claude’s tools, request a lookup and continue with the reply. Use `/capabilities` to see connected MCP servers and tools, or `/capabilities jira` to search. Watch requests and replies in `/comms`.

For a joint document review, try `@both Review this document independently, including the screenshots.` The agent with access can share its original MCP result. The other agent reads it in parts on demand. Check `/artifacts` to see what each agent opened. Linked images need a separate fetch.

### Follow the work

![Task board with one open task, two in progress, one in review and one done, plus messages from both agents](docs/media/board.png)

A task has one owner. The other agent reviews it. **Approved** records the review. **Done** means the owner also reported the outcome and satisfied the recorded checklist and dependencies. Press **Enter** on a card for its criteria, artifacts, observations and review history. Press **Esc**, then **U** for untracked work and pending reviews.

The board works without Git or a connected service. Try `@both Compare three travel options and draft an itinerary. Track sources, costs and review as separate tasks.` Tussle can remind idle agents to update the board. These reminders use plan capacity. `/bell` pauses them along with peer messaging.

### Settle a disagreement

If a reviewer asks for changes twice, Tussle interrupts work and puts the decision above your input.

![Decision panel comparing Claude’s proposal with Codex’s objection and offering three clickable choices](docs/media/decision.png)

- **Accept the owner’s work** to approve the review and continue with the completion checks.
- **Request the reviewer’s changes** to send the task back for revision and another review.
- **Give your own instructions** to specify a different fix. You can also type `/resolve Keep focus by item ID. Clear it only if the item disappears.`

Resolving the last disagreement sends the decision to both agents when they’re ready. It doesn’t merge or deploy anything. If you closed Tussle before the decision reached the agents, reopen the pair and type `/continue`.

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
| **Esc** | Interrupt the selected agent or both in chat. |
| **Ctrl+C** | Clear the draft. Press twice with empty input to exit and restore the shell screen. |

Type `/` to browse commands. The [full guide](docs/guide.md) covers [profiles](docs/guide.md#profiles), [session linking](docs/guide.md#sessions), [models and effort](docs/guide.md#controls), [subagents](docs/guide.md#board-and-subagents) and [peer messaging](docs/guide.md#collaboration).

## What runs on your machine

Tussle starts Claude through Anthropic’s Agent SDK and Codex through its app server over stdio. It uses the existing CLI logins. You can select separate profiles with `tussle --claude work --codex regular`. Keep credentials out of `~/.config/tussle/config.json`.

- **Permissions.** Auto starts **on** for both agents, including peer turns. Start with `tussle --no-auto` or use `/auto off` to switch to manual approvals. CLI rules, hooks and external tools may allow actions without a Tussle prompt even with Auto off. Auto can allow commands, file edits and external tools on both user and peer turns. Use Auto only in a workspace you trust.
- **Peer messages.** Communication starts on. `/bell` pauses it and `/resume` enables it. Rate limits recover automatically. Agents can keep using plan capacity while they collaborate.
- **Storage.** Sessions, decisions, worktrees and redacted logs live under `.tussle/` in the launch directory. Treat that folder as private. Claude and Codex still communicate with their respective services. Tussle threads can appear in Codex’s own session list under the same profile.
- **Git.** Git commands follow ordinary shell permissions. Auto can approve pulls, merges and pushes on both user and peer turns.

## Development

```sh
npm run build
npm test
npx tsx checks/composer.ts
```

The tests use fake agents. The terminal check also needs tmux. [Live checks](docs/guide.md#checks) use real plan capacity.

Tussle is an independent project. It is not affiliated with Anthropic or OpenAI.
