// FORCE_COLOR=3 node_modules/.bin/tsx scripts/demo.ts <output-directory>
// Render deterministic sample data through the same Ink views used in the app.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToString } from 'ink'
import { all, enlist } from '../src/profile.js'
import { Room, Screen } from '../src/ui.js'
import type { Task } from '../src/tasks.js'

const output = process.argv[2]
if (!output) throw Error('Specify a directory for the demo frames.')
enlist(all)
const pair = { claude: 'regular', codex: 'regular', antigravity: 'regular' }
const room = new Room(
  { history: () => [], name: 'Keyboard navigation', isolated: false } as unknown as Room['session'],
  pair, { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Google' },
)
room.collaboration = { paused: () => false } as Room['collaboration']
const started = Date.now()
for (const [i, a] of all.entries()) {
  room.status[a] = 'working'
  room.startedAt[a] = started - [23000, 17000, 12000][i]
  room.bots[a] = { commands: [], effort: 'medium' } as unknown as Room['bots'][typeof a]
  room.usage[a] = { used: [24, 18, 12][i], limit: 100 }
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const colors = ['#141625', '#ff777e', '#51dcb6', '#ffcf70', '#64b5ff', '#b79aff', '#b6e6ff', '#faf8ff']
function html(ansi: string) {
  let fg = '', bg = '', bold = false, dim = false
  return ansi.split(/(\x1b\[[\d;]*m)/g).map((s, i) => {
    if (!(i % 2)) {
      const style = [fg && 'color:' + fg, bg && 'background:' + bg, bold && 'font-weight:700', dim && 'opacity:.7']
        .filter(Boolean).join(';')
      return s && style ? '<span style="' + style + '">' + escape(s) + '</span>' : escape(s)
    }
    const codes = s.slice(2, -1).split(';').map(Number)
    while (codes.length) {
      const n = codes.shift()!
      if (!n) { fg = bg = ''; bold = dim = false }
      if (n === 1) bold = true
      if (n === 2) dim = true
      if (n === 22) bold = dim = false
      if (n === 39) fg = ''
      if (n === 49) bg = ''
      if (n === 90) fg = '#95a3bc'
      if (n >= 30 && n < 38) fg = colors[n - 30]
      if (n >= 40 && n < 48) bg = colors[n - 40]
      if ((n === 38 || n === 48) && codes.shift() === 2) {
        const color = 'rgb(' + codes.splice(0, 3).join(',') + ')'
        if (n === 38) fg = color
        else bg = color
      }
    }
    return ''
  }).join('')
}
function frame(name: string) {
  const size = { columns: 114, rows: 32 }
  const ansi = renderToString(createElement(Screen, { room, size, quit() {} }), { columns: size.columns })
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Tussle · sample session</title>
<style>*{box-sizing:border-box}body{margin:0;background:#0c101a;color:#e6edf6;display:grid;place-items:center;min-height:100vh}
main{width:min(96vw,1228px);font: min(1.32vw,16.9px)/1.28 Menlo,monospace;background:#141925;border:1px solid #384157;border-radius:1em;overflow:hidden}
header{background:#1c2332;color:#b1bed1;font:500 .82em/3 system-ui;display:flex;justify-content:space-between;padding:0 1.8em}
b{color:#ff996e;letter-spacing:.25em}i{color:#51dcb6}em{color:#b79aff}pre{margin:0;padding:1em 1.55em;font:inherit;font-variant-ligatures:none}</style>
<main><header><b>● <i>●</i> <em>●</em></b><span>tussle &nbsp; / &nbsp; keyboard navigation</span><span>Sample session</span></header><pre>${html(ansi)}</pre></main></html>`
  writeFileSync(join(output, name + '.html'), page)
}
function add(label: string, text: string) {
  room.add(label, text).time = new Date(2026, 1, 1, 10, 14 + Math.floor(room.rows.length / 3)).toISOString()
}
add('@you → @all', 'Fix keyboard navigation in the command palette. Add a regression test and review the changes.')
add('@claude → @codex', 'Can you reproduce the failure when the search results change?')
add('@codex → @claude', 'Yes. Filtering a long list leaves the selection outside the new results.')
add('@antigravity → @claude', 'I’ll check focus and screen reader behavior when the list shrinks.')
add('@claude → @you', 'I reset the selection when filtering removes the highlighted item. The new test covers empty results.\n\nOne question remains. Should the arrow keys wrap at the ends of the list?')
frame('chat')
function card(id: string, description: string, owner: Task['owner'], status: Task['status']): Task {
  return { id, description, owner, status, rounds: 0, note: '' }
}
room.tasks = [
  card('aa14b850', 'Document shortcuts', null, 'open'),
  card('79ac28fe', 'Keep focus in search', 'antigravity', 'claimed'),
  card('95b4d5bb', 'Test empty results', 'codex', 'claimed'),
  card('7f1a603d', 'Arrow key behavior', 'claude', 'review'),
  card('875eb6a2', 'Reset selection', 'claude', 'approved'),
  card('9241d57b', 'Reproduce the bug', 'codex', 'complete'),
]
room.work = {
  active: { claude: '875eb6a2', codex: '95b4d5bb', antigravity: '79ac28fe' },
  summary: () => ({ count: 2 }), untracked: () => [], evidence: new Map(),
} as unknown as Room['work']
room.view = 'board'
room.nav.open(room)
frame('board')
room.view = 'chat'
const task = room.tasks[3]
task.status = 'blocked'
task.rounds = 2
task.note = 'Stop at the last item so focus never jumps unexpectedly.'
room.taskHistory = () => [{ actor: 'claude', action: 'submit', note: 'Wrap to the first item after the last result.', time: '' }]
for (const a of all) room.status[a] = 'idle'
frame('decision')
