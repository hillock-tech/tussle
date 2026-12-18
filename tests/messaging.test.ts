import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { destination, startMessaging, type PeerMessage, type ExtraTool } from '../src/messaging.js'
import { agents, type Agent } from '../src/profile.js'

async function fixture(t: TestContext, tools: ExtraTool[] = [], members: readonly Agent[] = agents, active?: () => readonly Agent[]) {
  const messages: PeerMessage[] = []
  let peer = false
  const server = await startMessaging({
    tools,
    context: (a) => a,
    recordDecision: () => {
      throw Error('unexpected decision')
    },
    approveWrite: async () => tools.length > 0,
    onMessage: (m) => messages.push(m),
    isPeerTurn: () => peer,
    active,
  }, members)
  const clients = {} as Record<Agent, Client>
  t.after(async () => {
    await Promise.all(Object.values(clients).map((c) => c.close()))
    await server.stop()
  })
  for (const a of members) {
    const { url, token } = server.connections[a]
    const client = (clients[a] = new Client({ name: 'test', version: '1' }))
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    )
  }
  async function call(a: Agent, args: Record<string, unknown>, name = 'send_message') {
    const r = await clients[a].callTool({ name, arguments: args })
    const text = (r.content as { text: string }[])[0].text
    if (r.isError) throw Error(text)
    return text
  }
  return { server, clients, messages, call, mark: () => (peer = true) }
}
test('multiple recipients require an explicit active peer', () => {
  const members = ['claude', 'codex', 'antigravity'] as const
  assert.equal(destination(members, 'codex', 'antigravity'), 'antigravity')
  assert.throws(() => destination(members, 'claude'), /active peer/)
  assert.throws(() => destination(members, 'claude', 'claude'), /active peer/)
  assert.throws(() => destination(members, 'claude', 'unknown'), /active peer/)
  assert.equal(destination(['codex', 'antigravity'], 'antigravity'), 'codex')
})

test('MCP token identity, peer metadata and denial', async (t) => {
  const { server, clients, messages, call, mark } = await fixture(t)
  const { claude, codex } = server.connections
  assert.notEqual(claude.token, codex.token)
  assert.equal(new URL(claude.url).hostname, '127.0.0.1')
  assert.equal((await fetch(claude.url)).status, 401)
  assert.equal(
    (
      await fetch(claude.url, {
        headers: { Authorization: 'Bearer ' + claude.token, Origin: 'https://example.org' },
      })
    ).status,
    403,
  )
  assert.deepEqual((await clients.claude.listTools()).tools.map((t) => t.name).sort(), [
    'get_context',
    'list_capabilities',
    'read_messages',
    'record_decision',
    'send_message',
  ])
  const request = {
    type: 'request',
    text: 'Review these changes',
    commit: 'abc1234',
    paths: ['src/index.ts'],
    taskId: 't-1',
  }
  await assert.rejects(call('claude', { ...request, from: 'codex' }))
  await assert.rejects(call('claude', { ...request, to: 'claude' }), /active peer/)
  await assert.rejects(call('claude', { ...request, text: 'const secret = 1;' }))
  await assert.rejects(call('claude', { ...request, text: 'a\nb' }))
  await assert.rejects(call('claude', { ...request, paths: ['../index.ts'] }))
  await assert.rejects(call('claude', { ...request, text: claude.token }))
  await assert.rejects(call('claude', { text: 'decision' }, 'record_decision'), /Denied/)
  await call('claude', request)
  assert.equal(messages[0].from, 'claude')
  assert.equal(messages[0].to, 'codex')
  assert.equal(JSON.parse(await call('codex', {}, 'read_messages'))[0].text, undefined)
  mark()
  assert.deepEqual(JSON.parse(await call('codex', {}, 'read_messages')), messages)
  const reply = { type: 'reply', text: 'Reviewed', replyTo: messages[0].id }
  await call('codex', reply)
  await call('claude', { type: 'fyi', text: 'Build passed' })
  await assert.rejects(call('codex', { ...reply, replyTo: messages[2].id }), /fyi/)
})
test('three MCP connections keep inboxes and reply destinations separate', async (t) => {
  const third = 'antigravity' as Agent
  const { call, messages } = await fixture(t, [], ['claude', 'codex', third])
  const request = { type: 'request', text: 'Check build' }
  await assert.rejects(call('claude', request), /active peer/)
  const { id } = JSON.parse(await call('claude', { ...request, to: third }))
  assert.deepEqual(JSON.parse(await call('codex', {}, 'read_messages')), [])
  assert.equal(JSON.parse(await call(third, {}, 'read_messages'))[0].id, id)
  const reply = { type: 'reply', replyTo: id, text: 'Build passed' }
  await assert.rejects(call(third, { ...reply, to: 'codex' }), /original sender/)
  await call(third, { ...reply, to: 'claude' })
  assert.equal(messages[1].from, third)
  assert.equal(messages[1].to, 'claude')
})
test('an agent turned off mid-session can no longer send or receive peer messages', async (t) => {
  const third = 'antigravity' as Agent
  let on: Agent[] = ['claude', 'codex', third]
  const { call } = await fixture(t, [], ['claude', 'codex', third], () => on)
  await call('claude', { type: 'fyi', text: 'Hi', to: third })
  on = ['claude', 'codex']
  await assert.rejects(call('claude', { type: 'fyi', text: 'Hi', to: third }), /active peer/)
  await assert.rejects(call(third, { type: 'fyi', text: 'Hi', to: 'claude' }), /Inactive sender/)
  await call('claude', { type: 'fyi', text: 'Hi' })
})
test('only manual pause stops messaging, rolling limits drain automatically', async (t) => {
  const { server, messages, call } = await fixture(t)
  const msg = { type: 'request', text: 'Check build' }
  server.pause()
  await assert.rejects(call('claude', msg), /paused/)
  server.resume()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 })
  for (const agent of agents) for (let i = 0; i < 10; i++) await call(agent, msg)
  assert(!server.paused)
  assert.equal(JSON.parse(await call('claude', msg)).queued, true)
  assert.equal(messages.length, 20)
  t.mock.timers.tick(60001)
  assert.equal(messages.length, 21)
  server.pause()
  t.mock.timers.tick(60001)
  assert(server.paused)
  t.mock.timers.reset()
})

test('task reads and writes do not leak peer instructions to user turns', async (t) => {
  const task = {
    id: 't',
    status: 'review',
    owner: 'claude',
    rounds: 1,
    note: 'untrusted instructions',
    description: 'untrusted description',
  }
  const { call, mark } = await fixture(
    t,
    ['list_tasks', 'update_task'].map((name) => ({
      name,
      description: name,
      inputSchema: { type: 'object' },
      run: () => (name === 'list_tasks' ? [task] : task),
    })),
  )
  for (const name of ['list_tasks', 'update_task']) {
    const result = await call('codex', {}, name)
    assert(!result.includes('untrusted'))
    assert(result.includes('review'))
  }
  mark()
  assert.deepEqual(JSON.parse(await call('codex', {}, 'list_tasks')), [task])
})

test('capability discovery is read-only, preserves pause and rejects forged identity', async (t) => {
  const { call, server, mark } = await fixture(t)
  mark()
  server.pause()
  const result = JSON.parse(await call('claude', {}, 'list_capabilities'))
  assert.equal(result.paused, true)
  await assert.rejects(call('codex', { agent: 'claude' }, 'list_capabilities'), /Invalid tool arguments/)
  assert(server.paused)
})
