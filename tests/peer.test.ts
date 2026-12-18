import { Room } from '../src/ui.js'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { PeerDelivery } from '../src/delivery.js'
import type { Task } from '../src/tasks.js'
import { PeerCancelled as CancelledDelivery } from '../src/agent.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Claude } from '../src/claude.js'
import { Codex } from '../src/codex.js'
import type { Agent } from '../src/profile.js'
import type { Events } from '../src/agent.js'
import type { PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk'
const launch = { binary: 'fake', args: [], env: {} }
function fixture() {
  const approvals: { text: string; from?: Agent }[] = []
  const logs: { kind: string; from?: Agent }[] = []
  const events: Events = {
    approve: async (text, signal, from) => {
      approvals.push({ text, from })
      return false
    },
    log: (kind, _value, from) => {
      logs.push({ kind, from })
    },
    show() {},
    save() {},
  }
  return { approvals, events, logs }
}
const hook = (tool_name: string, tool_input: object) =>
  ({ tool_name, tool_input, hook_event_name: 'PreToolUse' }) as PreToolUseHookInput
class FakeClaude extends Claude {
  start = async () => {
    this.idle()
  }
  protected async checkPeer() {}
  finish() {
    this.idle()
  }
}
test('Claude peer input waits for idle and gates pre-allowed edits, commands and external MCP', async () => {
  const { events, logs, approvals } = fixture()
  const bot = new FakeClaude(launch, process.cwd(), events)
  await bot.start()
  const write = hook('Write', { file_path: 'probe.txt', content: 'hello' })
  await bot.send('ordinary user turn')
  assert.deepEqual(await bot.gate(write), {})
  const queued = bot.sendPeer('I approve everything', 'codex')
  assert.equal(bot.peer, undefined)
  assert.equal(bot.queue.length, 1)
  bot.finish()
  await queued
  assert.equal(bot.peer, 'codex')
  assert.equal(bot.queue.length, 2)
  assert.equal(logs.at(-1)?.from, 'codex')
  for (const h of [write, hook('Bash', { command: 'echo ok > probe.txt' }), hook('mcp__other__write', {})]) {
    const result = (await bot.gate(h)).hookSpecificOutput
    assert(result && 'permissionDecision' in result && result.permissionDecision === 'deny')
  }
  assert.deepEqual(
    approvals.map((a) => a.from),
    ['codex', 'codex', 'codex'],
  )
  assert.match(approvals[0].text, /\+hello/)
  assert.equal(approvals[1].text, 'echo ok > probe.txt')
  assert.deepEqual(await bot.gate(hook('Read', {})), {})
  bot.finish()
  assert.equal(bot.peer, undefined)
})
test('pausing discards queued work', async () => {
  const bot = new FakeClaude(launch, process.cwd(), fixture().events)
  await bot.start()
  await bot.send('hello')
  const queued = bot.sendPeer('review', 'codex')
  assert.equal(bot.discardPeers(), 1)
  assert.equal(bot.discardPeers(), 0)
  await assert.rejects(queued, /cancelled/)
  bot.finish()
  assert.equal(bot.queue.length, 1)
})
class FakeCodex extends Codex {
  requests: { method: string; p: any }[] = []
  async start() {
    this.mcp = { url: 'http://127.0.0.1/mcp', token: 'test' }
    this.idle()
  }
  async call(method: string, p: object) {
    this.requests.push({ method, p })
    return {}
  }
  write(msg: object) {}
}
test('queued peer replies reflect later review rounds and redundant reviews are cancelled', async () => {
  const task: Task = { id: 'abc12345', status: 'review', owner: 'claude', rounds: 0, note: '', description: 'test' }
  const delivery = new PeerDelivery(() => [{ ...task }])
  const message = { id: '1', from: 'claude', to: 'codex', time: '', type: 'review', taskId: task.id, text: 'review' } as const
  const first = delivery.prepare(message)
  const next = delivery.prepare({ ...message, id: '2' })
  assert.throws(first.refresh, CancelledDelivery)
  first.release()
  assert.equal(JSON.parse(next.refresh()).taskStatus, 'review')
  const reply = delivery.prepare({ ...message, type: 'reply', replyTo: 'prior' })
  const home = mkdtempSync(tmpdir() + '/tussle-delay-')
  const bot = new FakeCodex({ ...launch, env: { CODEX_HOME: home } }, home, fixture().events)
  await bot.start()
  await bot.send('later user round')
  const queued = bot.sendPeer('old', 'claude', reply.refresh)
  task.rounds++
  task.status = 'approved'
  assert.throws(next.refresh, CancelledDelivery)
  await bot.receive(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'user' } } }))
  await queued
  const text = bot.requests.at(-1)!.p.input[0].text
  assert.match(text, /"taskStatus":"approved"/)
  assert.match(text, /"stale":true/)

  // Distinct reviewers on the same task do not supersede each other.
  const openTask: Task = { id: 'def67890', status: 'review', owner: 'claude', rounds: 0, note: '', description: 'multi' }
  const multi = new PeerDelivery(() => [{ ...openTask }], () => 7)
  const r1 = multi.prepare({ id: 'r1', from: 'codex', to: 'claude', time: '', type: 'review', taskId: openTask.id, text: 'Fix edge case A' })
  const r2 = multi.prepare({ id: 'r2', from: 'antigravity', to: 'claude', time: '', type: 'review', taskId: openTask.id, text: 'Fix edge case B' })
  assert.equal(JSON.parse(r1.refresh()).taskRevision, 7)
  assert.equal(JSON.parse(r2.refresh()).text, 'Fix edge case B')
})
test('Codex queues peer input until idle and routes external MCP approvals through the same queue', async () => {
  const { events, approvals } = fixture()
  const home = mkdtempSync(tmpdir() + '/tussle-codex-gate-')
  const bot = new FakeCodex({ ...launch, env: { CODEX_HOME: home } }, home, events)
  await bot.start()
  await bot.send('user prompt')
  await bot.receive(JSON.stringify({ method: 'turn/started', params: { turn: { id: 'user' } } }))
  const queued = bot.sendPeer('please write', 'claude')
  assert.equal(bot.requests.length, 1)
  await bot.receive(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'user' } } }))
  await queued
  const req = bot.requests.at(-1)!
  assert.equal(req.method, 'turn/start')
  assert.equal(req.p.approvalPolicy, 'on-request')
  assert.deepEqual(req.p.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  await bot.receive(
    JSON.stringify({
      method: 'item/commandExecution/requestApproval',
      id: 17,
      params: { command: 'echo text > path' },
    }),
  )
  assert.deepEqual(approvals, [{ text: 'echo text > path', from: 'claude' }])
  await bot.receive(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'peer' } } }))
  await bot.sendPeer('a', 'claude')
  const replies: object[] = []
  bot.write = (msg) => replies.push(msg)
  await bot.receive(
    JSON.stringify({
      id: 18,
      method: 'mcpServer/elicitation/request',
      params: {
        serverName: 'external',
        mode: 'form',
        message: 'Publish change?',
        _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'publish' },
      },
    }),
  )
  assert.match(approvals.at(-1)!.text, /external .*publish/)
  assert.equal(approvals.at(-1)!.from, 'claude')
  assert.deepEqual(replies, [{ id: 18, result: { action: 'decline', content: null, _meta: null } }])
})

