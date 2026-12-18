import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Store } from '../src/store.js'
import { savedChoices } from '../src/sessions.js'
import { renderCharts } from '../src/charts.js'
import { Room } from '../src/ui.js'
import { Claude } from '../src/claude.js'

function fixture() {
  const before = process.cwd()
  process.chdir(mkdtempSync(tmpdir() + '/tussle-picks-'))
  const db = new Store()
  process.chdir(before)
  const pair = { claude: 'work', codex: 'work' }
  const profile = { default: 'work', profiles: { work: { binary: 'unused', args: [], env: {} } } }
  const c = { claude: profile, codex: profile, repos: {} }
  return { db, pair, open: (id: string) => db.open(pair, c, id) }
}
test('fresh pairs, named resume, reset, link, Trash and restore', () => {
  const { db, open } = fixture()
  try {
    const first = open('new')
    first.save('claude', 'c1')
    first.save('codex', 'x1')
    first.record('claude', 'prompt', 'First question')
    first.saveUsage('claude', { used: 30, limit: 100 })
    assert.equal(savedChoices(db)[0].title, 'First question')
    db.rename(first.id, 'One')
    const second = open('new')
    assert.notEqual(second.id, first.id)
    assert.equal(db.latest()?.id, second.id)
    const resumed = open(first.id)
    assert.equal(db.latest()?.id, first.id)
    assert.equal(resumed.name, 'One')
    assert.equal(resumed.ids.codex, 'x1')
    resumed.replace('claude')
    assert.equal(open(first.id).usage.claude, undefined)
    assert.equal(open(first.id).ids.claude, undefined)
    resumed.replace('claude', 'c2')
    assert.deepEqual(open(first.id).ids, { claude: 'c2', codex: 'x1' })
    db.trash(first.id)
    assert.equal(db.latest()?.id, second.id)
    assert.throws(() => open(first.id))
    assert.equal(savedChoices(db, true)[0].title, 'One')
    db.trash(first.id, true)
    assert.equal(open(first.id).ids.codex, 'x1')
  } finally {
    db.db.close()
  }
})
test('Git uses ordinary user and peer approvals with Auto on and off', async () => {
  const { db, pair, open } = fixture()
  try {
    const room = new Room(open('new'), pair, pair)
    const bot = new Claude({ binary: 'unused', env: {}, args: [] }, db.root, room.events('claude'))
    assert(!room.auto)
    room.auto = true
    for (const command of [
      'git push',
      'git pull',
      'git merge feature',
      'git send-pack origin',
      'gh pr merge',
    ])
      assert(await bot.ask(command))
    bot.peer = 'codex'
    assert(await bot.ask('echo hi > file', true))
    assert(await bot.ask('update_task'))
    assert(await bot.ask('git push'))
    assert.equal(room.queue.length, 0)
    room.auto = false
    const pending = bot.ask('git push')
    assert.equal(room.queue[0].text, 'git push')
    assert.equal(room.queue[0].from, 'codex')
    room.queue[0].resolve(false)
    assert(!(await pending))
  } finally {
    db.db.close()
  }
})
test('fenced charts render data and retain unsupported blocks verbatim', () => {
  const fence = (s: string) => '```chart\n' + s + '\n```'
  for (const spec of [
    { data: { labels: ['alpha'], datasets: [{ data: [4] }] } },
    { data: [{ name: 'alpha', value: 4 }] },
  ]) {
    assert.match(renderCharts(fence(JSON.stringify(spec)), 60), /alpha .*█+ 4/)
  }
  const invalid = fence('weird format')
  assert.equal(renderCharts(invalid, 60), invalid)
})

test('the first prompt stays reachable in a long conversation and after reopening', () => {
  const { db, open, pair } = fixture()
  try {
    const session = open('new')
    const room = new Room(session, pair, pair)
    for (let i = 0; i < 510; i++) {
      session.record('claude', 'prompt', 'message ' + i)
      room.add('@you → @claude', 'message ' + i)
    }
    for (const rows of [room.rows, open(session.id).history()]) {
      assert.equal(rows.length, 510)
      assert.equal(rows[0].text, 'message 0')
      assert.equal(rows.at(-1)?.text, 'message 509')
    }
  } finally {
    db.db.close()
  }
})
