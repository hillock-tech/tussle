import test from 'node:test'
import assert from 'node:assert/strict'
import { SharedReply } from '../src/shared.js'

const trio = ['claude', 'codex', 'antigravity'] as const

test('rounds collect one note per contributor and hand off independently', async () => {
  const round = new SharedReply<'antigravity'>()
  round.start([], 'first', trio)
  assert.equal(round.speaker, 'claude')
  const id = round.prompt('codex', 'first', true).match(/round (\S+)/)![1]
  let received = false
  const reply = round.read('claude', id).then((value) => {
    received = true
    return value
  })
  round.note('antigravity', id, 'draft')
  round.note('antigravity', id, 'ready')
  round.done('antigravity')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(received, false)
  round.note('codex', id, 'checked')
  assert.equal(await reply, '@codex: checked\n@antigravity: ready')
  round.response('claude', 'answer')
  round.done('codex')
  round.done('claude')
  for (const a of ['codex', 'antigravity'] as const) {
    assert.match(round.context(a), /answer/)
    assert.equal(round.context(a), '')
  }
  for (const expected of ['codex', 'antigravity', 'claude']) {
    round.start([], 'next', trio)
    assert.equal(round.speaker, expected)
    for (const a of trio) round.done(a)
  }
})

test('the speaker rotates once it has answered, even while contributors still work', () => {
  const round = new SharedReply<'antigravity'>()
  round.start([], 'first', trio)
  assert.equal(round.speaker, 'claude')
  round.start([], 'steer while claude answers', trio)
  assert.equal(round.speaker, 'claude')
  round.done('claude')
  round.start([], 'next while contributors work', trio)
  assert.equal(round.speaker, 'codex')
  round.done('codex')
  round.start([], 'again', trio)
  assert.equal(round.speaker, 'antigravity')
})

test('a missing note does not strand the speaker, and a steer cancels stale waits', async () => {
  const round = new SharedReply<'antigravity'>()
  round.start([], 'first', trio)
  const id = () => round.prompt('codex', 'first', true).match(/round (\S+)/)![1]
  const cancelled = round.read('claude', id())
  round.start([], 'steer', trio)
  assert.equal(await cancelled, null)
  const current = round.read('claude', id())
  round.done('codex')
  round.note('antigravity', id(), 'done')
  assert.equal(await current, '@codex: [no note]\n@antigravity: done')
})

test("the speaker's final answer reaches the contributor once on its next prompt", () => {
  const shared = new SharedReply()
  shared.start([], 'how can we improve this?')
  const speaker = shared.speaker
  const contributor = speaker === 'claude' ? 'codex' : 'claude'
  shared.response(contributor, 'contributor notes are not handed off')
  shared.response(speaker, 'Interim text between tool calls')
  shared.response(speaker, '1. Put it in Git\n2. Show workspace mode\n3. Trim the prompt')
  shared.done(contributor)
  assert.equal(shared.context(contributor), '', 'nothing until the speaker finishes')
  shared.done(speaker)
  assert.equal(shared.context(speaker), '', 'the speaker never gets its own answer')

  shared.start([], 'do 1 and 3')
  const prompt = shared.prompt(contributor, 'do 1 and 3', true)
  assert.match(prompt, /^\[Tussle All\].*\n\[Tussle context\] @\w+ last told the user/)
  assert.match(prompt, /1\. Put it in Git\n2\. Show workspace mode\n3\. Trim the prompt\n\[End context\]\ndo 1 and 3$/)
  assert.doesNotMatch(prompt, /Interim text|contributor notes/)
  assert.doesNotMatch(shared.prompt(contributor, 'again', true), /Tussle context/, 'delivered once')
})

test('handoff is redacted, capped and reaches a direct prompt too', () => {
  const shared = new SharedReply()
  shared.start([], 'go')
  const speaker = shared.speaker
  const other = speaker === 'claude' ? 'codex' : 'claude'
  shared.response(speaker, 'token ghp_' + 'a'.repeat(36) + ' ' + 'x'.repeat(5000))
  shared.done(speaker)
  const context = shared.context(other)
  assert.doesNotMatch(context, /ghp_a{10}/)
  assert.match(context, /… truncated/)
  assert.ok(context.length < 2200)
})

test('paused messaging drops the handoff and slash commands stay unprefixed', () => {
  const finish = (shared: SharedReply) => {
    shared.start([], 'go')
    const speaker = shared.speaker
    shared.response(speaker, 'final answer')
    shared.done(speaker)
    return speaker === 'claude' ? 'codex' : 'claude'
  }

  const paused = new SharedReply()
  const a = finish(paused)
  paused.start([], 'next')
  assert.doesNotMatch(paused.prompt(a, 'next', false), /Tussle context|final answer/)
  assert.equal(paused.context(a), '', 'dropped, not held until resume')

  const direct = new SharedReply()
  const b = finish(direct)
  assert.equal(direct.context(b, false, 'hi'), '', 'direct prompt while paused')
  assert.equal(direct.context(b), '')

  const slash = new SharedReply()
  const c = finish(slash)
  assert.equal(slash.context(c, true, '/compact'), '')
  assert.equal(slash.context(c, true, '  /model opus'), '')
  assert.match(slash.context(c, true, 'continue'), /final answer/, 'held for the next prompt')
})

test('leaving a round releases the waiting speaker and drops stale handoffs', async () => {
  const round = new SharedReply<'antigravity'>()
  round.start([], 'first', trio)
  const id = round.prompt('codex', 'first', true).match(/round (\S+)/)![1]
  const pending = round.read('claude', id)
  round.note('codex', id, 'ready')
  round.leave('antigravity')
  assert.equal(await pending, '@codex: ready\n@antigravity: [no note]')
  round.response('claude', 'one public reply')
  round.done('claude')
  round.leave('antigravity')
  assert.equal(round.context('antigravity'), '')
  assert.match(round.context('codex'), /one public reply/)
})
