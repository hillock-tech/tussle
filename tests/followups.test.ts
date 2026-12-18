import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { Adapter } from '../src/agent.js'
import { collaborate } from '../src/collaboration.js'
import { agents, enlist, type Agent } from '../src/profile.js'
import { Tasks } from '../src/tasks.js'
import { Room } from '../src/ui.js'

// Exercise real board tools over MCP. The agents are inert so only the scheduler
// can start a turn, and advancing time never consumes plan capacity.
async function setup(t: TestContext, seed?: (tasks: Tasks) => void, sharedDb?: DatabaseSync, timers = true) {
  const db = sharedDb ?? new DatabaseSync(':memory:')
  if (!sharedDb) {
    db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
      CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT)`)
    seed?.(new Tasks(db, 'session', () => {}))
  }
  const paths = Object.fromEntries(agents.map((a) => [a, '.'])) as Record<Agent, string>
  const session = {
    id: 'session',
    paths,
    ids: Object.fromEntries(agents.map((a) => [a, 'native-' + a + '-1'])) as Partial<Record<Agent, string>>,
    history: () => [],
    record() {},
  }
  const room = new Room(session as unknown as Room['session'], paths, paths)
  const sent: { agent: Agent; text: string }[] = []
  const peers: { agent: Agent; from: Agent; text: string }[] = []
  for (const agent of agents) {
    room.bots[agent] = {
      send: async (text: string) => { sent.push({ agent, text }) },
      sendPeer: async (text: string, from: Agent, refresh?: () => string) => {
        peers.push({ agent, from, text: refresh ? refresh() : text })
      },
      discardPeers: () => 0,
      interrupt: async () => {},
    } as unknown as Adapter
  }
  if (timers) t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  const server = await collaborate(room, db)
  t.after(async () => {
    if (timers) t.mock.timers.reset()
    await server.stop()
    if (!sharedDb) db.close()
  })
  function status(agent: Agent, value: 'idle' | 'working') {
    room.events(agent).show('status', value)
  }
  for (const a of agents) status(a, 'idle')
  async function call(agent: Agent, name: string, args: object) {
    const { url, token } = server.connections[agent]
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
      }),
    })
    const { result } = await res.json() as any
    assert(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  async function claim(agent: Agent, dependencies: string[] = []) {
    const { id } = await call(agent, 'create_task', { description: 'Private topic', dependencies })
    await call(agent, 'claim_task', { id })
    return id as string
  }
  const update = (agent: Agent, id: string, action: string) =>
    call(agent, 'update_task', { id, action, note: 'Private note' })
  const tick = () => t.mock.timers.tick(30000)
  function expectWake(agent: Agent, id: string) {
    tick()
    const delivery = sent.shift()
    assert.equal(delivery?.agent, agent, 'expected follow-up for ' + agent + ' on ' + id)
    assert(delivery.text.includes(id))
    assert(!delivery.text.includes('Private'))
    status(agent, 'working')
    status(agent, 'idle')
    tick()
    assert.deepEqual(sent, [], 'an idle event must not replay a delivery')
  }
  return { room, db, server, session, sent, peers, status, claim, update, tick, expectWake, call }
}

test('a prior wake cannot swallow requested changes, resubmission or completion', async (t) => {
  const { claim, update, expectWake, tick, sent } = await setup(t)
  // Claude already received one board turn before the 23:41:47 request.
  const first = await claim('codex')
  await update('codex', first, 'submit')
  expectWake('claude', first)
  const id = await claim('claude')
  await update('claude', id, 'submit')
  expectWake('codex', id)
  await update('codex', id, 'request_changes')
  expectWake('claude', id)
  await update('claude', id, 'progress')
  tick()
  assert.deepEqual(sent, [])
  await update('claude', id, 'submit')
  expectWake('codex', id)
  await update('codex', id, 'approve')
  expectWake('claude', id)
  await update('claude', id, 'complete')
  tick()
  assert.deepEqual(sent, [])
})

test('only the last dependency completion wakes the newly actionable owner', async (t) => {
  const { claim, update, expectWake, tick, sent } = await setup(t)
  const a = await claim('codex')
  const b = await claim('codex')
  const child = await claim('claude', [a, b])
  for (const id of [a, b]) {
    await update('codex', id, 'submit')
    expectWake('claude', id)
    await update('claude', id, 'approve')
    expectWake('codex', id)
    await update('codex', id, 'complete')
    if (id === a) {
      tick()
      assert.deepEqual(sent, [])
    }
  }
  expectWake('claude', child)
})

test('review waits for a busy recipient and is delivered once on idle', async (t) => {
  const { claim, update, expectWake, status, tick, sent } = await setup(t)
  const id = await claim('claude')
  status('codex', 'working')
  await update('claude', id, 'submit')
  tick()
  assert.deepEqual(sent, [])
  status('codex', 'idle')
  expectWake('codex', id)
})

test('routine stale notices are bounded separately from actionable reviews', async (t) => {
  const { claim, update, tick, sent, expectWake } = await setup(t)
  const stale = await claim('codex')
  t.mock.timers.tick(16 * 60000)
  assert.equal(sent.length, 1)
  assert(sent.shift()!.text.includes(stale))
  tick()
  assert.deepEqual(sent, [])
  const review = await claim('claude')
  await update('claude', review, 'submit')
  expectWake('codex', review)
})

test('an owner reporting a pause or waiting for input cancels pending completion', async (t) => {
  const { claim, update, status, tick, sent, call } = await setup(t)
  for (const state of ['paused', 'waiting']) {
    const id = await claim('claude')
    await update('claude', id, 'submit')
    status('claude', 'working')
    await update('codex', id, 'approve')
    await call('claude', 'update_task', { id, action: 'progress', report: { state }, note: 'Need input' })
    status('claude', 'idle')
    tick()
    assert.deepEqual(sent, [])
  }
})

for (const action of ['submit', 'request_changes', 'approve']) {
  test('/resume restores ' + action + ' once after /bell', async (t) => {
    const { claim, update, room, tick, sent, expectWake } = await setup(t)
    const board = room.collaboration!
    const id = await claim('claude')
    await update('claude', id, 'submit')
    if (action !== 'submit') await update('codex', id, action)
    board.command('/bell')
    tick()
    assert.deepEqual(sent, [])
    board.command('/resume')
    expectWake(action === 'submit' ? 'codex' : 'claude', id)
    board.command('/resume')
    tick()
    assert.deepEqual(sent, [])
  })
}

for (const cancel of ['interrupt', 'dispute']) {
  test(cancel + ' cancels queued follow-ups', async (t) => {
    const { claim, update, room, status, tick, sent } = await setup(t)
    status('codex', 'working')
    const id = await claim('claude')
    await update('claude', id, 'submit')
    const board = room.collaboration!
    if (cancel === 'interrupt') board.cancel()
    else {
      await update('codex', id, 'request_changes')
      await update('claude', id, 'submit')
      await update('codex', id, 'request_changes')
      assert.equal(room.tasks[0].status, 'blocked')
    }
    status('codex', 'idle')
    tick()
    assert.deepEqual(sent, [])
  })
}

test('resume recovers an outstanding review once after startup', async (t) => {
  let id = ''
  const { expectWake } = await setup(t, (tasks) => {
    id = tasks.create('claude', 'Private topic').id
    tasks.claim('claude', id)
    tasks.update('claude', id, 'submit')
  })
  expectWake('codex', id)
})

test('board submission and matching review request coalesce into one reviewer wake-up with instructions', async (t) => {
  const { claim, update, call, peers, sent, tick, room } = await setup(t)
  const id = await claim('claude')
  await update('claude', id, 'submit')
  await call('claude', 'send_message', {
    type: 'review',
    to: 'codex',
    taskId: id.slice(0, 8),
    text: 'Verify SQLite transaction boundaries',
  })
  tick()
  assert.equal(sent.length, 0, 'must not also fire a duplicate board reminder')
  assert.equal(peers.length, 1)
  const payload = JSON.parse(peers[0].text)
  assert.equal(peers[0].agent, 'codex')
  room.events('codex').log('tool', { type: 'commandExecution', command: 'git diff' })
  assert.equal(room.work!.current('codex').record?.task, id)
  assert.equal(room.work!.current('codex').reason, 'Review from @claude')
  assert.equal(room.tasks.length, 1)
  assert.equal(payload.text, 'Verify SQLite transaction boundaries')
  assert.equal(payload.cause, 'review')
  assert.equal(typeof payload.taskRevision, 'number')
})

test('claims, routine progress, artifact registration and FYIs start no model turn', async (t) => {
  const { call, sent, peers, tick } = await setup(t)
  const { id } = await call('claude', 'create_task', {
    description: 'Check quiet actions',
    criteria: ['First check', 'Second check'],
  })
  await call('claude', 'claim_task', { id })
  await call('claude', 'update_task', {
    id,
    action: 'progress',
    note: 'Working on step 1',
    report: { checked: [1], artifact: { kind: 'file', ref: 'src/collaboration.ts' } },
  })
  await call('claude', 'send_message', { type: 'fyi', to: 'codex', text: 'Just an update', taskId: id })
  tick()
  assert.deepEqual(sent, [])
  assert.deepEqual(peers, [])
})

test('wake-ups wait for compaction, recheck state at delivery, persist across restart and deduplicate', async (t) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
    CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT)`)
  t.after(() => db.close())

  // Compaction blocks delivery until compaction ends.
  const first = await setup(t, undefined, db)
  const compactedId = await first.claim('claude')
  first.room.events('codex').compacting?.(true)
  await first.update('claude', compactedId, 'submit')
  first.tick()
  assert.deepEqual(first.sent, [])
  first.room.events('codex').compacting?.(false)
  first.expectWake('codex', compactedId)

  // Queue another review while codex is busy, then restart before delivery.
  const persistedId = await first.claim('claude')
  first.status('codex', 'working')
  await first.update('claude', persistedId, 'submit')
  first.tick()
  assert.deepEqual(first.sent, [])
  await first.server.stop()

  // Reopen on the same DB: persisted pending review delivers once, already-delivered review does not replay.
  const second = await setup(t, undefined, db, false)
  second.expectWake('codex', persistedId)
  await Promise.resolve()
  await second.server.stop()

  // Restart again at the same revision: neither already-delivered review replays.
  const third = await setup(t, undefined, db, false)
  third.tick()
  assert.deepEqual(third.sent, [])

  // State recheck at delivery: if a review is already approved before delivery, the queued review wake-up is dropped.
  const staleId = await third.claim('claude')
  third.status('codex', 'working')
  await third.update('claude', staleId, 'submit')
  new Tasks(db, 'session', () => {}).update('codex', staleId, 'approve', 'Reviewed elsewhere')
  third.status('codex', 'idle')
  third.tick()
  assert.deepEqual(third.sent, [])
})

