import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Tasks, type Card, type Detailed, type Scoped } from '../src/tasks.js'
import type { Agent } from '../src/profile.js'

function fixture(t: test.TestContext, legacy?: (db: DatabaseSync) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'tussle-board-'))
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
  legacy?.(db)
  const tasks = new Tasks(db, 'session', () => {})
  const peer = new Tasks(other, 'session', () => {})
  const call = (a: Agent, args: Record<string, unknown> = {}) =>
    tasks.tools.find((m) => m.name === 'list_tasks')!.run(a, args)
  const read = (a: Agent, args: Record<string, unknown> = {}) => call(a, { version: 1, ...args }) as Scoped
  return { db, tasks, peer, call, read }
}
const ids = (cards: Card[]) => cards.map((c) => c.id).sort()
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v))

// Follow every page and return the merged result, as a model following next would.
function all(read: (a: Agent, args?: Record<string, unknown>) => Scoped, a: Agent, args: Record<string, unknown>) {
  const pages = [read(a, args)]
  while (pages.at(-1)!.next) pages.push(read(a, { ...args, cursor: pages.at(-1)!.next }))
  return {
    pages,
    revision: pages[0].revision,
    changes: pages.flatMap((p) => p.changes),
    removed: pages.flatMap((p) => p.removed ?? []),
  }
}

test('zero-argument list_tasks keeps its shape and scoped options need version 1', (t) => {
  const { tasks, call } = fixture(t)
  const { id } = tasks.create('claude', 'Ship it', ['tests pass'])
  assert.deepEqual(call('claude'), tasks.list())
  assert.deepEqual(Object.keys(tasks.list()[0]).sort(), ['description', 'details', 'id', 'note', 'owner', 'rounds', 'status', 'updated'])
  assert.throws(() => call('claude', { scope: 'all' }), /version 1/)
  assert.throws(() => call('claude', { version: 2 }))
  assert.equal(id.length, 36)
})

test('mine snapshot lists actionable cards with the next action', (t) => {
  const { tasks, read } = fixture(t)
  const mine = tasks.create('claude', 'Mine').id
  tasks.claim('claude', mine)
  const toReview = tasks.create('codex', 'Review me').id
  tasks.claim('codex', toReview)
  tasks.update('codex', toReview, 'submit')
  const theirs = tasks.create('codex', 'Theirs').id
  tasks.claim('codex', theirs)
  const open = tasks.create('codex', 'Open').id
  const later = tasks.create('codex', 'Later', [], [theirs]).id
  const snap = read('claude')
  assert.equal(snap.snapshot, true)
  assert.equal(snap.next, null)
  const by = Object.fromEntries(snap.changes.map((c) => [c.id, c.action]))
  assert.deepEqual(by, { [mine]: 'continue', [toReview]: 'review', [open]: 'claim' })
  assert(!(theirs in by) && !(later in by))
  const everything = read('claude', { scope: 'all' })
  assert.equal(everything.changes.find((c) => c.id === later)?.action, 'await_dependencies')
  assert.deepEqual(everything.changes.find((c) => c.id === later)?.waitingOn, [theirs])
})

test('deltas carry changes, removals and dependents that became actionable', (t) => {
  const { tasks, peer, read } = fixture(t)
  const first = tasks.create('codex', 'First', ['done']).id
  const second = tasks.create('codex', 'Second', [], [first]).id
  const spare = tasks.create('codex', 'Spare').id
  const base = read('claude')
  assert.deepEqual(ids(base.changes), [first, spare].sort())

  const quiet = read('claude', { since: base.revision })
  assert.deepEqual([quiet.changes, quiet.removed, quiet.revision], [[], undefined, base.revision])

  // Another agent claims a card claude could see. It leaves claude's view.
  peer.claim('codex', spare)
  const gone = read('claude', { since: base.revision })
  assert.deepEqual(gone.removed, [spare])
  assert.deepEqual(gone.changes, [])

  // Finishing the prerequisite stamps the dependent even though the dependent itself is unchanged.
  peer.claim('codex', first)
  peer.update('codex', first, 'submit', 'done', { checked: [1] })
  const review = read('claude', { since: gone.revision })
  assert.equal(review.changes.find((c) => c.id === first)?.action, 'review')
  tasks.update('claude', first, 'approve')
  peer.update('codex', first, 'complete', 'Shipped')
  const ready = read('claude', { since: review.revision })
  assert.deepEqual(ready.changes.map((c) => [c.id, c.action]), [[second, 'claim']])
  assert.deepEqual(ready.removed, [first])
})

