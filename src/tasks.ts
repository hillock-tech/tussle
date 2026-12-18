import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { installRetention, type Retention } from './retention.js'
import { all, type Agent } from './profile.js'
import { next } from './roster.js'
import { z } from 'zod'
import { metadata, tool, type ExtraTool } from './messaging.js'

const text = z.string().min(1).max(320)
// A card is named by its canonical UUID or by its session-local reference, such as #12.
const id = z.union([z.uuid(), z.string().regex(/^#\d{1,6}$/)])
const short = z.string().regex(/^[\w.:+-][\w.:+, -]{0,39}$/)
// version names the revision of the material (commit, mix, draft). range narrows it to
// a part of that revision, such as 0:42, 0:30-0:45, L10-L20 or p3. Both are optional
// and carry no domain-specific meaning.
const artifact = z.strictObject({
  kind: z.string().regex(/^[a-zA-Z][\w-]{0,31}$/),
  ref: text,
  version: short.optional(),
  range: short.optional(),
})
const progress = z.strictObject({
  checked: z.array(z.number().int().min(1).max(12)).max(12).optional(),
  artifact: artifact.optional(),
  artifacts: z.array(artifact).min(1).max(6).optional(),
  state: z.enum(['working', 'waiting', 'paused']).optional(),
})
// What a reviewer actually checked. submission pins the review to the submission it read.
const review = z.strictObject({
  submission: z.number().int().min(1).optional(),
  coverage: z.enum(['full', 'partial']).optional(),
  missing: text.optional(),
  refs: z.array(artifact).min(1).max(6).optional(),
})
type Review = z.infer<typeof review>
// Detail reads return at most this many history events per card, newest last.
export const historyLimit = 12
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

const query = z.strictObject({
  version: z.literal(1).optional(),
  scope: z.enum(['mine', 'all']).optional(),
  since: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  cursor: z.string().max(512).optional(),
  ids: z.array(id).min(1).max(10).optional(),
})
type Query = z.infer<typeof query>
export type View = 'peer' | 'direct'
// since is null for a snapshot. A delta from 0 is a real delta, not a snapshot.
type Cursor = { a: Agent; view: View; scope: 'mine' | 'all'; since: number | null; hwm: number; r: number; o: number }
export type Card = {
  id: string
  ref?: number
  title: string
  status: Task['status']
  owner: Agent | null
  action:
    | 'claim'
    | 'continue'
    | 'revise'
    | 'review'
    | 'complete'
    | 'await_review'
    | 'await_dependencies'
    | 'await_user'
    | 'none'
  note?: string
  rounds?: number
  state?: Details['state']
  met?: string
  waitingOn?: string[]
  submission?: number
  coverage?: 'partial'
}
export type ReviewRecord = {
  submission: number
  reviewer: string
  action: string
  coverage: 'full' | 'partial'
  missing?: string
  refs?: z.infer<typeof artifact>[]
}
export type Scoped = {
  version: 1
  scope: 'mine' | 'all'
  revision: number
  since?: number
  snapshot?: true
  changes: Card[]
  removed?: string[]
  next: string | null
}
export type Detailed = {
  version: 1
  revision: number
  tasks: (Task & {
    ref: number
    revision: number
    submission: number
    reviews: ReviewRecord[]
    history: ReturnType<Tasks['history']>
    historyTotal: number
  })[]
}
// Cards an agent should see without asking: its own unfinished work, reviews it can do,
// a pending user decision, and open work whose prerequisites are done.
function relevant(c: Card) {
  if (c.action === 'none') return false
  return !(c.status === 'open' && c.action === 'await_dependencies')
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
  let added = false
  for (const a of [...(report?.artifact ? [report.artifact] : []), ...(report?.artifacts ?? [])]) {
    const item = reference(a)
    if (!d.artifacts.some((v) => same(v, item))) {
      if (d.artifacts.length >= 24) throw Error('Too many artifacts.')
      d.artifacts.push(item)
      added = true
    }
  }
  return added
}
function reference(a: z.infer<typeof artifact>) {
  const item = {
    kind: a.kind,
    ref: metadata(a.ref),
    ...(a.version ? { version: a.version.trim() } : {}),
    ...(a.range ? { range: a.range.trim() } : {}),
  }
  if (/[?#].*=|:\/\/[^/]*@/.test(item.ref)) throw Error('Remove URL credentials and query parameters.')
  return item
}
const same = (x: z.infer<typeof artifact>, y: z.infer<typeof artifact>) =>
  x.kind === y.kind && x.ref === y.ref && x.version === y.version && x.range === y.range

export class Tasks {
  constructor(
    private db: DatabaseSync,
    private session: string,
    private onBlocked: (task: Task) => void,
    retention?: Retention,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS task_events(
      task TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, note TEXT NOT NULL,
      rounds INTEGER NOT NULL, time TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE INDEX IF NOT EXISTS task_events_by_task ON task_events(task);
      CREATE TABLE IF NOT EXISTS task_details(task TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS board_revisions(session TEXT PRIMARY KEY, revision INTEGER NOT NULL)`)
    // Boards from before scoped reads have no per-card revision. Existing cards start at 0,
    // so they appear in a fresh snapshot and never in a delta until they change again.
    const columns = db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]
    if (!columns.some((c) => c.name === 'revision')) {
      try {
        db.exec('ALTER TABLE tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 0')
      } catch (e) {
        // Another process sharing the database may have added it first.
        if (!/duplicate column/i.test(String(e))) throw e
      }
    }
    db.exec(`CREATE INDEX IF NOT EXISTS tasks_by_revision ON tasks(session,revision);
      CREATE TABLE IF NOT EXISTS task_marks(task TEXT PRIMARY KEY, review_from INTEGER NOT NULL, submitted INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS task_reviews(task TEXT NOT NULL, submission INTEGER NOT NULL,
        reviewer TEXT NOT NULL, action TEXT NOT NULL, coverage TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS task_reviews_by_task ON task_reviews(task)`)
    // Session-local references (#1, #2, ...) are shorter than UUIDs in prompts and are
    // never reused within a session. Canonical UUIDs stay the stored identity.
    if (!(db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).some((c) => c.name === 'ref')) {
      try {
        db.exec('ALTER TABLE tasks ADD COLUMN ref INTEGER')
      } catch (e) {
        if (!/duplicate column/i.test(String(e))) throw e
      }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      installRetention(db, retention)
      const missing = db.prepare('SELECT rowid,session FROM tasks WHERE ref IS NULL ORDER BY rowid').all()
      const next = db.prepare('UPDATE tasks SET ref=(SELECT coalesce(max(ref),0)+1 FROM tasks WHERE session=?) WHERE rowid=?')
      for (const row of missing) next.run(row.session as string, row.rowid as number)
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS tasks_by_ref ON tasks(session,ref)')
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }

  // Resolve a UUID or a #n reference to the canonical id within this session only.
  lookup(value: string) {
    if (!value.startsWith('#')) return value
    const row = this.db.prepare('SELECT id FROM tasks WHERE session=? AND ref=?').get(this.session, Number(value.slice(1)))
    if (!row) throw Error('Unknown task reference ' + value + ' in this session.')
    return String(row.id)
  }

  submission(id: string) {
    return Number(this.db.prepare('SELECT submissions FROM task_totals WHERE task=?').get(id)?.submissions ?? 0)
  }

  // A shared artifact in this session, with the parts each agent has opened.
  private shared(id: string): { parts: string[]; readers?: Partial<Record<string, number[]>> } | undefined {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='artifacts'").get()) return
    const row = this.db.prepare('SELECT info FROM artifacts WHERE session=? AND id=?').get(this.session, id)
    return row ? JSON.parse(String(row.info)) : undefined
  }

  reviews(id: string): ReviewRecord[] {
    return this.db
      .prepare('SELECT submission,reviewer,action,coverage,data FROM task_reviews WHERE task=? ORDER BY rowid')
      .all(id)
      .map(({ data, ...row }) => ({ ...row, ...JSON.parse(String(data)) })) as ReviewRecord[]
  }

  // Advance the session revision and stamp the changed cards with it. Call inside the
  // write transaction so a card change and its revision commit together. Cards that
  // depend on a changed card are stamped too, since a finished prerequisite can make an
  // unchanged card actionable.
  private bump(ids: string[]) {
    const { revision } = this.db
      .prepare(
        `INSERT INTO board_revisions VALUES(?,1)
        ON CONFLICT(session) DO UPDATE SET revision=revision+1 RETURNING revision`,
      )
      .get(this.session) as { revision: number }
    const dependents = this.db
      .prepare(
        `SELECT d.task FROM task_details d JOIN tasks t ON t.id=d.task, json_each(d.data,'$.dependencies') j
        WHERE t.session=? AND j.value IN (SELECT value FROM json_each(?))`,
      )
      .all(this.session, JSON.stringify(ids))
      .map((r) => String(r.task))
    const stamp = this.db.prepare('UPDATE tasks SET revision=? WHERE session=? AND id=?')
    for (const id of new Set([...ids, ...dependents])) stamp.run(revision, this.session, id)
    return revision
  }

  revision() {
    const row = this.db.prepare('SELECT revision FROM board_revisions WHERE session=?').get(this.session)
    return row ? Number(row.revision) : 0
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
        this.db.prepare(`INSERT INTO tasks(id,session,owner,description,status,ref)
          VALUES(?,?,?,?,?,(SELECT coalesce(max(ref),0)+1 FROM tasks WHERE session=?))`)
          .run(id, this.session, row.agent, title, 'claimed', this.session)
        this.db.prepare('INSERT INTO task_details VALUES(?,?)')
          .run(id, JSON.stringify({ ...empty(), automatic: true }))
        this.db.prepare(`INSERT INTO task_events(task,actor,action,note,rounds,time)
          VALUES(?,?,'record','Automatically recorded activity',0,datetime(? / 1000,'unixepoch'))`)
          .run(id, row.agent, row.time)
        this.bump([id])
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
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const changed = this.db.prepare(`UPDATE tasks SET status='recorded'
        WHERE session=? AND id=? AND status='claimed' AND EXISTS (
          SELECT 1 FROM task_details WHERE task=? AND json_extract(data,'$.automatic')=1)`)
        .run(this.session, id, id).changes > 0
      if (changed) this.bump([id])
      this.db.exec('COMMIT')
      return changed
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // Serialize the transition and its audit event across processes sharing a session.
  // An agent was turned off. Work it was doing goes back to the board, and cards
  // waiting on its approval or completion move to the next active agent.
  // Pass the roster before the change so reviews routed to the agent move to a new reviewer
  // under the same revision, even when the agent owned no cards.
  release(a: Agent, active: readonly Agent[], before: readonly Agent[] = all.filter((x) => x === a || active.includes(x))) {
    const order = [...all.slice(all.indexOf(a) + 1), ...all.slice(0, all.indexOf(a))]
    const heir = order.find((x) => active.includes(x))
    // One transaction and one revision for the whole roster change.
    return this.write(() => {
      const tasks = this.list()
      const moved = tasks
        .filter((t) => t.owner === a && !['open', 'complete', 'recorded'].includes(t.status))
        .map((t) =>
          this.apply('tussle', 'release', t.id, a + ' turned off', (task) => {
            if (['claimed', 'changes'].includes(task.status) || !heir) {
              task.owner = null
              task.status = 'open'
            } else task.owner = heir
          }, tasks),
        )
      const rerouted = tasks
        .filter((t) => t.status === 'review' && t.owner && t.owner !== a && before.includes(t.owner))
        .filter((t) => next(t.owner!, before) !== next(t.owner!, active.includes(t.owner!) ? active : before))
        .map((t) => t.id)
      const changed = [...new Set([...moved.map((t) => t.id), ...rerouted])]
      if (changed.length) this.bump(changed)
      return moved.map((t) => ({ ...t, updated: Date.now() }))
    })
  }

  // Run a board write and its revision bump in one transaction so readers never see half of it.
  private write<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private change(
    actor: Agent | 'user' | 'tussle',
    action: string,
    id: string,
    note: string,
    apply: (task: Task, tasks: Task[]) => void,
    description?: string,
  ): Task {
    const task = this.write(() => {
      const task = this.apply(actor, action, id, note, apply, this.list(), description)
      this.bump([id])
      if (actor === 'user') this.decision('user', id + ' ' + action + ' ' + note)
      return task
    })
    if (task.status === 'blocked') this.onBlocked(task)
    return { ...task, updated: Date.now() }
  }

  // Apply one card transition and its audit event. Call inside write().
  private apply(
    actor: Agent | 'user' | 'tussle',
    action: string,
    id: string,
    note: string,
    apply: (task: Task, tasks: Task[]) => void,
    tasks: Task[],
    description?: string,
  ): Task {
    if (actor !== 'user' && actor !== 'tussle' && tasks.some((t) => t.status === 'blocked'))
      throw Error('Waiting for a user decision.')
    const found = tasks.find((t) => t.id === id)
    if (!found && !description) throw Error('Unknown task.')
    const task = found ?? { id, owner: null, description: description!, status: 'open', rounds: 0, note: '' }
    task.details ??= empty()
    apply(task, tasks)
    this.db.prepare('INSERT OR REPLACE INTO task_details VALUES(?,?)').run(id, JSON.stringify(task.details))
    task.note = note
    if (!found)
      this.db
        .prepare(
          `INSERT INTO tasks(id,session,description,status,ref)
          VALUES(?,?,?,?,(SELECT coalesce(max(ref),0)+1 FROM tasks WHERE session=?))`,
        )
        .run(id, this.session, task.description, task.status, this.session)
    else
      this.db
        .prepare('UPDATE tasks SET owner=?, status=? WHERE id=? AND session=?')
        .run(task.owner, task.status, id, this.session)
    this.db
      .prepare('INSERT INTO task_events(task,actor,action,note,rounds) VALUES(?,?,?,?,?)')
      .run(id, actor, action, note, task.rounds)
    return task
  }

  create(a: Agent, description: string, criteria: string[] = [], dependencies: string[] = []) {
    dependencies = dependencies.map((d) => this.lookup(d))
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
    return this.change(a, 'claim', this.lookup(id), '', (t) => {
      if (t.owner !== null || t.status !== 'open') throw Error('Task already claimed.')
      t.owner = a
      t.status = 'claimed'
    })
  }

  update(a: Agent, id: string, action: Action, note?: string, report?: Progress, evidence?: Review) {
    if (!actions.includes(action)) throw Error('Invalid task action.')
    id = this.lookup(id)
    if (evidence) review.parse(evidence)
    if (evidence && action !== 'approve' && action !== 'request_changes')
      throw Error('Use approve or request_changes for a review.')
    if (evidence?.coverage === 'partial' && !evidence.missing)
      throw Error('Say what the partial review could not check.')
    if (action === 'request_changes' && !note) throw Error('Explain the requested changes.')
    if (report) progress.parse(report)
    if (report && action !== 'progress' && action !== 'submit') throw Error('Use progress or submit for a report.')
    if (action === 'submit' && report?.state && report.state !== 'working')
      throw Error('Submit only working tasks. Use progress to report waiting or paused.')
    // A shared artifact is cited by its id. It must exist so the reviewer can open it.
    for (const v of [...(report?.artifact ? [report.artifact] : []), ...(report?.artifacts ?? [])])
      if (v.kind === 'artifact' && !this.shared(v.ref.trim()))
        throw Error('Unknown shared artifact ' + v.ref + '. Share it with share_artifact first.')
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
          const approval = this.reviews(t.id).findLast((v) => v.action === 'approve')
          const current = this.submission(t.id)
          if (approval && approval.submission !== current)
            throw Error('Approval covers submission ' + approval.submission + ', not ' + current + '. Resubmit.')
          t.status = 'complete'
          d.state = 'working'
          return
        }
        // New evidence after approval reopens the card, so the old approval cannot
        // clear a newer commit, mix or draft.
        if (applyReport(d, report) && t.status === 'approved') t.status = 'claimed'
        d.revising = t.status === 'changes'
        d.state = report?.state ?? 'working'
        if (d.state !== 'working' && !note) throw Error('Explain why work is waiting or paused.')
      } else if (action === 'submit') {
        if (t.owner !== a || !['claimed', 'changes'].includes(t.status))
          throw Error('Only the owner may submit a claimed or revised task.')
        // Artifact counts at the previous and latest submit. Evidence past the previous count is new.
        const mark = this.db.prepare('SELECT submitted FROM task_marks WHERE task=?').get(t.id) as
          | { submitted: number }
          | undefined
        applyReport(d, report)
        this.db
          .prepare('INSERT OR REPLACE INTO task_marks(task,review_from,submitted) VALUES(?,?,?)')
          .run(t.id, mark?.submitted ?? 0, d.artifacts.length)
        d.state = 'working'
        d.revising = false
        t.status = 'review'
      } else {
        if (t.owner === a) throw Error('The owner cannot review their own task.')
        if (t.status !== 'review') throw Error('Task is not awaiting review.')
        const current = this.submission(t.id)
        if (evidence && evidence.submission === undefined)
          throw Error('Name the submission number you reviewed.')
        if (evidence?.submission !== undefined && evidence.submission !== current)
          throw Error('You reviewed submission ' + evidence.submission + ' but ' + current + ' is current. Read it again.')
        // A ref to an older version of a card artifact cannot vouch for the newer one.
        for (const r of evidence?.refs ?? []) {
          const latest = d.artifacts.findLast((v) => v.kind === r.kind && v.ref === metadata(r.ref))
          if (latest?.version && r.version?.trim() !== latest.version)
            throw Error('You reviewed ' + r.kind + ' ' + latest.ref + ' at ' + (r.version ?? 'no version') +
              ' but ' + latest.version + ' is current. Read it again.')
        }
        // A reference is not evidence. Shared artifacts cited by the review must exist. A full
        // review needs every part of each shared artifact on the card or in its refs opened by
        // this reviewer; otherwise review it as partial and say what is missing.
        const cited = (evidence?.refs ?? []).filter((r) => r.kind === 'artifact').map((r) => r.ref.trim())
        for (const ref of cited)
          if (!this.shared(ref)) throw Error('Unknown shared artifact ' + ref + '. Cite one from read_artifact.')
        if ((evidence?.coverage ?? 'full') === 'full') {
          const onCard = action === 'approve' ? d.artifacts.filter((v) => v.kind === 'artifact').map((v) => v.ref) : []
          for (const ref of new Set([...onCard, ...cited])) {
            const info = this.shared(ref)
            const opened = info?.readers?.[a] ?? []
            const parts = info?.parts.length ?? 0
            const read = info ? info.parts.filter((_, i) => opened.includes(i + 1)).length : 0
            if (!info || read < parts)
              throw Error('You opened ' + read + ' of ' + parts + ' parts of artifact ' + ref.slice(0, 8) +
                '. Read them with read_artifact, or set coverage partial and say what is missing.')
          }
        }
        // A resubmission with new evidence needs a review that names each new item,
        // so an approval of the old commit cannot clear the new one.
        const from = this.db.prepare('SELECT review_from FROM task_marks WHERE task=?').get(t.id) as
          | { review_from: number }
          | undefined
        const added = current > 1 ? d.artifacts.slice(from?.review_from ?? 0) : []
        const unread = added.filter((v) => !evidence?.refs?.some((r) => same({ ...reference(r), range: v.range }, v)))
        if (action === 'approve' && unread.length)
          throw Error('Name the new evidence you reviewed: ' + unread.map((v) => v.kind + ' ' + v.ref + (v.version ? ' ' + v.version : '')).join(', ') + '.')
        this.db
          .prepare('INSERT INTO task_reviews VALUES(?,?,?,?,?,?)')
          .run(
            t.id,
            current,
            a,
            action,
            evidence?.coverage ?? 'full',
            JSON.stringify({
              ...(evidence?.missing ? { missing: metadata(evidence.missing) } : {}),
              ...(evidence?.refs ? { refs: evidence.refs.map(reference) } : {}),
            }),
          )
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

  // Scoped, revisioned board reads. Every page is read against a high-water mark taken
  // inside one read transaction. Cards that change during paging carry a later revision,
  // so they drop out of this page set and arrive in the next delta instead.
  read(a: Agent, q: Query, view: View = 'peer'): Scoped | Detailed {
    this.db.exec('BEGIN')
    try {
      const current = this.revision()
      const tasks = this.db
        .prepare(
          `SELECT t.id,t.rowid row,t.ref,t.revision,t.owner,t.description,t.status,e.rounds,e.note,d.data
        FROM tasks t LEFT JOIN task_details d ON d.task=t.id JOIN task_events e ON e.rowid=(SELECT max(rowid) FROM task_events WHERE task=t.id)
        WHERE t.session=? ORDER BY t.revision,t.rowid`,
        )
        .all(this.session)
        .map(({ data, ...row }) => ({ ...row, details: data ? JSON.parse(String(data)) : empty() })) as (Task & {
        row: number
        revision: number
        ref: number
      })[]
      if (q.ids) {
        const found = q.ids.map((value) => {
          const id = this.lookup(value)
          const t = tasks.find((t) => t.id === id)
          if (!t) throw Error('Unknown task.')
          return t
        })
        return {
          version: 1,
          revision: current,
          tasks: found.map(({ row, ...t }) => {
            const history = this.history(t.id)
            return {
              ...t,
              submission: this.submission(t.id),
              reviews: this.reviews(t.id).slice(-6),
              history: history.slice(-historyLimit),
              historyTotal: Number(this.db.prepare('SELECT events FROM task_totals WHERE task=?').get(t.id)!.events),
            }
          }),
        }
      }
      const submissions = new Map(
        this.db
          .prepare(
            `SELECT e.task,e.submissions n FROM task_totals e JOIN tasks t ON t.id=e.task
            WHERE t.session=? AND e.submissions>0`,
          )
          .all(this.session)
          .map((row) => [String(row.task), Number(row.n)]),
      )
      const partial = new Set(
        this.db
          .prepare(
            `SELECT v.task FROM task_reviews v JOIN tasks t ON t.id=v.task
            WHERE t.session=? AND v.rowid=(SELECT max(rowid) FROM task_reviews WHERE task=v.task)
            AND v.action='approve' AND v.coverage='partial'`,
          )
          .all(this.session)
          .map((row) => String(row.task)),
      )
      const scope = q.scope ?? 'mine'
      const limit = q.limit ?? 50
      let since: number | null = q.since ?? null
      let hwm = current
      let after: [number, number] = [-1, -1]
      if (q.cursor) {
        const c = this.decode(q.cursor)
        if (c.a !== a || c.view !== view || c.scope !== scope || (q.since !== undefined && q.since !== c.since))
          throw Error('Cursor does not match this agent, view or scope. Omit cursor and since for a fresh snapshot.')
        ;({ since, hwm } = c)
        after = [c.r, c.o]
      }
      if ((since ?? 0) > current || hwm > current)
        throw Error('Unknown revision. Omit cursor and since for a fresh snapshot.')
      const changes: Card[] = []
      const removed: string[] = []
      let last: (typeof tasks)[number] | undefined
      let more = false
      for (const t of tasks) {
        // A snapshot includes cards from before revisions, which sit at 0.
        if ((since !== null && t.revision <= since) || t.revision > hwm) continue
        if (t.revision < after[0] || (t.revision === after[0] && t.row <= after[1])) continue
        const card = this.card(a, t, tasks, submissions.get(t.id) ?? 0, partial.has(t.id))
        const keep = scope === 'all' || relevant(card)
        if (!keep && since === null) continue
        if (changes.length + removed.length >= limit) {
          more = true
          break
        }
        if (keep) changes.push(card)
        else removed.push(t.id)
        last = t
      }
      return {
        version: 1,
        scope,
        revision: hwm,
        ...(since === null ? { snapshot: true } : { since }),
        changes,
        ...(removed.length ? { removed } : {}),
        next: more && last ? this.encode({ a, view, scope, since, hwm, r: last.revision, o: last.row }) : null,
      }
    } finally {
      this.db.exec('COMMIT')
    }
  }

  private card(a: Agent, t: Task & { ref?: number }, tasks: Task[], submission = 0, partial = false): Card {
    const d = t.details ?? empty()
    const waiting = unfinished(t, tasks)
    const action: Card['action'] =
      t.status === 'blocked'
        ? 'await_user'
        : t.owner === a
          ? t.status === 'claimed'
            ? 'continue'
            : t.status === 'changes'
              ? 'revise'
              : t.status === 'review'
                ? 'await_review'
                : t.status === 'approved'
                  ? waiting.length
                    ? 'await_dependencies'
                    : 'complete'
                  : 'none'
          : t.status === 'review'
            ? 'review'
            : t.status === 'open'
              ? waiting.length
                ? 'await_dependencies'
                : 'claim'
              : 'none'
    return {
      id: t.id,
      ...(t.ref ? { ref: t.ref } : {}),
      title: t.description,
      status: t.status,
      owner: t.owner,
      action,
      ...(t.note ? { note: t.note } : {}),
      ...(t.rounds ? { rounds: t.rounds } : {}),
      ...(d.state !== 'working' ? { state: d.state } : {}),
      ...(d.criteria.length ? { met: d.checked.length + '/' + d.criteria.length } : {}),
      ...(waiting.length ? { waitingOn: waiting } : {}),
      ...(submission ? { submission } : {}),
      ...(partial && ['approved', 'complete'].includes(t.status) ? { coverage: 'partial' as const } : {}),
    }
  }

  // A cursor is a position, not a credential. It is bound to the session, recipient and
  // scope so a copied or stale cursor fails instead of skipping someone else's changes.
  // Plain dotted text, so the tool-call secret filter doesn't mistake it for a token.
  private tag() {
    return createHash('sha256').update(this.session).digest('hex').slice(0, 8)
  }
  private encode(c: Cursor) {
    return ['v1', this.tag(), c.view, c.scope, c.a, c.since ?? 's', c.hwm, c.r, c.o].join('.')
  }
  private decode(value: string): Cursor {
    const parts = value.split('.')
    const [v, tag, view, scope, a, since, ...position] = parts
    const [hwm, r, o] = position.map(Number)
    if (
      parts.length !== 9 ||
      v !== 'v1' ||
      tag !== this.tag() ||
      (view !== 'peer' && view !== 'direct') ||
      (scope !== 'mine' && scope !== 'all') ||
      !all.includes(a as Agent) ||
      !/^(?:s|\d{1,15})$/.test(since) ||
      !position.every((n) => /^\d{1,15}$/.test(n))
    )
      throw Error('Invalid or expired cursor. Omit cursor and since for a fresh snapshot.')
    const from = since === 's' ? null : Number(since)
    // A position must sit inside the window it pages through.
    if ((from !== null && (from >= hwm || r <= from)) || r > hwm)
      throw Error('Invalid or expired cursor. Omit cursor and since for a fresh snapshot.')
    return { a: a as Agent, view, scope, since: from, hwm, r, o }
  }

  tools: ExtraTool[] = [
    tool(
      'list_tasks',
      'List the task board. With no arguments, returns every card in full. Prefer version 1: a compact list of cards that need your action (scope mine, the default) or every card (scope all), with a board revision. Pass that revision as since to get only later changes and removed cards. Repeat with cursor while next is set. Cards carry a session reference such as #12, accepted anywhere an id is. Pass ids for criteria, artifacts, reviews and the latest ' + historyLimit + ' history events. If a read asks for a fresh snapshot, omit since and cursor.',
      query,
      (actor, p, view) => {
        if (p.version === undefined) {
          if (Object.keys(p).length) throw Error('Set version 1 to use scoped reads.')
          return this.list()
        }
        return this.read(actor, p, view)
      },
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
      'Owner: progress selects active work; call it before using tools when switching or resuming a task. Optional report contains state, checked (all met criterion numbers starting at 1), artifact or artifacts (kind and short ref, never content or private links; optional version such as a commit or mix, and range such as 0:42 or L10-L20). Cite a shared artifact as kind artifact with its id. New evidence after approval reopens the card for review. Explain waiting or paused in note. Submit for independent review; submit also accepts a report. Peer may approve or request_changes with a note and an optional review: the submission number read, coverage full or partial, what could not be checked, and the refs examined. A full approval requires opening every part of each shared artifact on the card. Owner may complete after approval, all criteria and dependencies, with an outcome note. Approval alone is not completion. Never invent verification or act just to clear the board.',
      z.strictObject({
        id,
        action: z.enum(actions),
        note: text.optional(),
        report: progress.optional(),
        review: review.optional(),
      }),
      (actor, p) => this.update(actor, p.id, p.action, p.note, p.report, p.review),
    ),
  ]
}
