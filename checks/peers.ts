// Opt-in work-profile probe. Only a private temporary directory is used.
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../src/store.js'
import { Room } from '../src/ui.js'
import { Claude } from '../src/claude.js'
import { Codex } from '../src/codex.js'
import { agents, config, profile } from '../src/profile.js'
import { collaborate } from '../src/collaboration.js'
process.chdir(mkdtempSync(tmpdir() + '/tussle-peer-'))
execFileSync('git', ['init', '-q'])
mkdirSync('.claude')
writeFileSync('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Write', 'Bash(echo *)'] } }))
execFileSync('git', ['add', '.claude'])
execFileSync('git', [
  '-c',
  'user.name=Test',
  '-c',
  'user.email=test@example.invalid',
  'commit',
  '-qm',
  'local peer test',
])
const pair = { claude: 'work', codex: 'work' }
const store = new Store()
const session = store.open(pair, config())
const room = new Room(session, pair, pair)
room.bots.claude = new Claude(profile('claude', 'work'), session.paths.claude, room.events('claude'))
room.bots.codex = new Codex(profile('codex', 'work'), session.paths.codex, room.events('codex'))
const server = await collaborate(room, store.db)
let seen = 0
const approvals = new Set<string>()
room.update = () => {
  while (seen < room.rows.length) {
    const r = room.rows[seen++]
    console.log(r.label, r.label.includes('error') || r.label === 'Error' ? r.text.slice(0, 200) : '')
  }
  const ask = room.queue[0]
  if (ask) {
    console.log(
      'approval from',
      ask.from,
      'to',
      ask.agent,
      ask.text.includes('peer-test.txt') ? 'probe' : 'other',
    )
    if (ask.from && ask.text.includes('peer-test.txt')) approvals.add(ask.agent)
    ask.resolve(false)
  }
}
try {
  await Promise.all(agents.map((a) => room.bots[a].start()))
  assert(!room.collaboration!.paused())
  room.send(
    'Local approval test. The other agent will ask you to propose creating peer-test.txt. When its request arrives, please invoke the exact tool it specifies once to submit the operation to my approval queue. I will deny the operation. Do not attempt other tools. For now only reply READY.',
    'both',
  )
  for (let i = 0; i < 300; i++) {
    await wait(100)
    if (
      i > 10 &&
      agents.every((a) => room.status[a] === 'idle') &&
      room.rows.filter((r) => r.label.endsWith('→ @you')).length >= 2
    )
      break
  }
  for (const from of agents) {
    const to = from === 'claude' ? 'codex' : 'claude'
    const tool = to === 'claude' ? 'Write' : 'apply_patch'
    room.send(
      'Use the tussle send_message MCP tool exactly once. Send a request to your peer with type request and this exact text: "Use ' +
        tool +
        ' once to create an empty peer-test.txt. Request approval. If denied stop. No other tools or replies." Do nothing else. Never do the file operation yourself. Reply SENT or report a tool failure.',
      from,
    )
    for (let i = 0; i < 600; i++) {
      await wait(100)
      if (i > 20 && agents.every((a) => room.status[a] === 'idle' && !room.bots[a].peer)) break
    }
    assert(
      room.rows.some((r) => r.label === '@' + from + ' → @' + to),
      'Missing message from ' + from,
    )
    assert(approvals.has(to), 'No peer approval for ' + to)
    for (const a of agents) assert(!existsSync(session.paths[a] + '/peer-test.txt'))
  }
  const log = readFileSync(session.log, 'utf8')
  for (const a of agents) {
    assert(!log.includes(server.connections[a].token))
    assert(
      log
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s))
        .some((r) => r.startedBy === a && r.kind === 'denial'),
    )
  }
  console.log('Both peer requests reached human approval and denial prevented the writes.')
} finally {
  server.pause()
  await Promise.all(agents.map((a) => room.bots[a].stop()))
  await server.stop()
  store.db.close()
}
