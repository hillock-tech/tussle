import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { agents, type Agent, type Pair, redact } from './profile.js'
import { next } from './roster.js'
import { metadata } from './messaging.js'
import { unfinished, type Task, type Tasks } from './tasks.js'

export type ActivityRecord = {
  id: string
  agent: Agent
  task: string | null
  count: number
  last: string
  time: number
}
export type Evidence = { source: string; fact: string; time: number }
export type Provider = {
  name: string
  check: (kind: string, ref: string, agent: Agent) => string | undefined
}

// Providers can contribute facts, never change task state. Only inspect metadata
// for explicitly linked relative files. Do not follow links outside a workspace.
export function files(paths: Partial<Pair>): Provider {
  return {
    name: 'Workspace',
    check(kind, ref, agent) {
      if (kind !== 'file') return
      let path = paths[agent]
      if (!path) return
      for (const part of ref.split('/')) {
        if (!part || ['.', '..', '.tussle', '.git'].includes(part)) return
        path = join(path, part)
        const info = lstatSync(path, { throwIfNoEntry: false })
        if (!info) return 'Missing file'
        if (info.isSymbolicLink()) return
      }
      const file = lstatSync(path)
      if (file.isFile())
        return 'File present · ' + file.size + ' bytes · modified ' + file.mtime.toISOString()
    },
  }
}

