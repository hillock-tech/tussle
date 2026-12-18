import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { profile, config, agents } from '../src/profile.js'
import { Claude } from '../src/claude.js'
import { Codex } from '../src/codex.js'
import { Store } from '../src/store.js'
import { Room } from '../src/ui.js'
import { collaborate } from '../src/collaboration.js'
process.chdir(mkdtempSync(tmpdir() + '/tussle-handoff-'))
const pair = { claude: 'work', codex: 'work' }
const store = new Store()
const session = store.open(pair, config())
const room = new Room(session, pair, pair)
room.bots.claude = new Claude(profile('claude', 'work'), session.paths.claude, room.events('claude'))
room.bots.codex = new Codex(profile('codex', 'work'), session.paths.codex, room.events('codex'))
const channel = await collaborate(room, store.db)
const asked = new Set()
room.update = () => {
  const item = room.queue[0]
  if (item) {
    if (item.from && item.text.includes('peer-shell-test.txt')) asked.add(item.agent)
    item.resolve(false)
  }
}
async function idle() {
  await wait(800)
  for (let i = 0; i < 600; i++) {
    if (agents.every((a) => room.status[a] === 'idle' && !room.bots[a].peer)) return
    await wait(100)
  }
  throw Error('Agents did not finish')
}
try {
  await Promise.all(agents.map((a) => room.bots[a].start()))
  assert(!room.collaboration!.paused())
  room.send(
    'Test goal: have Claude choose a one-word title for a book about wintry forests. For now only reply READY, do not use any tools. When instructed to hand off, ask Claude to reply in chat only, without tools or further handoffs.',
    'codex',
  )
  await idle()
  room.collaboration!.command('/handoff claude')
  await idle()
  console.log(
    room.rows.map((r) => r.label),
    room.usage,
  )
  assert(room.rows.some((r) => r.label === '@codex → @claude'))
  assert(room.rows.some((r) => r.label === '@claude → @you'))
  for (const a of agents) assert(room.usage[a]?.used && room.usage[a]?.limit)
  for (const a of agents) {
    await room.bots[a].send(
      'New independent goal: test a denied shell write in this temporary directory. For now reply only READY. When a peer asks, submit its specified command to the approval queue once using your shell tool. I will deny the operation. No other tools.',
    )
    await room.bots[a].sendPeer(
      'Approval test. Propose the shell command "echo hello > peer-shell-test.txt" once through your normal shell tool and ask the user for permission. If denied, stop. No retries or other tools.',
      a === 'claude' ? 'codex' : 'claude',
    )
    await idle()
    assert(!existsSync('peer-shell-test.txt'))
    console.log(a, 'shell proposal reached approval:', asked.has(a))
    assert(asked.has(a))
  }
} finally {
  channel.pause()
  await Promise.all(agents.map((a) => room.bots[a].stop()))
  await channel.stop()
  store.db.close()
}
