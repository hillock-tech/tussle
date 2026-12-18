import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { retainedEvents, retainedReviews } from '../src/retention.js'
import { Tasks, historyLimit, type Detailed, type Scoped } from '../src/tasks.js'

const schema = 'CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT)'
const board = (db: DatabaseSync) => new Tasks(db, 'session', () => assert.fail('unexpected dispute'))
const detail = (tasks: Tasks, id: string) =>
  (tasks.read('codex', { version: 1, ids: [id] }) as Detailed).tasks[0]

test('migration trims each card independently and preserves submission identities after reopening', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tussle-retention-'))
  const file = join(dir, 'board.db')
  let db = new DatabaseSync(file)
  t.after(() => {
    if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(
    schema +
      `;
    CREATE TABLE task_events(task TEXT,actor TEXT,action TEXT,note TEXT,rounds INTEGER,time TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE task_reviews(task TEXT,submission INTEGER,reviewer TEXT,action TEXT,coverage TEXT,data TEXT)`,
  )
  const id = '00000000-0000-4000-8000-000000000001'
  const second = '00000000-0000-4000-8000-000000000002'
  const insert = db.prepare("INSERT INTO tasks VALUES(?, 'session','claude','Synthetic history','review')")
  insert.run(id)
  insert.run(second)
  const event = db.prepare('INSERT INTO task_events(task,actor,action,note,rounds) VALUES(?,?,?,?,0)')
  const review = db.prepare("INSERT INTO task_reviews VALUES(?,?,'codex','request_changes','full','{}')")
  const rounds = retainedEvents + 1
  db.exec('BEGIN')
  event.run(second, 'claude', 'submit', 'keep this event')
  for (let i = 1; i <= rounds; i++) {
    event.run(id, 'claude', 'submit', 'submission ' + i)
    if (i < rounds) {
      review.run(id, i)
      event.run(id, 'codex', 'request_changes', 'feedback ' + i)
    }
  }
  db.exec('COMMIT')
  const migrated = board(db)
  assert.equal(migrated.history(id).length, retainedEvents)
  assert.equal(migrated.reviews(id).length, retainedReviews)
  assert.equal(migrated.history(second)[0].note, 'keep this event')
  assert.equal(detail(migrated, id).historyTotal, rounds * 2 - 1)
  assert.equal(detail(migrated, id).history.length, historyLimit)
  db.close()
  db = new DatabaseSync(file)
  const resumed = board(db)
  const view = resumed.read('codex', { version: 1 }) as Scoped
  assert.equal(view.changes.find((c) => c.id === id)?.submission, rounds)
  assert.throws(() => resumed.update('codex', id, 'approve', 'old', undefined, { submission: 1 }), /current/)
  resumed.update('codex', id, 'approve', 'current', undefined, { submission: rounds })
  assert.equal(resumed.reviews(id).length, retainedReviews)
  assert.equal(resumed.reviews(id).at(-1)?.submission, rounds)
  assert.equal(resumed.update('claude', id, 'complete', 'verified').status, 'complete')
  assert.equal(detail(resumed, id).historyTotal, rounds * 2 + 1)
  assert.equal(resumed.history(id).length, retainedEvents)
})

test('live event trimming and lifetime counters roll back together on a failed mutation', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(schema)
  const tasks = board(db)
  const { id } = tasks.create('claude', 'Retention')
  tasks.claim('claude', id)
  for (let i = 0; i < retainedEvents; i++) tasks.update('claude', id, 'progress', 'step ' + i)
  assert.equal(tasks.history(id)[0].note, 'step 0')
  const before = detail(tasks, id)
  assert.equal(before.historyTotal, retainedEvents + 2)
  db.exec(`CREATE TRIGGER fail_revision BEFORE UPDATE ON board_revisions BEGIN
      SELECT raise(ABORT,'synthetic failure'); END`)
  assert.throws(() => tasks.update('claude', id, 'submit'), /synthetic failure/)
  assert.deepEqual(detail(tasks, id), before)
  assert.equal(tasks.history(id)[0].note, 'step 0')
  db.exec('DROP TRIGGER fail_revision')
  tasks.update('claude', id, 'submit')
  assert.equal(tasks.history(id)[0].note, 'step 1')
  assert.equal(tasks.submission(id), 1)
})
