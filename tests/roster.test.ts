import test from 'node:test'
import assert from 'node:assert/strict'
import { active, next, others, title, toggle } from '../src/roster.js'

const three = ['claude', 'codex', 'antigravity'] as const

test('every configured agent is on by default, up to three', () => {
  assert.deepEqual(active(three), ['claude', 'codex', 'antigravity'])
  assert.deepEqual(active(['claude', 'codex']), ['claude', 'codex'])
  assert.deepEqual(active(three, ['codex']), ['claude', 'antigravity'])
})

test('turning agents off never leaves fewer than two on', () => {
  assert.deepEqual(active(three, ['codex', 'claude']), ['claude', 'codex', 'antigravity'])
  assert.throws(() => toggle(['claude', 'codex'], 'codex', three), /at least 2/)
  assert.deepEqual(toggle(three, 'codex', three), ['claude', 'antigravity'])
  assert.deepEqual(toggle(['claude', 'antigravity'], 'codex', three), ['claude', 'codex', 'antigravity'])
  assert.throws(() => toggle(three, 'other' as never, three), /At most 3/)
})

test('reviews rotate to the next active agent after the owner', () => {
  assert.equal(next('claude', ['claude', 'codex']), 'codex')
  assert.equal(next('codex', ['claude', 'codex']), 'claude')
  assert.equal(next('claude', three), 'codex')
  assert.equal(next('codex', three), 'antigravity')
  assert.equal(next('antigravity', three), 'claude')
  assert.equal(next('codex', ['claude', 'antigravity']), 'claude')
  assert.deepEqual(others('codex', three), ['claude', 'antigravity'])
  assert.equal(title('antigravity'), 'Antigravity')
})
