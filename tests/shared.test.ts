import test from 'node:test'
import assert from 'node:assert/strict'
import { SharedReply } from '../src/shared.js'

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
  assert.match(prompt, /^\[Tussle Both\].*\n\[Tussle context\] @\w+ last told the user/)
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
