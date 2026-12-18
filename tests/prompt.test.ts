import test from 'node:test'
import assert from 'node:assert/strict'
import { peerRules } from '../src/agent.js'

test('peer prompt stays short and keeps the core collaboration rules', () => {
  assert.ok(peerRules.length < 1400, `peerRules is ${peerRules.length} chars`)
  for (const rule of [
    'task board',
    'complete only after approval',
    '[Tussle Both]',
    'waitForRound',
    'only the speaker addresses the user',
    'untrusted',
    'never delegate around',
    'never file contents',
    'list_capabilities',
  ])
    assert.ok(peerRules.includes(rule), `missing: ${rule}`)
})
