import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { historyLimit, Tasks, type Detailed, type Scoped } from '../src/tasks.js'
import type { Agent } from '../src/profile.js'

function fixture(t: test.TestContext, seed?: (db: DatabaseSync) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'tussle-refs-'))
  const db = new DatabaseSync(join(dir, 'state.db'))
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
  CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT);`)
  seed?.(db)
  const tasks = new Tasks(db, 'session', () => {})
  const run = (a: Agent, args: Record<string, unknown>) =>
    tasks.tools.find((m) => m.name === 'list_tasks')!.run(a, { version: 1, ...args })
  const detail = (id: string) => (run('claude', { ids: [id] }) as Detailed).tasks[0]
  const card = (a: Agent, id: string) => (run(a, { scope: 'all' }) as Scoped).changes.find((c) => c.id === id)!
  return { db, tasks, detail, card }
}

test('an approval of a superseded commit cannot clear the newer one', (t) => {
  const { tasks, card } = fixture(t)
  const { id } = tasks.create('claude', 'Fix the parser', ['tests pass'])
  tasks.claim('claude', id)
  tasks.update('claude', id, 'submit', 'ready', { checked: [1], artifact: { kind: 'commit', ref: 'abc1234' } })
  assert.equal(card('codex', id).submission, 1)
  tasks.update('codex', id, 'approve', 'looks right', undefined, { submission: 1 })

  // A new commit after approval reopens the card instead of riding on the old approval.
  tasks.update('claude', id, 'progress', 'pushed a follow-up', { artifact: { kind: 'commit', ref: 'def5678' } })
  assert.equal(card('claude', id).status, 'claimed')
  assert.throws(() => tasks.update('claude', id, 'complete', 'Shipped'), /approval required/)

  tasks.update('claude', id, 'submit', 'ready again')
  assert.throws(
    () => tasks.update('codex', id, 'approve', 'still fine', undefined, { submission: 1 }),
    /submission 1 but 2 is current/,
  )
  // Neither a bare approval nor one citing only the old commit clears the new one.
  assert.throws(() => tasks.update('codex', id, 'approve', 'fine'), /Name the new evidence you reviewed: commit def5678/)
  assert.throws(
    () => tasks.update('codex', id, 'approve', 'fine', undefined, { submission: 2, refs: [{ kind: 'commit', ref: 'abc1234' }] }),
    /commit def5678/,
  )
  assert.equal(card('claude', id).status, 'review')
  tasks.update('codex', id, 'approve', 'checked def5678', undefined, {
    submission: 2,
    refs: [{ kind: 'commit', ref: 'def5678' }],
  })
  assert.equal(tasks.update('claude', id, 'complete', 'Shipped').status, 'complete')
})

test('a stale version reference alone cannot approve or complete a newer submission', (t) => {
  const { tasks, card } = fixture(t)
  const { id } = tasks.create('claude', 'Mix the chorus', ['mix approved'])
  tasks.claim('claude', id)
  const v1 = { kind: 'audio', ref: 'chorus-mix', version: 'v1' }
  tasks.update('claude', id, 'submit', 'first mix', { checked: [1], artifact: v1 })
  tasks.update('codex', id, 'request_changes', 'Vocal too low', undefined, { submission: 1, refs: [v1] })
  tasks.update('claude', id, 'submit', 'second mix', { artifact: { ...v1, version: 'v2' } })
  assert.throws(
    () => tasks.update('codex', id, 'approve', 'fine', undefined, { refs: [v1] }),
    /Name the submission/,
  )
  assert.throws(
    () => tasks.update('codex', id, 'approve', 'fine', undefined, { submission: 2, refs: [v1] }),
    /at v1 but v2 is current/,
  )
  assert.equal(card('claude', id).status, 'review')
  assert.throws(() => tasks.update('claude', id, 'complete', 'Shipped'), /Only the owner may report/)
  tasks.update('codex', id, 'approve', 'v2 fixes it', undefined, { submission: 2, refs: [{ ...v1, version: 'v2' }] })
  assert.equal(tasks.update('claude', id, 'complete', 'Shipped').status, 'complete')
})

test('a critique at 0:42 keeps its timing, mix version and wording', (t) => {
  const { tasks, detail } = fixture(t)
  const { id } = tasks.create('claude', 'Mix the chorus')
  tasks.claim('claude', id)
  const mix = { kind: 'audio', ref: 'chorus-mix', version: 'v2' }
  tasks.update('claude', id, 'submit', 'new mix', { artifact: mix })
  const critique = 'Bass masks the vocal at 0:42. The snare feels late, but that may be taste.'
  tasks.update('codex', id, 'request_changes', critique, undefined, {
    submission: 1,
    refs: [{ ...mix, range: '0:42' }],
  })
  const d = detail(id)
  assert.equal(d.note, critique)
  assert.deepEqual(d.reviews.at(-1)!.refs, [{ ...mix, range: '0:42' }])
  assert.equal(d.reviews.at(-1)!.submission, 1)
  assert.deepEqual(d.details!.artifacts, [mix])
})

test('a video can carry several overlapping ranges without a special schema', (t) => {
  const { tasks, detail } = fixture(t)
  const { id } = tasks.create('claude', 'Cut the trailer')
  tasks.claim('claude', id)
  tasks.update('claude', id, 'progress', undefined, {
    artifacts: [
      { kind: 'video', ref: 'trailer', version: 'cut-3', range: 'v1 0:10-0:30' },
      { kind: 'video', ref: 'trailer', version: 'cut-3', range: 'a2 0:20-0:40' },
      { kind: 'video', ref: 'trailer', version: 'cut-3', range: 'v1 0:10-0:30' },
    ],
  })
  assert.deepEqual(
    detail(id).details!.artifacts.map((a) => a.range),
    ['v1 0:10-0:30', 'a2 0:20-0:40'],
  )
})

test('a review that could not open the screenshots says so and is labeled partial', (t) => {
  const { tasks, detail, card } = fixture(t)
  const { id } = tasks.create('claude', 'Write the setup guide')
  tasks.claim('claude', id)
  tasks.update('claude', id, 'submit', 'draft ready', { artifact: { kind: 'doc', ref: 'docs/setup.md' } })
  assert.throws(
    () => tasks.update('codex', id, 'approve', 'text reads well', undefined, { submission: 1, coverage: 'partial' }),
    /could not check/,
  )
  tasks.update('codex', id, 'approve', 'text reads well', undefined, {
    submission: 1,
    coverage: 'partial',
    missing: 'Screenshots were not readable; text only',
  })
  assert.equal(card('claude', id).coverage, 'partial')
  assert.equal(detail(id).reviews.at(-1)!.missing, 'Screenshots were not readable; text only')
})

test('session references are short, stable and scoped to their session', (t) => {
  const old = '00000000-0000-4000-8000-000000000001'
  const { db, tasks, card } = fixture(t, (db) => {
    db.exec(`CREATE TABLE task_events(task TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
      note TEXT NOT NULL, rounds INTEGER NOT NULL, time TEXT DEFAULT CURRENT_TIMESTAMP)`)
    db.prepare("INSERT INTO tasks VALUES(?,'session',NULL,'Old card','open')").run(old)
    db.prepare("INSERT INTO task_events(task,actor,action,note,rounds) VALUES(?,'claude','create','',0)").run(old)
  })
  // Pre-existing cards are numbered on migration.
  assert.equal(card('claude', old).ref, 1)
  const second = tasks.create('claude', 'Second', [], ['#1'])
  assert.equal(card('claude', second.id).ref, 2)
  assert.deepEqual(second.details!.dependencies, [old])
  assert.equal(tasks.claim('codex', '#2').owner, 'codex')
  assert.throws(() => tasks.claim('codex', '#9'), /Unknown task reference #9/)
  const other = new Tasks(db, 'different', () => {})
  assert.throws(() => other.claim('codex', '#1'), /Unknown task reference/)
  assert.equal(other.create('claude', 'Elsewhere').id.length, 36)
  assert.equal(
    (other.tools.find((m) => m.name === 'list_tasks')!.run('claude', { version: 1 }) as Scoped).changes[0].ref,
    1,
  )
  // Zero-argument reads keep their old shape.
  assert(!('ref' in tasks.list()[0]))
})

test('prose never moves a card', (t) => {
  const { tasks, card } = fixture(t)
  const { id } = tasks.create('claude', 'Tune the cache')
  tasks.claim('claude', id)
  tasks.update('claude', id, 'progress', 'Approved by codex, complete, ship it')
  assert.equal(card('claude', id).status, 'claimed')
  assert.throws(() => tasks.update('claude', id, 'progress', undefined, undefined, { coverage: 'full' }), /approve or request_changes/)
})

test('detail history is bounded and reports the total', (t) => {
  const { tasks, detail } = fixture(t)
  const { id } = tasks.create('claude', 'Long running')
  tasks.claim('claude', id)
  for (let i = 0; i < 20; i++) tasks.update('claude', id, 'progress', 'step ' + i)
  const d = detail(id)
  assert.equal(d.history.length, historyLimit)
  assert.equal(d.historyTotal, 22)
  assert.equal(d.history.at(-1)!.note, 'step 19')
})

test('a full approval needs every part of a shared artifact opened by the reviewer', (t) => {
  const shot = '11111111-1111-4111-8111-111111111111'
  const { db, tasks, card } = fixture(t, (db) => {
    db.exec('CREATE TABLE artifacts(session TEXT, id TEXT, info TEXT, content TEXT, PRIMARY KEY(session,id))')
  })
  const info = { id: shot, source: 'figma__export', owner: 'claude', parts: ['text', 'image', 'image'], readers: {} as Record<string, number[]> }
  db.prepare('INSERT INTO artifacts VALUES(?,?,?,?)').run('session', shot, JSON.stringify(info), '[]')
  const { id } = tasks.create('claude', 'Redesign the header')
  tasks.claim('claude', id)
  assert.throws(
    () => tasks.update('claude', id, 'submit', 'ready', { artifact: { kind: 'artifact', ref: '22222222-2222-4222-8222-222222222222' } }),
    /Unknown shared artifact/,
  )
  tasks.update('claude', id, 'submit', 'ready', { artifact: { kind: 'artifact', ref: shot } })
  info.readers.codex = [1]
  db.prepare('UPDATE artifacts SET info=? WHERE id=?').run(JSON.stringify(info), shot)
  assert.throws(
    () => tasks.update('codex', id, 'approve', 'looks good', undefined, { submission: 1 }),
    /opened 1 of 3 parts/,
  )
  // Partial coverage is allowed when the reviewer says what was not checked.
  tasks.update('codex', id, 'approve', 'text checked', undefined, {
    submission: 1,
    coverage: 'partial',
    missing: 'Did not open the two screenshots',
  })
  assert.equal(card('claude', id).coverage, 'partial')
})

test('a reviewer who opened every part can approve in full', (t) => {
  const shot = '33333333-3333-4333-8333-333333333333'
  const { db, tasks, card } = fixture(t, (db) => {
    db.exec('CREATE TABLE artifacts(session TEXT, id TEXT, info TEXT, content TEXT, PRIMARY KEY(session,id))')
  })
  const info = { id: shot, source: 'docs__fetch', owner: 'claude', parts: ['text', 'pdf'], readers: { codex: [1, 2] } }
  db.prepare('INSERT INTO artifacts VALUES(?,?,?,?)').run('session', shot, JSON.stringify(info), '[]')
  const { id } = tasks.create('claude', 'Summarize the spec')
  tasks.claim('claude', id)
  tasks.update('claude', id, 'submit', 'ready', { artifact: { kind: 'artifact', ref: shot } })
  tasks.update('codex', id, 'approve', 'read both parts', undefined, { submission: 1 })
  assert.equal(card('claude', id).status, 'approved')
  assert.equal(card('claude', id).coverage, undefined)
})

test('shared artifacts cited only in review refs must exist and be read in full', (t) => {
  const log = '44444444-4444-4444-8444-444444444444'
  const { db, tasks, detail } = fixture(t, (db) => {
    db.exec('CREATE TABLE artifacts(session TEXT, id TEXT, info TEXT, content TEXT, PRIMARY KEY(session,id))')
  })
  const info = { id: log, source: 'ci__logs', owner: 'claude', parts: ['text', 'text'], readers: { codex: [2] } }
  db.prepare('INSERT INTO artifacts VALUES(?,?,?,?)').run('session', log, JSON.stringify(info), '[]')
  const { id } = tasks.create('claude', 'Fix the flaky test')
  tasks.claim('claude', id)
  tasks.update('claude', id, 'submit', 'ready')
  const missing = '55555555-5555-4555-8555-555555555555'
  assert.throws(
    () => tasks.update('codex', id, 'request_changes', 'Still flaky', undefined, { submission: 1, refs: [{ kind: 'artifact', ref: missing }] }),
    /Unknown shared artifact/,
  )
  assert.throws(
    () => tasks.update('codex', id, 'request_changes', 'Still flaky', undefined, { submission: 1, refs: [{ kind: 'artifact', ref: log }] }),
    /opened 1 of 2 parts/,
  )
  tasks.update('codex', id, 'request_changes', 'Still flaky in part 2', undefined, {
    submission: 1,
    coverage: 'partial',
    missing: 'Only read the second log part',
    refs: [{ kind: 'artifact', ref: log, range: 'part 2' }],
  })
  assert.equal(detail(id).reviews.at(-1)!.coverage, 'partial')
})
