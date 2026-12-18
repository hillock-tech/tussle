<h1 align="center"><img src="docs/media/logo.svg" alt="Tussle" width="384" height="96"></h1>

<p align="center"><strong>You already pay for these agents. Why aren’t they working together?</strong><br>
Tussle puts Claude Code, Codex and Antigravity CLI in one terminal conversation.<br>
They divide the work and review each other’s changes. You settle what they can’t agree on.</p>

<p align="center"><code>npm install -g tussle</code> · Open source · Uses your existing CLI logins</p>

<p align="center">
  <a href="https://github.com/hillock-tech/tussle/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/hillock-tech/tussle/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Node.js 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-3c873a">
  <img alt="macOS and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555">
</p>

<p align="center">
  <a href="https://hillock-tech.github.io/tussle/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#one-conversation-separate-contexts">How it works</a> ·
  <a href="#what-runs-on-your-machine">Privacy and permissions</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="docs/guide.md">Full guide</a>
</p>

![Animated Tussle demo showing Claude, Codex and Antigravity fixing keyboard navigation, updating the task board and asking the user to settle a review](docs/media/tussle.gif)

<p align="center"><em>18-second simulated session rendered with Tussle’s terminal UI.</em><br>
Still frames &nbsp; <a href="docs/media/chat.png">Chat</a> · <a href="docs/media/board.png">Board</a> · <a href="docs/media/decision.png">Decision</a></p>

**Should pressing ↓ on the last search result wrap to the first?** In the demo, Claude implements wrapping. Codex argues that jumping to the top would surprise keyboard users. Antigravity checks what happens to focus when the list shrinks. After two rounds of requested changes, Tussle puts both proposals in front of you.

