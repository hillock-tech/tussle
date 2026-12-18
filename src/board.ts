import { phase } from './work.js'
import { present, presentPeer } from './presentation.js'
import { accent, handle, displayLabel } from './settings.js'
import wrap from 'wrap-ansi'
import { agents, redact, type Agent } from './profile.js'
import { next } from './roster.js'
import type { Room } from './ui.js'
import type { Task } from './tasks.js'

const colors = {
  section: '#b79aff',
  muted: '#95a3bc',
  done: '#77daa6',
  warn: '#ffbf69',
}
const order: Task['status'][] = ['blocked', 'changes', 'review', 'claimed', 'open', 'approved', 'complete', 'recorded']
const plain = (s: string) =>
  redact(s)
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim()

export function peerMessages(room: Room) {
  return room.rows.filter((row) =>
    /^@(claude|codex|antigravity) → @(claude|codex|antigravity)(?: · note)?$/.test(row.label),
  )
}

export function board(room: Room, width: number) {
  const rows: { text: string; color?: string; heading: true }[] = []
  function add(text: string, color?: string) {
    for (const line of wrap(plain(text), Math.max(1, width), { hard: true }).split('\n'))
      rows.push({ text: line, color, heading: true })
  }
  function section(title: string) {
    if (rows.length) rows.push({ text: '', heading: true })
    add(title, colors.section)
  }
  const tasks = room.tasks
  const done = tasks.filter((t) => t.status === 'complete').length
  const workers = agents.flatMap((agent) =>
    Array.from(room.workers[agent].values(), (worker) => ({ agent, ...worker })),
  )
  const live = workers.filter((w) => w.status === 'running')
  function delegates() {
    section('SUBAGENTS   ' + live.length + ' running · ' + workers.length + ' total')
    if (!workers.length) add('Ask either agent to delegate a subtask.', colors.muted)
    for (const w of [...live, ...workers.filter((w) => w.status !== 'running').reverse()]) {
      const name = w.name || w.id.slice(0, 8)
      const detail = w.status === 'running' && w.detail ? ' · ' + w.detail : ''
      add(
        '@' + handle(w.agent) + '  ↳  ' + name + '  ·  ' + w.status + detail,
        w.status === 'failed' ? colors.warn : accent[w.agent],
      )
      if (w.task) add('└ ' + w.task.slice(0, 180), colors.muted)
    }
  }
  if (room.view === 'agents') delegates()
  const count = (s: Task['status']) => tasks.filter((t) => t.status === s).length
  const total = tasks.filter((t) => t.status !== 'recorded').length
  const bar = total ? Math.round((done / total) * 10) : 0
  section(
    'WORK   ' +
      '━'.repeat(bar) +
      '─'.repeat(10) +
      '   ' +
      done +
      '/' +
      total +
      ' done' +
      (width >= 60 ? '   ·   ' + count('review') + ' in review   ·   ' + count('blocked') + ' blocked' : ''),
  )
  if (!tasks.length)
    add('No shared tasks yet. Ask all agents to break down a goal and claim tasks.', colors.muted)
  for (const state of order) {
    for (const t of tasks.filter((t) => t.status === state)) {
      const owner = t.owner ? '@' + handle(t.owner) : 'Unassigned'
      const reviewer = state === 'review' ? ' → @' + next(t.owner ?? agents[0], agents) : ''
      const color =
        state === 'complete'
          ? colors.done
          : state === 'blocked' || state === 'changes'
            ? colors.warn
            : t.owner
              ? accent[t.owner]
              : colors.muted
      add(
        phase(t, tasks, room.work) +
          '  ·  ' +
          owner +
          reviewer +
          '  ·  ' +
          present(t.description, tasks),
        color,
      )
      for (const c of t.details?.criteria ?? []) add('  · ' + present(c, tasks), colors.muted)
      for (const a of t.details?.artifacts ?? []) add('  · ' + a.kind + ' ' + a.ref, colors.muted)
      if (t.note) add('└ ' + present(t.note, tasks), colors.muted)
      if (state === 'blocked') add('/resolve ' + t.id.slice(0, 8) + ' approve|revise', colors.warn)
    }
  }
  if (room.view !== 'agents') delegates()
  const handoffs = peerMessages(room).slice(-5).reverse()
  section('PEER MESSAGES   ' + (room.collaboration?.paused() ? 'paused' : 'live'))
  if (!handoffs.length) add('No messages exchanged yet.', colors.muted)
  for (const r of handoffs)
    add(displayLabel(r.label) + '  ·  ' + presentPeer(r.text, tasks), accent[r.label.split(' ')[0].slice(1) as Agent])
  if (room.decisions.length) {
    section('RECENT DECISIONS')
    for (const decision of room.decisions.slice(-3).reverse()) add(present(decision, tasks))
  }
  return rows
}

export function compactDiff(text: string) {
  let added = 0,
    removed = 0
  const files = new Set<string>(),
    preview: string[] = []
  let original = ''
  for (const line of text.split('\n')) {
    if (line.startsWith('--- ')) {
      original = line.slice(4).split('\t')[0]
      continue
    }
    if (line.startsWith('+++ ')) {
      const path = line.slice(4).split('\t')[0]
      files.add((path === '/dev/null' ? original : path).replace(/^[ab]\//, ''))
      continue
    }
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
    else continue
    if (preview.length < 2) preview.push(line)
  }
  const file = [...files][0]?.split('/').pop()
  const label = (file || 'Changes') + (files.size > 1 ? ' + ' + (files.size - 1) + ' more' : '')
  return { summary: '+' + added + ' −' + removed + '  ' + label, preview }
}