test('paging is bounded, consistent under concurrent writes and bound to its reader', (t) => {
  const { tasks, peer, read } = fixture(t)
  const made = Array.from({ length: 5 }, (_, i) => tasks.create('codex', 'Card ' + i).id)
  const p1 = read('claude', { limit: 2 })
  assert.equal(p1.changes.length, 2)
  assert(p1.next)
  // A write between pages moves its card past the high-water mark.
  const moved = made.find((id) => !p1.changes.some((c) => c.id === id))!
  peer.claim('codex', moved)
  const rest = all(read, 'claude', { limit: 2, cursor: p1.next })
  assert.equal(rest.revision, p1.revision)
  assert(!rest.changes.some((c) => c.id === moved))
  const next = read('claude', { since: p1.revision })
  assert.deepEqual(next.removed, [moved])

  assert.throws(() => read('codex', { cursor: p1.next }), /does not match/)
  // A position from a peer turn can't continue in a direct turn, where prose is withheld.
  const direct = tasks.tools.find((m) => m.name === 'list_tasks')!
  assert.throws(() => direct.run('claude', { version: 1, cursor: p1.next }, 'direct'), /does not match/)
  const parts = p1.next!.split('.')
  const forge = (i: number, v: string) => parts.map((p, j) => (j === i ? v : p)).join('.')
  for (const bad of [forge(6, ''), forge(7, '1e3'), forge(7, '-1'), forge(7, '999'), p1.next + '.1', forge(2, 'both')])
    assert.throws(() => read('claude', { cursor: bad }), /fresh snapshot/)
  assert.throws(() => read('claude', { scope: 'all', cursor: p1.next }), /does not match/)
  assert.throws(() => read('claude', { cursor: 'garbage' }), /fresh snapshot/)
  assert.throws(() => read('claude', { since: 999 }), /fresh snapshot/)
  const elsewhere = new Tasks((tasks as any).db, 'other', () => {})
  const run = (args: Record<string, unknown>) =>
    elsewhere.tools.find((m) => m.name === 'list_tasks')!.run('claude', { version: 1, ...args })
  assert.throws(() => run({ cursor: p1.next }), /fresh snapshot/)
  // Replaying the same page is safe.
  assert.deepEqual(read('claude', { limit: 2 }).changes.length, 2)
})

test('replaying deltas matches a fresh snapshot', (t) => {
  const { tasks, peer, read } = fixture(t)
  const view = new Map<string, Card>()
  let revision = 0
  const sync = () => {
    const r = all(read, 'claude', revision ? { since: revision, limit: 3 } : { limit: 3 })
    for (const c of r.changes) view.set(c.id, c)
    for (const id of r.removed) view.delete(id)
    revision = r.revision
  }
  const steps: (() => void)[] = []
  const a = tasks.create('codex', 'A', ['x']).id
  const b = tasks.create('codex', 'B', [], [a]).id
  steps.push(
    () => peer.claim('codex', a),
    () => tasks.create('claude', 'C'),
    () => peer.update('codex', a, 'submit', 'ok', { checked: [1] }),
    () => tasks.update('claude', a, 'approve'),
    () => peer.update('codex', a, 'complete', 'Done'),
    () => tasks.claim('claude', b),
    () => tasks.release('claude', ['codex']),
  )
  sync()
  for (const step of steps) {
    step()
    sync()
    const fresh = all(read, 'claude', {})
    assert.deepEqual([...view.values()].sort((x, y) => x.id.localeCompare(y.id)), fresh.changes.sort((x, y) => x.id.localeCompare(y.id)))
  }
})

test('detail reads return criteria, artifacts and history by id', (t) => {
  const { tasks, call } = fixture(t)
  const { id } = tasks.create('claude', 'Detailed', ['one', 'two'])
  tasks.claim('claude', id)
  tasks.update('claude', id, 'progress', undefined, { checked: [1], artifact: { kind: 'commit', ref: 'abc1234' } })
  const d = call('claude', { version: 1, ids: [id] }) as Detailed
  assert.deepEqual(d.tasks[0].details!.criteria, ['one', 'two'])
  assert.deepEqual(d.tasks[0].details!.artifacts, [{ kind: 'commit', ref: 'abc1234' }])
  assert.deepEqual(d.tasks[0].history.map((e) => e.action), ['create', 'claim', 'progress'])
  assert.throws(() => call('claude', { version: 1, ids: [randomUUID()] }), /Unknown task/)
})

test('boards from before revisions appear in a fresh snapshot', (t) => {
  const old = randomUUID()
  const { read } = fixture(t, (db) => {
    db.exec(`CREATE TABLE task_events(task TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, note TEXT NOT NULL,
      rounds INTEGER NOT NULL, time TEXT DEFAULT CURRENT_TIMESTAMP)`)
    db.prepare("INSERT INTO tasks VALUES(?,'session',NULL,'Old card','open')").run(old)
    db.prepare("INSERT INTO task_events(task,actor,action,note,rounds) VALUES(?,'claude','create','',0)").run(old)
  })
  const snap = read('claude')
  assert.deepEqual(snap.changes.map((c) => [c.id, c.action]), [[old, 'claim']])
  assert.equal(snap.revision, 0)
  // since 0 is a delta, not another snapshot, so a retry delivers nothing twice.
  const retry = read('claude', { since: 0 })
  assert.deepEqual([retry.snapshot, retry.since, retry.changes], [undefined, 0, []])
})

