import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToString } from 'ink'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Antigravity } from '../src/antigravity.js'
import type { Events } from '../src/agent.js'

const fake = fileURLToPath(new URL('./fake-agy.mjs', import.meta.url))

function harness(approve = true) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-'))
  const trace = join(dir, 'trace')
  const shown: [string, string][] = []
  const asked: string[] = []
  const saved: string[] = []
  let idle: () => void = () => {}
  const events: Events = {
    save: (id) => saved.push(id),
    log: () => {},
    show: (kind, text) => {
      shown.push([kind, text])
      if (kind === 'status' && text === 'idle') idle()
    },
    approve: async (text) => {
      asked.push(text)
      return approve
    },
  }
  const bot = new Antigravity(
    { binary: process.execPath, args: [fake], env: { ...process.env, FAKE_AGY_TRACE: trace } } as any,
    dir,
    events,
  )
  const turn = (text: string) =>
    new Promise<void>((resolve, reject) => {
      idle = resolve
      bot.send(text).catch(reject)
    })
  const sent = () =>
    readFileSync(trace, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('in '))
      .map((l) => JSON.parse(l.slice(3)))
  const text = () =>
    shown
      .filter(([k]) => k === 'delta')
      .map(([, t]) => t)
      .join('')
  return { bot, shown, asked, saved, turn, sent, text }
}

test('starts a session with the Tussle MCP server and runs a turn', async (t) => {
  const h = harness()
  t.after(() => h.bot.stop())
  h.bot.mcp = { url: 'http://127.0.0.1:1/mcp', token: 'abc' }
  await h.bot.start()
  assert.equal(h.bot.sessionId, 'agy-session')
  assert.deepEqual(h.bot.models, ['gemini-4-neon', 'gemini-4-carbon'])
  assert.equal(h.bot.model, 'gemini-4-neon')
  assert.equal(h.bot.effort, 'high')
  assert.deepEqual(h.bot.effortChoices.get('gemini-4-carbon'), ['low', 'medium', 'high'])
  await h.turn('hello')
  assert.equal(h.text(), 'echo:hello')
  assert.ok(h.bot.commands.includes('/compact'))
  const calls = h.sent()
  const session = calls.find((m) => m.method === 'session/new')
  assert.deepEqual(session.params.mcpServers, [
    {
      type: 'http',
      name: 'tussle',
      url: 'http://127.0.0.1:1/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer abc' }],
    },
  ])
  const init = calls.find((m) => m.method === 'initialize')
  assert.deepEqual(init.params.clientCapabilities, {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  })
  // Rules ride on the first prompt only.
  const prompts = calls.filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt[0].text)
  assert.match(prompts[0], /tussle MCP tools/)
  await h.turn('again')
  const second = h.sent().filter((m) => m.method === 'session/prompt')[1].params.prompt[0].text
  assert.equal(second, 'again')
  assert.ok(h.saved.includes('agy-session'))
})

test('edits go through Tussle approval and only one-time permission is granted', async (t) => {
  const yes = harness(true)
  t.after(() => yes.bot.stop())
  await yes.bot.start()
  await yes.turn('please edit')
  assert.equal(yes.asked.length, 1)
  assert.match(yes.asked[0], /Edit notes.txt/)
  assert.match(yes.asked[0], /\+\+\+ notes.txt\n\+hi/)
  assert.match(yes.text(), /allowed$/)
  const answer = yes.sent().find((m) => m.id === 1001 && !m.method)
  assert.equal(answer.result.outcome.optionId, 'yes')

  const no = harness(false)
  t.after(() => no.bot.stop())
  await no.bot.start()
  await no.turn('please edit')
  assert.match(no.text(), /denied$/)
  assert.equal(no.sent().find((m) => m.id === 1001 && !m.method).result.outcome.optionId, 'no')
})

test('board actions show a readable card reference and keep the complete approval payload', async (t) => {
  const h = harness()
  t.after(() => h.bot.stop())
  const id = '12345678-abcd-4000-8000-123456789abc'
  h.bot.events.taskLabel = (key) => key === id ? '#03 · Check session picker' : undefined
  await h.bot.start()
  await h.turn('board edit')
  const label = 'Report progress · #03 · Check session picker'
  assert(h.shown.some(([kind, text]) => kind === 'tool' && text === label))
  assert(h.asked[0].startsWith(label))
  assert(h.asked[0].includes(id))
})