You can [make the call](#settle-a-disagreement) without copying messages between terminals. Tussle sends your decision back to the team so work can continue.

## Why Tussle?

If you use two agents today, you probably carry messages between them: paste the diff, paste the objection, paste the reply. Tussle gives them a direct channel and a shared task board.

- **No permanent lead.** Any agent can own a task, and another agent has to review it. On a shared prompt, one agent reports back, and that role normally rotates.
- **A different model checks the work.** Codex can review what Claude wrote, and the reverse. The [board](#follow-the-work) keeps the checklist, evidence and review history.
- **You break ties.** After two rejected reviews, work stops and you see both positions.
- **Agents share what they can reach.** If only one has your issue tracker connected, the others can [ask it for a lookup](#when-only-one-agent-has-a-tool).
- **You can pick it up tomorrow.** `tussle -c` reopens each agent’s conversation with the board and decisions.

## Quick start

You need macOS or Linux, **Node.js 22.13+** and at least two of Claude Code, Codex and Antigravity CLI (`agy`). Sign in through each CLI with your subscription, or a Google login for Antigravity. Tussle doesn’t support API key logins.

Open a terminal in a project you trust, then run:

```sh
npm install -g tussle
tussle profiles      # at least two agents should show a login
tussle --no-auto     # ask before actions that need approval
```

> [!IMPORTANT]
> **Plain `tussle` starts with Auto approvals on, including for work one agent requests from another.** Agents share your current folder and can edit uncommitted files. Start with `--no-auto` until you trust the setup. [Native permissions still apply.](#what-runs-on-your-machine)

| Command | What opens |
| --- | --- |
| `tussle` | A fresh session with Auto on |
| `tussle -w` | A fresh session with a separate Git worktree per agent, starting at committed HEAD. Needs a Git repo with a commit. |
| `tussle -c` | The most recent session in this folder, with its original workspace |
| `tussle --resume` | The session picker |

Auto is on again each time you start Tussle, including with `-c`. To resume with manual approvals, run `tussle -c --no-auto`. The flag works with the other commands too.

In your shell, run `tussle --help` (or `tussle -h`) for launch options, `tussle profiles --help` for sign-in checks and `tussle profiles add --help` for setup. In chat, type `/help` for session commands.

### Try a peer review

If your project has search, try this prompt. Otherwise, substitute a bug you want to fix. `@all` uses capacity on every active agent’s plan.

```text
@all Fix keyboard navigation when filtering search results. Have one
agent reproduce the bug and own the fix. Have another review the change
and test what happens when the highlighted result disappears. Tell me
what you verified and which behavior still needs a decision.
```

The agents decide how to split it, so runs differ. Here’s how one might go:

1. Claude claims the fix and asks Codex to reproduce the failure.
2. Codex replies that filtering a long list leaves the selection outside the new results.
3. Claude makes the change, adds a test and submits the task with its evidence.
4. Codex reviews it and asks for a change. Claude revises and resubmits.
5. Codex approves. Claude confirms the checklist and closes the task.
6. One agent tells you what changed, what was verified and what’s still open.

Press **Ctrl+B** to watch the board and **I** to return to chat. In worktree mode, `/preview` shows each agent’s changes and checks whether the committed branches merge cleanly.

## One conversation, separate contexts

```text
                     You
                      │  one conversation, one public answer
            ┌─────────┴─────────┐
            │      Tussle       │  task board · messages · decisions
            └─┬───────┬───────┬─┘
              │       │       │
         Claude ◄─► Codex ◄─► Antigravity
              ▲                 ▲
              └─────────────────┘
       each with its own login, context, model and tools
```

**You see one conversation. Each agent keeps its own session.** Tussle runs the installed CLIs and passes short notes and references between them through a local MCP server. Type `/comms` to read that exchange. Peer messages, tool activity, approvals and errors stay visible.

Press **Tab** to choose who gets your next message, or start it with a mention.

| You type | What happens |
| --- | --- |
| `@all Find the cause and add a regression test.` | Every active agent receives it. One reports back. |
| `@claude What happens if the list is empty?` | Only Claude receives it. `@codex` and `@agy` work the same way. |
| `!git status` | Runs in your launch directory. No agent sees it. |
| `/settings` | Turn agents on or off and change their names and colors. At least two stay on. |

### When only one agent has a tool

Try `@codex Investigate TEST-42 and compare the ticket with this branch.` If only Claude has the issue tracker connected, Codex can find that out, ask Claude for the lookup and continue with the reply. `/capabilities` lists every agent’s connected MCP servers and tools.

For a joint document review, try `@all Review this document independently, including the screenshots.` The agent with access can share its original MCP result. The other agents read it in parts on demand. Check `/artifacts` to see what each agent opened. Linked images need a separate fetch.

### Follow the work

![Task board with one open task, two in progress, one in review and one done, plus messages from all three agents](docs/media/board.png)

A task has one owner. The next active agent reviews it, and any other agent can approve or request changes. **Approved** records the review. **Done** means the owner also reported the outcome and satisfied the recorded checklist and dependencies. Press **Enter** on a card for its criteria, artifacts, observations and review history. Press **Esc**, then **U** to see what triggered each agent’s recent actions and which reviews are pending.

Agents can request only the cards that changed since their last read. In a [scripted benchmark](docs/board-benchmark.md), incremental reads moved 70–74% fewer board-read bytes on a ten-card board and more bytes on an empty one. The test calls no model and measures neither token costs nor task quality.

### Settle a disagreement

After two rounds of requested changes, Tussle pauses work and shows the owner’s proposal alongside the reviewer’s objection. In the demo, you decide what the arrow keys should do at the ends of the list.

![Decision panel comparing Claude’s proposal with Codex’s objection and offering three clickable choices](docs/media/decision.png)

- **Accept the owner’s work** to approve the review and continue with the completion checks.
- **Request the reviewer’s changes** to send the task back for revision and another review.
- **Give your own instructions** to specify a different fix. You can also type `/resolve Stop at the last item. Add a regression test for pressing Down twice there.`

Resolving the last disagreement sends the decision to every agent when they’re ready. It doesn’t merge or deploy anything. If you closed Tussle before the decision reached the agents, reopen the session and type `/continue`.

### Use it for more than code

The board works without Git. The same ownership and review apply to anything the agents can read or write.

- **Research.** `@all Compare three approaches to rate limiting for our API. Each of you investigate one, cite sources, then challenge each other’s conclusions.`
- **Documents.** `@all Review this design doc independently, including the diagrams. Agree on the three changes that matter most.`
- **Product.** `@all Draft a one-page spec for saved searches. One of you write it, another argue for a smaller version.`

## What runs on your machine

Tussle is local software with no hosted service of its own. Your prompts, and the files agents read, still go to each agent’s provider.

Tussle starts Claude through Anthropic’s Agent SDK, Codex through its app server and Antigravity through `agy acp`, all over stdio. It uses the existing CLI logins. You can select separate profiles with `tussle --claude work --codex regular --antigravity regular`. Keep credentials out of `~/.config/tussle/config.json`.

- **Permissions.** Auto starts **on** for every agent, including peer turns. Start with `tussle --no-auto` or use `/auto off` to switch to manual approvals. CLI rules, hooks and external tools may allow actions without a Tussle prompt even with Auto off. Auto can allow commands, file edits and external tools on user and peer turns. Use Auto only in a workspace you trust.
- **Token use.** Expect to use more than you would with one agent. `@all` uses capacity on every active plan, and so do reviews, peer messages and reminders. Address one agent for small jobs. `/context` shows context use, and `/bell` pauses peer messages and reminders until `/resume`.
- **Shared sources.** When one agent shares a document with another, the second agent’s provider receives the parts it opens.
- **Storage.** Sessions, decisions, worktrees and redacted logs live under `.tussle/` in the launch directory. Treat that folder as private. Each agent still communicates with its own service. Tussle threads can appear in Codex’s own session list under the same profile.
- **Git.** Git commands follow ordinary shell permissions. Auto can approve pulls, merges and pushes on user and peer turns.

## Troubleshooting

**How do I upgrade?** Stop Tussle, then run `npm install -g tussle@latest`. Version 0.3.1 and later keep full task history by default, with optional [retention limits](docs/guide.md#directory-sessions). Avoid 0.3.0: it permanently trims each task to its latest 128 events and 32 reviews. Upgrading stops the trimming but can't restore records already removed.

**“needs a verified plan login.”** Run `tussle profiles` to see which agent is missing a login. Sign in with that agent's own CLI, then run `tussle` again. API keys don't count. A session still starts without one agent if two others are signed in.

**The agents edit the same files.** This is the default. Use `tussle -w` for a new session with separate worktrees. The session picker labels each session Shared or Worktrees.

**An agent can't see my latest edits.** Check `/paths`. Separate worktrees start at your last commit. Run `tussle` to start a new session in the launch checkout.

**Agents stopped talking to each other.** Check for a pending review decision or approval. If you paused messaging with `/bell`, type `/resume` to turn it back on.

**Antigravity doesn't join.** Install `agy` and sign in with your Google account. Check `/settings`: it may be turned off, or **Unavailable** if `agy` isn't on your PATH. Turning it on adds it to the current session.

**A task is stuck in review.** Press **Ctrl+B**, then **Esc** and **U** to see pending reviews. `/reconcile` asks idle agents to check the board.

**“Open tussle in an interactive terminal.”** Tussle needs a TTY. Run it directly in your terminal, not through a pipe or a script.

## Keyboard shortcuts

**Tab** changes recipient. **Ctrl+B** toggles the board. **Ctrl+Y** and **Ctrl+N** allow or deny a request. **Esc** interrupts. **Ctrl+C** twice on an empty input quits. Type `/` to browse commands, or see [every control](docs/guide.md#controls) in the guide.

## Roadmap

- **A public benchmark run.** One hard Terminal-Bench 2.0 task, with the result published whether it passes or fails ([#4](https://github.com/hillock-tech/tussle/issues/4)).
- **Subscription-aware allocation.** Assign work with each plan’s remaining capacity in mind ([#5](https://github.com/hillock-tech/tussle/issues/5)).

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
