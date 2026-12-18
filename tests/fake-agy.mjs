#!/usr/bin/env node
// A scripted stand-in for `agy acp`. It speaks enough of the Agent Client Protocol to
// exercise the adapter: one session, a permission request per prompt and cancellation.
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'

const trace = process.env.FAKE_AGY_TRACE
const argv = process.argv.slice(2)
if (argv[0] === '--version') {
  console.log('1.6.0')
  process.exit(0)
}
if (argv[0] === 'login' && argv[1] === '--status') {
  if (!process.env.FAKE_LOGIN) {
    console.log('Not signed in.')
    process.exit(1)
  }
  console.log(
    'Signed in as ' + process.env.FAKE_LOGIN + ' (' + (process.env.FAKE_AUTH ?? 'Google OAuth') + ').',
  )
  process.exit(0)
}
const send = (msg) => {
  if (trace) appendFileSync(trace, 'out ' + JSON.stringify(msg) + '\n')
  console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }))
}
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const config = (model = 'gemini-4-neon', level = 'high') => [
  {
    id: 'model',
    category: 'model',
    currentValue: model,
    options: [{ value: 'gemini-4-neon' }, { value: 'gemini-4-carbon' }],
  },
  {
    id: 'thought_level',
    category: 'thought_level',
    currentValue: level,
    options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
  },
]
const current = { model: 'gemini-4-neon', level: 'high' }
let seq = 1000
const waiting = new Map()
let turn

for await (const line of createInterface({ input: process.stdin })) {
  if (trace) appendFileSync(trace, 'in ' + line + '\n')
  const { id, method, params: p, result } = JSON.parse(line)
  if (!method) {
    waiting.get(id)?.(result)
    waiting.delete(id)
    continue
  }
  if (method === 'initialize')
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
        authMethods: [],
      },
    })
  else if (method === 'session/new' || method === 'session/resume') {
    const sessionId = p.sessionId ?? 'agy-session'
    send({ id, result: { sessionId, configOptions: config() } })
    update(sessionId, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'compact' }],
    })
  } else if (method === 'session/set_config_option') {
    current[p.configId === 'model' ? 'model' : 'level'] = p.value
    send({ id, result: { configOptions: config(current.model, current.level) } })
  } else if (method === 'session/cancel') {
    turn?.cancel()
  } else if (method === 'session/prompt') {
    // Run the turn without blocking the read loop, so permission answers can arrive.
    void prompt(id, p)
  } else send({ id, error: { code: -32601, message: 'Method not found' } })
}

async function prompt(id, p) {
  const sessionId = p.sessionId
  const text = p.prompt[0].text
  let cancelled = false
  turn = { cancel: () => (cancelled = true) }
  update(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'echo:' + text.split('\n').at(-1) },
  })
  if (text.includes('edit')) {
    const call = text.endsWith('board edit')
      ? {
          name: 'call_mcp_tool',
          title: 'MCP Tool update_task',
          rawInput: {
            ServerName: 'tussle',
            ToolName: 'update_task',
            Arguments: { action: 'progress', id: '12345678-abcd-4000-8000-123456789abc' },
          },
        }
      : { title: 'Edit notes.txt' }
    update(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 't1',
      ...call,
      kind: 'edit',
      status: 'pending',
    })
    const ask = ++seq
    const answer = await new Promise((resolve) => {
      waiting.set(ask, resolve)
      send({
        id: ask,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: 't1',
            ...call,
            content: [{ type: 'diff', path: 'notes.txt', oldText: null, newText: 'hi' }],
          },
          options: [
            { optionId: 'yes', kind: 'allow_once', name: 'Allow' },
            { optionId: 'always', kind: 'allow_always', name: 'Always' },
            { optionId: 'no', kind: 'reject_once', name: 'Reject' },
          ],
        },
      })
    })
    const ok = answer?.outcome?.optionId === 'yes'
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      status: ok ? 'completed' : 'failed',
    })
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ok ? ' allowed' : ' denied' },
    })
  }
  if (text.includes('slow')) await new Promise((resolve) => setTimeout(resolve, 300))
  update(sessionId, { sessionUpdate: 'usage_update', used: 10, size: 1000 })
  send({ id, result: { stopReason: cancelled ? 'cancelled' : 'end_turn' } })
}