// Proposed gate from the tracking issue: 1,000 cards, five relevant changes, at least 80% fewer
// board-read bytes including snapshot, pagination and detail reads.
test('scoped reads cut board bytes on a large board with a completed backlog', (t) => {
  const { db, tasks, peer, read, call } = fixture(t)
  db.exec('BEGIN')
  const insert = db.prepare("INSERT INTO tasks(id,session,owner,description,status) VALUES(?,'session',?,?,'complete')")
  const detail = db.prepare('INSERT INTO task_details VALUES(?,?)')
  const event = db.prepare("INSERT INTO task_events(task,actor,action,note,rounds) VALUES(?,?,'complete',?,1)")
  for (let i = 0; i < 994; i++) {
    const id = randomUUID()
    const owner = i % 2 ? 'claude' : 'codex'
    insert.run(id, owner, 'Finished backlog item ' + i + ' covering parser, cache and docs updates')
    detail.run(id, JSON.stringify({ criteria: ['tests pass', 'docs updated'], checked: [1, 2], dependencies: [], artifacts: [{ kind: 'commit', ref: 'abc1234' }], state: 'working' }))
    event.run(id, owner, 'Shipped and verified against the acceptance criteria')
  }
  db.exec('COMMIT')
  const live = Array.from({ length: 6 }, (_, i) => tasks.create('codex', 'Live card ' + i, ['works']).id)
  assert.equal(tasks.list().length, 1000)

  let legacy = 0
  let scoped = 0
  const s0 = all(read, 'claude', {})
  scoped += s0.pages.reduce((n, p) => n + bytes(p), 0)
  legacy += bytes(call('claude'))
  let revision = s0.revision
  const changes = [
    () => peer.claim('codex', live[0]),
    () => peer.update('codex', live[0], 'submit', 'ready', { checked: [1] }),
    () => tasks.claim('claude', live[1]),
    () => peer.claim('codex', live[2]),
    () => tasks.update('claude', live[0], 'approve'),
  ]
  for (const change of changes) {
    change()
    const r = all(read, 'claude', { since: revision })
    scoped += r.pages.reduce((n, p) => n + bytes(p), 0)
    revision = r.revision
    legacy += bytes(call('claude'))
  }
  scoped += bytes(call('claude', { version: 1, ids: [live[1]] }))
  const saved = 1 - scoped / legacy
  t.diagnostic(`legacy ${legacy} bytes, scoped ${scoped} bytes, ${(saved * 100).toFixed(1)}% fewer`)
  assert(saved >= 0.8, `expected at least 80% fewer bytes, got ${(saved * 100).toFixed(1)}%`)

  // A no-change read stays small however long the backlog grows.
  assert(bytes(read('claude', { since: revision })) < 120)
})

test('turning an agent off moves its cards under one revision', (t) => {
  const { tasks, read } = fixture(t)
  const claimed = tasks.create('codex', 'Draft').id
  tasks.claim('codex', claimed)
  const review = tasks.create('codex', 'Review me').id
  tasks.claim('codex', review)
  tasks.update('codex', review, 'submit', 'ready')
  const approved = tasks.create('codex', 'Approved').id
  tasks.claim('codex', approved)
  tasks.update('codex', approved, 'submit', 'ready')
  tasks.update('claude', approved, 'approve', 'fine')
  const before = read('antigravity', { scope: 'all' }).revision

  const moved = tasks.release('codex', ['claude', 'antigravity'])
  assert.deepEqual(moved.map((m) => m.id).sort(), [approved, claimed, review].sort())
  const delta = read('antigravity', { scope: 'all', since: before })
  assert.equal(delta.revision, before + 1)
  assert.deepEqual(ids(delta.changes), [approved, claimed, review].sort())
  const byId = new Map(delta.changes.map((c) => [c.id, c]))
  assert.equal(byId.get(claimed)!.status, 'open')
  assert.equal(byId.get(review)!.owner, 'antigravity')
  assert.equal(byId.get(approved)!.action, 'complete')
  // Nothing left to move: no new revision.
  assert.deepEqual(tasks.release('codex', ['claude', 'antigravity']), [])
  assert.equal(read('antigravity', { scope: 'all' }).revision, before + 1)
})

test('turning off a reviewer with no cards still stamps the reviews it was routed', (t) => {
  const { tasks, read } = fixture(t)
  const routed = tasks.create('claude', 'Needs review').id
  tasks.claim('claude', routed)
  tasks.update('claude', routed, 'submit', 'ready')
  const other = tasks.create('antigravity', 'Reviewed by claude').id
  tasks.claim('antigravity', other)
  tasks.update('antigravity', other, 'submit', 'ready')
  const before = read('antigravity', { scope: 'all' }).revision

  // codex reviewed claude's card; antigravity's reviewer (claude) is unchanged.
  assert.deepEqual(tasks.release('codex', ['claude', 'antigravity'], ['claude', 'codex', 'antigravity']), [])
  const delta = read('antigravity', { scope: 'all', since: before })
  assert.equal(delta.revision, before + 1)
  assert.deepEqual(ids(delta.changes), [routed])
})
