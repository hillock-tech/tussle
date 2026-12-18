import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Tasks } from '../src/tasks.js'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'tussle-tasks-'))
  const file = join(dir, 'state.db')
  const db = new DatabaseSync(file),
    other = new DatabaseSync(file)
  t.after(() => {
    db.close()
    other.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
  CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT);`)
  const blocked: string[] = []
  const tasks = new Tasks(db, 'session', (task) => blocked.push(task.id))
  const peer = new Tasks(other, 'session', (task) => blocked.push(task.id))
  const separate = new Tasks(db, 'different', () => assert.fail())
  return { tasks, peer, separate, blocked }
}
test('submit accepts a report so owners skip the separate progress call', (t) => {
  const { tasks } = fixture(t)
  const { id } = tasks.create('claude', 'Ship it', ['tests pass', 'docs updated'])
  tasks.claim('claude', id)
  assert.throws(() => tasks.update('claude', id, 'submit', 'x', { state: 'paused' }), /working tasks/)
  assert.throws(() => tasks.update('claude', id, 'claim' as any, undefined, { checked: [1] }), /Invalid/)
  const t1 = tasks.update('claude', id, 'submit', 'done', {
    checked: [1, 2],
    artifact: { kind: 'commit', ref: 'abc1234' },
  })
  assert.equal(t1.status, 'review')
  assert.deepEqual(t1.details!.checked, [1, 2])
  assert.deepEqual(t1.details!.artifacts, [{ kind: 'commit', ref: 'abc1234' }])
  assert.throws(() => tasks.update('codex', id, 'approve', 'ok', { checked: [1] }), /progress or submit/)
})

test('claims have one owner across connections, review is independent and scoped to the session', (t) => {
  const { tasks, peer, separate } = fixture(t)
  const { id, owner } = tasks.create('claude', 'Add a parser test')
  assert.equal(owner, null)
  assert.equal(peer.claim('codex', id).owner, 'codex')
  assert.throws(() => tasks.claim('claude', id), /already claimed/)
  assert.throws(() => tasks.update('claude', id, 'submit'), /owner/)
  assert.throws(() => tasks.update('claude', id, 'approve'), /awaiting review/)
  peer.update('codex', id, 'submit')
  assert.throws(() => peer.update('codex', id, 'approve'), /owner/)
  assert.throws(() => separate.update('claude', id, 'approve'), /Unknown task/)
  assert.equal(tasks.update('claude', id, 'approve').status, 'approved')
  assert.deepEqual(
    peer.history(id).map((e) => e.action),
    ['create', 'claim', 'submit', 'approve'],
  )
  assert.deepEqual(separate.history(id), [])
  assert.throws(() => tasks.update('codex', id, 'submit'))
  tasks.recordDecision('codex', 'Keep the old parser')
  assert.deepEqual(peer.decisions(), ['codex · Keep the old parser'])
  assert.deepEqual(separate.decisions(), [])
  assert.deepEqual(separate.list(), [])
})

test('two distinct objections block work until a terminal decision', (t) => {
  const { tasks, peer, blocked } = fixture(t)
  const { id } = tasks.create('claude', 'Check the cache')
  tasks.claim('claude', id)
  for (const rounds of [1, 2]) {
    tasks.update('claude', id, 'submit')
    assert.throws(() => peer.update('codex', id, 'request_changes'))
    const review = peer.update('codex', id, 'request_changes', 'Handle stale files')
    assert.equal(review.rounds, rounds)
    assert.equal(review.status, rounds === 1 ? 'changes' : 'blocked')
    assert.throws(() => peer.update('codex', id, 'request_changes', 'Handle stale files'))
  }
  assert.deepEqual(blocked, [id])
  assert.throws(() => tasks.create('claude', 'Another task'), /user decision/)
  assert.throws(() => tasks.update('claude', id, 'submit'), /user decision/)
  assert.equal(tasks.resolve(id, 'revise', 'Restrict to tracked files').rounds, 0)
  assert.match(peer.decisions()[0], /user .*revise Restrict/)
  assert.throws(() => tasks.resolve(id, 'approve'))
  for (let i = 0; i < 2; i++) {
    tasks.update('claude', id, 'submit')
    peer.update('codex', id, 'request_changes', 'Keep stale files')
  }
  assert.equal(tasks.resolve(id, 'approve').status, 'approved')
  assert.equal(peer.list()[0].status, 'approved')
})

test('task tools reject forged identity, invalid actions, code and secrets', (t) => {
  const { tasks } = fixture(t)
  const tool = (name: string, args: Record<string, unknown>) =>
    tasks.tools.find((m) => m.name === name)!.run('claude', args)
  const { id } = tool('create_task', { description: 'Add tests' }) as { id: string }
  assert.throws(() => tool('claim_task', { id, owner: 'codex' }))
  tool('claim_task', { id })
  assert.throws(() => tool('update_task', { id, action: 'resolve' }))
  assert.throws(() => tool('create_task', { description: 'code\ncontents' }))
  assert.throws(() => tasks.recordDecision('claude', 'sk-abcdefghijklmnopqrstuvw'))
  assert(!tasks.tools.some((m) => m.name === 'resolve'))
})

test('turning an agent off frees its work and hands reviewed cards to the next active agent', (t) => {
  const { tasks } = fixture(t)
  const claimed = tasks.create('antigravity', 'Write docs').id
  tasks.claim('antigravity', claimed)
  const review = tasks.create('antigravity', 'Redact tokens').id
  tasks.claim('antigravity', review)
  tasks.update('antigravity', review, 'submit')
  const approved = tasks.create('antigravity', 'Fix rotation').id
  tasks.claim('antigravity', approved)
  tasks.update('antigravity', approved, 'submit')
  tasks.update('codex', approved, 'approve')
  const other = tasks.create('codex', 'Keep me').id
  tasks.claim('codex', other)
  assert.equal(tasks.release('antigravity', ['claude', 'codex']).length, 3)
  const by = Object.fromEntries(tasks.list().map((x) => [x.id, x]))
  assert.deepEqual([by[claimed].owner, by[claimed].status], [null, 'open'])
  assert.deepEqual([by[review].owner, by[review].status], ['claude', 'review'])
  assert.deepEqual([by[approved].owner, by[approved].status], ['claude', 'approved'])
  assert.equal(by[other].owner, 'codex')
  assert.equal(tasks.history(claimed).at(-1)?.actor, 'tussle')
})