test('after resume, compaction, reset or relink, stale cursor/since errors until a fresh scoped snapshot succeeds', async (t) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
    CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT)`)
  t.after(() => db.close())

  const s1 = await setup(t, undefined, db)
  const id1 = await s1.claim('claude')
  const id2 = await s1.claim('claude')
  assert.equal((await s1.call('claude', 'get_context', {})).freshSnapshot, true)

  // First read after startup rejects stale since and stays stale until a fresh snapshot succeeds.
  await assert.rejects(s1.call('claude', 'list_tasks', { version: 1, since: 0 }), /fresh snapshot/)
  assert.equal((await s1.call('claude', 'get_context', {})).freshSnapshot, true)
  const firstPage = await s1.call('claude', 'list_tasks', { version: 1, limit: 1 })
  assert.equal(firstPage.snapshot, true)
  assert.ok(firstPage.next)
  assert.equal((await s1.call('claude', 'get_context', {})).freshSnapshot, undefined)

  // Normal delta works once snapshot is taken.
  const delta = await s1.call('claude', 'list_tasks', { version: 1, since: firstPage.revision })
  assert.equal(delta.snapshot, undefined)
  assert.deepEqual(delta.changes, [])

  // Compaction rejects old cursor and since, keeping the view stale until a fresh snapshot succeeds.
  s1.room.events('claude').compacting?.(true)
  s1.room.events('claude').compacting?.(false)
  assert.equal((await s1.call('claude', 'get_context', {})).freshSnapshot, true)
  await assert.rejects(s1.call('claude', 'list_tasks', { version: 1, cursor: firstPage.next }), /fresh snapshot/)
  await assert.rejects(s1.call('claude', 'list_tasks', { version: 1, since: firstPage.revision }), /fresh snapshot/)
  assert.equal((await s1.call('claude', 'get_context', {})).freshSnapshot, true)
  const afterCompact = await s1.call('claude', 'list_tasks', { version: 1 })
  assert.equal(afterCompact.snapshot, true)
  assert.ok(afterCompact.changes.some((c: { id: string }) => c.id === id1))
  assert.ok(afterCompact.changes.some((c: { id: string }) => c.id === id2))
  assert.equal((await s1.call('claude', 'get_context', {})).freshSnapshot, undefined)

  // Reset (native session cleared + bot replaced) rejects since until a fresh snapshot succeeds.
  s1.session.ids.claude = undefined
  s1.room.bots.claude = { ...s1.room.bots.claude } as Adapter
  await assert.rejects(s1.call('claude', 'list_tasks', { version: 1, since: afterCompact.revision }), /fresh snapshot/)
  const afterReset = await s1.call('claude', 'list_tasks', { version: 1 })
  assert.equal(afterReset.snapshot, true)

  // Relink (new native session ID) rejects since until a fresh snapshot succeeds.
  s1.session.ids.claude = 'native-claude-relinked'
  await assert.rejects(s1.call('claude', 'list_tasks', { version: 1, since: afterReset.revision }), /fresh snapshot/)
  const afterRelink = await s1.call('claude', 'list_tasks', { version: 1 })
  assert.equal(afterRelink.snapshot, true)
  await s1.server.stop()

  // Resume (new collaborate instance) rejects since until a fresh snapshot succeeds.
  const s2 = await setup(t, undefined, db, false)
  await assert.rejects(s2.call('claude', 'list_tasks', { version: 1, since: afterRelink.revision }), /fresh snapshot/)
  const afterResume = await s2.call('claude', 'list_tasks', { version: 1 })
  assert.equal(afterResume.snapshot, true)
})

test('three agents: distinct reviewer feedback is preserved and disabling one reviewer reroutes review to the other', async (t) => {
  const before = [...agents]
  enlist(['claude', 'codex', 'antigravity'])
  t.after(() => enlist(before))
  const { room, claim, update, call, status, peers, sent, expectWake, tick } = await setup(t)
  const id = await claim('claude')
  status('codex', 'working')
  await update('claude', id, 'submit')

  // Both reviewers send independent feedback to the owner; neither supersedes the other.
  await call('codex', 'send_message', { type: 'review', to: 'claude', taskId: id, text: 'Check error handling' })
  await call('antigravity', 'send_message', { type: 'review', to: 'claude', taskId: id, text: 'Check timeout cleanup' })
  assert.equal(peers.length, 2)
  assert.deepEqual(
    peers.map((p) => [p.from, JSON.parse(p.text).text]),
    [
      ['codex', 'Check error handling'],
      ['antigravity', 'Check timeout cleanup'],
    ],
  )

  // Disable codex while its review wake-up is queued: codex gets no wake-up and antigravity takes over.
  const trio = [...agents]
  enlist(['claude', 'antigravity'])
  room.status.codex = 'offline'
  room.collaboration!.release!('codex', trio)
  expectWake('antigravity', id)
  assert.ok(!sent.some((s) => s.agent === 'codex'))

  // Antigravity requests changes, waking owner claude; codex remains silent.
  await update('antigravity', id, 'request_changes')
  expectWake('claude', id)
  tick()
  assert.deepEqual(sent, [])
})

test('wake-ups survive a mid-handoff crash, rejected send and failed coalesced review without loss or replay', async (t) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
    CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT)`)
  t.after(() => db.close())

  // 1) Process stops while send() is still in flight (status='sending'): restart recovers it once.
  const first = await setup(t, undefined, db)
  const crashedId = await first.claim('claude')
  first.room.bots.codex.send = () => new Promise<void>(() => {})
  await first.update('claude', crashedId, 'submit')
  first.tick()
  const row = db
    .prepare('SELECT status FROM wakeups WHERE session=? AND task=?')
    .get('session', crashedId) as { status: string }
  assert.equal(row.status, 'sending')
  await first.server.stop()

  const recovered = await setup(t, undefined, db, false)
  recovered.expectWake('codex', crashedId)
  await Promise.resolve()
  await recovered.server.stop()

  // Once delivered, another restart must not replay it.
  const steady = await setup(t, undefined, db, false)
  steady.tick()
  assert.deepEqual(steady.sent, [])

  // 2) A rejected send() reverts the wake-up to pending so the next tick delivers it once.
  const failedSendId = await steady.claim('claude')
  let failOnce = true
  const normalSend = steady.room.bots.codex.send
  steady.room.bots.codex.send = async (text: string) => {
    if (failOnce) {
      failOnce = false
      throw Error('transient disconnect')
    }
    return normalSend(text)
  }
  await steady.update('claude', failedSendId, 'submit')
  steady.tick()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(steady.sent, [])
  steady.expectWake('codex', failedSendId)

  // 3) A coalesced review whose sendPeer fails reverts to pending and is not lost.
  const failedPeerId = await steady.claim('claude')
  steady.room.bots.codex.sendPeer = async () => {
    throw Error('peer pipe closed')
  }
  await steady.update('claude', failedPeerId, 'submit')
  await steady.call('claude', 'send_message', {
    type: 'review',
    to: 'codex',
    taskId: failedPeerId,
    text: 'Check crash recovery',
  })
  await new Promise((r) => setImmediate(r))
  steady.expectWake('codex', failedPeerId)
})
