import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../src/store.js'
import { Room } from '../src/ui.js'
import { Claude } from '../src/claude.js'
import { Codex } from '../src/codex.js'
import { agents, config, profile } from '../src/profile.js'
import { collaborate } from '../src/collaboration.js'

process.chdir(mkdtempSync(tmpdir() + '/tussle-delegation-'))
const targets = agents.filter((a) => !process.argv[2] || process.argv[2] === a)
assert(targets.length)
const pair = { claude: 'work', codex: 'work' }
const store = new Store()
const session = store.open(pair, config(), 'new')
const room = new Room(session, pair, pair)
room.bots.claude = new Claude(profile('claude', 'work'), session.paths.claude, room.events('claude'))
room.bots.codex = new Codex(profile('codex', 'work'), session.paths.codex, room.events('codex'))
const channel = await collaborate(room, store.db)
channel.pause()
console.log('Probe folder', process.cwd())
const observed = new Set<string>()
room.update = () => {
  for (const a of agents)
    for (const w of room.workers[a].values()) {
      const key = a + ' ' + w.status
      if (!observed.has(key)) console.log(key)
      observed.add(key)
    }
  const ask = room.queue[0]
  if (ask) ask.resolve(ask.agent === 'claude' && /^Agent /.test(ask.text))
}
try {
  await Promise.all(
    targets.map(async (a) => {
      const bot = room.bots[a]
      await bot.start()
      await bot.send(
        'This is a native subagent smoke test. Spawn exactly one native subagent (Agent or spawn_agent) to compute 11 + 13 mentally, then wait for its result and reply with just the number. No other tools, no shells, no files, no MCP or network calls. If delegation is unavailable reply UNAVAILABLE.',
      )
      const limit = Date.now() + 90000
      while (Date.now() < limit && room.status[a] !== 'offline') {
        if (
          room.status[a] === 'idle' &&
          observed.has(a + ' done') &&
          room.rows.some((r) => r.label === '@' + a + ' → @you' && r.text.includes('24'))
        )
          break
        await wait(200)
      }
      console.log(
        a,
        room.status[a],
        room.rows.filter((r) => r.label === '@' + a + ' → @you').some((r) => r.text.includes('24'))
          ? 'answer received'
          : 'no answer',
      )
    }),
  )
  for (const a of targets) {
    assert(observed.has(a + ' running'), a + ' start missing')
    assert(observed.has(a + ' done'), a + ' completion missing')
    assert.equal(room.running(a), 0)
    assert.equal(room.status[a], 'idle')
    assert(room.rows.some((r) => r.label === '@' + a + ' → @you' && r.text.includes('24')))
  }
} finally {
  await Promise.all(agents.map((a) => room.bots[a].stop()))
  await channel.stop()
  store.db.close()
}
