# Tussle field guide

[Back to the README](../README.md) · [Profiles](#profiles) · [Sessions](#sessions) · [Controls](#controls) · [Board](#board-and-subagents) · [Collaboration](#collaboration) · [Storage](#directory-sessions)

## Profiles

Without a config, each agent uses its bare binary on PATH (`claude`, `codex` or `agy`) and their standard directories. Interactive shell functions are bypassed. Use `tussle profiles add` to enter a command or import a simple interactive shell alias. Complex functions and shell expansions are unsupported. Keep credentials out of profiles, flags and prompts.

Example `~/.config/tussle/config.json`

```json
{
  "claude": {
    "default": "regular",
    "profiles": {
      "regular": {"binary":"claude","args":[],"env":{}},
      "work": {"binary":"claude","args":[],"env":{"CLAUDE_CONFIG_DIR":"~/.claude-work"}}
    }
  },
  "codex": {
    "default": "regular",
    "profiles": {
      "regular": {"binary":"codex","args":[],"env":{}},
      "work": {"binary":"codex","args":[],"env":{"CODEX_HOME":"~/.codex-work"}}
    }
  },
  "antigravity": {
    "default": "regular",
    "profiles": {
      "regular": {"binary":"agy","args":[],"env":{}}
    }
  },
  "off": [],
  "repos": {"~/code/example":{"claude":"work","codex":"work"}}
}
```

Configs saved before Antigravity existed get a default `agy` profile automatically. Antigravity needs a Google login: run `agy login`, then check it with `tussle profiles`. `off` lists agents you turned off in Settings. New sessions start without them.

For a new session, flags such as `tussle --claude work --codex regular --antigravity regular` take precedence over repo settings and defaults. Overriding a repo setting requires confirmation. When resuming, Tussle uses the saved profiles. Explicitly changing a profile starts a fresh session. If the saved profile definition has changed, restore it or start fresh. An agent with no prompts starts fresh.

To adjust Claude’s context budget, set `"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "258400"` in that profile’s `env` and restart Tussle. Changing just this setting preserves session compatibility. Claude reserves some of that window and can compact earlier. Codex reports its own effective window independently.

## Shell help

Run `tussle -h` or `tussle --help` for launch options, `tussle profiles --help` for sign-in checks and `tussle profiles add --help` for manual or alias setup. These work offline even with a broken config. Inside Tussle, use `/help` for chat commands. In chat, `/resume` resumes peer messages. Use `/sessions` for the session picker.

## Sessions

Tussle keeps each session in its own SQLite database and resumes each agent by native session ID. A Tussle conversation can appear in the Codex app or CLI session list when both use the same profile. To keep those lists separate, use a dedicated Tussle profile with its own `CODEX_HOME` and sign in through Codex there. Moving a session to Trash in Tussle leaves native threads intact.

- `tussle` or `tussle --new` starts fresh. Choose only one of `--new`, `-c` (also `--continue`) and `--resume`. `tussle -c` continues the most recent session here or starts fresh if none exists. Resuming a session saved before Antigravity existed adds Antigravity if it's installed, signed in and not turned off. `tussle --resume` opens the picker.
- Auto starts on for new and resumed sessions. Choose either `--auto` (default) or `--no-auto`. Try `tussle -w --no-auto` to review requests in separate worktrees. Native provider rules still apply and some actions may run without prompting. Your `/auto on` or `/auto off` choice stays in effect across session switches, links and resets until you quit.
- `/sessions` lists the sessions saved in this folder, including the current one. Each row shows every member's profile. You can browse while agents work and switch when they finish. Use ↑↓, the wheel or a click to select a row. Enter opens it. Press / to search by name, last prompt, profile or ID. Enter applies the filter and Esc clears it. N creates a new session, R renames and D moves the selected session to Trash after confirmation. For the current session, Y stops every agent before returning to the picker. Completed changes stay on disk. Tab or T switches between Sessions and Trash. Enter in Trash restores a session. Trash keeps native sessions, worktrees, logs, shared artifacts and local history.
- `/new` starts a new session and `/rename Fix login` names the current one. Switch while every agent is idle.
- `/reset claude`, `/reset codex` or `/reset antigravity` replaces only that agent’s context. The local transcript and files stay in place.
- `/link` lets you choose an agent and a native conversation in this folder or that agent’s worktree. Close the original client first. To join existing conversations, run `/link claude`, then `/link codex`. Confirm each with Enter then Y. This continues the actual native conversations. Other Tussle sessions referencing the same IDs can see subsequent changes to that native history. Prior native messages are not copied into the Tussle transcript.

## Controls

Each busy agent shows a spinner and elapsed minutes and seconds in chat and on the board. The clock continues across view switches and follow-ups. An approval wait replaces the spinner with a yellow label. Elapsed time includes that wait. Background work has its own clock when the main turn is idle.

Click **[Copy]** below a message to copy the whole message, including any part above the viewport. `/copy` copies the latest agent reply. Each keeps the original Markdown and line breaks, redact known secret formats and omit the sender, timestamp, sidebar and terminal wrapping.

Drag across visible chat text to highlight it. Releasing the mouse copies the selection using `pbcopy` on macOS or `wl-copy` or `xclip` on Linux. Markdown tables in replies use aligned columns and wrap long cells. In narrow windows they switch to labeled rows.

The full-screen chat handles scrolling itself. The wheel also navigates session lists and approval pages. If your terminal intercepts scrolling or you want native mouse selection, run `TUSSLE_MOUSE=0 tussle` and use the keyboard to scroll.

| Key or command | Action |
| --- | --- |
| Tab / Shift+Tab | Tab completes the highlighted suggestion or cycles All, Claude, Codex and Antigravity when the menu is closed. Shift+Tab cycles backwards. With an empty draft, 1, 2 or 3 selects an agent in that order. |
| @claude, @codex, @agy, @all | Address a single prompt. `@antigravity` and `@both` also work. Plain text uses the current recipient. |
| @ and / | Suggest recipients, files or commands. Single-agent menus include Claude SDK commands or enabled Codex skills. Use ↑↓ to select and Tab, → or Enter to complete. |
| !command | Run a local command directly in the launch directory. Output streams to chat. |
| Esc | Stop the running local command first, otherwise interrupt the selected agent, or every agent when All is selected. |
| Ctrl+Y / Ctrl+N | Allow or deny the first pending request. Page through long requests with ↓ before allowing. |
| Ctrl+J / Alt+Enter | Insert a line break. Bracketed paste keeps multiple lines together until you press Enter. |
| Backspace / Delete / Ctrl+W | Remove the previous character, next character or previous word. |
| ← on empty input | Open the session picker in chat or Comms. With text, move the cursor. |
| ↑ / ↓ in chat | Recall older or newer prompts from this session, including the original recipient. Down past the newest prompt restores the draft and cursor. |
| Wheel / PgUp, PgDn | Scroll three lines or a page. New replies keep your place while you read. |
| Home / End | Jump to the first or latest message with an empty draft. With a draft, move the cursor within it. |
| Ctrl+T / Ctrl+G | Jump to the top or bottom with your draft intact. Ctrl+U clears the draft. |
| Ctrl+F | Find literal text in the current view, including collapsed tool calls and diffs in chat. Enter or ↑ goes to an older match, ↓ to a newer one. Esc restores your place and draft. |
| Ctrl+B / 4 / /board | Toggle the live board with Ctrl+B or an empty-draft 4. Use /chat to return. |
| /agents | Open the board with native subagents first. |
| /preview | Compare each agent's branch with its starting commit. See [Directory sessions](#directory-sessions). |
| /paths, /help, /quit | Show working directories, show help or exit. Ctrl+C clears a draft. With empty input, press Ctrl+C twice within two seconds to quit and restore the shell screen in supported terminals. |
| /auto on, /auto off | Auto-accept tool permissions on user and peer turns, including commands, file edits and access to external services. Starts on. Questions still ask. Git commands are included. |
| /model | Pick a model with ↑↓ and Enter. Esc closes the picker. Use `@claude /model`, `@codex /model` or `@agy /model` to target a specific agent. |
| /diffs | Toggle diff previews and full changes. Approvals always show the complete proposal, paged when needed. |
| /tools | Toggle between compact tool summaries and individual calls. Replies, peer messages, diffs, errors and approvals stay visible. |
| /settings | Change agent names, colors, the activity style and which agents are on. Use ↑↓ to move, Enter to edit a name, Ctrl+U to clear it and ←→ to change a color or turn an agent on or off. Choose Save settings to apply or Esc to cancel. See [Turn agents on or off](#turn-agents-on-or-off). |
| /capabilities [search] | Refresh every agent's MCP inventory. Filter by server or tool name, for example `/capabilities jira`. |
| /copy | Copy the latest agent reply to the clipboard. |
| /context | See the last reported token counts and estimated remaining context. |
| /resume, /bell | Enable or pause peer messages. Sessions start with messaging on. Only /bell turns it off for the current run. |
| /comms, /chat | Filter to peer traffic and coordination or restore the full chat. With two agents, 3 also selects Comms. |
| /handoff claude | Ask the selected agent, or the next one if Claude is selected, to send Claude a brief handoff and stop. Every agent must be idle with peer messaging enabled. |
| /continue | Ask every agent to follow the last saved review decision, for example after quitting before delivery. |
| /activity | Show recent actions, their triggers and pending reminders. |
| /track ACTIVITY TASK | Link an untracked group to a task held by that agent. Use unique ID prefixes from `/activity` and `/tasks`. Use `/track ACTIVITY dismiss` to remove the group from the board. |
| /reconcile | Ask idle agents to check outstanding reviews, stale work, and missing completion reports. This can use every active agent's plan. |
| /tasks, /decisions | Show task owners, review status and decisions. |
| /resolve approve, /resolve revise, /resolve INSTRUCTIONS | Resolve the current disagreement. You can still include the task ID before approve or revise. |

Use `!git status`, `!/bin/pwd`, `!~/bin/check` or `!"/absolute path/my tool" --version`. Enter runs the command directly with your local account and environment, without agent approval. Each command gets a fresh noninteractive shell. Use `!cd subdir && npm test` to change directories for one command. Use `/paths` to locate each agent's worktree.

One local command runs at a time. Commands and output stay in memory for this chat and are excluded from agent prompts, logs and resumed history. The display keeps roughly the latest 65,000 characters per command. Programs that require interactive terminal input need a separate terminal.

Tussle saves appearance settings in `~/.config/tussle/config.json` for all sessions on this machine. Nicknames can have up to 10 letters, digits, underscores or hyphens and must start with a letter. For an agent named Nova, type `@Nova` or `@ nova` at the start of a message. Tab completes nicknames. The original handles still work. Approvals and logs keep the original agent identities.

Model and effort choices come from the running agents. Use `/effort` to pick a level, or type `@codex /effort high` or `@claude /effort high`. New Antigravity sessions start at medium effort. Resumed ones keep their level. A pending change applies on the next new turn. Claude shows “requested” until it reports effective effort, which may differ. Unknown means the agent has not reported a level. Tussle does not write these settings to global config. You can also enter `@claude /model sonnet` if that model is listed. The arrow in an agent card marks a pending selection for its next new turn, including a peer turn. A steering message stays on the active model. Changing models keeps the current session and does not edit profile defaults. Pending selections are cleared on exit.

### Turn agents on or off

Open `/settings`, move to an agent's on/off row and press ←, → or Enter. Then choose **Save settings**.

- **Turning an agent off** stops its current turn and declines its pending approvals. Tasks it had claimed go back to Open. Tasks waiting on its review or completion move to the next active agent, which gets a reminder.
- **Turning an agent on** resumes its own conversation if it started with this session. Antigravity joining a session that started without it reopens the session. Claude or Codex joining a session that started without them waits for your next new session.
- **At least two agents stay on.** The last two can't both be turned off.
- **Unavailable** means the agent's program isn't on your PATH. Install it, then run `tussle profiles add`.

Saving also updates the default for new sessions. `tussle -c` resumes the set the session had when you left.

## Board and subagents

After two rejected reviews a bright 🚨 decision panel stays above the input in chat and on the board. The buttons name the owner and reviewer. Accepting the owner’s work approves the review. The owner still needs to confirm completion. Requesting the reviewer’s changes returns it to the owner. **Give my own instructions** opens an editable revision note. Esc restores your previous draft. With one blocked task, you can type `/resolve Keep the parser and add tests` directly. Custom instructions are saved on the task. Resolving the last blocked task starts a fresh turn for every agent once they are idle. Accept sends them to the remaining work within your original goal. A revision sends the owner your instructions and the latest review. If a CLI is offline, reopen the session and type `/continue`. Opening a saved session alone never replays a decision. A manual `/bell` remains in effect until `/resume`.

The board has no message box. Press **I** to return to chat and write a message. Typing `/`, `!` or `@` or pasting text also switches to chat and keeps what you typed. Other letters are board shortcuts. Ctrl+B also returns to chat. Use ← → to switch lanes, ↑ ↓ or the wheel to scroll, and Enter to inspect a card. PgUp, PgDn, Home and End move through overflow. Tab opens agent details, M opens messages and D opens decisions.

The board has five lanes, Open, In progress, Review, Approved and Done. Scroll horizontally with the arrow keys on smaller screens. Only Done counts toward completion. Existing reviews remain Approved on upgrade. The owner can report completion once a reviewer or the user approves, the owner checks off every recorded criterion, and all prerequisite tasks are complete. Completion requires an outcome note. A task can be waiting for input, paused, or back with its owner for revisions.

Press Enter on a card to inspect the evidence.

- **Reported** shows agent checklists and linked artifacts. These can reference a document, research source, ticket, file, branch or other work product. Include short references without credentials or contents.
- **Observed** counts tool starts and diff events associated with the selected task. A tool starting does not establish success.
- **Verified** shows specific facts from providers. The built-in workspace provider checks the existence, size and modification time of linked relative files of kind `file` in the owner's workspace. It skips symlinks. Checks run on task updates and every 30 seconds while viewing the board. Remote resources remain reported unless a provider verifies them. The provider interface in `src/work.ts` is optional and requires no service account.

Agents select tasks by claiming them or posting progress. A peer request with a task ID or a board reminder for one task links the recipient’s activity to that card. Ownership stays with the original agent. Press **Enter** on a card to see who worked on it and why. An observed test run only means a command started.

When there’s no task link, the board groups tools and diffs in an automatic **In Progress** card. Once everyone on that turn goes idle, the recording moves to activity history and stays out of **Done**. Press **U** on the board or use `/activity` to see recent activity, including the trigger when known, the latest actions and an event count. Action labels omit shell arguments. Older recordings may lack the original purpose.

Submitting a task wakes its reviewer. A request for changes or approval wakes its owner to revise or verify completion. Finishing the last dependency wakes the owner of newly actionable work. Busy recipients get their follow-ups when idle. Resuming a saved session recovers pending work. These turns use plan capacity.

Routine reminders for 15 minutes without progress are limited to one per agent between user prompts. This limit does not affect new task transitions. Interrupting, denying a request, a blocked review or `/bell` cancels queued follow-ups. Waiting and paused work stays on hold. Use `/reconcile` to request a check manually.

Try `@all Break down the search fix into tasks. Claude, own the UI. Codex, own the tests. Antigravity, check accessibility. Delegate independent investigation to native subagents and review each other’s work.`

Each agent chooses when to delegate unless you explicitly request a subagent. This uses additional plan capacity. Tussle displays native activity for the current run, keeps child replies out of chat and lets the parent report back. The shared task list and decisions persist across restarts. Quitting stops the local agent processes.

## Collaboration

**All** sends the prompt to each active agent's native session. One agent is the speaker and reports to you. The task owner speaks when you reference its ID at the start of a new round. Otherwise the speaker rotates through the active agents once it has answered, even while the others still work. A follow-up sent while the speaker is still answering keeps the same speaker. The contributors’ prose stays out of the main transcript. Tussle asks each to share a brief FYI with the speaker, and the board feed shows those notes. The speaker can wait up to 20 seconds for those notes. Any model may skip the exchange. Approval requests, errors, tools and diffs stay visible.


Try `@all Find the login bug. Claude, claim the fix. Codex, review it. Antigravity, test the edge cases.` A handoff sends a summary, paths and references. Separate worktrees do not share uncommitted edits. With more than two agents, a peer message names its recipient. Chat and Comms show task names in place of task IDs. The original IDs stay in tool calls, storage and logs.

Tussle checks connected MCP servers on startup and resume. Each agent can use the read-only `list_capabilities` tool to search every agent's inventory. Results contain server and tool names, exclude Tussle itself and show up to 40 matching tools per server. Search by a more specific tool name to narrow large lists. Results are cached in memory for up to 30 seconds. `/capabilities` requests a fresh check. A pending or unavailable status means discovery is incomplete.

When a lookup needs a missing tool, Tussle asks the agent to check its peer’s inventory and send a request. The peer uses its own login and can return a short answer or a reference to a shared source. Normal approvals apply. A listed tool can still lack access to a particular resource. The models decide whether to delegate. Peer replies wait until the requesting agent is idle. Use `/comms` to follow the exchange.

### Shared artifacts

For a joint review, Tussle instructs the agent with access to fetch the requested source and call `share_artifact` to select its original tool result. The peer receives a short ID reference and uses `read_artifact` to open individual parts. Models choose when to call the tools. Use `/artifacts` to verify the source, owner and number of distinct parts opened by each agent. Opening all parts does not guarantee a complete review. `/bell` pauses artifact access until `/resume`.

Recent eligible external MCP results stay in memory for selection by the retrieving agent. The last 20 results per agent are eligible up to 16 MiB in total. Each result is limited to 8 MiB and 100 parts. Supported formats include text, structured data, inline PNG, JPEG, WebP, GIF and embedded PDF resources. Clients may limit image and PDF support. Linked attachments require separate authorized fetches. Tussle never follows embedded URLs or opens local paths for this feature.

Shared copies live in this session’s SQLite database and survive resume. Reading a part sends that content to the receiving model and uses its context. Normal tool logging still applies. Tussle excludes credential tools and rejects recognized secrets in text, but filters cannot identify every secret or inspect sensitive details in images and PDFs. Only use joint review for material every active provider may process.

The local MCP server binds to 127.0.0.1 with separate temporary tokens. Peers exchange short requests, replies, reviews and FYIs. FYIs trigger no turn. Each agent can send 10 messages per rolling minute. Up to 10 more wait for capacity and drain automatically. Further sends fail while that queue is full. There is no cumulative message cutoff, so keep an eye on plan usage. Incoming requests wait for idle. With Auto off, Tussle asks about peer tool permissions that reach its approval queue. With Auto on, any agent can initiate writes through another without a prompt. The filters reject obvious code and secrets, but cannot distinguish all file excerpts from prose.

Tasks have one owner and require independent review. Two rejected submissions interrupt work and require a decision. Queued work is cancelled. The conversation remains open, but messages during the dispute do not start new peer turns. Codex runs with native subagents enabled. Your Codex profile controls apps and code mode. Peer turns use the same Codex approval policy as direct turns. Custom rules, hooks and external MCP servers can allow actions without a Tussle prompt even with Auto off.

Context meters estimate window usage from Claude’s context summary and the last token usage event from Codex or Antigravity. Claude can report usage at startup. `/context` lists its used categories when provided by the SDK, including instructions, tools and conversation. Codex waits for a usage event. A dash means no count has arrived. During compaction, the agent shows a spinner and elapsed time. The other agents can keep working. Claude refreshes its context summary after compaction. Codex updates the meter on its next token report. They do not show subscription quotas. Amber begins at 75% and red at 90%.

## Directory sessions

Tussle stores its database in `.tussle/tussle.db` and private append-only JSONL logs in `.tussle/logs/` under the directory where you launch it. Run `tussle -c` in the same directory to resume. Subdirectories have independent histories. The folder contains its own Git ignore rules. Older sessions under the Git common directory remain untouched and are not imported.

Tussle preserves full task event and review history by default, even though detail reads return at most 12 events and six reviews at a time. To cap stored history per task, add `"retention": {"events": 128, "reviews": 32}` to `~/.config/tussle/config.json` (either field is optional; omit or set to `null` to keep full history). Enabling a cap trims older task events or reviews beyond that limit the next time a workspace opens.

- **Shared directory** is the default, including inside Git repositories. Every agent sees the same files, and they can overwrite each other’s changes.
- **Separate worktrees** are optional. Start a new session with `tussle --worktree` (also `-w` or `--worktrees`) in a Git repository with a commit. Each agent gets a separate branch under `.tussle/worktrees/<session>/<agent>/`, starting in the corresponding subdirectory. Worktrees start at committed HEAD and exclude uncommitted changes.

The header and session picker show the workspace mode. Resume keeps the original directories, even if the first commit happened later. If the saved profiles changed or a worktree is missing, the picker explains the problem and lets you choose another session. Tussle leaves the original worktrees intact.

Use `/preview` to compare each worktree with its starting commit. It counts untracked files without displaying their contents. For tracked files it shows a summary and up to 60 lines of committed and pending changes.

The merge check compares only the two committed heads using `git merge-tree --write-tree`. It leaves branches, indexes and working files untouched. Pending edits can still conflict. Older Git versions may show “Merge check unavailable”. In a shared directory there are no branches to compare.

Git commands follow ordinary shell permissions. Auto can approve pulls, merges and pushes, including on peer turns. Claude's existing permissions can allow tools without a prompt. Codex starts read-only with approvals on request. Antigravity asks through Tussle's approval prompt unless Auto is on.

Redaction covers known secret formats only. Treat logs and the database as sensitive.

JSON chart fences with labels and numeric datasets or name/value pairs render as terminal bars. Unsupported formats stay visible as text.

## Checks

`npm test` uses fake CLIs without consuming plan limits. `npm run check:claude`, `npm run check:codex`, `npm run check:live`, `npm run check:peers`, `npm run check:handoff` and `npm run check:subagents` use real work profiles and plan usage in temporary directories. The combined check approves only the expected test file diff.