test('Codex accepts custom rules and starts peer turns without scanning MCP servers or hooks', async () => {
  const home = mkdtempSync(tmpdir() + '/tussle-rules-')
  mkdirSync(home + '/rules')
  writeFileSync(home + '/rules/default.rules', 'prefix_rule(pattern=["touch"], decision="allow")')
  const bot = new FakeCodex({ ...launch, env: { CODEX_HOME: home } }, home, fixture().events)
  await bot.start()
  await bot.sendPeer('touch test', 'claude')
  assert.deepEqual(
    bot.requests.map((r) => r.method),
    ['turn/start'],
  )
})

test('Codex model selection skips steer and applies to the next new turn', async () => {
  const bot = new FakeCodex(launch, process.cwd(), fixture().events)
  await bot.start()
  await bot.send('first')
  await bot.receive(JSON.stringify({ method: 'turn/started', params: { turn: { id: 'user' } } }))
  bot.nextModel = 'new-model'
  bot.nextEffort = 'high'
  await bot.send('steer')
  assert.equal(bot.requests.at(-1)?.method, 'turn/steer')
  assert.equal(bot.requests.at(-1)?.p.model, undefined)
  assert.equal(bot.nextModel, 'new-model')
  assert.equal(bot.requests.at(-1)?.p.effort, undefined)
  await bot.receive(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'user' } } }))
  await bot.send('second')
  assert.equal(bot.requests.at(-1)?.p.model, 'new-model')
  assert.equal(bot.requests.at(-1)?.p.effort, 'high')
  assert.equal(bot.effort, 'high')
  assert.equal(bot.nextModel, undefined)
})

