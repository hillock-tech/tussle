import { PeerCancelled } from '../src/agent.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Room } from '../src/ui.js'
import { Store } from '../src/store.js'
import { collaborate } from '../src/collaboration.js'
import { agents, type Agent } from '../src/profile.js'
import type { Adapter } from '../src/agent.js'

test('one shared chat handles handoff, messaging and two disputed reviews', async (t) => {
  const cwd = process.cwd()
  process.chdir(mkdtempSync(tmpdir() + '/tussle-flow-'))
  const store = new Store()
  const pair = { claude: 'work', codex: 'work' }
  const setting = { default: 'work', profiles: { work: { binary: 'fake', args: [], env: {} } } }
  const s = store.open(pair, { claude: setting, codex: setting, repos: {} })
  const room = new Room(s, pair, pair)
  const prompts: string[] = [],
    peers: string[] = [],
    interrupts: string[] = []
  for (const a of agents) {
    room.status[a] = 'idle'
    room.bots[a] = {
      commands: [],
      send: async (text: string) => {
        prompts.push(a + ' ' + text)
      },
      sendPeer: async (text: string) => {
        peers.push(a + ' ' + text)
      },
      discardPeers() {
        return 0
      },
      interrupt: async () => {
        interrupts.push(a)
      },
      ask: async () => false,
    } as unknown as Adapter
  }
  const channel = await collaborate(room, store.db)
  const clients = {} as Record<Agent, Client>
  t.after(async () => {
    await Promise.all(Object.values(clients).map((c) => c.close()))
    await channel.stop()
    store.db.close()
    process.chdir(cwd)
  })
  for (const a of agents) {
    const { url, token } = channel.connections[a]
    const client = (clients[a] = new Client({ name: 'test', version: '1' }))
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    )
  }
  async function call(a: Agent, name: string, args: Record<string, unknown>) {
    const result = await clients[a].callTool({ name, arguments: args })
    const text = (result.content as { text: string }[])[0].text
    if (result.isError) throw Error(text)
    return JSON.parse(text)
  }
  const cmd = room.collaboration!.command
  assert(!channel.paused)
  room.send('Build the parser', room.focus)
  assert.match(prompts[0], /claude .*speaker/)
  assert.match(prompts[1], /codex .*contributor/)
  const round = /round ([a-f0-9-]+)/.exec(prompts[0])![1]
  const reply = call('claude', 'get_context', { waitForRound: round })
  await call('codex', 'send_message', { type: 'fyi', text: 'Parser tests pass', round })
  assert.match((await reply).peerNote, /Parser tests pass/)
  assert.equal((await call('codex', 'get_context', { waitForRound: round })).peerNote, null)
  for (const a of agents) {
    const ev = room.events(a)
    ev.log('prompt', prompts[agents.indexOf(a)].slice(a.length + 1))
    ev.log('response', a + ' reply')
    ev.show('delta', a + ' reply')
    ev.show('status', 'idle')
  }
  assert.deepEqual(
    s.history().map((r) => r.label),
    ['@you → @both', '@codex → @claude · note', '@claude → @you'],
  )
  assert(!room.rows.some((r) => r.text === 'codex reply'))
  const silent = room.events('codex')
  const before = room.rows.length
  room.reminding.add('codex')
  silent.show('status', 'working')
  silent.show('delta', '')
  silent.show('delta', '  ')
  silent.log('response', '  ')
  silent.show('status', 'idle')
  assert.equal(room.rows.length, before)
  assert.equal(s.history().length, 3)
  assert(!room.reminding.has('codex'))
  assert(!channel.paused)
  silent.show('delta', '  ')
  silent.show('delta', 'Ready')
  silent.show('status', 'idle')
  assert.equal(room.rows.at(-1)?.text, '  Ready')
  const events = room.events('claude')
  events.log('tool', { type: 'tool_use', id: 'doc', name: 'mcp__docs__fetch' })
  events.log('tool result', { type: 'tool_result', tool_use_id: 'doc', content: 'Original article.' })
  const [doc] = await call('claude', 'share_artifact', {})
  await call('claude', 'share_artifact', { id: doc.id })
  const result = await clients.codex.callTool({ name: 'read_artifact', arguments: { id: doc.id } })
  assert.equal((result.content as { text: string }[])[1].text, 'Original article.')
  cmd('/artifacts')
  assert.match(room.rows.at(-1)!.text, /@claude.*docs__fetch.*@codex opened 1\/1/)
  assert.equal(s.history().at(-1)?.label, 'Artifact · @codex')
  prompts.length = 0
  cmd('/handoff claude')
  assert.match(prompts[0], /^codex .*@claude/)
  await call('codex', 'send_message', { type: 'fyi', text: 'Tests running' })
  assert.equal(peers.length, 0)
  await call('codex', 'send_message', { type: 'request', text: 'Take over the pending test' })
  assert.equal(peers.length, 1)
  assert.equal(s.history().at(-1)?.label, '@codex → @claude')
  room.bots.claude.peer = 'codex'
  await assert.rejects(call('claude', 'create_task', { description: 'Write tests' }), /Denied/)
  room.bots.claude.peer = undefined
  const { id } = await call('claude', 'create_task', { description: 'Write tests' })
  await call('claude', 'claim_task', { id })
  const claimed = () => room.tasks.find((task) => task.id === id)!
  assert.equal(claimed().owner, 'claude')
  assert.equal(room.tasks.length, 2)
  assert.equal(room.tasks[0].details?.automatic, true)
  room.status = { ...room.status, claude: 'working', codex: 'working' }
  const pending: Array<(reason: Error) => void> = []
  room.bots.claude.sendPeer = () => new Promise<void>((_, reject) => pending.push(reject))
  room.bots.claude.discardPeers = () => {
    const queue = pending.splice(0)
    for (const reject of queue) reject(new PeerCancelled())
    return queue.length
  }
  for (let i = 0; i < 4; i++)
    await call('codex', 'send_message', { type: 'review', text: 'Check item ' + i, taskId: id })
  for (let i = 0; i < 2; i++) {
    await call('claude', 'update_task', { id, action: 'submit' })
    await call('codex', 'update_task', { id, action: 'request_changes', note: 'Cover timeout' })
  }
  assert.equal(claimed().status, 'blocked')
  assert.match(room.rows.at(-1)!.text, /4 queued messages were cancelled/)
  assert.equal(room.rows.filter((r) => r.label === 'Error').length, 0)
  assert.equal(pending.length, 0)
  assert.deepEqual(interrupts, agents)
  assert(!channel.paused)
  await call('claude', 'send_message', { type: 'fyi', text: 'Waiting for decision' })
  prompts.length = 0
  cmd('/resolve ' + id.slice(0, 8) + ' revise Include timeout')
  assert.equal(prompts.length, 0)
  room.events('claude').show('status', 'idle')
  await Promise.resolve()
  assert.equal(prompts.length, 0)
  room.events('codex').show('status', 'idle')
  await Promise.resolve()
  assert.equal(prompts.length, 2)
  for (const p of prompts) assert.match(p, /Include timeout[\s\S]*Cover timeout/)
  assert(!channel.paused)
  assert.match(room.decisions.at(-1)!, /Include timeout/)
  cmd('/decisions')
  assert.match(room.rows.at(-1)!.text, /Include timeout/)
  cmd('/resume')
  assert(!channel.paused)
  for (const choice of ['Keep the parser and add tests', 'approve']) {
    for (let i = 0; i < 2; i++) {
      await call('claude', 'update_task', { id, action: 'submit' })
      await call('codex', 'update_task', { id, action: 'request_changes', note: 'More tests' })
    }
    assert.throws(() => cmd('/resolve 00000000-0000-0000-0000-000000000000 approve'), /Choose/)
    cmd('/resolve ' + choice)
    assert.equal(claimed().status, choice === 'approve' ? 'approved' : 'changes')
    if (choice !== 'approve') assert.equal(claimed().note, choice)
    assert(!channel.paused)
    assert.match(
      prompts.at(-1)!,
      choice === 'approve' ? /Continue the next unfinished work/ : /Keep the parser and add tests/,
    )
  }
  prompts.length = 0
  room.status.claude = 'starting'
  cmd('/continue')
  cmd('/bell')
  room.events('claude').show('status', 'idle')
  await Promise.resolve()
  assert.equal(prompts.length, 0)
  cmd('/continue')
  assert.equal(prompts.length, 2)
  assert(channel.paused)
  cmd('/resume')
  assert.match(prompts[0], /Accepted/)
  assert.equal(s.history().at(-1)?.label, '@tussle → @both')
  room.bots.claude.sendPeer = async () => {
    throw Error('Connection failed')
  }
  await call('codex', 'send_message', { type: 'review', text: 'Review again' })
  assert.match(room.rows.at(-1)!.text, /Connection failed/)
  cmd('/bell')
  assert(channel.paused)
  assert.throws(() => cmd('/handoff claude'), /resume/)
})
