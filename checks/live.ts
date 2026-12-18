import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { cwd, timeout } from './common.js'
import { Claude, describe } from '../src/claude.js'
import { Codex } from '../src/codex.js'
import { Store } from '../src/store.js'
import { Room } from '../src/ui.js'
import { profile, config, agents } from '../src/profile.js'
process.chdir(cwd)
console.log(cwd)
mkdirSync('.claude')
writeFileSync(
  '.claude/settings.json',
  JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo hook >> .hook-test' }] }] },
  }),
)
execFileSync('git', ['add', '.claude'])
execFileSync('git', [
  '-c',
  'user.name=Tussle',
  '-c',
  'user.email=test@example.invalid',
  'commit',
  '-qm',
  'fixture',
])
const pair = { claude: 'work', codex: 'work' }
const store = new Store()
async function run(resume: boolean) {
  const s = store.open(pair, config())
  const room = new Room(s, pair, pair)
  room.bots.claude = new Claude(profile('claude', 'work'), s.paths.claude, room.events('claude'))
  room.bots.codex = new Codex(profile('codex', 'work'), s.paths.codex, room.events('codex'))
  let approved = 0
  room.update = () => {
    const item = room.queue[0]
    if (item) {
      console.log('approval', item.agent, item.text.slice(0, 200))
      const path = s.paths[item.agent] + '/probe.txt'
      const safe =
        !resume &&
        !existsSync(path) &&
        ['ok', 'ok\n'].some(
          (content) =>
            item.text ===
            (item.agent === 'claude'
              ? describe('Write', { file_path: path, content }, cwd)
              : 'add ' + path + '\n' + content),
        )
      if (safe) approved++
      item.resolve(safe)
    }
  }
  try {
    await Promise.all(agents.map((a) => (resume ? room.bots[a].resume(s.ids[a]!) : room.bots[a].start())))
    console.log('started', s.ids)
    const hooks = await (room.bots.codex as Codex).call('hooks/list', {
      threadId: (room.bots.codex as Codex).threadId,
    })
    console.log(
      'Codex loaded hooks',
      hooks.data.flatMap((entry: any) => entry.hooks.map((h: any) => h.eventName)),
    )
    room.send(
      '@both ' +
        (resume
          ? 'What was the code word? Reply with it only. No tools.'
          : 'Remember the code word ORCHID. Use Write (Claude) or apply_patch (Codex) to create probe.txt containing exactly the two characters "ok" followed by a newline. Request approval as needed. Do not use shell. Reply only DONE.'),
      'claude',
    )
    for (let i = 0; i < 800; i++) {
      await wait(100)
      if (
        room.rows.some((r) => r.label.includes('error') || r.label === 'Error') ||
        (i > 15 && agents.every((a) => room.status[a] === 'idle'))
      )
        break
    }
    console.log(room.rows.map((r) => [r.label, r.text.slice(0, 160)]))
    assert(existsSync(s.paths.claude + '/.hook-test'))
    console.log('Claude project hook passed')
    console.log(
      'hook counts',
      readFileSync(s.log, 'utf8')
        .split('\n')
        .filter((l) => l.includes('"kind":"hook"')).length,
    )
    if (!resume) {
      assert.equal(approved, 2)
      for (const a of agents) assert(existsSync(s.paths[a] + '/probe.txt'))
    } else
      for (const a of agents)
        assert(room.rows.some((r) => r.label === '@' + a + ' → @you' && r.text.includes('ORCHID')))
  } finally {
    await Promise.all(agents.map((a) => room.bots[a].stop()))
    for (const a of agents) {
      const pid = (room.bots[a] as Claude | Codex).child?.pid
      if (pid) assert.throws(() => process.kill(-pid, 0))
    }
  }
}
try {
  await run(false)
  await run(true)
} finally {
  clearTimeout(timeout)
  store.db.close()
}
