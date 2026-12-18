import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { createElement } from 'react'
import { render } from 'ink'
import { Room, Screen } from '../src/ui.js'

test('board wheel and page keys reach overflowing cards without losing a draft', async (t) => {
  const pair = { claude: 'work', codex: 'work' }
  const room = new Room({ history: () => [] } as unknown as Room['session'], pair, pair)
  for (const agent of ['claude', 'codex'] as const) {
    room.status[agent] = 'idle'
    room.bots[agent] = { commands: [] } as unknown as Room['bots'][typeof agent]
  }
  room.tasks = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    description: 'Ticket ' + String(index).padStart(2, '0'),
    status: 'review',
    owner: 'claude',
    rounds: 0,
    note: '',
  }))
  room.tasks.unshift({ ...room.tasks[0], id: 'current', status: 'claimed', description: 'Current' })
  room.tasks.push({ ...room.tasks[0], id: 'later', status: 'approved', description: 'Later' })
  room.view = 'board'
  room.nav.open(room)
  const size = { columns: 80, rows: 32 }
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} })
  const stdout = Object.assign(new PassThrough(), size)
  let frame = ''
  stdout.on('data', (data) => {
    const text = stripVTControlCharacters(data.toString())
    if (text.includes('BOARD')) frame = text
  })
  const app = render(createElement(Screen, { room, size, quit() {} }), {
    stdin, stdout, interactive: true, debug: true, patchConsole: false,
  })
  t.after(() => app.unmount())
  await app.waitUntilRenderFlush()
  const send = async (input: string, expected: RegExp) => {
    frame = ''
    stdin.emit('data', input)
    // Ink can flush an intermediate frame before the last key in a burst
    // has rendered. Wait for the requested card, not just any paint.
    const deadline = Date.now() + 3000
    while (!expected.test(frame) && Date.now() < deadline) await delay(10)
    assert.match(frame, expected)
  }
  await send('\x1b[5~', /Ticket 00/)
  // The board has no message box.
  assert.doesNotMatch(frame, /Message (all|both) agents|❯/)
  assert.doesNotMatch(frame, /Ticket 11/)
  // With only three columns visible, scrolling the rightmost one must not
  // recenter it and put a different column under the pointer on the next tick.
  await send('\x1b[<65;68;14M'.repeat(15), /Ticket 11/)
  assert.doesNotMatch(frame, /Ticket 00/)
  await send('\x1b[5~'.repeat(12), /Ticket 00/)
  await send('\x1b[6~'.repeat(12), /Ticket 11/)
  await send('\x1b[<64;68;14M'.repeat(15), /Ticket 00/)
  // Typing on the board returns to chat with the text in the draft.
  stdin.emit('data', '/')
  const deadline = Date.now() + 3000
  while ((room.view as string) !== 'chat' && Date.now() < deadline) await delay(10)
  assert.equal(room.view as string, 'chat')
})