test('model and effort changes apply before the next prompt', async (t) => {
  const h = harness()
  t.after(() => h.bot.stop())
  await h.bot.start()
  h.bot.nextModel = 'gemini-4-carbon'
  h.bot.nextEffort = 'low'
  await h.turn('hi')
  assert.equal(h.bot.model, 'gemini-4-carbon')
  assert.equal(h.bot.effort, 'low')
  assert.equal(h.bot.nextModel, undefined)
  const set = h.sent().filter((m) => m.method === 'session/set_config_option')
  assert.deepEqual(
    set.map((m) => [m.params.configId, m.params.value]),
    [
      ['model', 'gemini-4-carbon'],
      ['thought_level', 'low'],
    ],
  )
})

test('text sent mid-turn waits, and interrupt cancels the turn', async (t) => {
  const h = harness()
  t.after(() => h.bot.stop())
  await h.bot.start()
  const done = h.turn('slow one')
  await h.bot.send('follow up')
  await done
  await new Promise<void>((resolve) => {
    const check = () => (h.text().includes('echo:follow up') ? resolve() : setTimeout(check, 10))
    check()
  })
  assert.equal(h.text(), 'echo:slow oneecho:follow up')

  const cancelled = h.turn('slow two')
  await new Promise((resolve) => setTimeout(resolve, 50))
  await h.bot.interrupt()
  await cancelled
  assert.ok(h.sent().some((m) => m.method === 'session/cancel'))
})

test('resume restores the session without replaying history', async (t) => {
  const h = harness()
  t.after(() => h.bot.stop())
  await h.bot.resume('earlier')
  assert.equal(h.bot.sessionId, 'earlier')
  assert.ok(h.sent().some((m) => m.method === 'session/resume' && m.params.sessionId === 'earlier'))
  await h.turn('next')
  assert.equal(h.sent().find((m) => m.method === 'session/prompt').params.prompt[0].text, 'next')
  assert.equal(h.bot.effort, 'high')
  assert.ok(!h.sent().some((m) => m.method === 'session/set_config_option'))
})

test('new sessions default to medium effort', async (t) => {
  const h = harness()
  t.after(() => h.bot.stop())
  await h.bot.start()
  assert.equal(h.bot.nextEffort, 'medium')
  await h.turn('hi')
  assert.equal(h.bot.effort, 'medium')
  assert.equal(h.bot.nextEffort, undefined)
})

test('sign-in detection accepts only a Google account login', async () => {
  const { inspect, prepare } = await import('../src/profile.js')
  const launch = (env: Record<string, string>) => prepare({ binary: process.execPath, args: [fake], env })
  assert.deepEqual(inspect('antigravity', launch({ FAKE_LOGIN: 'dev@example.com' })), {
    version: '1.6.0',
    login: 'Google',
  })
  assert.equal(inspect('antigravity', launch({})).login, '')
  assert.equal(inspect('antigravity', launch({ FAKE_LOGIN: 'dev', FAKE_AUTH: 'API key' })).login, '')
})

test('sessions keep their members, and two-agent sessions keep their saved fingerprint', async (t) => {
  const { agents, enlist, members } = await import('../src/profile.js')
  const { Store } = await import('../src/store.js')
  t.after(() => enlist(['claude', 'codex']))
  enlist(['antigravity', 'claude'])
  assert.deepEqual(agents, ['claude', 'antigravity'])
  assert.deepEqual(members({ codex: 'a', claude: 'b' }), ['claude', 'codex'])
  const before = process.cwd()
  process.chdir(mkdtempSync(join(tmpdir(), 'agy-members-')))
  let store: InstanceType<typeof Store>
  try {
    store = new Store()
  } finally {
    process.chdir(before)
  }
  t.after(() => store.db.close())
  const entry = { default: 'work', profiles: { work: { binary: 'unused', args: [], env: {} } } }
  const two = { claude: entry, codex: entry, repos: {} }
  const three = { ...two, antigravity: entry }
  const pair = { claude: 'work', codex: 'work' }
  const s = store.open(pair, two)
  assert.deepEqual(Object.keys(s.paths), ['claude', 'codex'])
  // Adding the third agent to the config must not invalidate sessions saved without it.
  assert.equal(store.open(pair, three, s.id).id, s.id)
  const trio = store.open({ ...pair, antigravity: 'work' }, three, 'new')
  assert.deepEqual(Object.keys(trio.paths), ['claude', 'codex', 'antigravity'])
  trio.replace('antigravity', 'native-1')
  assert.equal(store.list().find((x) => x.id === trio.id)?.antigravity, 'native-1')
  // Without the third agent configured, a three-agent session cannot resume.
  assert.throws(() => store.open({ ...pair, antigravity: 'work' }, two, trio.id))
  // Turning Codex off mid-session saves the smaller set, so resume brings back the same agents.
  trio.roster({ claude: 'work', antigravity: 'work' })
  const resumed = store.open({ claude: 'work', antigravity: 'work' }, three, trio.id)
  assert.equal(resumed.id, trio.id)
  assert.deepEqual(Object.keys(resumed.paths), ['claude', 'antigravity'])
})

