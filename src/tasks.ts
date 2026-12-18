import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { all, type Agent } from './profile.js'
import { z } from 'zod'
import { metadata, tool, type ExtraTool } from './messaging.js'

const text = z.string().min(1).max(320)
const id = z.uuid()
const artifact = z.strictObject({ kind: z.string().regex(/^[a-zA-Z][\w-]{0,31}$/), ref: text })
const progress = z.strictObject({
  checked: z.array(z.number().int().min(1).max(12)).max(12).optional(),
  artifact: artifact.optional(),
  state: z.enum(['working', 'waiting', 'paused']).optional(),
})
type Progress = z.infer<typeof progress>
export type Details = {
  automatic?: boolean
  revising?: boolean
  criteria: string[]
  checked: number[]
  dependencies: string[]
  artifacts: z.infer<typeof artifact>[]
  state: NonNullable<Progress['state']>
}
function empty(): Details {
  return { criteria: [], checked: [], dependencies: [], artifacts: [], state: 'working' }
}
export type Task = {
  id: string
  owner: Agent | null
  description: string
  status: 'open' | 'claimed' | 'review' | 'changes' | 'blocked' | 'approved' | 'complete' | 'recorded'
  details?: Details
  updated?: number
  rounds: number
  note: string
}

const actions = ['progress', 'submit', 'approve', 'request_changes', 'complete'] as const
type Action = (typeof actions)[number]
export function unfinished(t: Task, tasks: Task[]) {
  return (
    t.details?.dependencies.filter(
      (id) => !tasks.some((task) => task.id === id && task.status === 'complete'),
    ) ?? []
  )
}
function applyReport(d: Details, report?: Progress) {
  if (report?.checked) {
    if (report.checked.some((n) => n > d.criteria.length)) throw Error('Unknown criterion number.')
    d.checked = [...new Set(report.checked)]
  }
  if (report?.artifact) {
    const item = { kind: report.artifact.kind, ref: metadata(report.artifact.ref) }
    if (/[?#].*=|:\/\/[^/]*@/.test(item.ref)) throw Error('Remove URL credentials and query parameters.')
    if (!d.artifacts.some((v) => v.ref === item.ref && v.kind === item.kind)) {
      if (d.artifacts.length >= 24) throw Error('Too many artifacts.')
      d.artifacts.push(item)
    }
  }
}

export class Tasks {
  constructor(
    private db: DatabaseSync,
    private session: string,
    private onBlocked: (task: Task) => void,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS task_events(
      task TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, note TEXT NOT NULL,
      rounds INTEGER NOT NULL, time TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE INDEX IF NOT EXISTS task_events_by_task ON task_events(task);
      CREATE TABLE IF NOT EXISTS task_details(task TEXT PRIMARY KEY, data TEXT NOT NULL)`)
  }

  history(id: string) {
    return this.db
      .prepare(
        `SELECT actor,action,note,time FROM task_events e
      JOIN tasks t ON t.id=e.task WHERE t.session=? AND e.task=? ORDER BY e.rowid`,
      )
      .all(this.session, id) as { actor: string; action: string; note: string; time: string }[]
  }

  list(): Task[] {
    return this.db
      .prepare(
        `SELECT t.id,t.owner,t.description,t.status,e.rounds,e.note,d.data,unixepoch(e.time)*1000 updated
      FROM tasks t LEFT JOIN task_details d ON d.task=t.id JOIN task_events e ON e.rowid=(SELECT max(rowid) FROM task_events WHERE task=t.id)
      WHERE t.session=? ORDER BY t.rowid`,
      )
      .all(this.session)
      .map(({ data, ...row }) => ({ ...row, details: data ? JSON.parse(String(data)) : empty() })) as Task[]
  }

  // Recording observed activity is passive, even while a decision blocks agent actions.
  // Recheck the link under the write lock in case another session view resumed first.
  recordActivity(group: string, title: string, existing?: string) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db
        .prepare('SELECT agent,task,last,time FROM work_activity WHERE session=? AND id=?')
        .get(this.session, group)
      if (!row) throw Error('Unknown activity group.')
      const id = row.task ? String(row.task) : existing ?? randomUUID()
      if (!row.task && !existing) {
        this.db.prepare('INSERT INTO tasks(id,session,owner,description,status) VALUES(?,?,?,?,?)')
          .run(id, this.session, row.agent, title, 'claimed')
        this.db.prepare('INSERT INTO task_details VALUES(?,?)')
          .run(id, JSON.stringify({ ...empty(), automatic: true }))
        this.db.prepare(`INSERT INTO task_events(task,actor,action,note,rounds,time)
          VALUES(?,?,'record','Automatically recorded activity',0,datetime(? / 1000,'unixepoch'))`)
          .run(id, row.agent, row.time)
      }
      if (!row.task) {
        this.db.prepare('UPDATE work_activity SET task=? WHERE session=? AND id=?')
          .run(id, this.session, group)
      }
      this.db.exec('COMMIT')
      return id
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // End a passive recording without granting approval or satisfying dependencies.
  // An owner who reported progress or submitted it has taken over the card.
  finishRecording(id: string) {
    return this.db.prepare(`UPDATE tasks SET status='recorded'
      WHERE session=? AND id=? AND status='claimed' AND EXISTS (
        SELECT 1 FROM task_details WHERE task=? AND json_extract(data,'$.automatic')=1)`)
      .run(this.session, id, id).changes > 0
  }

  // Serialize the transition and its audit event across processes sharing a session.
  // An agent was turned off. Work it was doing goes back to the board, and cards
  // waiting on its approval or completion move to the next active agent.
  release(a: Agent, active: readonly Agent[]) {
    const order = [...all.slice(all.indexOf(a) + 1), ...all.slice(0, all.indexOf(a))]
    const heir = order.find((x) => active.includes(x))
    return this.list()
      .filter((t) => t.owner === a && !['open', 'complete', 'recorded'].includes(t.status))
      .map((t) =>
        this.change('tussle', 'release', t.id, a + ' turned off', (task) => {
          if (['claimed', 'changes'].includes(task.status) || !heir) {
            task.owner = null
            task.status = 'open'
          } else task.owner = heir
        }),
      )
  }

  private change(
    actor: Agent | 'user' | 'tussle',
    action: string,
    id: string,
    note: string,
    apply: (task: Task, tasks: Task[]) => void,
    description?: string,
  ): Task {
    this.db.exec('BEGIN IMMEDIATE')
    let task: Task
    try {
      const tasks = this.list()
      if (actor !== 'user' && actor !== 'tussle' && tasks.some((t) => t.status === 'blocked'))
        throw Error('Waiting for a user decision.')
      const found = tasks.find((t) => t.id === id)
      if (!found && !description) throw Error('Unknown task.')
      task = found ?? { id, owner: null, description: description!, status: 'open', rounds: 0, note: '' }
      task.details ??= empty()
      apply(task, tasks)
      this.db.prepare('INSERT OR REPLACE INTO task_details VALUES(?,?)').run(id, JSON.stringify(task.details))
      task.note = note
      if (!found)
        this.db
          .prepare('INSERT INTO tasks(id,session,description,status) VALUES(?,?,?,?)')
          .run(id, this.session, task.description, task.status)
      else
        this.db
          .prepare('UPDATE tasks SET owner=?, status=? WHERE id=? AND session=?')
          .run(task.owner, task.status, id, this.session)
      this.db
        .prepare('INSERT INTO task_events(task,actor,action,note,rounds) VALUES(?,?,?,?,?)')
        .run(id, actor, action, note, task.rounds)
      if (actor === 'user') this.decision('user', id + ' ' + action + ' ' + note)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    if (task.status === 'blocked') this.onBlocked(task)
    return { ...task, updated: Date.now() }
  }

  create(a: Agent, description: string, criteria: string[] = [], dependencies: string[] = []) {
    return this.change(
      a,
      'create',
      randomUUID(),
      '',
      (t, tasks) => {
        if (dependencies.some((d) => !tasks.some((other) => other.id === d)))
          throw Error('Unknown dependency in this session.')
        t.details!.criteria = [...new Set(criteria.map(metadata))]
        t.details!.dependencies = [...new Set(dependencies)]
      },
      metadata(description),
    )
  }

  claim(a: Agent, id: string) {
    return this.change(a, 'claim', id, '', (t) => {
      if (t.owner !== null || t.status !== 'open') throw Error('Task already claimed.')
      t.owner = a
      t.status = 'claimed'
    })
  }

  update(a: Agent, id: string, action: Action, note?: string, report?: Progress) {
    if (!actions.includes(action)) throw Error('Invalid task action.')
    if (action === 'request_changes' && !note) throw Error('Explain the requested changes.')
    if (report) progress.parse(report)
    if (report && action !== 'progress' && action !== 'submit') throw Error('Use progress or submit for a report.')
    if (action === 'submit' && report?.state && report.state !== 'working')
      throw Error('Submit only working tasks. Use progress to report waiting or paused.')
    return this.change(a, action, id, note === undefined ? '' : metadata(note), (t, tasks) => {
      const d = t.details!
      delete d.automatic
      if (action === 'progress' || action === 'complete') {
        if (t.owner !== a || !['claimed', 'changes', 'approved'].includes(t.status))
          throw Error('Only the owner may report active work.')
        if (action === 'complete') {
          if (t.status !== 'approved') throw Error('Independent approval required before completion.')
          if (unfinished(t, tasks).length) throw Error('Finish dependencies first.')
          if (d.criteria.some((_, i) => !d.checked.includes(i + 1))) throw Error('Unmet completion criteria.')
          if (!note) throw Error('Summarize the completed outcome.')
          t.status = 'complete'
          d.state = 'working'
          return
        }
        applyReport(d, report)
        d.revising = t.status === 'changes'
        d.state = report?.state ?? 'working'
        if (d.state !== 'working' && !note) throw Error('Explain why work is waiting or paused.')
      } else if (action === 'submit') {
        if (t.owner !== a || !['claimed', 'changes'].includes(t.status))
          throw Error('Only the owner may submit a claimed or revised task.')
        applyReport(d, report)
        d.state = 'working'
        d.revising = false
        t.status = 'review'
      } else {
        if (t.owner === a) throw Error('The owner cannot review their own task.')
        if (t.status !== 'review') throw Error('Task is not awaiting review.')
        if (action === 'approve') t.status = 'approved'
        else t.status = ++t.rounds >= 2 ? 'blocked' : 'changes'
      }
    })
  }

  latestResolution() {
    const last = this.db
      .prepare(
        `SELECT e.task FROM task_events e JOIN tasks t ON e.task=t.id
      WHERE t.session=? AND e.actor='user' ORDER BY e.rowid DESC LIMIT 1`,
      )
      .get(this.session)
    if (!last || this.history(String(last.task)).at(-1)?.actor !== 'user') return
    return this.list().find((t) => t.id === last.task)
  }

  // Only the terminal calls this method. Never register it as an agent tool.
  resolve(id: string, action: 'approve' | 'revise', note?: string) {
    if (action !== 'approve' && action !== 'revise') throw Error('Choose approve or revise.')
    return this.change('user', action, id, note ? metadata(note) : '', (t) => {
      if (t.status !== 'blocked') throw Error('Task does not require a user decision.')
      t.status = action === 'approve' ? 'approved' : 'changes'
      if (action === 'revise') t.rounds = 0
    })
  }

  private decision(actor: Agent | 'user', value: string) {
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO decisions(id,session,text) VALUES(?,?,?)')
      .run(id, this.session, actor + ' · ' + value)
    return id
  }
  recordDecision = (a: Agent, value: string) => this.decision(a, metadata(value))

  decisions(): string[] {
    return this.db
      .prepare('SELECT text FROM decisions WHERE session=? ORDER BY rowid')
      .all(this.session)
      .map((row) => String(row.text))
  }

  tools: ExtraTool[] = [
    tool('list_tasks', 'List tasks, owners, status and latest review notes.', z.strictObject({}), () =>
      this.list(),
    ),
    tool(
      'create_task',
      'Create a task for multi-step work in any domain, with concrete ordered completion criteria and optional existing prerequisite task IDs. Claim before starting.',
      z.strictObject({
        description: text,
        criteria: z.array(text).max(12).optional(),
        dependencies: z.array(id).max(12).optional(),
      }),
      (actor, p) => this.create(actor, p.description, p.criteria, p.dependencies),
    ),
    tool('claim_task', 'Atomically claim an open task for yourself.', z.strictObject({ id }), (actor, p) =>
      this.claim(actor, p.id),
    ),
    tool(
      'update_task',
      'Owner: progress selects active work; call it before using tools when switching or resuming a task. Optional report contains state, checked (all met criterion numbers starting at 1), artifact (kind and short ref, never content or private links). Explain waiting or paused in note. Submit for independent review; submit also accepts a report. Peer may approve or request_changes with a note. Owner may complete after approval, all criteria and dependencies, with an outcome note. Approval alone is not completion. Never invent verification or act just to clear the board.',
      z.strictObject({ id, action: z.enum(actions), note: text.optional(), report: progress.optional() }),
      (actor, p) => this.update(actor, p.id, p.action, p.note, p.report),
    ),
  ]
}
