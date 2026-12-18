import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import type { Retention } from '../src/retention.js'
import { Tasks, historyLimit, type Detailed, type Scoped } from '../src/tasks.js'

const schema = 'CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT)'
const board = (db: DatabaseSync, retention?: Retention) =>
  new Tasks(db, 'session', () => assert.fail('unexpected dispute'), retention)
const detail = (tasks: Tasks, id: string) =>
  (tasks.read('codex', { version: 1, ids: [id] }) as Detailed).tasks[0]

test('migration keeps all history by default and preserves submission identities after reopening', (t) => {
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
  const rounds = 129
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
  assert.equal(migrated.history(id).length, rounds * 2 - 1)
  assert.equal(migrated.reviews(id).length, rounds - 1)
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
  assert.equal(resumed.reviews(id).length, rounds)
  assert.equal(resumed.reviews(id).at(-1)?.submission, rounds)
  assert.equal(resumed.update('claude', id, 'complete', 'verified').status, 'complete')
  assert.equal(detail(resumed, id).historyTotal, rounds * 2 + 1)
  assert.equal(resumed.history(id).length, rounds * 2 + 1)

  // Opting in later applies the limits to existing records but preserves counters.
  const capped = board(db, { events: 8, reviews: 2 })
  assert.equal(capped.history(id).length, 8)
  assert.equal(capped.history(second)[0].note, 'keep this event')
  assert.deepEqual(capped.reviews(id).map((r) => r.submission), [rounds - 1, rounds])
  assert.equal(capped.submission(id), rounds)
  assert.equal(detail(capped, id).historyTotal, rounds * 2 + 1)
})

test('live event trimming and lifetime counters roll back together on a failed mutation', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(schema)
  const retainedEvents = 8
  const tasks = board(db, { events: retainedEvents })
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

test('opening a 0.3.0 board removes both pruning triggers without resetting lifetime counters', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  // An already trimmed board has fewer surviving rows than its lifetime counters.
  db.exec(schema + `;
    INSERT INTO tasks VALUES('old','session','claude','Existing task','review');
    CREATE TABLE task_events(task TEXT,actor TEXT,action TEXT,note TEXT,rounds INTEGER,time TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE task_reviews(task TEXT,submission INTEGER,reviewer TEXT,action TEXT,coverage TEXT,data TEXT);
    CREATE TABLE task_totals(task TEXT PRIMARY KEY,events INTEGER NOT NULL,submissions INTEGER NOT NULL);
    INSERT INTO task_totals VALUES('old',500,40);
    CREATE TRIGGER retain_task_events AFTER INSERT ON task_events BEGIN
      INSERT INTO task_totals VALUES(NEW.task,1,NEW.action='submit')
        ON CONFLICT(task) DO UPDATE SET events=events+1,submissions=submissions+excluded.submissions;
      DELETE FROM task_events WHERE task=NEW.task AND rowid <= (
        SELECT rowid FROM task_events WHERE task=NEW.task ORDER BY rowid DESC LIMIT 1 OFFSET 128);
    END;
    CREATE TRIGGER retain_task_reviews AFTER INSERT ON task_reviews BEGIN
      DELETE FROM task_reviews WHERE task=NEW.task AND rowid <= (
        SELECT rowid FROM task_reviews WHERE task=NEW.task ORDER BY rowid DESC LIMIT 1 OFFSET 32);
    END;`)
  board(db)
  const resumed = board(db)
  const event = db.prepare("INSERT INTO task_events(task,actor,action,note,rounds) VALUES('old','claude','progress',?,0)")
  const review = db.prepare("INSERT INTO task_reviews VALUES('old',?,'codex','request_changes','full','{}')")
  for (let i = 1; i <= 129; i++) event.run('step ' + i)
  for (let i = 1; i <= 33; i++) review.run(i)
  resumed.update('codex', 'old', 'approve', 'checked', undefined, { submission: 40 })
  const count = (table: string) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n
  assert.equal(count('task_events'), 130)
  assert.equal(count('task_reviews'), 34)
  const card = detail(resumed, 'old')
  assert.equal(card.historyTotal, 630)
  assert.equal(card.submission, 40)
  assert.equal(card.history.length, historyLimit)
  assert.equal(card.reviews.length, 6)
  assert.equal(card.reviews.at(-1)?.submission, 40)
})

test('review limits are per task and removing the limit keeps subsequent reviews', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(schema)
  const tasks = board(db, { reviews: 2 })
  const { id } = tasks.create('claude', 'First')
  const other = tasks.create('claude', 'Second').id
  const review = db.prepare("INSERT INTO task_reviews VALUES(?,?,'codex','request_changes','full','{}')")
  review.run(other, 1)
  for (let i = 1; i <= 4; i++) review.run(id, i)
  assert.deepEqual(tasks.reviews(id).map((r) => r.submission), [3, 4])
  assert.equal(tasks.reviews(other).length, 1)
  const unlimited = board(db)
  review.run(id, 5)
  assert.deepEqual(unlimited.reviews(id).map((r) => r.submission), [3, 4, 5])
})

test('invalid review limits cannot partially apply a destructive event cap', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(schema)
  const tasks = board(db)
  const { id } = tasks.create('claude', 'Keep history')
  tasks.claim('claude', id)
  for (const reviews of [0, -1, 1.5]) {
    assert.throws(() => board(db, { events: 1, reviews }), /retention/i)
    assert.equal(tasks.history(id).length, 2)
  }
  const resumed = board(db, { events: null, reviews: null })
  resumed.update('claude', id, 'submit')
  assert.equal(resumed.history(id).length, 3)
  assert.equal(resumed.submission(id), 1)
})
