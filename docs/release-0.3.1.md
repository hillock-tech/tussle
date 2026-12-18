# Tussle 0.3.1

**If you use 0.3.0, upgrade before opening older workspaces.** Version 0.3.0 permanently trims each task to its latest 128 events and 32 reviews. Version 0.3.1 keeps everything by default.

## What changed

- Tussle keeps full task event and review history unless you set a limit.
- Opening a workspace last used with 0.3.0 removes its automatic trimming. Records that 0.3.0 already removed can only be recovered from a backup of `.tussle/`.
- To limit stored history per task, add `"retention": {"events": 128, "reviews": 32}` to `~/.config/tussle/config.json`. Either field is optional. Setting a limit permanently trims older records the next time a workspace opens, so back up `.tussle/` first if you need them.

## Upgrade

Stop Tussle in each workspace, then run `npm install -g tussle@0.3.1`. Resume with `tussle -c --no-auto` to review approval requests. Auto approvals are on by default, including on resume.
