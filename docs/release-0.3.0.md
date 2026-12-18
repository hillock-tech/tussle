# Tussle 0.3.0

**Before upgrading**, stop Tussle in each workspace and back up its private `.tussle/` directory. The first time you open the board, Tussle upgrades the database in place across saved sessions. Each task keeps its latest 128 events and 32 review records. Older entries can only be recovered from a backup. Task state, decisions and shared artifacts are preserved.

## What changed

- Open `/activity` to see what prompted an agent to act. Open a board card to see who worked on it, including reviewers.
- Agents can ask for just the cards that changed. Tussle wakes the relevant agent when work needs review, revision or completion. These turns use plan capacity.
- Reviews track the submission and evidence checked. A full approval requires opening every part of the shared artifacts on the card.
- Run `tussle --help`, `tussle profiles --help` or `tussle profiles add --help` for examples. Invalid arguments now fail before the terminal UI starts.

## Upgrade

Install with `npm install -g tussle@0.3.0`. Resume with `tussle -c --no-auto` to review approval requests. Auto approvals are on by default, including on resume.
