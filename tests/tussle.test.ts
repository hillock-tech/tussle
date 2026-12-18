import { applyAppearance, appearance } from '../src/settings.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { Claude } from '../src/claude.js'
import { Codex } from '../src/codex.js'
import { Store } from '../src/store.js'
import { route, completions, Room, localFiles } from '../src/ui.js'
import { select, prepare, inspect, fromWords, redact, type Agent } from '../src/profile.js'
const agents = ['claude', 'codex'] as const
const root = mkdtempSync(tmpdir() + '/tussle-test-')
const binary = fileURLToPath(new URL('./fake.mjs', import.meta.url))
function settings(a: Agent) {
  const profiles: any = {}
  for (const name of ['regular', 'work']) {
    const path = root + '/' + a + '-' + name
    mkdirSync(path)
    writeFileSync(path + '/login', name)
    profiles[name] = {
      binary,
      args: ['--test-' + name],
      env: { FAKE_LOGIN: name, [a === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: path },
    }
  }
  return { profiles, default: 'work' }
}
const c = { claude: settings('claude'), codex: settings('codex'), repos: { [root]: { claude: 'regular' } } }
async function until(fn: () => boolean) {
  for (let i = 0; i < 150; i++) {
    if (fn()) return
    await wait(15)
  }
  assert.fail('timed out')
}
test('profiles, alias validation and secrets', () => {
  assert.deepEqual(select(c, [root], {}).pair, { claude: 'regular', codex: 'work' })
  assert.equal(select(c, [root], { claude: 'work' }).overrides.length, 1)
  assert.equal(fromWords('CODEX_HOME=~/test command codex --model sample').args[1], 'sample')
  assert.throws(() => fromWords('ANTHROPIC_AUTH_TOKEN=x claude'))
  assert.throws(() => fromWords('codex; echo hello'))
  assert(!redact('Bearer abcdefghijklmnop').includes('abcdefgh'))
  for (const sample of [
    'ya29.a0AfH6SMBx1234567890',
    '1//0gAbCdEfGhIjKlMnOpQr',
    'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3nam',
    'GOCSPX-1234567890abcdef',
  ]) {
    assert.equal(redact('leaked ' + sample + ' here'), 'leaked [redacted] here')
  }
  assert.equal(redact('path/1//short/segment'), 'path/1//short/segment')
})
test('routing and completion', () => {
  assert.deepEqual(route('@codex go', 'both'), { targets: ['codex'], text: 'go' })
  assert.deepEqual(route('go', 'both').targets, agents)
  assert.deepEqual(route('go', 'claude').targets, ['claude'])
  const bots: any = { claude: { commands: ['/plan'] }, codex: { commands: ['/review'] } }
  assert.deepEqual(completions('see @sr', 'claude', bots, ['src/app.ts']), ['see @src/app.ts'])
  assert.deepEqual(completions('@co', 'claude', bots), ['@codex'])
  assert.deepEqual(completions('@codex /r', 'both', bots), ['@codex /review'])
})
for (const a of agents)
  test(a + ' fake profiles keep accounts, settings and sessions separate', async () => {
    const ids = new Set()
    for (const name of ['regular', 'work']) {
      const p = prepare(c[a].profiles[name])
      assert(inspect(a, p).login)
      let id = '',
        status = '',
        allow = false
      const replies: string[] = []
      for (const resuming of [false, true]) {
        const Bot = a === 'claude' ? Claude : Codex
        const bot = new Bot(p, root, {
          save: (s) => (id = s),
          log: (k, d) => {
            if (k === 'response') replies.push(String(d))
          },
          show: (k, d) => {
            if (k === 'status') status = d
            if (k === 'error') console.error(d)
          },
          approve: async (t) => t.includes('+hi') && allow,
        })
        try {
          if (resuming) await bot.resume(id)
          else await bot.start()
          assert(bot.commands.includes('/example'))
          const selected = a === 'claude' ? 'fake-sonnet' : 'fake-codex'
          assert(bot.models.includes(selected))
          bot.nextModel = selected
          await bot.send('hello')
          assert.equal(bot.model, selected)
          assert.equal(bot.nextModel, undefined)
          ids.add(id)
          if (a === 'codex') await bot.send('steer')
          await until(() => replies.length > 0 && status === 'idle')
          assert.equal(replies.pop(), name)
          if (a === 'codex') {
            for (allow of [true, false]) {
              await bot.send('write')
              await until(() => status === 'idle')
              assert.equal(replies.pop(), allow ? 'accept' : 'decline')
            }
            await bot.send('wait')
          }
          await bot.interrupt()
        } finally {
          await bot.stop()
        }
      }
    }
    assert.equal(ids.size, 2)
  })
test('worktrees, resume, queue, private redacted logs and profile change', async () => {
  const before = process.cwd()
  process.chdir(root)
  execFileSync('git', ['init', '-q'])
  execFileSync('git', [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=a@example.invalid',
    'commit',
    '-qm',
    'test',
    '--allow-empty',
  ])
  const store = new Store()
  try {
    const pair = { claude: 'work', codex: 'regular' }
    const s = store.open(pair, c, 'new', true)
    assert.notEqual(s.paths.claude, s.paths.codex)
    s.save('claude', 'session-a')
    s.record('claude', 'prompt', 'sk-abcdefghijklmn')
    assert(!readFileSync(s.log, 'utf8').includes('abcdef'))
    assert.equal(statSync(s.log).mode & 0o777, 0o600)
    assert(s.isolated)
    assert(s.paths.codex.startsWith(process.cwd() + '/.tussle/worktrees/'))
    assert.equal(execFileSync('git', ['status', '--porcelain', '--', '.tussle'], { encoding: 'utf8' }), '')
    const other = new Store()
    assert.equal(other.open(pair, c).ids.claude, 'session-a')
    other.db.close()
    mkdirSync('nested')
    process.chdir('nested')
    const nested = new Store()
    assert.equal(nested.latest(), undefined)
    const inner = nested.open(pair, c, 'new', true)
    assert.notEqual(inner.id, s.id)
    assert(inner.paths.codex.endsWith('/codex/nested'))
    assert.equal(nested.profileRoots[1], store.root)
    nested.db.close()
    process.chdir(root)
    const room = new Room(s, pair, pair)
    const requests = agents.map((a) => room.events(a).approve(a, new AbortController().signal))
    room.queue[0].resolve(true)
    room.queue[0].resolve(false)
    assert.deepEqual(await Promise.all(requests), [true, false])
    assert.notEqual(store.open({ ...pair, codex: 'work' }, c).id, s.id)
  } finally {
    store.db.close()
    process.chdir(before)
  }
})

test('directory sessions resume without Git and before the first commit', async () => {
  const before = process.cwd()
  const tmp = mkdtempSync(tmpdir() + '/tussle-local-')
  const pair = { claude: 'work', codex: 'work' }
  process.chdir(tmp)
  const path = process.env.PATH
  try {
    const cwd = process.cwd()
    writeFileSync('example.txt', 'ok')
    const first = new Store()
    const s = first.open(pair, c)
    assert.equal(s.isolated, false)
    assert.deepEqual(s.paths, { claude: cwd, codex: cwd })
    assert.equal(s.log, cwd + '/.tussle/logs/' + s.id + '.jsonl')
    assert.equal(statSync('.tussle/tussle.db').mode & 0o777, 0o600)
    s.save('codex', 'example')
    s.record('codex', 'response', 'retained')
    first.db.close()
    process.env.PATH = '/nonexistent'
    const second = new Store()
    assert.equal(second.open(pair, c).ids.codex, 'example')
    const adjusted = structuredClone(c)
    adjusted.claude.profiles.work.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '258400'
    assert.equal(second.open(pair, adjusted, s.id).ids.codex, 'example')
    adjusted.claude.profiles.work.env.CLAUDE_CONFIG_DIR = '/different'
    assert.throws(() => second.open(pair, adjusted, s.id), /profiles changed/)
    second.db.close()
    process.env.PATH = path
    assert.deepEqual(await localFiles(cwd, () => true), ['example.txt'])
    execFileSync('git', ['init', '-q'])
    const unborn = new Store()
    assert.equal(unborn.open(pair, c).history()[0].text, 'retained')
    assert.equal(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }), '?? example.txt\n')
    unborn.db.close()
    execFileSync('git', [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=a@example.invalid',
      'commit',
      '-qm',
      'test',
      '--allow-empty',
    ])
    const committed = new Store()
    const resumed = committed.open(pair, c, s.id)
    assert.equal(resumed.isolated, false)
    assert.equal(resumed.ids.codex, 'example')
    assert.equal(resumed.history()[0].text, 'retained')
    const fresh = committed.open(pair, c, 'new')
    assert.equal(fresh.isolated, false)
    assert.deepEqual(fresh.paths, { claude: cwd, codex: cwd })
    assert.deepEqual(
      execFileSync('git', ['worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length,
      1,
    )
    const next = committed.open(pair, c, 'new', true)
    assert(next.isolated)
    assert.notEqual(next.id, s.id)
    committed.db.close()
  } finally {
    process.env.PATH = path
    process.chdir(before)
  }
})

test('compaction is per agent and meters refresh before turn completion', async () => {
  const pair = { claude: 'regular', codex: 'regular' }
  const room = new Room(
    { history: () => [], record() {}, save() {} } as unknown as Room['session'],
    pair,
    pair,
  )
  const claude = (room.bots.claude = new Claude(
    prepare(c.claude.profiles.regular),
    root,
    room.events('claude'),
  ))
  const codex = (room.bots.codex = new Codex(prepare(c.codex.profiles.regular), root, room.events('codex')))
  try {
    await Promise.all([claude.start(), codex.start()])
    await claude.send('start-compact')
    await until(() => !!room.compactingAt.claude)
    await codex.send('preview-diff')
    await until(() => room.status.codex === 'idle' && room.rows.some((r) => r.label === '@codex diff'))
    assert.ok(room.compactingAt.claude)
    await codex.send('start-compact')
    await until(() => !!room.compactingAt.codex)
    await claude.send('finish-compact')
    await until(() => !room.compactingAt.claude && room.usage.claude?.used === 100)
    assert.deepEqual(room.usage.claude?.breakdown, [{ name: 'System prompt', tokens: 60 }])
    assert.ok(room.compactingAt.codex)
    await codex.send('finish-compact')
    await until(() => !room.compactingAt.codex && room.usage.codex?.used === 200)
    assert.equal(room.status.codex, 'working')
    assert(!room.rows.some((r) => r.text.includes('contextCompaction')))
  } finally {
    await Promise.all([claude.stop(), codex.stop()])
  }
})

test('saved nicknames support direct routing, completion and models without replacing native handles', () => {
  const custom = { ...appearance, names: { claude: 'Nova', codex: 'River' } }
  const bots: any = {
    claude: { models: ['sonnet'], commands: [] },
    codex: { models: ['mini'], commands: [] },
  }
  try {
    applyAppearance(custom)
    for (const key of ['@Nova', '@ NOVA', '@claude'])
      assert.deepEqual(route(key + ' go', 'both'), { targets: ['claude'], text: 'go' })
    assert.deepEqual(route('@river go', 'claude').targets, ['codex'])
    assert.deepEqual(completions('@ no', 'both', bots), ['@Nova'])
    assert.deepEqual(completions('@River /model ', 'both', bots), ['@River /model mini'])
    for (const name of ['river', 'Codex', 'both', 'you', 'tussle', 'bad name'])
      assert.throws(() => applyAppearance({ ...custom, names: { ...custom.names, claude: name } }))
  } finally {
    applyAppearance()
  }
})

test('a direct Codex prompt discovers Claude-only Jira and receives a correlated reply over MCP', async () => {
  const { collaborate } = await import('../src/collaboration.js')
  const { capabilities } = await import('../src/capabilities.js')
  const cwd = process.cwd()
  process.chdir(mkdtempSync(tmpdir() + '/tussle-tools-'))
  const store = new Store()
  const pair = { claude: 'work', codex: 'work' }
  const room = new Room(store.open(pair, c), pair, pair)
  const launch = { claude: prepare(c.claude.profiles.work), codex: prepare(c.codex.profiles.work) }
  room.bots.claude = new Claude(launch.claude, store.root, room.events('claude'))
  room.bots.codex = new Codex(launch.codex, store.root, room.events('codex'))
  const server = await collaborate(room, store.db)
  try {
    for (const a of agents) launch[a].env.FAKE_MCP = JSON.stringify(server.connections[a])
    await Promise.all(agents.map((a) => room.bots[a].start()))
    const result = await capabilities(room)
    assert.deepEqual(
      result.map((a) => a.servers),
      [
        [{ server: 'atlassian', tools: ['getJiraIssue'], more: 0 }],
        [{ server: 'browser', tools: ['screenshot'], more: 0 }],
      ],
    )
    room.send('@codex Investigate TEST-42', 'both')
    await until(() =>
      room.rows.some(
        (r) => r.label === '@codex → @you' && r.text === 'Finding: TEST-42 requires offline mode.',
      ),
    )
    assert.deepEqual(
      room.rows.filter((r) => r.label.includes(' → ') && !r.label.endsWith('→ @you')).map((r) => r.label),
      ['@you → @codex', '@codex → @claude', '@claude → @codex'],
    )
    await until(() => agents.every((a) => room.status[a] === 'idle'))
    room.collaboration!.command('/capabilities Jira')
    await until(() => !!room.rows.at(-1)?.text.includes('getJiraIssue'))
    assert.doesNotMatch(room.rows.at(-1)!.text, /screenshot|private|DO NOT EXPOSE/)
    room.status.claude = 'offline'
    assert.deepEqual((await capabilities(room))[0].servers, [])
  } finally {
    await Promise.all(agents.map((a) => room.bots[a].stop()))
    await server.stop()
    store.db.close()
    process.chdir(cwd)
  }
})

test('inventory refresh handles failures, truncation, session replacement and concurrent reads', async () => {
  const { capabilities } = await import('../src/capabilities.js')
  const pair = { claude: 'work', codex: 'work' }
  const room = new Room({ history: () => [] } as unknown as Room['session'], pair, pair)
  room.status = { ...room.status, claude: 'idle', codex: 'idle' }
  let calls = 0
  room.bots.claude = {
    discover: async () => {
      throw Error('private details')
    },
  } as unknown as Claude
  room.bots.codex = {
    discover: async () => {
      calls++
      return {
        pending: false,
        servers: [{ server: 'suite', tools: [...Array.from({ length: 42 }, (_, i) => 'a' + i), 'z_search'] }],
      }
    },
  } as unknown as Codex
  const [result, filtered] = await Promise.all([capabilities(room), capabilities(room, 'Z_search')])
  assert.equal(result[0].state, 'unavailable')
  assert.equal(result[1].servers[0].more, 3)
  assert.deepEqual(filtered[1].servers[0].tools, ['z_search'])
  assert.equal(calls, 1)
  await capabilities(room, '', true)
  assert.equal(calls, 2)
  room.bots.codex = { discover: async () => ({ pending: false, servers: [] }) } as unknown as Codex
  assert.deepEqual((await capabilities(room))[1].servers, [])
})
