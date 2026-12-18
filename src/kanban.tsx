import { phase, insights } from './work.js'
import { names, handle } from './settings.js'
import { Participants, accent } from './participants.js'
import { Activity } from './activity.js'
import { effortLabel } from './agent.js'
import { Box, Text } from 'ink'
import wrap from 'wrap-ansi'
import { agents, redact, type Agent } from './profile.js'
import { next } from './roster.js'
import type { Room } from './ui.js'
import type { Task } from './tasks.js'
import { wheelDelta } from './input.js'
import { peerMessages } from './board.js'
import { present, presentPeer, presentRow } from './presentation.js'

const blue = '#64b5ff',
  purple = '#be9bff',
  green = '#65d6a3',
  red = '#ff777e',
  grey = '#95a3bc',
  edge = '#52627c',
  dark = '#121826'
const tint = accent
const columns = ['OPEN', 'IN PROGRESS', 'REVIEW', 'APPROVED', 'DONE']
const colors = [grey, blue, purple, '#ffcf70', green]
const lane = { open: 0, claimed: 1, changes: 1, blocked: 2, review: 2, approved: 3, complete: 4, recorded: -1 }
const clean = (s: string) =>
  redact(s)
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim()
const clock = (time: string) => new Date(time).toTimeString().slice(0, 5)
const number = (room: Room, t: Task) => '#' + String(room.tasks.indexOf(t) + 1).padStart(2, '0')
type Panel = 'activity' | 'task' | 'agents' | 'feed' | 'decisions'
// Visible columns for this width. The window stays put while the selected column
// is inside it, so wheeling over a lane never shifts the lanes under the pointer.
function layout(width: number, col: number, prev = -1) {
  const n = width >= 105 ? 5 : width >= 84 ? 4 : width >= 64 ? 3 : width >= 44 ? 2 : 1
  const centred = Math.min(columns.length - n, Math.max(0, col - Math.floor((n - 1) / 2)))
  const keep = prev >= 0 && prev <= columns.length - n && col >= prev && col < prev + n
  return { n, first: keep ? prev : centred, w: Math.floor((width - n + 1) / n) }
}
// The 1-based terminal column of an SGR mouse event.
function pointer(key: string) {
  const match = /^\x1b\[<\d+;(\d+);\d+M$/.exec(key)
  return match ? Number(match[1]) : key.startsWith('\x1b[M') ? key.charCodeAt(4) - 32 : 0
}
export class BoardNav {
  column = 0
  id = ''
  agent?: Agent
  panel?: Panel
  scroll = 0
  first = -1
  open(room: Room, workers = false) {
    this.first = -1
    this.agent = workers ? agents[0] : undefined
    this.panel = workers ? 'agents' : undefined
    this.scroll = 0
    const first =
      room.tasks.find((t) => t.status === 'blocked') ||
      room.tasks.find((t) => lane[t.status] >= 0 && lane[t.status] !== 4) ||
      room.tasks.find((t) => t.status === 'complete')
    this.column = first ? lane[first.status] : 0
    this.id = first?.id || ''
  }
  selected(tasks: Task[]) {
    return tasks.find((t) => t.id === this.id && t.status !== 'recorded') || tasks.find((t) => lane[t.status] === this.column)
  }
  input(room: Room, key: string, rows: number, width: number) {
    let current = this.selected(room.tasks)
    let col = current ? lane[current.status] : this.column
    const wheel = wheelDelta(key)
    // The wheel scrolls the column under the pointer, so a long column scrolls
    // without first moving the selection into it with ← →.
    const x = wheel && !this.panel ? pointer(key) : 0
    if (x) {
      const { n, first, w } = layout(width, col, this.first)
      this.first = first
      const under = first + Math.min(n - 1, Math.floor((x - 1) / (w + 1)))
      if (under !== col) {
        const tasks = room.tasks.filter((t) => lane[t.status] === under)
        if (!tasks.length) return
        this.column = col = under
        this.id = tasks[0].id
        current = tasks[0]
      }
    }
    const cards = room.tasks.filter((t) => lane[t.status] === col)
    const vertical =
      wheel || (['\x1b[A', '\x1bOA'].includes(key) ? -1 : ['\x1b[B', '\x1bOB'].includes(key) ? 1 : 0)
    const horizontal = ['\x1b[D', '\x1bOD'].includes(key) ? -1 : ['\x1b[C', '\x1bOC'].includes(key) ? 1 : 0
    const page = key === '\x1b[5~' ? -1 : key === '\x1b[6~' ? 1 : 0
    const home = ['\x14', '\x1b[H', '\x1bOH'].includes(key),
      end = ['\x07', '\x1b[F', '\x1bOF'].includes(key)
    if (key === '\x02' || key === '4' || (key === '\x1b' && !this.panel)) {
      room.view = 'chat'
    } else if (key === '\x1b') {
      this.panel = undefined
      this.agent = undefined
      this.scroll = 0
    } else if (key === '\t' || key === '\x1b[Z' || key === 'a' || (this.panel === 'agents' && horizontal)) {
      this.agent = this.agent ? next(this.agent, agents) : agents[0]
      this.panel = 'agents'
      this.scroll = 0
    } else if (key === 'd' || key === 'm' || key === 'u') {
      this.panel = key === 'u' ? 'activity' : key === 'd' ? 'decisions' : 'feed'
      this.scroll = 0
    } else if (this.panel) {
      const pageSize = Math.max(1, rows < 11 ? rows - 2 : rows - 5)
      const max = Math.max(0, details(room, this, width - 4).length - pageSize)
      this.scroll = home
        ? 0
        : end
          ? max
          : Math.max(0, Math.min(max, this.scroll + vertical + page * pageSize))
    } else if (key === '\r' && current) {
      this.panel = 'task'
      this.id = current.id
      this.scroll = 0
    } else if (horizontal) {
      this.column = (col + horizontal + columns.length) % columns.length
      this.id = room.tasks.find((t) => lane[t.status] === this.column)?.id || ''
    } else if (current && (vertical || page || home || end)) {
      const index = cards.indexOf(current)
      const next = home ? 0 : end ? cards.length - 1 : index + vertical + page * 3
      this.id = cards[Math.max(0, Math.min(cards.length - 1, next))].id
      this.column = col
    }
    room.update()
  }
}
function details(room: Room, nav: BoardNav, width: number) {
  const lines: { text: string; color?: string }[] = []
  function add(s: string, color?: string) {
    for (const text of wrap(clean(s), width, { hard: true }).split('\n')) lines.push({ text, color })
  }
  function timeline(task?: Task) {
    const rows = room.work?.timeline(room.tasks, task) ?? []
    for (const r of rows.slice(0, task ? 4 : 60)) {
      const when = r.active ? '● LIVE' : clock(new Date(r.time).toISOString())
      add(when + '  @' + handle(r.agent) + ' · ' + present(r.title, room.tasks), r.active ? tint[r.agent] : blue)
      add('  ╰─ ' + r.detail, grey)
    }
    if (!task && !rows.length) add('No task activity yet.', grey)
  }
  const task = nav.panel === 'task' ? nav.selected(room.tasks) : undefined
  if (nav.panel === 'agents') {
    const a = nav.agent && agents.includes(nav.agent) ? nav.agent : agents[0]
    add(names[a] + ' · ' + room.status[a] + ' · ' + room.pair[a], tint[a])
    add('SUBAGENTS   ' + room.running(a) + ' running', purple)
    add((room.bots[a].model || 'default model') + ' · ' + effortLabel(room.bots[a]) + ' effort', grey)
    for (const w of room.workers[a].values()) {
      add(
        '↳ ' + (w.name || w.id.slice(0, 8)) + ' · ' + w.status + (w.detail ? ' · ' + w.detail : ''),
        w.status === 'failed' ? red : tint[a],
      )
      if (w.task) add(present(w.task, room.tasks))
    }
    if (!room.workers[a].size) add('No subagents this run.', grey)
    add('ASSIGNED WORK', purple)
    for (const t of room.tasks.filter((t) => t.owner === a && t.status !== 'recorded'))
      add(number(room, t) + '  ' + t.status + ' · ' + present(t.description, room.tasks))
    add('RECENT ACTIVITY', purple)
    for (const r of room.rows
      .filter((r) => r.label === '@' + a + ' tool' || r.label === '@' + a + ' error')
      .slice(-10)
      .reverse())
      add(clock(r.time) + '  ' + presentRow(r, room.tasks))
  } else if (nav.panel === 'activity') {
    add('NEEDS ATTENTION', purple)
    const items = room.work ? insights(room.tasks, room.work) : []
    for (const i of items)
      add('@' + handle(i.agent) + ' · ' + (i.task ? present(i.task, room.tasks) + ' · ' : '') + i.reason)
    if (!items.length) add('No pending reminders.', grey)
    add('RECENT ACTIVITY', purple)
    timeline()
    if (room.work?.untracked().length) {
      add('UNTRACKED ACTIVITY', purple)
      add('Use /track ACTIVITY TASK or /track ACTIVITY dismiss.', grey)
    }
    for (const r of room.work?.untracked() ?? []) {
      add(
        '╭─ ' + r.id.slice(0, 8) + ' · @' + handle(r.agent) + ' · ' + clock(new Date(r.time).toISOString()),
        tint[r.agent],
      )
      add('╰─ ' + r.count + ' events · ' + r.last)
    }
  } else if (nav.panel === 'decisions') {
    add('DECISIONS', purple)
    for (const d of room.decisions.slice().reverse()) add(present(d, room.tasks))
    if (!room.decisions.length) add('No decisions yet.', grey)
  } else {
    const related = peerMessages(room).filter(
      (r) => !task || r.text.toLowerCase().includes(task.id.slice(0, 8).toLowerCase()),
    )
    if (task) {
      add(number(room, task) + '  ' + present(task.description, room.tasks), purple)
      add(task.id.slice(0, 8) + ' · ' + task.status + ' · ' + (task.owner ? '@' + handle(task.owner) : 'Unassigned'))
      if (task.status === 'blocked') add('/resolve ' + task.id.slice(0, 8) + ' approve|revise', red)
      const d = task.details
      if (d) {
        add(
          'REPORTED · ' +
            phase(task, room.tasks, room.work) +
            (task.updated ? ' · ' + new Date(task.updated).toLocaleString() : ''),
          purple,
        )
        if (task.note) add(present(task.note, room.tasks), grey)
        for (const [i, c] of d.criteria.entries())
          add((d.checked.includes(i + 1) ? '✓ ' : '○ ') + (i + 1) + ' ' + present(c, room.tasks))
        if (!d.criteria.length) add('No explicit completion criteria.', grey)
        for (const item of d.artifacts) add(item.kind + ' · ' + item.ref)
        for (const id of d.dependencies) {
          const dep = room.tasks.find((t) => t.id === id)
          add(
            'Depends on ' +
              present(id, room.tasks) +
              ' · ' +
              (dep?.status ?? 'missing'),
          )
        }
      }
      if (room.work) {
        const { count, latest } = room.work.summary(task)
        if (latest)
          add(
            'OBSERVED · ' +
              count +
              ' events · ' +
              latest.last +
              ' at ' +
              clock(new Date(latest.time).toISOString()),
            blue,
          )
        timeline(task)
        for (const fact of room.work.evidence.get(task.id) ?? [])
          add(
            'VERIFIED · ' +
              fact.source +
              ' · ' +
              fact.fact +
              ' · ' +
              clock(new Date(fact.time).toISOString()),
            green,
          )
        for (const item of insights(room.tasks, room.work).filter((i) => i.task === task.id))
          add('@' + handle(item.agent) + ' · ' + item.reason, 'yellow')
      }
      add('REVIEW HISTORY', purple)
      const events = room.taskHistory(task.id)
      for (const e of events)
        add(
          clock(e.time.replace(' ', 'T') + 'Z') +
            '  @' +
            e.actor +
            '  ' +
            e.action.replaceAll('_', ' ') +
            (e.note ? ' · ' + present(e.note, room.tasks) : ''),
        )
      if (!events.length) add(present(task.note, room.tasks) || 'No review events yet.', grey)
      const commits = new Set(
        related.flatMap((r) =>
          r.text.split(' · ').filter((v) => /^[a-f0-9]{7,64}$/i.test(v) && !task.id.startsWith(v)),
        ),
      )
      if (commits.size) {
        add('LINKED COMMITS', purple)
        add([...commits].join('  '), grey)
      }
    }
    add(task ? 'RELATED MESSAGES' : 'LIVE COLLABORATION', purple)
    for (const r of related.reverse()) add(clock(r.time) + '  ' + r.label + '  ' + presentPeer(r.text, room.tasks))
    if (!related.length) add('No messages yet.', grey)
  }
  return lines
}

function Engineer({ room, a, h, w }: { room: Room; a: Agent; h: number; w: number }) {
  const usage = room.usage[a]
  const assigned = room.tasks.find((t) => room.work?.active[a] === t.id)
  const current = room.work?.current(a)
  const reason = current?.reason
  const prefix = reason && reason !== assigned?.description ? reason + ' · ' : ''
  const record = current?.record
  const untracked = room.work?.untracked(a).length ?? 0
  const workers = [...room.workers[a].values()].sort(
    (a, b) => Number(b.status === 'running') - Number(a.status === 'running'),
  )
  return (
    <Box
      width={w}
      height={h}
      flexDirection="column"
      borderStyle="round"
      borderColor={tint[a]}
      paddingX={w > 22 ? 1 : 0}
    >
      <Box justifyContent="space-between" height={1}>
        <Text bold color={tint[a]} wrap="truncate">
          {a === 'claude' ? '◆' : '◇'} {names[a]}
        </Text>
        <Text wrap="truncate" color={tint[a]}>
          <Activity room={room} a={a} short={w < 52} compact={w < 31} />
        </Text>
        {w >= 39 && (
          <Text color={grey}>
            {usage ? Math.round((usage.used / usage.limit) * 100) + '% ctx' : room.running(a) + ' running'}
          </Text>
        )}
      </Box>
      {h >= 4 && (
        <Text wrap="truncate">
          {assigned
            ? number(room, assigned) + '  ' + prefix + clean(assigned.description)
            : reason || (untracked
                ? '⚠ ' + untracked + ' untracked · U activity'
                : room.status[a] === 'working'
                  ? 'Working on current turn'
                  : 'No active task')}
        </Text>
      )}
      {h >= 5 && (
        <Text color={grey} wrap="truncate">
          {record && !room.running(a)
            ? record.last + ' · ' + record.count + (record.count === 1 ? ' event' : ' events')
            : 'SUBAGENTS ' + room.running(a) + ' running' +
              (w >= 46
                ? ' · ' + effortLabel(room.bots[a]) + ' · ' + clean(room.bots[a].model || '…')
                : ' · ' + workers.length + ' total')}
        </Text>
      )}
      {workers.slice(0, Math.max(0, h - 5)).map((w) => (
        <Text
          key={w.id}
          wrap="truncate"
          color={w.status === 'done' ? green : w.status === 'failed' ? red : tint[a]}
        >
          {' '}
          ↳ {clean(w.name || w.id.slice(0, 8))} · {w.status}
          {w.task ? '  ' + clean(w.task) : ''}
        </Text>
      ))}
    </Box>
  )
}

export function Kanban({
  room,
  nav,
  width,
  rows,
  exit,
}: {
  room: Room
  nav: BoardNav
  width: number
  rows: number
  exit: boolean
}) {
  const selected = nav.selected(room.tasks)
  const col = selected ? lane[selected.status] : nav.column
  const done = room.tasks.filter((t) => t.status === 'complete').length
  const total = room.tasks.filter((t) => t.status !== 'recorded').length
  const bar = total ? Math.round((12 * done) / total) : 0
  const attention = room.work ? insights(room.tasks, room.work).length : 0
  const { n, first, w } = layout(width, col, nav.first)
  nav.first = first
  const h = rows >= 30 ? 7 : rows >= 22 ? 5 : rows >= 17 ? 4 : 3
  const feed = rows >= 28 ? 6 : rows >= 20 ? 5 : rows >= 16 ? 3 : 1
  const title = rows >= 24 ? 3 : 1
  const middle = rows - h - feed - title - 1
  const cardHeight = middle >= 7 ? 5 : 4
  const slots = Math.max(1, Math.floor((middle - 1) / cardHeight))
  const recent = peerMessages(room).slice(-Math.max(1, feed - 3))
  const panel = nav.panel ? details(room, nav, width - 4) : []
  const start = Math.min(nav.scroll, Math.max(0, panel.length - (rows < 11 ? rows - 2 : rows - 5)))
  const footer = exit
    ? 'Ctrl+C again to exit'
    : nav.panel
      ? 'I message   ↑↓ scroll   Esc back   Tab agents'
      : width >= 102
        ? 'I message   ← → columns   ↑↓ cards   Enter details   Tab agents   U activity   M feed   D decisions   Ctrl+B chat'
        : width >= 60
          ? 'I message  ←→ ↑↓ move  Enter view  U activity  Ctrl+B chat'
          : 'I message  U activity  Esc chat'
  if (rows < 11)
    return (
      <Box height={rows} flexDirection="column">
        <Text wrap="truncate">
          BOARD {done}/{total}
          {attention ? ' · U ' + attention + ' ' : ' '}
          {agents.map((a) => (
            <Text key={a} color={tint[a]}>
              {' '}
              {names[a][0]} <Activity room={room} a={a} short compact />
            </Text>
          ))}
        </Text>
        <Box flexGrow={1} flexDirection="column" overflow="hidden">
          {nav.panel ? (
            panel.slice(start, start + Math.max(0, rows - 2)).map((r, i) => (
              <Text key={i} wrap="truncate">
                <Participants text={r.text} />
              </Text>
            ))
          ) : (
            <Text wrap="truncate">
              {columns[col]} {selected?.description || 'Empty'}
            </Text>
          )}
        </Box>
        <Text wrap="truncate" color={grey}>
          <Participants text={footer} />
        </Text>
      </Box>
    )
  return (
    <Box width={width} height={rows} flexDirection="column" overflow="hidden">
      {nav.panel ? (
        <Box height={rows - 1} flexDirection="column" borderStyle="round" borderColor={purple} paddingX={1}>
          <Text bold color={purple}>
            BOARD / {nav.panel.toUpperCase()} {start + 1}–{Math.min(panel.length, start + rows - 5)}/
            {panel.length}
          </Text>
          <Text wrap="truncate">
            {agents.map((a) => (
              <Text key={a} color={tint[a]}>
                {names[a]} <Activity room={room} a={a} short compact />{' '}
              </Text>
            ))}
          </Text>
          {panel.slice(start, start + rows - 5).map((r, i) => (
            <Text key={i} color={r.color} wrap="truncate">
              <Participants text={r.text || ' '} />
            </Text>
          ))}
        </Box>
      ) : (
        <>
          <Box
            height={title}
            borderStyle={title === 3 ? 'round' : undefined}
            borderColor={edge}
            justifyContent="space-between"
            paddingX={1}
          >
            <Text bold color={purple} wrap="truncate">
              BOARD{attention ? ' · ' + attention + ' need attention (U)' : ''}
              {width >= 52 ? '   ' + clean(room.session.name || 'Tussle') : ''}
            </Text>
            <Box flexShrink={0}>
              <Text color={green}>
              {done}/{total} done {width >= 52 ? '━'.repeat(bar) + '─'.repeat(12 - bar) : ''}
              </Text>
            </Box>
          </Box>
          <Box height={h} gap={1}>
            {agents.map((a, i) => (
              <Engineer key={a} room={room} a={a} h={h} w={Math.floor((width - agents.length + 1 + i) / agents.length)} />
            ))}
          </Box>
          <Box height={middle} gap={1}>
            {columns.slice(first, first + n).map((label, j) => {
              const index = first + j
              const tasks = room.tasks.filter((t) => lane[t.status] === index)
              const cursor = selected ? tasks.indexOf(selected) : -1
              const skip = Math.max(0, cursor - slots + 1)
              const visible = tasks.slice(skip, skip + slots)
              return (
                <Box
                  key={label}
                  flexDirection="column"
                  width={w + (j === n - 1 ? (width + 1) % (w + 1) : 0)}
                  height={middle}
                >
                  <Text
                    bold
                    color={index === col ? dark : colors[index]}
                    backgroundColor={index === col ? colors[index] : undefined}
                    wrap="truncate"
                  >
                    {index === col ? '› ' : ''}
                    {tasks.length > slots ? skip + 1 + '–' + (skip + visible.length) + '/' : ''}
                    {tasks.length} {label}
                  </Text>
                  {visible.map((t) => {
                    const active = t === selected
                    const color =
                      t.status === 'blocked'
                        ? red
                        : t.status === 'changes'
                          ? 'yellow'
                          : index === 4
                            ? green
                            : index === 2
                              ? purple
                              : t.owner
                                ? tint[t.owner]
                                : grey
                    const owner = t.owner ? (t.details?.automatic ? 'Auto ' : '') + '@' + handle(t.owner) : 'Unassigned'
                    const status = phase(t, room.tasks, room.work)
                    const badge =
                      t.status === 'review' && t.owner
                        ? (w >= 27 ? owner + ' → @' : '→ @') + handle(next(t.owner, agents))
                        : ['Open', 'Working', 'Approved', 'Complete'].includes(status)
                          ? owner
                          : status + ' ' + owner
                    const d = t.details
                    const meta =
                      d &&
                      [
                        d.criteria.length ? d.checked.length + '/' + d.criteria.length + ' checks' : '',
                        d.artifacts.length ? d.artifacts.length + ' linked' : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    return (
                      <Box
                        key={t.id}
                        height={cardHeight}
                        borderStyle={active ? 'double' : 'round'}
                        borderColor={active ? color : edge}
                        flexDirection="column"
                        paddingX={1}
                      >
                        <Text color={color} bold wrap="truncate">
                          {index === 4 ? '✓ ' : active ? '› ' : ''}
                          {number(room, t)} <Participants text={badge} />
                        </Text>
                        {wrap(clean(present(t.description, room.tasks)), w - 4, { hard: true })
                          .split('\n')
                          .slice(0, meta ? 1 : cardHeight - 3)
                          .map((line, i) => (
                            <Text wrap="truncate" key={i}>
                              {line}
                            </Text>
                          ))}
                        {meta && cardHeight >= 5 && (
                          <Text color={grey} wrap="truncate">
                            {meta}
                          </Text>
                        )}
                      </Box>
                    )
                  })}
                  {!tasks.length && (
                    <Text color={edge} wrap="truncate">
                      {' '}
                      ┄ Empty
                    </Text>
                  )}
                </Box>
              )
            })}
          </Box>
          <Box
            height={feed}
            flexDirection="column"
            borderStyle={feed >= 3 ? 'round' : undefined}
            borderColor={edge}
            paddingX={1}
          >
            <Text bold color={purple} wrap="truncate">
              LIVE COLLABORATION · {room.collaboration?.paused() ? 'Paused' : 'Peers live'}
              {width > 58 ? '   U activity   M messages   D decisions' : ''}
            </Text>
            {feed > 3 &&
              (!recent.length ? (
                <Text color={grey} wrap="truncate">
                  {room.tasks.length
                    ? 'No peer messages yet'
                    : 'No shared tasks yet. Ask all agents to divide the work.'}
                </Text>
              ) : (
                recent.map((r, i) => (
                  <Text key={i} wrap="truncate">
                    <Text color={grey}>{clock(r.time)} </Text>
                    <Participants text={r.label} /> {clean(presentPeer(r.text, room.tasks))}
                  </Text>
                ))
              ))}
          </Box>
        </>
      )}
      <Text color={exit ? red : grey} wrap="truncate">
        {' '}
        <Participants text={footer} />
      </Text>
    </Box>
  )
}