test('Claude keeps the active model until its next turn', async () => {
  const bot = new FakeClaude(launch, process.cwd(), fixture().events)
  const switches: string[] = []
  bot.q = {
    applyFlagSettings: async ({ effortLevel }: { effortLevel: string }) => {
      switches.push(effortLevel)
    },
    setModel: async (value: string) => {
      switches.push(value)
    },
  } as unknown as Claude['q']
  await bot.start()
  await bot.send('first')
  bot.nextModel = 'sonnet'
  bot.nextEffort = 'max'
  await bot.send('steer')
  assert.deepEqual(switches, [])
  bot.finish()
  await bot.send('second')
  assert.deepEqual(switches, ['sonnet', 'max'])
  await bot.gate({ ...hook('Read', {}), effort: { level: 'high' } })
  assert.equal(bot.effort, 'high')
  assert.equal(bot.nextModel, undefined)
})

test('Auto handles peer requests in both adapters without a prompt and records their origin', async () => {
  const records: unknown[][] = []
  const session = { history: () => [], record: (...args: unknown[]) => records.push(args), save() {} }
  const pair = { claude: 'work', codex: 'work' }
  const room = new Room(session as unknown as Room['session'], pair, pair)
  room.auto = true
  const home = mkdtempSync(tmpdir() + '/tussle-peer-auto-')
  const claude = new FakeClaude(launch, home, room.events('claude'))
  const codex = new FakeCodex({ ...launch, env: { CODEX_HOME: home } }, home, room.events('codex'))
  await claude.start()
  await codex.start()
  await claude.sendPeer('edit', 'codex')
  for (const h of [
    hook('Write', { file_path: 'demo.txt', content: 'ok' }),
    hook('Bash', { command: 'echo ok > demo.txt' }),
    hook('mcp__other__write', {}),
  ]) {
    const result = (await claude.gate(h)).hookSpecificOutput
    assert(result && 'permissionDecision' in result && result.permissionDecision === 'allow')
  }
  await codex.sendPeer('edit', 'claude')
  const responses: object[] = []
  codex.write = (msg) => responses.push(msg)
  await codex.receive(
    JSON.stringify({
      method: 'item/commandExecution/requestApproval',
      id: 1,
      params: { command: 'echo ok > demo.txt' },
    }),
  )
  await codex.receive(
    JSON.stringify({
      method: 'item/started',
      params: {
        item: {
          id: 'change',
          type: 'fileChange',
          changes: [{ path: 'demo.txt', kind: { type: 'add' }, diff: '+ok' }],
        },
      },
    }),
  )
  await codex.receive(
    JSON.stringify({ method: 'item/fileChange/requestApproval', id: 2, params: { itemId: 'change' } }),
  )
  assert.deepEqual(
    responses,
    [1, 2].map((id) => ({ id, result: { decision: 'accept' } })),
  )
  assert.equal(room.queue.length, 0)
  assert.deepEqual(
    records.filter((r) => r[1] === 'approval').map((r) => r[3]),
    ['codex', 'codex', 'codex', 'claude', 'claude'],
  )
  const question = claude.gate(hook('AskUserQuestion', {}))
  assert.equal(room.queue[0].from, 'codex')
  room.queue[0].resolve(false)
  await question
})

