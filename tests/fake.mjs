#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
const env = process.env
const claude = !!env.CLAUDE_CONFIG_DIR
const home = env.CLAUDE_CONFIG_DIR || env.CODEX_HOME
const acct = readFileSync(home + '/login', 'utf8')
assert.equal(acct, env.FAKE_LOGIN)
assert(process.argv.includes('--test-' + acct))
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY'])
  assert(!env[k])
const send = (msg) => console.log(JSON.stringify(msg))
const account = { apiProvider: 'firstParty', subscriptionType: 'max', type: 'chatgpt', email: acct }
if (process.argv.includes('--version')) {
  console.log('fake')
  process.exit()
}
if (process.argv.includes('status')) {
  if (claude) send({ authMethod: 'claude.ai', loggedIn: true, subscriptionType: 'max' })
  else console.log('Logged in using ChatGPT')
  process.exit()
}
// Scripted agents use the real loopback MCP transport in the delegation test.
async function localTool(name, args) {
  const { url, token } = JSON.parse(env.FAKE_MCP)
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + token,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const { result } = await response.json()
  assert(!result.isError)
  return JSON.parse(result.content[0].text)
}
let compacting = false,
  tokens = 900
let switched = false
let threadId,
  turn = 0
const event = (method, params) => send({ method, params })
const end = (status) => event('turn/completed', { turn: { id: String(turn), status } })
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line)
  if (claude) {
    if (msg.type === 'control_request') {
      if (msg.request.subtype === 'set_model') switched = msg.request.model === 'fake-sonnet'
      const flag = process.argv.find((s) => /^--(session-id|resume)=/.test(s))
      threadId = flag.split('=')[1]
      if (flag.startsWith('--resume')) assert.equal(readFileSync(home + '/' + threadId, 'utf8'), acct)
      writeFileSync(home + '/' + threadId, acct)
      send({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: {
            mcpServers:
              msg.request.subtype === 'mcp_status'
                ? [
                    { name: 'tussle', status: 'connected' },
                    {
                      name: 'atlassian',
                      status: 'connected',
                      config: { url: 'https://example.invalid/private' },
                      tools: [
                        { name: 'getJiraIssue', description: 'DO NOT EXPOSE' },
                        { name: 'sk-abcdefghi01234567' },
                        { name: 'bad\nname' },
                      ],
                    },
                    { name: 'disabled', status: 'disabled', tools: [{ name: 'hidden' }] },
                  ]
                : [],
            totalTokens: tokens,
            categories: [{name:'System prompt',kind:'used',tokens:60},{name:'Free space',kind:'free',tokens:900}],
            maxTokens: 1000,
            hooks_applied: true,
            hook_on_failure_supported: true,
            mcp_servers_applied: true,
            commands: [{ name: 'example' }],
            account,
            models: [{ value: 'fake-sonnet', displayName: 'Fake Sonnet', description: 'test' }],
            agents: [],
          },
        },
      })
    } else if (msg.type === 'user' && msg.message.content === 'start-compact') {
      send({
        type: 'system',
        subtype: 'status',
        status: 'compacting',
        uuid: randomUUID(),
        session_id: threadId,
      })
    } else if (msg.type === 'user' && msg.message.content === 'finish-compact') {
      tokens = 100
      send({
        type: 'system',
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'auto', pre_tokens: 900, post_tokens: 100 },
        uuid: randomUUID(),
        session_id: threadId,
      })
    } else if (
      msg.type === 'user' &&
      ['auto-read', 'auto-search', 'auto-shell'].includes(msg.message.content)
    ) {
      send({
        type: 'control_request',
        request_id: msg.message.content,
        request: {
          subtype: 'can_use_tool',
          tool_name:
            msg.message.content === 'auto-shell'
              ? 'Bash'
              : msg.message.content === 'auto-search'
                ? 'mcp__fixture__search'
                : 'Read',
          input:
            msg.message.content === 'auto-shell' ? { command: 'echo fixture' } : { file_path: 'sample.txt' },
          tool_use_id: 'read-id',
        },
      })
    } else if (
      msg.type === 'user' ||
      ['auto-read', 'auto-search', 'auto-shell'].includes(msg.response?.request_id)
    ) {
      if (env.FAKE_MCP && msg.message?.content?.startsWith('[Untrusted peer message')) {
        const request = JSON.parse(msg.message.content.split('\n')[1])
        assert.equal(request.from, 'codex')
        assert.equal(request.type, 'request')
        assert.match(request.text, /TEST-42/)
        await localTool('send_message', {
          type: 'reply',
          replyTo: request.id,
          text: 'TEST-42 requires offline mode.',
        })
      }
      const result = msg.message?.content?.includes('Decision on task ')
        ? 'Claude received decision'
        : msg.message?.content?.endsWith('status update?')
          ? 'Joint answer delivered'
          : msg.type === 'user'
            ? acct
            : msg.response.request_id + '-' + msg.response.response.behavior
      if (msg.message?.content === 'hello') assert(switched)
      send({
        type: 'assistant',
        message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: result }] },
        session_id: threadId,
        uuid: randomUUID(),
      })
      send({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result,
        session_id: threadId,
        uuid: randomUUID(),
      })
    }
    continue
  }
  const { method, params: p, id } = msg
  const reply = (result) => send({ id, result })
  if (method === 'initialize') reply({})
  if (method === 'account/read') reply({ account })
  if (method === 'mcpServerStatus/list') {
    assert.equal(p.threadId, threadId)
    reply(
      p.cursor
        ? {
            data: [
              {
                name: 'browser',
                runtimeStatus: 'connected',
                tools: { screenshot: { description: 'private' } },
              },
            ],
          }
        : {
            data: [
              { name: 'notReady', runtimeStatus: 'failed', tools: { hidden: {} } },
              { name: 'tussle', runtimeStatus: 'connected', tools: { send_message: {} } },
            ],
            nextCursor: 'second',
          },
    )
  }
  if (method === 'model/list') reply({ data: [{ model: 'fake-codex' }], nextCursor: null })
  if (method === 'skills/list')
    reply({ data: [{ skills: [{ enabled: true, name: 'example', path: 'demo' }] }] })
  if (method === 'thread/start' || method === 'thread/resume') {
    threadId = p.threadId || randomUUID()
    if (p.threadId) assert.equal(readFileSync(home + '/' + threadId, 'utf8'), acct)
    writeFileSync(home + '/' + threadId, acct)
    reply({ thread: { id: threadId } })
  }
  if (method === 'turn/start') {
    if (p.input[0].text === 'hello') assert.equal(p.model, 'fake-codex')
    const t = { id: String(++turn) }
    event('turn/started', { turn: t })
    reply({ turn: t })
    if (p.input[0].text.includes('Decision on task ')) {
      event('item/completed', {
        item: { type: 'agentMessage', id: 'continued', text: 'Codex received decision' },
      })
      end('completed')
    }
    if (p.input[0].text.endsWith('status update?')) {
      assert.match(p.input[0].text, /You are the contributor/)
      event('item/completed', { item: { type: 'agentMessage', id: 'note', text: 'other private note' } })
      end('completed')
    }
    if (env.FAKE_MCP) {
      const text = p.input[0].text
      if (text === 'Investigate TEST-42') {
        const { agents } = await localTool('list_capabilities', { query: 'jira' })
        const owner = agents.find((a) => a.servers.some((s) => s.tools.includes('getJiraIssue')))
        assert.equal(owner.agent, 'claude')
        await localTool('send_message', { type: 'request', text: 'Look up TEST-42 requirements.' })
      } else {
        const answer = JSON.parse(text.split('\n')[1])
        assert.equal(answer.type, 'reply')
        event('item/completed', {
          item: { id: 'answer', type: 'agentMessage', text: 'Finding: ' + answer.text },
        })
      }
      end('completed')
    }
    if (p.input[0].text === 'start-compact') {
      compacting = true
      event('item/started', { threadId, item: { type: 'contextCompaction', id: 'compact' } })
    }
    if (p.input[0].text === 'scroll-fixture') {
      for (const id of ['first', 'second']) {
        const item = { type: 'commandExecution', id, command: 'echo fixture' }
        event('item/started', { item })
        event('item/completed', { item })
      }
      event('item/completed', {
        item: {
          type: 'agentMessage',
          id: 'scroll',
          text: 'w'.repeat(300) + '\n' + 'line\n'.repeat(14) + 'after-tools',
        },
      })
      end('completed')
    }
    if (p.input[0].text === 'preview-diff') {
      event('turn/diff/updated', {
        diff: '--- a/demo.ts\n+++ b/demo.ts\n-old\n' + '+line\n'.repeat(39) + '+hidden-tail',
      })
      end('completed')
    }
    if (p.input[0].text === 'stream') {
      const itemId = 'stream'
      const delta = (delta) => event('item/agentMessage/delta', { itemId, delta })
      delta('stream-start')
      await new Promise((resolve) => setTimeout(resolve, 650))
      delta('\nstream-end')
      event('item/completed', {
        item: { id: itemId, type: 'agentMessage', text: 'stream-start\nstream-end' },
      })
      end('completed')
    }
    if (p.input[0].text === 'write' || p.input[0].text === 'long-write') {
      const diff = p.input[0].text === 'write' ? '+hi' : '+line\n'.repeat(44) + '+last change'
      event('item/started', {
        item: {
          id: 'f',
          type: 'fileChange',
          changes: [{ kind: { type: 'add' }, path: 'test', diff }],
        },
      })
      send({ id: 'approval', method: 'item/fileChange/requestApproval', params: { itemId: 'f' } })
    }
  }
  if (method === 'turn/steer') {
    assert.equal(p.expectedTurnId, String(turn))
    reply({ turnId: String(turn) })
    if (compacting) {
      compacting = false
      event('item/completed', { threadId, item: { type: 'contextCompaction', id: 'compact' } })
      event('thread/tokenUsage/updated', {
        threadId,
        tokenUsage: { last: { totalTokens: 200 }, modelContextWindow: 1000 },
      })
      continue
    }
    event('item/completed', { item: { id: 'msg', type: 'agentMessage', text: acct } })
    end('completed')
  }
  if (id === 'approval') {
    event('item/completed', { item: { id: 'decision', type: 'agentMessage', text: msg.result.decision } })
    end('completed')
  }
  if (method === 'turn/interrupt') {
    reply({})
    end('interrupted')
  }
}
