import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { Adapter } from '../src/agent.js'
import { collaborate } from '../src/collaboration.js'
import { agents, type Agent } from '../src/profile.js'
import { Tasks } from '../src/tasks.js'
import { Room } from '../src/ui.js'

// Exercise real board tools over MCP. The agents are inert so only the scheduler
// can start a turn, and advancing time never consumes plan capacity.
async function setup(t: TestContext, seed?: (tasks: Tasks) => void) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT);
    CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT)`)
  seed?.(new Tasks(db, 'session', () => {}))
  const paths = { claude: '.', codex: '.' }
  const session = { id: 'session', paths, history: () => [], record() {} }
  const room = new Room(session as unknown as Room['session'], paths, paths)
  const sent: { agent: Agent; text: string }[] = []
  for (const agent of agents) {
    room.bots[agent] = {
      send: async (text: string) => { sent.push({ agent, text }) },
      discardPeers: () => 0,
      interrupt: async () => {},
    } as unknown as Adapter
  }
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  const server = await collaborate(room, db)
  t.after(async () => {
    t.mock.timers.reset()
    await server.stop()
    db.close()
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
  return { room, sent, status, claim, update, tick, expectWake, call }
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
