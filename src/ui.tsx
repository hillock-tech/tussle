import { runShell } from './shell.js'
import { workspacePreview } from './workspace.js'
import { Settings, SettingsMenu, names, address, handle, displayLabel } from './settings.js'
import { Participants, accent } from './participants.js'
import { Decision, decisionHit, buttonRows, type Press } from './decision.js'
import { Activity } from './activity.js'
import { SharedReply } from './shared.js'
import { BoardNav, Kanban } from './kanban.js'
import { board, compactDiff } from './board.js'
import type { Task, Tasks } from './tasks.js'
import type { Worker } from './agent.js'
import { copyButton, selection, useSelection } from './selection.js'
import { markdown } from './markdown.js'
import { stripVTControlCharacters } from 'node:util'
import { basename } from 'node:path'
import { readdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { Box, Text, useWindowSize } from 'ink'
import { move, useTerminalInput, wheelDelta, findText } from './input.js'
import { useEffect, useRef, useState } from 'react'
import wrap from 'wrap-ansi'
import { agents, type Agent, type Pair, redact } from './profile.js'
import { levels, effortLabel, type Events, type Adapter, type Usage } from './agent.js'
import type { Store } from './store.js'
export const recipients = ['both', ...agents] as const
type Focus = (typeof recipients)[number]
export async function localFiles(root: string, active: () => boolean) {
  const dirs = [''],
    files: string[] = []
  while (active() && dirs.length && files.length < 10000) {
    const dir = dirs.shift()!
    const entries = await readdir(root + '/' + dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || /[\x00-\x1f]/.test(entry.name))
        continue
      if (entry.isDirectory()) dirs.push(dir + entry.name + '/')
      else if (entry.isFile()) files.push(dir + entry.name)
    }
  }
  return files
}
export function completions(draft: string, focus: Focus, bots: Record<Agent, Adapter>, files: string[] = []) {
  if (draft.trimStart().startsWith('!')) return []
  const dest = address(draft)
  const prefix = dest && / $/.test(dest.prefix) ? dest.prefix : ''
  const token = draft.slice(prefix.length)
  const target = dest?.target ?? focus
  if (token.startsWith('/effort ')) {
    const values = target === 'both' ? agents : [target]
    return values.flatMap((a) =>
      levels(bots[a])
        .filter((v) => v.startsWith(token.slice(8)))
        .map((v) => (target === 'both' ? '@' + a + ' ' : prefix) + '/effort ' + v),
    )
  }
  if (token.startsWith('/model ')) {
    const values = target === 'both' ? agents : [target]
    return values.flatMap((a) =>
      (bots[a].models || [])
        .filter((model) => model.startsWith(token.slice(7)))
        .map((model) => (target === 'both' ? '@' + a + ' ' : prefix) + '/model ' + model),
    )
  }
  if (/^\/resolve(?:\s|$)/.test(token)) return []
  const mention = draft.match(/^@ +\S*$/)?.[0] ?? draft.match(/(?:^|\s)(@[^\s]*)$/)?.[1]
  if (mention) {
    const query = mention.replace(/^@ +/, '@').toLowerCase()
    const matches =
      mention === draft
        ? [...new Set([...agents.map(handle), ...agents, 'both'])]
            .map((a) => '@' + a)
            .filter((n) => n.toLowerCase().startsWith(query) && n.toLowerCase() !== query)
        : []
    if (target !== 'both')
      matches.push(...files.map((f) => '@' + f).filter((s) => s.startsWith(mention) && s !== mention))
    return matches.slice(0, 100).map((s) => draft.slice(0, -mention.length) + s)
  }
  if (['/model', '/effort', '/sessions', '/reset', '/link', '/auto', '/new', '/rename'].includes(token))
    return []
  const choices = token.startsWith('/')
    ? [
        '/model',
        '/effort',
        ...(prefix
          ? []
          : [
              '/help',
              '/sessions',
              '/settings',
              '/new',
              '/rename',
              '/link',
              '/reset',
              '/auto',
              '/copy',
              '/context',
              '/capabilities',
              '/artifacts',
              '/continue',
              '/handoff',
              '/paths',
              '/preview',
              '/tools',
              '/diffs',
              '/board',
              '/agents',
              '/chat',
              '/comms',
              '/bell',
              '/resume',
              '/tasks',
              '/activity',
              '/track',
              '/reconcile',
              '/decisions',
              '/resolve',
              '/quit',
            ]),
        ...(target === 'both' ? [] : bots[target].commands),
      ]
    : []
  return [...new Set(choices)].filter((s) => s.startsWith(token) && s !== token).map((s) => prefix + s)
}
type Row = { label: string; text: string; time: string }
type Approval = { agent: Agent; from?: Agent; text: string; resolve: (yes: boolean) => void }
export function route(line: string, focus: Focus) {
  const match = address(line)
  const target = match?.target ?? focus
  return {
    targets: target === 'both' ? agents : [target as Agent],
    text: line.slice(match?.prefix.length ?? 0),
  }
}
export class Room {
  control?: (line: string) => Promise<void>
  auto = false
  expandedTools = false
  expandedDiffs = false
  work?: import('./work.js').Work
  reminding = new Set<Agent>()
  tasks: Task[] = []
  taskHistory: Tasks['history'] = () => []
  nav = new BoardNav()
  decisions: string[] = []
  workers: Record<Agent, Map<string, Worker>> = { claude: new Map(), codex: new Map() }
  running(a: Agent) {
    return Array.from(this.workers[a].values()).filter((w) => w.status === 'running').length
  }
  usage: Partial<Record<Agent, Usage>> = {}
  rows: Row[]
  active: Partial<Record<Agent, Row>> = {}
  codexDiff?: Row
  queue: Approval[] = []
  compactingAt: Partial<Record<Agent, number>> = {}
  startedAt: Partial<Record<Agent, number>> = {}
  backgroundAt: Partial<Record<Agent, number>> = {}
  status: Pair = { claude: 'starting', codex: 'starting' }
  bots = {} as Record<Agent, Adapter>
  focus: Focus = 'both'
  view: 'chat' | 'comms' | 'board' | 'agents' = 'chat'
  collaboration?: {
    observe?: (a: Agent, kind: string, data: unknown) => void
    resetReminders?: () => void
    status: (a: Agent) => void
    cancel: () => void
    paused: () => boolean
    command: (line: string) => boolean
  }
  update = () => {}
  constructor(
    public session: ReturnType<Store['open']>,
    public pair: Pair,
    public login: Pair,
  ) {
    this.rows = session.history()
    if (session.workspaceWarning) this.add('Warning', session.workspaceWarning)
    this.usage = session.usage || {}
  }
  add(label: string, text: string) {
    const row = { label, text, time: new Date().toISOString() }
    this.rows.push(row)
    this.update()
    return row
  }
  events(a: Agent): Events {
    return {
      settings: () => this.update(),
      worker: (event) => {
        this.workers[a].set(event.id, event)
        if (this.running(a)) this.backgroundAt[a] ??= Date.now()
        else delete this.backgroundAt[a]
        this.update()
      },
      compacting: (active) => {
        if (active) this.compactingAt[a] ??= Date.now()
        else delete this.compactingAt[a]
        this.update()
      },
      usage: (stats) => {
        if (!(stats.limit > 0 && Number.isFinite(stats.used) && stats.used >= 0)) return
        this.usage[a] = stats
        this.session.saveUsage?.(a, stats)
        this.update()
      },
      save: (id) => this.session.save(a, id),
      log: (kind, data, from) => {
        if (
          kind === 'prompt' &&
          typeof data === 'string' &&
          this.shared.active.has(a) &&
          data.startsWith('[Tussle Both]')
        )
          kind = 'shared prompt'
        if (kind === 'response' && this.shared.isContributor(a)) kind = 'contributor response'
        this.collaboration?.observe?.(a, kind, data)
        const reminder = this.reminding.has(a)
        this.session.record(
          a,
          reminder && kind === 'prompt' ? 'board reminder' : kind,
          data,
          reminder ? 'tussle' : from,
        )
      },
      show: (kind, text) => {
        if (kind === 'delta' && this.shared.isContributor(a)) return
        if (kind === 'delta') {
          this.active[a] ??= this.add('@' + a + ' → @you', '')
          this.active[a].text += text
        } else {
          delete this.active[a]
          if (kind === 'status') {
            if (text === 'working') this.startedAt[a] ??= Date.now()
            else {
              delete this.startedAt[a]
              delete this.compactingAt[a]
            }
            if (text === 'offline') delete this.backgroundAt[a]
            this.status[a] = text
            if (text === 'idle' || text === 'offline') this.shared.done(a)
            this.collaboration?.status(a)
            if (a === 'codex' && text !== 'working') this.codexDiff = undefined
            if (text === 'offline')
              for (const w of this.workers[a].values()) if (w.status === 'running') w.status = 'stopped'
          } else if (kind === 'diff' && a === 'codex') {
            if (this.codexDiff) this.codexDiff.text = text
            else this.codexDiff = this.add('@codex diff', text)
          } else this.add('@' + a + ' ' + kind, text)
        }
        this.update()
      },
      approve: (text, signal, from, eligible) =>
        this.auto && eligible && !signal.aborted
          ? Promise.resolve(true)
          : new Promise((resolve) => {
              const item: Approval = {
                agent: a,
                from,
                text,
                resolve: (yes) => {
                  if (!this.queue.includes(item)) return
                  this.queue = this.queue.filter((x) => x !== item)
                  signal.removeEventListener('abort', cancel)
                  resolve(yes)
                  this.update()
                },
              }
              const cancel = () => item.resolve(false)
              this.queue.push(item)
              if (signal.aborted) cancel()
              else signal.addEventListener('abort', cancel, { once: true })
              this.update()
            }),
    }
  }
  pickModel(line: string, focus: Focus) {
    const { targets, text } = route(line, focus)
    const value = text.slice('/model'.length).trim()
    const a = targets[0],
      bot = this.bots[a]
    this.view = 'chat'
    if (text.startsWith('/effort')) {
      const level = text.slice(7).trim()
      if (targets.length !== 1 || !levels(bot).includes(level)) {
        this.add(
          'Effort',
          targets
            .map((agent) => {
              const b = this.bots[agent]
              return (
                '@' +
                agent +
                ' · ' +
                (b.model || 'model unknown') +
                ' · ' +
                effortLabel(b) +
                ' · ' +
                (levels(b).join(', ') || 'No levels reported')
              )
            })
            .join('\n'),
        )
        return
      }
      bot.nextEffort = level
      this.add('Effort · @' + a, level + ' selected for the next turn.')
      return
    }
    if (targets.length !== 1 || !bot.models.includes(value)) {
      this.add('Error', 'Select one of the available models with /model.')
      return
    }
    bot.nextModel = value
    if (bot.nextEffort && !levels(bot, value).includes(bot.nextEffort)) {
      this.add('Effort · @' + a, 'Cleared pending effort because this model does not offer it.')
      bot.nextEffort = undefined
    }
    this.add('Model · @' + a, value + ' selected for the next turn.')
  }
  shell?: ReturnType<typeof runShell>
  runLocal(command: string) {
    if (!command || this.shell) return
    const title = '!' + redact(command)
    const row = this.add('Local shell · running', title)
    try {
      this.shell = runShell(command, (text, status) => {
        row.label = 'Local shell · ' + status
        row.text = title + (text ? '\n' + text : '')
        this.update()
      })
      void this.shell.done.then(() => {
        this.shell = undefined
        this.update()
      })
    } catch (e) {
      row.label = 'Local shell · error'
      row.text += '\n' + redact(String(e))
      this.update()
    }
  }
  shared = new SharedReply()
  send(line: string, focus: Focus, continuation?: string) {
    const { targets, text } = route(line, focus)
    if (!text.trim()) return
    this.collaboration?.resetReminders?.()
    const broadcast =
      targets.length === 2 && targets.every((a) => !['offline', 'starting'].includes(this.status[a]))
    if (broadcast) {
      this.shared.start(this.tasks, text)
      this.session.record(this.shared.speaker, continuation ? 'continuation' : 'both', continuation || text)
      this.add(continuation ? '@tussle → @both' : '@you → @both', continuation || text)
    }
    for (const a of targets) {
      if (['offline', 'starting'].includes(this.status[a])) {
        this.add('Error', a + ' is ' + this.status[a])
        continue
      }
      delete this.active[a]
      if (!broadcast) this.add('@you → @' + a, text)
      if (!broadcast) this.shared.done(a)
      const prompt = broadcast
        ? this.shared.prompt(a, text, !!this.collaboration && !this.collaboration.paused())
        : text
      this.bots[a].send(prompt).catch((e) => {
        this.shared.done(a)
        this.add('Error', a + ' ' + String(e))
      })
    }
  }
}
const clean = (s: string) =>
  s.replace(
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
const muted = '#95a3bc',
  edge = '#586881',
  ink = '#141625'
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const wrapLines = (text: string, width: number) =>
  wrap(clean(text).replaceAll('\t', '    '), Math.max(1, width), { hard: true, trim: false }).split('\n')
type Anchor = { row: Row; position: number }
type Line = {
  styled?: string
  continued?: boolean
  anchor?: Anchor
  text: string
  color?: string
  heading?: boolean
  endRail?: string
  copyRow?: Row
  rail?: string
}
let cached = new WeakMap<Row, { width: number; text: string; label: string; lines: Line[] }>()
function message(row: Row, width: number, compact = false) {
  const key = compact ? -width : width
  const hit = cached.get(row)
  if (hit?.text === row.text && hit.width === key && hit.label === row.label) return hit.lines
  if (compact && row.label.endsWith(' diff')) {
    const { summary, preview } = compactDiff(clean(redact(row.text)))
    const color = row.label.startsWith('@claude') ? accent.claude : accent.codex
    const lines = [displayLabel(row.label) + '  ' + summary + '  ·  /diffs', ...preview].map(
      (text, i): Line => ({
        text,
        heading: i === 0,
        color: i === 0 ? color : text.startsWith('+') ? 'green' : 'red',
        anchor: { row, position: i - 1 },
      }),
    )
    cached.set(row, { width: key, text: row.text, label: row.label, lines })
    return lines
  }
  const { label } = row
  const error = /error/i.test(label)
  const color = error
    ? undefined
    : label.startsWith('@claude')
      ? accent.claude
      : label.startsWith('@codex')
        ? accent.codex
        : label.startsWith('@you')
          ? accent.you
          : label.startsWith('@tussle')
            ? accent.tussle
            : accent.both
  const text = clean(redact(row.text).replaceAll('\r\n', '\n')).replaceAll('\t', '    ')
  const reply = /^@(claude|codex) → @you$/.test(label)
  const body = reply ? markdown(text, width - 2, compact) : text
  const lines: Line[] = [
    {
      anchor: { row, position: -1 },
      text:
        (error ? label : displayLabel(label)) + (width > 35 ? '   ' + clock.format(new Date(row.time)) : ''),
      color,
      heading: true,
    },
  ]
  let position = 0
  for (const source of body.split('\n')) {
    for (const [n, styled] of wrap(source, Math.max(1, width - 2), { hard: true, trim: false })
      .split('\n')
      .entries()) {
      const text = stripVTControlCharacters(styled)
      const tint = label.endsWith(' diff')
        ? text.startsWith('+')
          ? 'green'
          : text.startsWith('-')
            ? 'red'
            : muted
        : label.endsWith(' tool')
          ? muted
          : undefined
      lines.push({ anchor: { row, position }, continued: n > 0, text, styled, rail: color, color: tint })
      position += Math.max(1, text.length)
    }
  }
  if (label.includes(' → @') && color)
    lines.push({ text: '', endRail: color, copyRow: row, anchor: { row, position } })
  cached.set(row, { width: key, label: row.label, text: row.text, lines })
  return lines
}
function Welcome({ height, focus }: { height: number; focus: Focus }) {
  return (
    <Box flexDirection="column" height={height} alignItems="center" justifyContent="center">
      {height >= 7 && (
        <Box marginBottom={1}>
          <Text color={accent.claude} bold>
            {'╲╲  ╲╲\n ╲╲  ╲╲\n ╱╱  ╱╱\n╱╱  ╱╱'}
          </Text>
          <Box flexDirection="column" justifyContent="center">
            <Text bold>{'   T U S S L E   '}</Text>
          </Box>
          <Text color={accent.codex} bold>
            {' ╱╱  ╱╱\n╱╱  ╱╱\n╲╲  ╲╲\n ╲╲  ╲╲'}
          </Text>
        </Box>
      )}
      <Text bold wrap="truncate">
        What are we working on?
      </Text>
      {height >= 3 && (
        <Text color={muted} wrap="truncate">
          Send to <Text color={accent[focus]}>@{focus}</Text> · Tab to switch
        </Text>
      )}
    </Box>
  )
}
const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
function Meter({ a, stats, small = false }: { a: Agent; stats?: Usage; small?: boolean }) {
  if (!stats) return <Text color={muted}>{small ? '  —' : 'Context  ·  awaiting usage'}</Text>
  const percent = Math.round((stats.used / stats.limit) * 100)
  const count = Math.min(8, Math.round(percent * 0.08))
  const color = percent >= 90 ? 'red' : percent >= 75 ? 'yellow' : accent[a]
  return (
    <Text wrap="truncate">
      <Text color={color}>{small ? '  ' : 'Context  ' + '━'.repeat(count)}</Text>
      {!small && <Text color={edge}>{'─'.repeat(8 - count)} </Text>}
      <Text color={color} bold>
        {percent}%
      </Text>
      {!small && (
        <Text color={muted}>
          {'  '}
          {fmt.format(stats.used)}/{fmt.format(stats.limit)}
        </Text>
      )}
    </Text>
  )
}
function AgentCard({ room, a, active, width }: { room: Room; a: Agent; active: boolean; width: number }) {
  const running = room.running(a)
  const waiting = room.queue.some((item) => item.agent === a)
  const status = waiting ? 'approval' : room.status[a]
  const color = accent[a]
  const bot = room.bots[a]
  const model = bot.nextModel ? '→ ' + bot.nextModel : bot.model
  return (
    <Box
      flexGrow={1}
      flexBasis={0}
      flexDirection="column"
      borderStyle="round"
      borderColor={active ? color : edge}
      paddingX={1}
    >
      <Box height={1} justifyContent="space-between">
        <Text bold color={color} wrap="truncate">
          {active ? '◆' : '◇'} {names[a]}
          {model && (
            <Text color={muted}>
              {' '}
              {bot.nextModel ? '' : '· '}
              {clean(model)}
            </Text>
          )}
        </Text>
        <Box flexShrink={0}>
          <Text
            wrap="truncate"
            color={status === 'offline' ? undefined : status === 'idle' ? muted : waiting ? 'yellow' : color}
          >
            {running ? running + ' sub · ' : ''}
            <Activity room={room} a={a} short={width < (running ? 120 : 104)} />
          </Text>
        </Box>
      </Box>
      <Box justifyContent="space-between" height={1}>
        <Text color={muted} wrap="truncate">
          {clean(room.pair[a])} · {clean(room.login[a])}
        </Text>
        <Box flexShrink={0}>
          <Text color={color} wrap="truncate">
            {' '}
            {clean(effortLabel(bot))} effort
          </Text>
        </Box>
      </Box>
      <Meter a={a} stats={room.usage[a]} />
    </Box>
  )
}
export function Screen({
  room,
  quit,
  size,
}: {
  room: Room
  quit: () => void
  size?: { columns: number; rows: number }
}) {
  const terminal = useWindowSize()
  const [, paint] = useState(0)
  // Apply every key immediately, even when React batches several reads into one frame.
  const state = useRef({
    settings: undefined as SettingsMenu | undefined,
    focus: room.focus,
    draft: '',
    recall: undefined as { items: string[]; index: number; draft: string; caret: number } | undefined,
    saved: undefined as { draft: string; caret: number } | undefined,
    caret: 0,
    cursor: 0,
    exitAt: 0,
    find: undefined as string | undefined,
    hit: -1,
    findTop: undefined as number | undefined,
  }).current
  const { focus, draft, caret, cursor, exitAt, find } = state
  const searching = find !== undefined
  const patch = (change: Partial<typeof state>) => {
    Object.assign(state, change)
    paint((n) => n + 1)
  }
  const setFocus = (focus: Focus) => {
    room.focus = focus
    patch({ focus, cursor: 0 })
  }
  const armExit = (exitAt: number) => patch({ exitAt })
  const [boardTop, setBoardTop] = useState(0)
  const [anchor, setAnchor] = useState<Anchor>()
  useEffect(() => {
    if (!exitAt) return
    const timer = setTimeout(() => armExit(0), 2000)
    return () => clearTimeout(timer)
  }, [exitAt])
  const pressed = useRef<Press | undefined>(undefined)
  const [page, setPage] = useState(0)
  const ask = room.queue[0]
  const [files, setFiles] = useState<string[]>([])
  const lookup =
    !draft.trimStart().startsWith('!') && /(?:^|\s)@[^\s]*$/.test(draft) ? route(draft, focus).targets : []
  const path = lookup.length === 1 ? room.session.paths[lookup[0]] : undefined
  useEffect(() => {
    setFiles([])
    if (!path) return
    let active = true
    if (!room.session.isolated) {
      void localFiles(path, () => active).then((names) => {
        if (active) setFiles(names)
      })
      return () => {
        active = false
      }
    }
    const child = execFile(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: path, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (err, out) => {
        if (active && !err) setFiles(out.split('\0').filter((f) => f && !/[\x00-\x1f]/.test(f)))
      },
    )
    return () => {
      active = false
      child.kill()
    }
  }, [path, room.session.isolated])
  const options = !searching && caret === draft.length ? completions(draft, focus, room.bots, files) : []
  const selected = cursor % Math.max(1, options.length)
  useEffect(() => {
    const update = () => paint((n) => n + 1)
    room.update = update
    update()
    return () => {
      room.update = () => {}
    }
  }, [room])
  useEffect(() => setPage(0), [ask, terminal.columns, terminal.rows])
  const width = size?.columns || terminal.columns || 80
  // Reserve the final row for Ink’s trailing newline.
  const rows = (size?.rows || terminal.rows || 24) - 1
  const narrow = width < 64 || rows < 19
  const top = narrow ? 3 : 6
  const explicit = address(draft.trimStart())?.target
  const target = explicit || focus
  const local = draft.trimStart().startsWith('!')
  const color = local ? accent.tussle : accent[target]
  const edit = (text: string, pos = text.length) => {
    patch({ draft: text, caret: pos, cursor: 0, recall: undefined })
  }
  // Pasted transcripts can themselves contain the caret glyph.
  let marker = '\ue000'
  while (draft.includes(marker)) marker = String.fromCodePoint(marker.codePointAt(0)! + 1)
  const withCursor = searching ? find + marker : draft.slice(0, caret) + marker + draft.slice(caret)
  const inputLines = wrapLines(withCursor, width - 6)
  const lineIndex = inputLines.findIndex((l) => l.includes(marker))
  if (lineIndex >= 0) inputLines[lineIndex] = inputLines[lineIndex].replace(marker, '▏')
  const dispute = !ask && !searching ? room.tasks.find((t) => t.status === 'blocked') : undefined
  const decisionHeight = dispute ? buttonRows(width) + (rows >= 18 ? 3 : rows >= 16 ? 2 : 1) : 0
  const limit = searching ? 1 : rows >= 22 ? 4 : dispute && rows < 16 ? 1 : 2
  const first = Math.max(0, lineIndex - limit + 1)
  const visible = inputLines.slice(first, first + limit)
  const menuCount = ask
    ? 0
    : Math.min(
        rows >= 23 ? 4 : 2,
        options.length,
        Math.max(0, rows - top - 7 - visible.length - decisionHeight),
      )
  const menuStart = Math.max(0, selected - menuCount + 1)
  const buttonRow = rows - 4 - visible.length - menuCount
  const chatHeight = buttonRow - top - decisionHeight
  const height = Math.max(1, chatHeight - 2)
  const detail = ask ? wrapLines(ask.text, width - 4) : []
  const overhead = 6 + (ask?.from ? 1 : 0)
  const approvalHeight = Math.max(1, Math.min(detail.length, rows - top - overhead))
  const previewHeight = rows - top - overhead - approvalHeight
  const count = Math.max(1, Math.ceil(detail.length / approvalHeight))
  const overview = room.view === 'board' || room.view === 'agents'
  const canvas = overview && !searching && !ask
  const boardRows = buttonRow - decisionHeight
  const transcript: Line[] = overview && !canvas ? board(room, width - 4) : []
  const tools = new Map<string, { line: Line; count: number }>()
  for (const r of overview ? [] : room.rows) {
    if (room.view !== 'comms' && r.label.endsWith(' · note')) continue
    if (
      room.view === 'comms' &&
      !/^@(claude|codex) → @(claude|codex)|^MCP capabilities|^Comms|^Decision|^Task|^Help|^claude$|^codex$|[Ee]rror/.test(
        r.label,
      )
    )
      continue
    if (!find && !room.expandedTools && r.label.endsWith(' tool')) {
      const agent = displayLabel(r.label.split(' ')[0])
      let group = tools.get(agent)
      if (!group) {
        const line: Line = { text: '', color: muted, anchor: { row: r, position: 0 } }
        group = { line, count: 0 }
        tools.set(agent, group)
        transcript.push(line)
      }
      const name = clean(redact(r.text))
        .replace(/\s+/g, ' ')
        .replace(/^mcp__.*__/, '')
        .replace(/^\S*\/(?:ba|z)?sh -[a-z]+ ['"]?/, '')
        .slice(0, 60)
      group.count++
      group.line.text = agent + ' · ' + group.count + (group.count === 1 ? ' tool' : ' tools') + ' · ' + name
      continue
    }
    tools.clear()
    if (transcript.length && !transcript.at(-1)?.endRail)
      transcript.push({ text: '', anchor: { row: r, position: -2 } })
    const lines = message(r, width - 4, !find && !room.expandedDiffs)
    for (const line of lines) transcript.push(line)
  }
  // Stay on the same message as either agent streams, including updates above this viewport.
  const bottom = Math.max(0, transcript.length - height)
  // Resolve against the finished layout, including collapsed tools and separator lines.
  const pinned = anchor
    ? transcript.findLastIndex(
        ({ anchor: here }) => here?.row === anchor.row && here.position <= anchor.position,
      )
    : -1
  let start = overview ? Math.min(boardTop, bottom) : pinned < 0 ? bottom : Math.min(pinned, bottom)
  const hits = findText(transcript, find ?? '')
  const index = hits.length ? (state.hit + hits.length) % hits.length : -1
  const match = hits[index]
  if (searching && !ask) {
    if (state.findTop !== undefined) start = Math.min(bottom, state.findTop)
    else if (match) start = Math.min(bottom, Math.max(0, match.line - Math.floor(height / 2)))
  }
  const offset = bottom - start
  const shown = transcript.slice(start, start + height)
  const mouse = useSelection(shown, top, width, height, !!ask || canvas || !!state.settings)
  const scrollTo = (index: number) => {
    // A single terminal read may contain many wheel events before React repaints.
    start = Math.max(0, Math.min(index, bottom))
    if (state.find !== undefined) return patch({ findTop: start })
    if (overview) return setBoardTop(start)
    setAnchor(start === bottom ? undefined : transcript[start]?.anchor)
  }
  useTerminalInput((input, pasted) => {
    if (state.settings && !room.queue.length && !ask) {
      const result = state.settings.input(input, pasted)
      if (result === 'saved') cached = new WeakMap()
      return patch({ settings: result ? undefined : state.settings })
    }
    const { focus, draft, caret, cursor, exitAt } = state
    const left = draft.slice(0, caret),
      right = draft.slice(caret)
    const insert = (text: string) => edit(left + text + right, caret + text.length)
    const search = (find: string | undefined) => patch({ find, hit: -1, findTop: undefined })
    const restoreDraft = () => patch({ draft: '', caret: 0, ...state.saved, saved: undefined, cursor: 0 })
    const prior = pressed.current
    pressed.current = undefined
    if (!pasted && !room.queue.length && state.find === undefined && width >= 36 && rows >= 13) {
      if (input === '\x1b' && state.saved) return restoreDraft()
      const hit = dispute && decisionHit(input, width, buttonRow, dispute)
      if (dispute && hit) {
        if (hit.down) pressed.current = { task: dispute, choice: hit.choice, row: buttonRow, width }
        else if (
          prior?.task === dispute &&
          prior.choice === hit.choice &&
          prior.width === width &&
          prior.row === buttonRow &&
          room.tasks.includes(dispute)
        ) {
          if (hit.choice === 'custom') {
            room.nav.typing = true
            if (!state.saved) patch({ saved: { draft, caret } })
            edit('/resolve ' + dispute.id.slice(0, 8) + ' revise ')
          } else {
            try {
              room.collaboration?.command('/resolve ' + dispute.id + ' ' + hit.choice)
              if (state.saved) restoreDraft()
              room.view = 'chat'
              setAnchor(undefined)
              room.update()
            } catch (e) {
              room.add('Error', String(e))
            }
          }
        }
        return
      }
    }
    if (!pasted && input === '\x1b' && room.shell && !room.queue.length && state.find === undefined) {
      void room.shell.stop()
      return
    }
    if (state.find === undefined && !room.queue.length && ['board', 'agents'].includes(room.view)) {
      const nav = room.nav
      if (!pasted && (wheelDelta(input) || ['\x1b[5~', '\x1b[6~'].includes(input)))
        return nav.input(room, input, boardRows, width)
      if (!pasted && !draft && /^(?:\x1b(?:\[|O)[ABCDHF]|\r|\x14|\x07)$/.test(input))
        return nav.input(room, input, boardRows, width)
      if (!nav.typing) {
        if (pasted || input === 'i' || input === 'I' || /^[!/@]/.test(input)) {
          nav.typing = true
          if (pasted || /^[!/@]/.test(input)) insert(input)
          return room.update()
        }
        if (!['\x03', '\x04', '\x06'].includes(input)) {
          if (exitAt) armExit(0)
          return nav.input(room, input, boardRows, width)
        }
      } else if (!pasted && input === '\x1b') {
        nav.typing = false
        return room.update()
      }
    }
    if (pasted) {
      if (state.find !== undefined && !room.queue.length)
        return search(state.find + input.replace(/[\x00-\x1f\x7f]/g, ' '))
      if (!room.queue.length) insert(input)
      return
    }
    if (mouse.handle(input)) return
    const up = input === '\x1b[A' || input === '\x1bOA'
    const down = input === '\x1b[B' || input === '\x1bOB'
    const forward = input === '\x1b[C' || input === '\x1bOC'
    if (input === '\x03') {
      if (state.find !== undefined) {
        armExit(0)
        return search(state.find ? '' : undefined)
      }
      if (draft) {
        patch({ exitAt: 0, saved: undefined })
        return edit('')
      }
      if (Date.now() < exitAt) return quit()
      armExit(Date.now() + 2000)
      return
    }
    if (exitAt) armExit(0)
    if (input === '\x04') return quit()
    if (width < 36 || rows < 13) return
    if (!room.queue.length && !ask) {
      if (input === '\x06') return search(state.find === undefined ? '' : undefined)
      if (input === '\x14' || input === '\x07') {
        if (state.find !== undefined) search(undefined)
        return scrollTo(input === '\x14' ? 0 : bottom)
      }
      const query = state.find
      if (query !== undefined) {
        if (input === '\x1b') return search(undefined)
        if (input === '\x15') return search('')
        if (input === '\x7f' || input === '\b') return search(query.slice(0, move(query, query.length, -1)))
        if (input === '\r' || up || down) {
          const count = hits.length
          if (count) patch({ hit: (state.hit + count + (down ? 1 : -1)) % count, findTop: undefined })
          return
        }
        if (wheelDelta(input)) return scrollTo(start + wheelDelta(input) * 3)
        if (input === '\x1b[5~' || input === '\x1b[6~')
          return scrollTo(start + (input === '\x1b[5~' ? -height : height))
        if (!/^[\x00-\x1f\x7f]/.test(input)) search(query + input)
        return
      }
    }
    if (input === '\x1b' && !ask && /^\/(?:model|effort)(?: |$)/.test(route(draft, focus).text))
      return edit('')
    if (input === '\x1b') {
      room.collaboration?.cancel()
      for (const a of focus === 'both' ? agents : [focus])
        room.bots[a].interrupt().catch((e) => room.add('Error', String(e)))
      return
    }
    const wheel = wheelDelta(input)
    if (room.queue[0] !== ask) return
    if (ask) {
      if (input === '\x0e') ask.resolve(false)
      if (input === '\x19' && page === count - 1) ask.resolve(true)
      if (wheel > 0 || down || input === '\x1b[6~') setPage((p) => Math.min(count - 1, p + 1))
      if (wheel < 0 || up || input === '\x1b[5~') setPage((p) => Math.max(0, p - 1))
      return
    }
    if (input === '\x02' || (!overview && !draft && input === '4')) {
      room.nav.open(room)
      room.view = overview ? 'chat' : 'board'
      setBoardTop(0)
      room.update()
      return
    }
    if (!overview && !draft && (input === '\x1b[D' || input === '\x1bOD')) {
      void room.control?.('/sessions').catch((e) => room.add('Error', String(e)))
      return
    }
    if (wheel) return scrollTo(start + wheel * 3)
    if (input === '\x1b[1;5F') return scrollTo(bottom)
    if (input === '\x1b[1;5H') return scrollTo(0)
    if (!draft && ['\x1b[H', '\x1bOH', '\x1b[1~'].includes(input)) return scrollTo(0)
    if (!draft && ['\x1b[F', '\x1bOF', '\x1b[4~'].includes(input)) return scrollTo(bottom)
    const options = !searching && caret === draft.length ? completions(draft, focus, room.bots, files) : []
    const selected = cursor % Math.max(1, options.length)
    if (options.length) {
      if (up || down) return patch({ cursor: (selected + (up ? -1 : 1) + options.length) % options.length })
      if (input === '\r' && /^\/(?:model|effort) /.test(route(draft, focus).text)) {
        room.pickModel(options[selected], focus)
        edit('')
        scrollTo(bottom)
        return
      }
      if (forward || input === '\t' || input === '\r') return edit(options[selected] + ' ')
    }
    if (input === '\t' || input === '\x1b[Z')
      return setFocus(recipients[(recipients.indexOf(focus) + (input === '\x1b[Z' ? 2 : 1)) % 3])
    if (!overview && !draft && ['1', '2', '3'].includes(input)) {
      room.view = input === '3' ? 'comms' : 'chat'
      if (input !== '3') setFocus(input === '1' ? 'claude' : 'codex')
      scrollTo(bottom)
      room.update()
      return
    }
    if ((up || down) && room.view === 'chat' && !state.saved) {
      if (!state.recall) {
        if (down) return
        const items = room.rows.flatMap((r) => {
          const a = /^@you → @(claude|codex|both)$/.exec(r.label)?.[1]
          return a ? [(a === focus && !/^[!@]/.test(r.text.trimStart()) ? '' : '@' + a + ' ') + r.text] : []
        })
        if (!items.length) return
        state.recall = { items, index: items.length, draft, caret }
      }
      const history = state.recall
      history.index = Math.max(0, history.index + (up ? -1 : 1))
      if (history.index >= history.items.length) return edit(history.draft, history.caret)
      const text = history.items[history.index]
      return patch({ draft: text, caret: text.length, cursor: 0 })
    }
    if (up || down) return scrollTo(start + (up ? -1 : 1))
    if (input === '\x1b[5~') return scrollTo(start - height)
    if (input === '\x1b[6~') return scrollTo(start + height)
    if (input === '\r') {
      const line = draft.trim()
      if (!line) return
      if (line.startsWith('!')) {
        if (!line.slice(1).trim() || room.shell) return
        room.view = 'chat'
        room.runLocal(line.slice(1).trimStart())
        edit('')
        setAnchor(undefined)
        return
      }
      if (line === '/resolve' && dispute) return edit('/resolve ')
      if (/^\/(?:model|effort)(?:\s|$)/.test(route(line, focus).text)) {
        const { targets, text } = route(line, focus)
        if (text === '/effort' && targets.some((a) => levels(room.bots[a]).length)) return edit(line + ' ')
        if (text === '/model' && targets.some((a) => room.bots[a].models?.length)) return edit(line + ' ')
        room.pickModel(line, focus)
        edit('')
        scrollTo(bottom)
        return
      }
      if (line === '/copy') {
        const reply = room.rows.findLast((r) => /^@(claude|codex) → @you$/.test(r.label) && r.text.trim())
        mouse.copyMessage(reply?.text)
        if (state.saved) restoreDraft()
        else edit('')
        return
      }
      if (line === '/settings') {
        edit('')
        return patch({ settings: new SettingsMenu() })
      }
      if (line === '/board' || line === '/agents') {
        room.nav.open(room, line === '/agents')
        room.view = line === '/agents' ? 'agents' : 'board'
        setBoardTop(0)
        edit('')
        return
      }
      if (overview && line.startsWith('/')) room.view = 'chat'
      if (line === '/quit' || line === '/exit') return quit()
      if (/^\/(sessions|new|rename|reset|link)(?:\s|$)/.test(line)) {
        room.view = 'chat'
        void room.control?.(line).catch((e) => room.add('Error', String(e)))
      } else if (/^\/auto(?:\s|$)/.test(line)) {
        room.view = 'chat'
        if (line === '/auto on') room.auto = true
        if (line === '/auto off') room.auto = false
        room.add(
          'Approvals',
          room.auto
            ? 'Auto-accept is on for both agents, including peer requests. Tools can access external services and change files outside this folder. Use /auto off to stop.'
            : 'Auto-accept is off. Use /auto on for tool permissions on your turns and peer turns.',
        )
      } else if (line === '/diffs') {
        room.expandedDiffs = !room.expandedDiffs
        room.update()
      } else if (line === '/tools') {
        room.expandedTools = !room.expandedTools
        room.view = 'chat'
        room.update()
      } else if (line === '/comms' || line === '/chat') {
        room.view = line === '/comms' ? 'comms' : 'chat'
        room.update()
      } else if (line === '/help')
        room.add(
          'Help',
          'Use !command to run a local shell command in the launch directory. Esc stops it. ↑↓ recall sent messages in chat. Scroll with the wheel or PgUp/PgDn. Ctrl+T jumps to the top, Ctrl+G to the latest reply. Ctrl+F finds text. Enter finds older matches, ↓ newer, Esc closes. Tab cycles recipients. /settings changes names, colors and activity labels. Both agents work and one reports back. ← on empty input or /sessions picks a pair. /new starts fresh. /rename NAME, /reset AGENT, /link AGENT and /auto on|off manage the session. @ overrides once. / lists commands. ↑↓ select, Tab completes the highlighted suggestion. /paths shows working directories. /preview compares agent worktrees with their starting commit. Ctrl+B or /board shows task progress. /activity shows untracked work. /reconcile asks idle agents to check the board. /agents expands the agent panels. Type on the board to send. Esc focuses cards and I returns to the composer. Enter opens a card, Tab switches agents, M shows messages and D shows decisions. /tools and /diffs toggle full details. Click [Copy] below a message or use /copy for the latest agent reply. Drag over text to copy a selection. /comms shows peer messages, /chat returns. /bell pauses messages, /resume enables them. Resolving a review restarts work. Use /continue to revisit the latest saved decision. Accept the owner’s work or request the reviewer’s changes, or type /resolve followed by your instructions to return it for changes. /tasks and /decisions show progress. /model and /effort select settings for the next turn. /context shows token estimates. /artifacts shows shared sources and readers. /capabilities lists connected MCP tools for both agents. /handoff claude or /handoff codex requests a summary for that agent.',
        )
      else if (line === '/context') {
        room.view = 'chat'
        room.add(
          'Context · last reported',
          agents
            .map((a) => {
              const u = room.usage[a]
              return (
                names[a] +
                (u
                  ? '  ' +
                    u.used.toLocaleString() +
                    ' / ' +
                    u.limit.toLocaleString() +
                    ' tokens · ' +
                    Math.max(0, u.limit - u.used).toLocaleString() +
                    ' remaining' +
                    (u.breakdown?.length
                      ? '\n  ' +
                        u.breakdown.map((c) => clean(c.name) + ' ' + c.tokens.toLocaleString()).join(' · ')
                      : '')
                  : '  awaiting usage')
              )
            })
            .join('\n'),
        )
      } else if (line === '/preview') {
        room.view = 'chat'
        void workspacePreview(room.session).then((text) => room.add('Workspace', text))
      } else if (line === '/paths') for (const a of agents) room.add(a, room.session.paths[a])
      else if (line) {
        try {
          if (room.collaboration?.command(line)) {
            if (line.startsWith('/handoff ')) setFocus(line.split(/\s+/)[1] as Agent)
          } else {
            if (room.view === 'comms') room.view = 'chat'
            room.send(line, focus)
          }
        } catch (e) {
          room.add('Error', String(e))
          if (line.startsWith('/resolve')) return scrollTo(bottom)
        }
      }
      if (state.saved) restoreDraft()
      else edit('')
      scrollTo(bottom)
      return
    }
    if (input === '\x1b[D' || input === '\x1bOD') return patch({ caret: move(draft, caret, -1) })
    if (forward) return patch({ caret: move(draft, caret, 1) })
    if (['\x1b[H', '\x1bOH', '\x1b[1~', '\x01'].includes(input)) return patch({ caret: 0 })
    if (['\x1b[F', '\x1bOF', '\x1b[4~', '\x05'].includes(input)) return patch({ caret: draft.length })
    if (input === '\x7f' || input === '\b') {
      const pos = move(draft, caret, -1)
      return edit(left.slice(0, pos) + right, pos)
    }
    if (input === '\x1b[3~') return edit(left + draft.slice(move(draft, caret, 1)), caret)
    if (input === '\x15') return edit('')
    if (input === '\x17' || input === '\x1b\x7f') {
      const prefix = left.replace(/\S+\s*$|\s+$/, '')
      return edit(prefix + right, prefix.length)
    }
    if (input === '\n' || input === '\x1b\r') return insert('\n')
    if (!/^[\x00-\x1f\x7f]/.test(input)) insert(input)
  })
  if (width < 36 || rows < 13) return <Text wrap="truncate">Resize to 36 × 14 or larger</Text>
  if (state.settings && !ask) return <Settings menu={state.settings} width={width} rows={rows} />
  const composer = (
    <>
      {dispute && (
        <Decision
          task={dispute}
          width={width}
          height={decisionHeight}
          proposal={room.taskHistory(dispute.id).findLast((e) => e.action === 'submit')?.note}
        />
      )}
      {options.slice(menuStart, menuStart + menuCount).map((o, i) => (
        <Text
          key={o}
          wrap="truncate-end"
          color={menuStart + i === selected ? color : muted}
          bold={menuStart + i === selected}
        >
          {' '}
          {menuStart + i === selected ? '›' : ' '} {clean(o.split('\n').at(-1)!)}
        </Text>
      ))}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={canvas && !room.nav.typing ? muted : color}
        paddingX={1}
        height={3 + visible.length}
      >
        <Box height={1} justifyContent="space-between">
          {searching ? (
            <Text color={accent.both} bold>
              Find {find ? (match ? index + 1 + '/' + hits.length : 'No matches') : 'Type to search'}
            </Text>
          ) : local ? (
            <Text color={accent.tussle} bold wrap="truncate">
              ! Local shell · {room.shell ? 'busy · Esc stops' : 'Enter runs directly'}
            </Text>
          ) : (
            <Box gap={1}>
              {recipients.map((r) => (
                <Text
                  key={r}
                  bold={target === r}
                  color={target === r ? ink : muted}
                  backgroundColor={target === r ? accent[r] : undefined}
                >
                  {target === r ? ' ' + names[r] + ' ' : names[r]}
                </Text>
              ))}
            </Box>
          )}
          {!searching && !local && width >= 54 && (
            <Text color={muted}>
              {room.shell
                ? 'Shell · Esc stops'
                : explicit
                  ? 'Once · @' + target
                  : options.length
                    ? 'Tab ⇥ complete'
                    : 'Tab ⇥ switch'}
            </Text>
          )}
        </Box>
        {visible.map((line, i) => (
          <Text key={i} wrap="truncate">
            <Text color={color} bold>
              {i ? '  ' : '❯ '}
            </Text>
            {canvas && !room.nav.typing ? line.replace('▏', '') : line}
            {!draft && !searching && (
              <Text color={muted}>Message {target === 'both' ? 'both agents' : names[target]}…</Text>
            )}
          </Text>
        ))}
      </Box>
      <Box height={1} justifyContent="space-between">
        <Text color={muted} wrap="truncate">
          {' '}
          {searching
            ? '↵ older   ↓ newer   Esc close'
            : overview && !options.length
              ? room.nav.typing
                ? '↵ send   Esc cards   Ctrl+B chat'
                : '↑↓ scroll   I type   Ctrl+B chat'
              : offset
                ? width >= 64
                  ? options.length
                    ? '↑↓ select   Tab complete   Ctrl+G latest'
                    : '↑↓ history   Ctrl+T top   Ctrl+G latest   Ctrl+F find'
                  : 'Ctrl+G latest'
                : options.length
                  ? '↑↓ select   Tab complete'
                  : width >= 99
                    ? '↵ send   ← sessions   ↑↓ history   Ctrl+B board   Ctrl+F find   / commands   ! shell   Esc interrupt'
                    : '↵ send   Tab switch   ↑↓ history'}
        </Text>
        <Text color={offset ? accent.both : muted}>
          {mouse.notice ||
            (searching
              ? ''
              : overview
                ? ''
                : offset
                  ? offset + (offset === 1 ? ' line up ' : ' lines up ')
                  : width >= 54
                    ? '/quit '
                    : '')}
        </Text>
      </Box>
    </>
  )
  if (canvas)
    return (
      <Box height={rows} width={width} flexDirection="column">
        <Kanban room={room} nav={room.nav} width={width} rows={boardRows} exit={!!exitAt} />
        {composer}
      </Box>
    )
  const mode = room.session.isolated ? 'Separate worktrees' : 'Shared directory'
  const heading = (
    <Box height={1} justifyContent="space-between">
      <Box flexShrink={1}>
        <Text bold color={ink} backgroundColor={accent.both}>
          {exitAt
            ? width < 60
              ? ' Ctrl+C again '
              : ' Ctrl+C again to exit '
            : overview
              ? ' BOARD '
              : room.view === 'comms'
                ? ' COMMS '
                : ' TUSSLE '}
        </Text>
        <Text wrap="truncate" color={muted}>
          {' '}
          {width >= (room.collaboration ? 76 : 52) && clean(basename(process.cwd()))}
          {room.session.name && width >= (room.collaboration ? 76 : 70)
            ? ' · ' + clean(room.session.name)
            : ''}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <Text bold={room.auto} color={room.auto ? 'yellow' : muted}>
          {room.auto ? ' AUTO ON ' : ' AUTO OFF '}
        </Text>
      </Box>
      {room.collaboration && width >= 58 && (
        <Box flexShrink={0}>
          <Text color={room.collaboration.paused() ? muted : accent.codex}>
            {dispute
              ? '🚨 Decision needed'
              : room.collaboration.paused()
                ? 'Ⅱ Paused · /resume'
                : '● Peers live '}
          </Text>
        </Box>
      )}
      <Text wrap="truncate" color={room.session.isolated ? muted : 'yellow'}>
        {mode}{' '}
      </Text>
    </Box>
  )
  return (
    <Box width={width} height={rows} flexDirection="column" overflow="hidden">
      {heading}
      {narrow ? (
        agents.map((a) => (
          <Text key={a} wrap="truncate">
            <Text bold color={accent[a]}>
              {target === a || target === 'both' ? '◆ ' : '◇ '}
              {names[a]}
            </Text>
            <Meter a={a} stats={room.usage[a]} small /> {room.running(a) ? room.running(a) + ' sub · ' : ''}
            <Activity room={room} a={a} compact={width < 50} short={width < 58 || !!room.running(a)} /> ·{' '}
            {clean(effortLabel(room.bots[a]))} · {clean(room.bots[a].model || '…')} · {room.pair[a]} ·{' '}
            {room.login[a]}
          </Text>
        ))
      ) : (
        <Box height={5} gap={1}>
          {agents.map((a) => (
            <AgentCard width={width} key={a} room={room} a={a} active={target === a || target === 'both'} />
          ))}
        </Box>
      )}
      {ask ? (
        <Box flexDirection="column" height={rows - top}>
          {previewHeight > 0 && (
            <Box flexDirection="column" height={previewHeight} paddingX={2}>
              {transcript.slice(-previewHeight).map((line, i) => (
                <Text key={i} wrap="truncate" bold={line.heading} color={line.color}>
                  {line.text || ' '}
                </Text>
              ))}
            </Box>
          )}
          <Box flexDirection="column" borderStyle="single" paddingX={1} height={approvalHeight + overhead}>
            <Text bold wrap="truncate">
              Approval for {ask.agent} ({room.pair[ask.agent]}) · {room.queue.length} pending
            </Text>
            {ask.from && (
              <Text bold wrap="truncate">
                Requested by @{ask.from} · @{ask.agent} will run it
              </Text>
            )}
            <Text bold wrap="truncate">
              {room.auto ? 'This needs your input' : 'Auto off · /auto on after review'}
            </Text>
            <Text wrap="truncate">
              Page {page + 1}/{count} · ↑↓ scroll
            </Text>
            <Box height={approvalHeight} flexDirection="column">
              {detail.slice(page * approvalHeight, (page + 1) * approvalHeight).map((line, i) => (
                <Text key={i} wrap="truncate">
                  {line || ' '}
                </Text>
              ))}
            </Box>
            <Text bold wrap="truncate">
              {page === count - 1 ? 'Ctrl+Y allow' : '↓ Read to end'} Ctrl+N deny
            </Text>
          </Box>
        </Box>
      ) : (
        <>
          <Box
            flexDirection="column"
            height={chatHeight}
            borderStyle={chatHeight < 3 ? undefined : 'round'}
            borderColor={edge}
            paddingX={1}
            overflow="hidden"
          >
            {!shown.length && room.view === 'comms' ? (
              <Text>No peer messages yet. /chat returns to the conversation.</Text>
            ) : !shown.length ? (
              <Welcome focus={target} height={height} />
            ) : (
              (mouse.drag?.lines ?? shown).map((line, i) => (
                <Text key={i} wrap="truncate">
                  {line.endRail ? (
                    <Text color={line.endRail}>
                      ╰── <Text color={muted}>{copyButton}</Text>
                    </Text>
                  ) : line.rail ? (
                    <Text color={line.rail}>│ </Text>
                  ) : !line.heading ? (
                    '  '
                  ) : (
                    ''
                  )}
                  <Text bold={line.heading} color={line.color}>
                    {mouse.drag ? (
                      selection(mouse.drag, i).map((part, k) => (
                        <Text key={k} inverse={k === 1}>
                          {part}
                        </Text>
                      ))
                    ) : match && match.line <= start + i && match.last >= start + i ? (
                      <>
                        {line.text.slice(0, match.line === start + i ? match.start : 0)}
                        <Text backgroundColor="yellow" color="black" bold>
                          {line.text.slice(
                            match.line === start + i ? match.start : 0,
                            match.last === start + i ? match.end : undefined,
                          )}
                        </Text>
                        {match.last === start + i && line.text.slice(match.end)}
                      </>
                    ) : line.heading && line.text.includes(' → @') ? (
                      <Participants text={line.text} />
                    ) : (
                      line.styled || line.text || ' '
                    )}
                  </Text>
                </Text>
              ))
            )}
          </Box>
          {composer}
        </>
      )}
    </Box>
  )
}
