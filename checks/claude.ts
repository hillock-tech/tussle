import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { profile } from '../src/profile.js'
import { cwd, first, second, third, last, timeout } from './common.js'
const { binary, args, env } = profile('claude', 'work')
const exe = execFileSync('which', [binary], { env, encoding: 'utf8' }).trim()
const auth = JSON.parse(execFileSync(exe, [...args, 'auth', 'status'], { env, cwd, encoding: 'utf8' }))
assert(auth.loggedIn && auth.authMethod === 'claude.ai' && auth.subscriptionType)
let id = '',
  asked = false,
  interrupted = false
async function run(resume?: string) {
  const queue: string[] = []
  let wake = () => {}
  function send(text: string) {
    queue.push(text)
    wake()
  }
  async function* input(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      if (!queue.length) await new Promise<void>((r) => (wake = r))
      yield {
        type: 'user',
        session_id: id,
        message: { role: 'user', content: queue.shift()! },
        parent_tool_use_id: null,
      }
    }
  }
  const q = query({
    prompt: input(),
    options: {
      cwd,
      env,
      resume,
      pathToClaudeCodeExecutable: exe,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      includeHookEvents: true,
      includePartialMessages: true,
      tools: ['Write'],
      permissionMode: 'default',
      canUseTool: async (name) => {
        console.log('Approval requested', name)
        if (name === 'Write' && !asked) {
          asked = true
          send(second)
        }
        return { behavior: 'deny', message: 'Test denial. Do not retry.' }
      },
    },
  })
  try {
    const a = await q.accountInfo()
    console.log('Claude', a.subscriptionType, a.apiProvider, a.apiKeySource)
    assert(a.subscriptionType && (!a.apiKeySource || a.apiKeySource === 'none'))
    send(resume ? last : first)
    let ready = false,
      answer = ''
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'hook_response') console.log('Hook', m.hook_event, m.outcome)
      if (m.type === 'system' && m.subtype === 'init') {
        id ||= m.session_id
        assert.equal(m.session_id, id)
      }
      if (m.type === 'assistant') for (const b of m.message.content) if (b.type === 'text') answer += b.text
      if (ready && m.type === 'stream_event' && m.event.type === 'content_block_delta') {
        await q.interrupt()
        interrupted = true
        console.log('Interrupt acknowledged')
        return
      }
      if (m.type !== 'result') continue
      if (m.is_error)
        throw Error('Claude failed: ' + m.subtype + ' ' + ('result' in m ? m.result.slice(0, 180) : ''))
      assert(id && m.session_id === id)
      if (resume) {
        assert(answer.includes('LANTERN'))
        console.log('Resume passed')
        return
      }
      assert(asked, 'No Write approval')
      if (!ready && /LANTERN\s*83/.test(answer)) {
        ready = true
        console.log('Streaming input passed')
        send(third)
      } else if (ready) throw Error('Missed interrupt')
    }
    throw Error('Claude exited early')
  } finally {
    q.close()
  }
}
try {
  await run()
  assert(interrupted)
  await run(id)
} finally {
  clearTimeout(timeout)
}