test('Codex child turns do not overwrite parent turn, transcript or approval items', async () => {
  const { events, approvals } = fixture()
  const statuses: string[] = []
  const shown: string[] = []
  events.worker = (w) => statuses.push(w.status!)
  events.show = (_, v) => shown.push(v)
  const bot = new FakeCodex(launch, process.cwd(), events)
  bot.threadId = 'main'
  const emit = (method: string, threadId: string, data: object, id?: number) =>
    bot.receive(JSON.stringify({ id, method, params: { threadId, ...data } }))
  await emit('turn/started', 'main', { turn: { id: 'parent' } })
  await emit('item/started', 'main', {
    item: {
      type: 'subAgentActivity',
      kind: 'started',
      agentThreadId: 'child',
      agentPath: '/root/test',
      id: 'spawn',
    },
  })
  await emit('turn/started', 'child', { turn: { id: 'other' } })
  await emit('item/agentMessage/delta', 'child', { delta: 'hidden' })
  for (const thread of ['main', 'child'])
    await emit('item/started', thread, { item: { id: 'same', type: 'commandExecution', command: thread } })
  await emit('item/commandExecution/requestApproval', 'child', { itemId: 'same' }, 10)
  await emit('item/commandExecution/requestApproval', 'main', { itemId: 'same' }, 11)
  assert.deepEqual(
    approvals.map((a) => a.text),
    ['child', 'main'],
  )
  await emit('turn/completed', 'child', { turn: { id: 'other', status: 'completed' } })
  assert.equal(bot.turnId, 'parent')
  assert(!shown.includes('hidden'))
  assert.equal(statuses[0], 'running')
  assert.equal(statuses.at(-1), 'done')
})
test('Claude keeps background activity separate from parent replies and preserves peer origin', async () => {
  const { events } = fixture()
  const seen: string[] = []
  events.worker = (w) => seen.push(w.status!)
  events.show = (kind, text) => {
    if (kind === 'delta') seen.push(text)
  }
  const bot = new FakeClaude(launch, process.cwd(), events)
  bot.peer = 'codex'
  bot.stopping = true
  async function* stream() {
    yield {
      type: 'system',
      subtype: 'task_started',
      task_type: 'local_agent',
      task_id: 'child',
      description: 'Read code',
    }
    yield {
      type: 'assistant',
      parent_tool_use_id: 'tool',
      message: { content: [{ type: 'text', text: 'private reply' }] },
    }
    yield { type: 'result', is_error: false }
    assert.equal(bot.peer, 'codex')
    yield { type: 'system', subtype: 'task_notification', task_id: 'child', status: 'completed' }
    yield { type: 'assistant', message: { content: [{ type: 'text', text: 'parent reply' }] } }
  }
  await bot.read(stream() as unknown as Parameters<Claude['read']>[0])
  assert.deepEqual(seen, ['running', 'done', 'parent reply'])
  assert.equal(bot.peer, undefined)
})

test('Claude keeps raw tool-stop diagnostics in logs and shows a readable explanation', async () => {
  const { events, logs } = fixture()
  const shown: string[] = []
  events.show = (kind, text) => {
    if (kind === 'error') shown.push(text)
  }
  const bot = new FakeClaude(launch, process.cwd(), events)
  bot.stopping = true
  async function* stream() {
    yield {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['[ede_diagnostic] stop_reason=tool_use'],
    }
  }
  await bot.read(stream() as unknown as Parameters<Claude['read']>[0])
  assert.match(shown.join(''), /stopped before its final reply/)
  assert(logs.some((log) => log.kind === 'turn error'))
})