test('settings turn agents on and off but keep two on', async () => {
  const { SettingsMenu } = await import('../src/settings.js')
  const { config } = await import('../src/profile.js')
  const bin = mkdtempSync(join(tmpdir(), 'agy-bin-'))
  for (const b of ['claude', 'codex', 'agy']) writeFileSync(join(bin, b), '')
  const menu = new SettingsMenu(['claude', 'codex', 'antigravity'], config(), bin)
  assert.equal(menu.rows, 12)
  const at = (row: number, key = '\r') => {
    menu.index = row
    menu.input(key, false)
  }
  at(8)
  assert.deepEqual(menu.on, ['claude', 'codex'])
  at(2)
  assert.equal(menu.error, 'Keep at least 2 agents on.')
  assert.deepEqual(menu.on, ['claude', 'codex'])
  at(8, '\x1b[C')
  assert.deepEqual(menu.on, ['claude', 'codex', 'antigravity'])
  at(11)
  assert.deepEqual(menu.on, ['claude', 'codex', 'antigravity'])
})

test('settings show agents without an installed program as unavailable', async () => {
  const { SettingsMenu, Settings } = await import('../src/settings.js')
  const { config } = await import('../src/profile.js')
  const bin = mkdtempSync(join(tmpdir(), 'agy-bin-'))
  for (const b of ['claude', 'codex']) writeFileSync(join(bin, b), '')
  const menu = new SettingsMenu(undefined, config(), bin)
  assert.deepEqual(menu.missing, ['antigravity'])
  assert.deepEqual(menu.on, ['claude', 'codex'])
  menu.index = 8
  menu.input('\r', false)
  assert.match(menu.error, /Install agy, then run tussle profiles add/)
  assert.deepEqual(menu.on, ['claude', 'codex'])
  menu.error = ''
  const frame = renderToString(createElement(Settings, { menu, width: 80, rows: 30 }), { columns: 80 })
  assert.match(frame, /Antigravity\s+○ Unavailable/)
  assert.match(frame, /Not installed\. Run tussle profiles add\./)
})

test('a session without Claude shows Antigravity peer messages and opens on its first member', async (t) => {
  const { enlist } = await import('../src/profile.js')
  const { Room } = await import('../src/ui.js')
  const { board } = await import('../src/board.js')
  enlist(['codex', 'antigravity'])
  t.after(() => enlist(['claude', 'codex']))
  const session = { history: () => [], record() {}, isolated: false, paths: { codex: '.', antigravity: '.' } }
  const pair = { codex: 'regular', antigravity: 'regular' }
  const room = new Room(session as any, pair, { codex: 'ChatGPT', antigravity: 'Google' })
  for (const a of ['codex', 'antigravity'] as const) room.bots[a] = { commands: [] } as any
  room.add('@antigravity → @codex', 'Lookup done')
  room.nav.open(room, true)
  assert.equal(room.nav.agent, 'codex')
  room.view = 'board'
  assert.match(
    board(room, 100)
      .map((l) => l.text)
      .join('\n'),
    /Lookup done/,
  )
})

test('the session picker lists every session member', async (t) => {
  const { Store } = await import('../src/store.js')
  const { savedChoices } = await import('../src/sessions.js')
  const before = process.cwd()
  process.chdir(mkdtempSync(join(tmpdir(), 'agy-picker-')))
  let store: InstanceType<typeof Store>
  try {
    store = new Store()
  } finally {
    process.chdir(before)
  }
  t.after(() => store.db.close())
  const entry = { default: 'work', profiles: { work: { binary: 'unused', args: [], env: {} } } }
  const config = { claude: entry, codex: entry, antigravity: entry, repos: {} }
  const two = store.open({ claude: 'work', codex: 'work' }, config, 'new')
  const trio = store.open({ claude: 'work', codex: 'work', antigravity: 'work' }, config, 'new')
  const detail = (id: string) => savedChoices(store).find((c) => c.id === id)!.detail
  assert.match(detail(trio.id), /Claude work · Codex work · Antigravity work/)
  assert.doesNotMatch(detail(two.id), /Antigravity/)
})
