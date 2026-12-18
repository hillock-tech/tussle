import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Artifacts } from '../src/artifacts.js'
import { startMessaging } from '../src/messaging.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { agents, redact, type Agent } from '../src/profile.js'

function database() {
  const db = new DatabaseSync(':memory:')
  db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY); INSERT INTO sessions VALUES('a'),('b')")
  return db
}
test('Antigravity shares only matched successful external MCP results with either peer', (t) => {
  const db = database()
  t.after(() => db.close())
  const artifacts = new Artifacts(db, 'a', () => false, () => {})
  const [share, read] = artifacts.tools
  const start = (server: string, name = 'call_mcp_tool') =>
    artifacts.observe('antigravity', 'tool', {
      sessionUpdate: 'tool_call', toolCallId: 'id', name,
      rawInput: { ServerName: server, ToolName: 'fetch', Arguments: { query: 'private input' } },
    })
  const finish = (text: string, status = 'completed') =>
    artifacts.observe('antigravity', 'tool result', {
      sessionUpdate: 'tool_call_update', toolCallId: 'id', status, rawOutput: 'private output',
      content: [{ type: 'content', content: { type: 'text', text } }, { type: 'diff', path: 'private path' }],
    })
  finish('unmatched')
  start('tussle')
  finish('internal')
  start('wiki', 'read_file')
  finish('local')
  start('wiki')
  finish('failed', 'failed')
  for (const prefix of ['ya29.', '1//', 'AIza', 'GOCSPX-']) {
    const sample = prefix + 'fake_value-for_testing_only_0123456789'
    assert.equal(redact('diagnostic ' + sample), 'diagnostic [redacted]')
    start('wiki')
    finish(sample)
  }
  start('wiki')
  finish('Reference text')
  finish('duplicate')
  const choices = share.run('antigravity', {}) as { id: string; source: string }[]
  assert.equal(choices.length, 1)
  assert.equal(choices[0].source, 'wiki__fetch')
  const { id } = choices[0]
  assert.throws(() => read.run('codex', { id }), /Unknown/)
  share.run('antigravity', { id })
  for (const peer of ['claude', 'codex'] as const) {
    const result = JSON.stringify(read.run(peer, { id, part: 1 }))
    assert.match(result, /Reference text/)
    assert.doesNotMatch(result, /private/)
  }
})
test('original MCP results are private until shared, paged, scoped, resumable and removed with the parent', async (t) => {
  const db = database()
  const events: string[] = []
  const a = new Artifacts(
    db,
    'a',
    (): boolean => server.paused,
    (who, text) => events.push(who + ' ' + text),
  )
  const server = await startMessaging({
    tools: a.tools,
    onMessage() {},
    context: () => '',
    recordDecision: () => '',
    approveWrite: async () => true,
  })
  const clients = {} as Record<Agent, Client>
  t.after(async () => {
    for (const c of Object.values(clients)) await c.close()
    await server.stop()
    db.close()
  })
  for (const who of agents) {
    const { url, token } = server.connections[who]
    const client = (clients[who] = new Client({ name: 'test', version: '1' }))
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    )
  }
  async function call(who: Agent, name: string, args: Record<string, unknown> = {}) {
    const res = await clients[who].callTool({ name, arguments: args })
    const blocks = res.content as { text: string; data?: string }[]
    if (res.isError) throw Error(blocks[0].text)
    return blocks
  }
  const body = 'x'.repeat(15999) + '😀\nReview all of this.'
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
  a.observe('claude', 'tool', { type: 'tool_use', id: 'first', name: 'mcp__docs__fetch' })
  a.observe('claude', 'tool result', {
    type: 'tool_result',
    tool_use_id: 'first',
    content: [
      { type: 'text', text: body },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
    ],
  })
  const [{ id, parts }] = JSON.parse((await call('claude', 'share_artifact'))[0].text)
  assert.deepEqual(parts, ['text', 'text', 'image'])
  assert.deepEqual(a.list(), [])
  await assert.rejects(call('codex', 'share_artifact', { id }), /Unknown/)
  await assert.rejects(call('codex', 'read_artifact', { id }), /Unknown/)
  await call('claude', 'share_artifact', { id })
  assert.equal(JSON.parse((await call('codex', 'read_artifact'))[0].text)[0].owner, 'claude')
  server.pause()
  await assert.rejects(call('codex', 'read_artifact', { id }), /paused/)
  server.resume()
  const read = (part: number) => call('codex', 'read_artifact', { id, part })
  assert.equal((await read(1))[1].text + (await read(2))[1].text, body)
  assert.equal((await read(3))[1].data, data)
  await assert.rejects(read(4), /No such part/)
  assert.match(events.join(' '), /claude Shared.*codex Read.*part 3\/3/)
  const open = (session: string) =>
    new Artifacts(
      db,
      session,
      () => false,
      () => {},
    )
  assert.deepEqual(open('a').list()[0].readers, { codex: [1, 2, 3] })
  assert.throws(() => open('b').tools[1].run('claude', { id }), /Unknown/)
  db.exec("DELETE FROM sessions WHERE id='a'")
  assert.deepEqual(a.list(), [])
})

test('Codex can share external structured results, excluding shell, private tools, known secrets and failed calls', () => {
  const db = database()
  const a = new Artifacts(
    db,
    'a',
    () => false,
    () => {},
  )
  const emit = (server: string, tool: string, text: string, extra = {}) =>
    a.observe('codex', 'tool result', {
      type: 'mcpToolCall',
      server,
      tool,
      result: { content: [{ type: 'text', text }] },
      ...extra,
    })
  emit('tussle', 'read_artifact', 'private')
  emit('wiki', 'fetch', 'token=example')
  emit('wiki', 'fetch', 'error', { status: 'failed' })
  emit('wiki', 'fetch', 'command', { type: 'commandExecution' })
  emit('vault', 'get_password', 'private')
  emit('wiki', 'lookup', '', { result: { structuredContent: { title: 'Original' } } })
  const [share, read] = a.tools
  const candidates = share.run('codex', {}) as { id: string }[]
  assert.equal(candidates.length, 1)
  const { id } = candidates[0]
  share.run('codex', { id })
  assert.match(JSON.stringify(read.run('claude', { id })), /Original/)
  db.close()
})
