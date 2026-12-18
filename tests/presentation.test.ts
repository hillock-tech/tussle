import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'ink'
import { stripVTControlCharacters } from 'node:util'
import { Room, Screen } from '../src/ui.js'
import { approvalContext, present, presentPeer, presentRow } from '../src/presentation.js'
import { all } from '../src/profile.js'
import type { Task } from '../src/tasks.js'

const id = '040b76ee-28f6-462e-a2d7-38334b859f22'
const title = 'automatic activity assignment'
const task: Task = { id, description: title, status: 'review', owner: 'codex', rounds: 0, note: '' }
const text = 'Approved ' + id + ' (0d6915d) and notified @codex.'
const expected = 'Approved ' + title + ' and notified @codex.'

test('resolve names on display and suppress redundant peer metadata', () => {
  assert.equal(present(text, [task]), expected)
  assert.equal(present('Approved `' + id + '` (0d6915d) and notified @codex.', [task]), expected)
  assert.equal(present('Approved `' + id + '` (`0d6915d`) and notified @codex.', [task]), expected)
  assert.equal(present('Checked ' + title + ' (' + id + ')', [task]), 'Checked ' + title)
  assert.equal(present('Review task ' + id.slice(0, 8), [task]), 'Review ' + title)
  assert.equal(present('Round ' + id, []), 'Round 040b76ee')
  assert.equal(presentPeer('reply · ' + text + ' · 0d6915d · ' + id, [task]), expected)
  assert.equal(presentPeer('review · Check src/a.ts · src/a.ts, src/b.ts · ' + id, [task]),
    'Check src/a.ts · src/b.ts · ' + title)
  assert.equal(present(id, [task, { ...task, id: 'other' }]), title + ' (040b76ee)')
  assert.equal(present('Commit 040b76ee', [task]), 'Commit 040b76ee')
})

test('preserve literal text and keep approval context separate from the payload', () => {
  for (const literal of [
    '`echo ' + id + '`', '```ts\n' + id + '\n```', '~~~\n' + id + '\n~~~',
    'Run: git show ' + id, 'Command: echo `' + id + '`',
    'https://example.org/task/' + id, '[open](https://example.org/?id=' + id + ')',
    'const task = "' + id + '"', 'git show ' + id, '!echo ' + id,
    'diff --git a/x b/x\n@@ -1 +1 @@\n- ' + id + '\n+ ' + id,
    '/resolve ' + id + ' approve',
  ]) assert.equal(present(literal, [task]), literal)
  assert.equal(presentRow({ label: 'Local shell', text }, [task]), text)
  assert.equal(presentRow({ label: '@future diff', text }, [task]), text)
  assert.equal(presentRow({ label: '@future tool', text, literal: true }, [task]), text)
  assert.equal(presentRow({ label: 'Decision · @you', text: '040b76ee · approved · codex · ' + title }, [task]),
    'approved · codex · ' + title)
  assert.equal(approvalContext(JSON.stringify({ id }), [task]), title)
})

for (const agent of all) {
  test(agent + ' chat, resumed notes, board, tools and approvals use the same card name', async () => {
    const peer = agent === 'codex' ? 'claude' : 'codex'
    const rows = [
      { label: '@' + agent + ' → @you', text, time: new Date().toISOString() },
      { label: '@' + agent + ' → @' + peer + ' · note', text: 'fyi · ' + text + ' · ' + id, time: new Date().toISOString() },
    ]
    const raw = structuredClone(rows)
    const pair = { claude: 'one', codex: 'two', antigravity: 'three' }
    const room = new Room({ history: () => rows } as unknown as Room['session'], pair, pair)
    for (const a of all) room.bots[a] = { commands: [] } as unknown as Room['bots'][typeof a]
    const render = () => stripVTControlCharacters(renderToString(createElement(Screen, {
      room, size: { columns: 150, rows: 40 }, quit() {},
    }), { columns: 150 }))
    assert(render().includes('040b76ee'))
    room.tasks = [task]
    assert(render().includes(expected))
    room.view = 'comms'
    assert(render().includes(expected))
    room.view = 'board'
    assert(render().includes(expected))
    assert.deepEqual(rows, raw)
    room.view = 'chat'
    room.add('@' + agent + ' tool', 'Review ' + id)
    assert(render().includes('Review ' + title))
    const payload = 'echo ' + id
    const answer = room.events(agent).approve(payload, new AbortController().signal)
    const screen = render()
    assert(screen.includes(payload))
    assert(screen.includes('pending · ' + title))
    assert.equal(room.queue[0].text, payload)
    room.queue[0].resolve(false)
    assert.equal(await answer, false)
  })
}