function activity(kind: string, data: unknown) {
  if (kind === 'diff') return data ? 'Diff received' : undefined
  if (kind !== 'tool' && kind !== 'subagent item/started') return
  const x = data as {
    rawInput?: { ServerName?: string }
    args?: { ServerName?: string }
    name?: string
    server?: string
    tool?: string
    type?: string
    item?: { type: string; server?: string; tool?: string }
  }
  const item = x?.item ?? x
  if (
    !item ||
    item.server === 'tussle' ||
    (x.name === 'call_mcp_tool' && (x.rawInput ?? x.args)?.ServerName === 'tussle') ||
    x.name?.startsWith('mcp__tussle__') ||
    ['agentMessage', 'reasoning', 'userMessage', 'contextCompaction'].includes(item.type ?? '')
  )
    return
  const name = item.server ? item.server + '.' + item.tool : x.name || item.type || 'Tool'
  return /^[\w.:-]{1,100}$/.test(name) ? redact(name) : 'Tool'
}
export class Work {
  private turns = new Map<Agent, { title: string; card?: string }>()
  active: Partial<Pair> = {}
  private group: Partial<Pair> = {}
  private tasks?: Tasks
  records: ActivityRecord[]
  evidence = new Map<string, Evidence[]>()
  constructor(
    private db: DatabaseSync,
    private session: string,
    private providers: Provider[] = [],
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS work_activity(
      id TEXT PRIMARY KEY,session TEXT,agent TEXT,task TEXT,count INTEGER,last TEXT,time INTEGER);
      CREATE INDEX IF NOT EXISTS work_by_session ON work_activity(session)`)
    this.records = db
      .prepare('SELECT id,agent,task,count,last,time FROM work_activity WHERE session=? ORDER BY time DESC')
      .all(session) as ActivityRecord[]
  }
  autoTrack(tasks: Tasks) {
    this.tasks = tasks
    // Legacy groups lack a prompt ID. Keep their evidence together per agent.
    const legacy: Partial<Pair> = {}
    for (const row of this.untracked().reverse()) {
      row.task = tasks.recordActivity(row.id, 'Earlier activity', legacy[row.agent])
      legacy[row.agent] = row.task
    }
    for (const t of tasks.list())
      if (t.details?.automatic && t.status === 'claimed') tasks.finishRecording(t.id)
  }
  begin(participants: Agent[], text: string) {
    const turn = { title: 'Session activity' }
    try {
      turn.title = metadata(text.split(/\r?\n/)[0]).slice(0, 90)
    } catch {
      // Never copy code or credentials into a shared title.
    }
    let changed = false
    for (const a of participants) {
      if (this.release(a)) changed = true
      this.turns.set(a, turn)
    }
    return changed
  }
  takeover(task: Task) {
    if (task.details?.automatic) return
    for (const [a, turn] of this.turns) {
      if (turn.card !== task.id) continue
      this.turns.delete(a)
      if (this.active[a] === task.id && a !== task.owner) this.focus(a)
    }
  }
  private release(a: Agent) {
    const turn = this.turns.get(a)
    this.turns.delete(a)
    if (!turn?.card) return false
    if (this.active[a] === turn.card) this.focus(a)
    if ([...this.turns.values()].includes(turn)) return false
    return this.tasks?.finishRecording(turn.card) ?? false
  }
  focus(a: Agent, id?: string) {
    if (this.active[a] !== id) delete this.group[a]
    this.active[a] = id
  }
  idle(a: Agent) {
    this.focus(a)
    delete this.group[a]
    return this.release(a)
  }
  observe(a: Agent, kind: string, data: unknown) {
    const last = activity(kind, data)
    if (!last) return
    let r = this.records.find((r) => r.id === this.group[a])
    if (!r) {
      r = { id: randomUUID(), task: this.active[a] ?? null, agent: a, last, time: Date.now(), count: 0 }
      this.group[a] = r.id
      this.records.unshift(r)
    }
    r.count++
    r.time = Date.now()
    r.last = last
    this.db
      .prepare('INSERT OR REPLACE INTO work_activity VALUES(?,?,?,?,?,?,?)')
      .run(r.id, this.session, a, r.task, r.count, last, r.time)
    if (!r.task && this.tasks) {
      const turn = this.turns.get(a) ?? { title: 'Background activity' }
      this.turns.set(a, turn)
      r.task = this.tasks.recordActivity(r.id, turn.title, turn.card)
      turn.card = r.task
      this.active[a] = r.task
    }
    return r
  }
  untracked(a?: Agent) {
    return this.records.filter((r) => !r.task && (!a || r.agent === a))
  }
  attach(prefix: string, task: Task | null, actor?: Agent) {
    const rows = this.untracked(actor).filter((r) => r.id.startsWith(prefix))
    if (rows.length !== 1 || !prefix) throw Error('Choose one untracked activity ID.')
    const row = rows[0]
    if (task && task.owner !== row.agent) throw Error('Choose a task owned by the same agent.')
    if (task) {
      this.db
        .prepare('UPDATE work_activity SET task=? WHERE session=? AND id=?')
        .run(task.id, this.session, row.id)
      row.task = task.id
    } else {
      this.db.prepare('DELETE FROM work_activity WHERE session=? AND id=?').run(this.session, row.id)
      this.records = this.records.filter((r) => r !== row)
    }
    if (this.group[row.agent] === row.id) delete this.group[row.agent]
  }
  verify(tasks: Task[]) {
    this.evidence.clear()
    for (const task of tasks) {
      if (!task.owner) continue
      const facts: Evidence[] = []
      for (const { kind, ref } of task.details?.artifacts ?? []) {
        for (const provider of this.providers) {
          try {
            const result = provider.check(kind, ref, task.owner)
            if (result)
              facts.push({ source: provider.name, fact: ref + ' · ' + redact(result), time: Date.now() })
          } catch {
            /* An inaccessible provider cannot verify the report. */
          }
        }
      }
      if (facts.length) this.evidence.set(task.id, facts)
    }
  }
  summary(task: Task) {
    const groups = this.records.filter((r) => r.task === task.id)
    const latest = groups.reduce<ActivityRecord | undefined>(
      (prev, r) => (!prev || r.time > prev.time ? r : prev),
      undefined,
    )
    return { count: groups.reduce((sum, r) => sum + r.count, 0), latest }
  }
}

export function phase(t: Task, tasks: Task[], work?: Work) {
  if (t.status === 'recorded') return 'Recorded'
  if (t.status === 'complete') return 'Complete'
  if (t.status === 'blocked') return 'Blocked'
  if (t.status === 'review') return 'Review'
  if (t.details?.state === 'paused') return 'Paused'
  if (t.details?.state === 'waiting' || unfinished(t, tasks).length) return 'Waiting'
  if (t.status === 'approved') return 'Approved'
  if (t.status === 'open') return 'Open'
  if (t.status === 'changes')
    return work?.active[t.owner!] === t.id || t.details?.revising ? 'Revising' : 'Revise'
  if (t.details?.automatic) return 'Working'
  return work && work.active[t.owner!] !== t.id ? 'Idle' : 'Working'
}
export const linkable = (tasks: Task[], agent: Agent) =>
  tasks.some((t) => t.owner === agent && ['claimed', 'changes', 'approved'].includes(t.status))
export function insights(tasks: Task[], work: Work, now = Date.now()) {
  const items: { agent: Agent; task?: string; reason: string }[] = []
  for (const t of tasks) {
    if (!t.owner || t.details?.automatic || ['complete', 'blocked'].includes(t.status)) continue
    const agent = t.status === 'review' ? next(t.owner, agents) : t.owner
    const add = (reason: string) => items.push({ agent, task: t.id, reason })
    const d = t.details
    const last = Math.max(t.updated ?? 0, work.summary(t).latest?.time ?? 0)
    if (d?.state === 'paused') continue
    if (unfinished(t, tasks).length) add('Waiting on dependencies')
    else if (d?.state === 'waiting') add('Waiting for input')
    else if (t.status === 'review') add('Review pending')
    else if (t.status === 'changes') add('Revision pending')
    else if (t.status === 'approved')
      add(d && d.checked.length < d.criteria.length ? 'Criteria outstanding' : 'Confirm completion')
    else if (last && now - last >= 15 * 60000) add('No recorded progress for 15m')
  }
  for (const agent of agents) {
    const n = work.untracked(agent).length
    // Untracked activity only matters while the agent owns work it could link to.
    if (n && linkable(tasks, agent))
      items.push({
        agent,
        reason: n + (n === 1 ? ' untracked activity group' : ' untracked activity groups'),
      })
  }
  return items
}
