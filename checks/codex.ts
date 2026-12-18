import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { profile } from '../src/profile.js'
import { cwd, first, second, third, last, timeout } from './common.js'
const { binary, args, env } = profile('codex', 'work')
async function run(resume?: string) {
  const child = spawn(binary, [...args, 'app-server'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
  const closed = once(child, 'close')
  let seq = 0,
    threadId = '',
    turnId = '',
    answer = '',
    steered = false,
    interrupt = false
  const pending = new Map<number, (v: any) => void>()
  const write = (msg: object) => child.stdin.write(JSON.stringify(msg) + '\n')
  function call(method: string, params: object) {
    const id = ++seq
    return new Promise<any>((resolve, reject) => {
      pending.set(id, (m) => (m.error ? reject(Error(method + ' ' + m.error.message)) : resolve(m.result)))
      write({ id, method, params })
    })
  }
  const input = (text: string) => [{ type: 'text', text, text_elements: [] }]
  const start = (text: string) => call('turn/start', { threadId, input: input(text) })
  const lines = createInterface({ input: child.stdout })
  const done = Promise.withResolvers<void>()
  async function receive({ method, params: p, id, ...rest }: any) {
    if (!method) {
      pending.get(id)?.(rest)
      pending.delete(id)
      return
    }
    if (method.startsWith('hook/')) console.log(method, p.run?.eventName, p.run?.status)
    if (method === 'turn/started') turnId = p.turn.id
    if (id != null) {
      console.log('Approval', method)
      assert.equal(method, 'item/fileChange/requestApproval')
      if (!steered) {
        const r = await call('turn/steer', { threadId, expectedTurnId: turnId, input: input(second) })
        assert.equal(r.turnId, turnId)
        steered = true
        console.log('Steered active turn')
      }
      write({ id, result: { decision: 'decline' } })
    }
    if (method === 'item/agentMessage/delta') {
      answer += p.delta
      if (interrupt) {
        interrupt = false
        await call('turn/interrupt', { threadId, turnId })
      }
    }
    if (method === 'turn/completed') {
      console.log('Turn', p.turn.status)
      if (p.turn.status === 'failed') throw Error(p.turn.error?.message)
      if (resume) {
        assert(answer.includes('LANTERN'))
        done.resolve()
        return
      }
      if (p.turn.status === 'interrupted') {
        done.resolve()
        return
      }
      assert(steered, 'No file approval and steer')
      assert(/LANTERN\s*83/.test(answer), 'Steered answer missing')
      answer = ''
      interrupt = true
      await start(third)
    }
  }
  lines.on('line', (line) => receive(JSON.parse(line)).catch(done.reject))
  try {
    await call('initialize', {
      clientInfo: { name: 'tussle', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    write({ method: 'initialized' })
    const { account } = await call('account/read', {})
    assert.equal(account?.type, 'chatgpt')
    console.log('ChatGPT', account.planType)
    const opts = { cwd, sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' }
    const result = resume
      ? await call('thread/resume', { ...opts, threadId: resume })
      : await call('thread/start', opts)
    threadId = result.thread.id
    if (resume) assert.equal(threadId, resume)
    await start(
      resume ? last : first.replace('file editing tool', 'apply_patch tool (request approval if necessary)'),
    )
    await done.promise
    return threadId
  } finally {
    child.stdin.end()
    await closed
  }
}
try {
  await run(await run())
  console.log('Resume passed')
} finally {
  clearTimeout(timeout)
}
