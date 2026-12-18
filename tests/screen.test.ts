import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'ink'
import { Room, Screen, completions, message } from '../src/ui.js'
import { accent } from '../src/participants.js'
import { all } from '../src/profile.js'
import { stripVTControlCharacters } from 'node:util'

test('agent rails and compact diff headings use the sender’s accent', () => {
  for (const agent of all) {
    const row = { label: '@' + agent + ' → @you', text: 'Ready', time: new Date().toISOString() }
    const lines = message(row, 80, [])
    assert.equal(lines[1].rail, accent[agent])
    assert.equal(lines.at(-1)?.endRail, accent[agent])
    const diff = message({ ...row, label: '@' + agent + ' diff', text: '+ok' }, 80, [], true)
    assert.equal(diff[0].color, accent[agent])
  }
})

function fixture() {
  const session = {
    history: () => [],
    record() {},
    isolated: false,
    paths: { codex: '.', claude: '.' },
  } as unknown as Room['session']
  const room = new Room(
    session,
    { claude: 'work', codex: 'regular' },
    { claude: 'Claude Max', codex: 'ChatGPT' },
  )
  room.status = { ...room.status, claude: 'idle', codex: 'idle' }
  const sent: string[] = []
  for (const a of ['claude', 'codex'] as const)
    room.bots[a] = {
      send: async () => {
        sent.push(a)
      },
      commands: [],
    } as unknown as Room['bots']['claude']
  function render(columns = 80, rows = 24) {
    const frame = stripVTControlCharacters(
      renderToString(createElement(Screen, { room, quit() {}, size: { columns, rows } }), { columns }),
    )
    const lines = frame.split('\n')
    assert.equal(lines.length, rows - 1)
    assert(lines.every((l) => l.length <= columns))
    return frame
  }
  return { room, sent, render }
}
test('screen fills terminal with status, transcript and composer across sizes', () => {
  const { room, sent, render } = fixture()
  for (const [w, h] of [
    [36, 14],
    [48, 20],
    [64, 19],
    [80, 24],
    [135, 40],
  ]) {
    const frame = render(w, h)
    assert.match(frame, /Claude/)
    assert.match(frame, /AUTO OFF/)
    assert.match(frame, /Codex/)
    assert.match(frame, /Message all agents/)
    assert.match(frame, /All +Claude +Codex/)
    assert.match(frame, /Shared directory/)
  }
  room.send('hello', 'both')
  assert.deepEqual(sent, ['claude', 'codex'])
  room.events('claude').show('delta', 'first reply')
  room.events('codex').show('delta', 'second reply')
  const frame = render()
  assert.equal(frame.match(/hello/g)?.length, 1)
  assert.match(frame, /@you → @all/)
  assert.match(frame, /first reply/)
  assert.doesNotMatch(frame, /second reply/)
  room.add('@claude → @codex', 'review · tests')
  room.view = 'comms'
  const comms = render()
  assert.match(comms, /@claude → @codex/)
  assert.doesNotMatch(comms, /second reply/)
})
test('peer approval displays the requester, executing profile and exact command', async () => {
  const { room, render } = fixture()
  const answer = room.events('claude').approve('echo ok > file', new AbortController().signal, 'codex')
  const frame = render()
  assert.match(frame, /Approval for claude \(work\)/)
  assert.match(frame, /Requested by @codex · @claude will run it/)
  assert.match(frame, /Auto off/)
  assert.match(frame, /echo ok > file/)
  assert.match(frame, /Ctrl\+N deny/)
  room.queue[0].resolve(false)
  assert.equal(await answer, false)
})

test('meters display each context independently', () => {
  const { room, render } = fixture()
  room.events('claude').usage!({ used: 76000, limit: 200000 })
  room.events('codex').usage!({ used: 228000, limit: 260000 })
  const frame = render()
  assert.match(frame, /38%  76K\/200K/)
  assert.match(frame, /88%  228K\/260K/)
  assert.match(render(40, 16), /88%/)
})

test('explicit model target overrides focus without sending a prompt', () => {
  const { room, sent } = fixture()
  room.bots.claude.models = ['sonnet']
  room.bots.codex.models = ['codex-test']
  room.pickModel('@codex /model codex-test', 'claude')
  assert.equal(room.bots.codex.nextModel, 'codex-test')
  assert.equal(room.bots.claude.nextModel, undefined)
  assert.deepEqual(sent, [])
})

test('both agents render aligned Markdown tables with wrapping and a narrow fallback', () => {
  const { room, render } = fixture()
  for (const agent of ['claude', 'codex'] as const) {
    const data =
      '| Engineer | Current task | Progress |\n|---|:---:|---:|\n| ' +
      agent +
      ' | 調査 | 20% |\n| Test | ' +
      'a'.repeat(120) +
      ' | 5% |'
    room.events(agent).show('delta', data)
    const wide = render(110, 40)
    assert.match(wide, /╭─+┬─+┬─+╮/)
    assert.match(wide, /調査/)
    assert.match(wide, /20% │/)
    assert.doesNotMatch(wide, /\|---/)
    assert.match(render(36, 40), /Engineer  ·  /)
    assert.equal(room.rows.at(-1)?.text, data)
  }
})

test('compact tool groups stop at peer messages, errors, replies and diffs', () => {
  const { room, render } = fixture()
  const claude = room.events('claude')
  claude.show('tool', 'Read')
  room.events('codex').show('tool', 'ls')
  claude.show('tool', 'Grep')
  room.add('@claude → @codex', 'review tests')
  claude.show('tool', 'Edit')
  claude.show('diff', '+example')
  claude.show('error', 'operation failed')
  const compact = render(100, 40)
  assert.match(compact, /@claude · 2 tools · Grep/)
  assert.match(compact, /@codex · 1 tool · ls/)
  assert.match(compact, /review tests/)
  assert.match(compact, /@claude · 1 tool · Edit/)
  assert.match(compact, /\+example/)
  assert.match(compact, /operation failed/)
  room.expandedTools = true
  assert.match(render(100, 40), /Read/)
})

test('round notes appear in live collaboration and message history without duplicating chat', () => {
  const { room, render } = fixture()
  room.add('@antigravity → @claude · note', 'Checked the release')
  assert.doesNotMatch(render(), /Checked the release/)
  room.view = 'board'
  assert.match(render(120, 36), /@antigravity → @claude · note.*Checked the release/)
  room.nav.input(room, 'm', 35, 120)
  assert.match(render(120, 36), /Checked the release/)
})

test('board shows owner, next reviewer, blockers, subagents, handoffs and decisions', () => {
  const { room, render } = fixture()
  room.view = 'board'
  room.tasks = [
    {
      id: 'abcdef01',
      owner: 'codex',
      description: 'Fix the retry loop',
      status: 'review',
      rounds: 0,
      note: 'Tests ready',
    },
    {
      id: 'abcdef02',
      owner: 'claude',
      description: 'Select API',
      status: 'blocked',
      rounds: 2,
      note: 'Need a decision',
    },
    { id: 'abcdef03', owner: 'codex', description: 'Write tests', status: 'approved', rounds: 0, note: '' },
  ]
  room.events('claude').worker!({ id: 'w', status: 'running', task: 'Check endpoints', name: 'Explorer' })
  room.add('@claude → @codex', 'review · please check')
  room.decisions = ['Ship after tests pass']
  const frame = render(150, 40)
  assert.match(frame, /0\/3 done/)
  assert.match(frame, /@codex → @claude/)
  assert.match(frame, /IN PROGRESS.*REVIEW.*APPROVED.*DONE/)
  // The board has no message box.
  assert.doesNotMatch(frame, /Message all agents|❯/)
  assert.match(frame, /🚨 DECISION NEEDED +abcdef02/)
  assert.match(
    frame,
    /Accept Claude’s implementation.*Request changes per Codex’s review.*Give my own instructions/,
  )
  assert.match(frame, /@codex objects · Need a decision/)
  assert.match(frame, /Explorer/)
  assert.match(frame, /Check endpoints/)
  assert.match(frame, /@claude → @codex/)
  room.nav.input(room, 'd', 39, 112)
  assert.match(render(112, 40), /Ship after tests pass/)
  room.view = 'agents'
  room.nav.open(room, true)
  assert.match(render(36, 14), /SUBAGENTS/)
  room.events('claude').worker!({ id: 'w', status: 'done' })
  assert.match(render(), /0 running/)
})
test('compact diff shows accurate counts, updates in place and expands on demand', () => {
  const { room, render } = fixture()
  const events = room.events('codex')
  events.show('diff', '+prior')
  events.show('diff', '--- a/sample.ts\n+++ b/sample.ts\n@@ -1 +1,3 @@\n-old\n+new\n+line2\n+line3')
  const compact = render()
  assert.match(compact, /\+3 −1 +sample.ts/)
  assert.doesNotMatch(compact, /prior|line3/)
  room.expandedDiffs = true
  assert.match(render(), /line3/)
  room.expandedDiffs = false
  assert.doesNotMatch(render(), /line3/)
})

test('card follows its task across lanes, shows reviews and filters messages', () => {
  const { room, render } = fixture()
  room.view = 'board'
  room.tasks = [
    { id: 'abcd1234', owner: 'claude', description: 'Check parser', status: 'claimed', rounds: 0, note: '' },
  ]
  room.taskHistory = () => [
    { actor: 'codex', action: 'request_changes', time: '2026-01-01 12:00:00', note: 'Missing tests' },
  ]
  room.add('@claude → @codex', 'review · ready · deadbee · abcd1234')
  room.add('@claude → @codex', 'review · unrelated · abcdef99')
  room.nav.open(room)
  for (const w of [36, 44, 63, 64, 80, 84, 112, 269]) render(w, 14)
  room.tasks[0].status = 'review'
  room.nav.input(room, '\r', 23, 80)
  const card = render()
  assert.match(card, /Missing tests/)
  assert.match(card, /deadbee/)
  assert.doesNotMatch(card, /unrelated/)
  room.nav.input(room, '\x1b', 23, 80)
  room.nav.input(room, 'm', 23, 80)
  assert.match(render(), /unrelated/)
})

test('Markdown renders headings, tasks, code and links safely', async () => {
  const { markdown } = await import('../src/markdown.js')
  const result = markdown(
    '# **Progress**\n\n- [x] *Ready*\n\n> [Docs](https://example.org)\n\n~~~ts\nlet x = 1\n~~~\n\x1b]52;c;dGVzdA==\x07',
    80,
    true,
  )
  const plain = stripVTControlCharacters(result)
  assert.match(plain, /☑ Ready/)
  assert.match(plain, /Docs \(https:\/\/example.org\)/)
  assert.match(plain, /│ let x = 1/)
  assert.doesNotMatch(plain, /# |\*\*|~~~/)
  assert.doesNotMatch(result, /\x1b\]|\x07/)
})

test('board scrolls overflowing cards and details with the composer pinned', () => {
  const { room, render } = fixture()
  room.view = 'board'
  room.tasks = Array.from({ length: 24 }, (_, i) => ({
    id: String(i),
    owner: 'claude',
    description: 'Work item ' + i,
    status: 'claimed',
    rounds: 0,
    note: '',
  }))
  room.nav.open(room)
  const key = (key: string) => room.nav.input(room, key, 18, 100)
  key('\x1b[<65;35;9M')
  assert.equal(room.nav.id, '1')
  key('\x1b[F')
  assert.match(render(100, 24), /Work item 23/)
  assert.doesNotMatch(render(100, 24), /Message (all|both) agents/)
  key('\x1b[H')
  assert.equal(room.nav.id, '0')
  for (let i = 0; i < 38; i++) room.add('@claude → @codex', 'Note number ' + i)
  key('m')
  key('\x1b[F')
  assert.match(render(100, 24), /Note number 0\b/)
  key('\x1b[H')
  assert.match(render(100, 24), /Note number 37/)
  for (const w of [36, 60, 100]) render(w, 14)
})

test('the wheel scrolls the board column under the pointer', () => {
  const { room, render } = fixture()
  room.view = 'board'
  const task = (id: string, status: string) =>
    ({ id, owner: 'claude', description: 'Item ' + id, status, rounds: 0, note: '' }) as (typeof room.tasks)[number]
  room.tasks = [task('active', 'claimed'), ...Array.from({ length: 12 }, (_, i) => task('done' + i, 'complete'))]
  room.nav.open(room)
  assert.equal(room.nav.id, 'active')
  // 120 columns show all five lanes, 23 wide plus a gap, so x=110 is DONE.
  const wheel = (x: number) => room.nav.input(room, '\x1b[<65;' + x + ';20M', 30, 120)
  wheel(110)
  assert.equal(room.nav.id, 'done1')
  for (let i = 0; i < 10; i++) wheel(110)
  assert.equal(room.nav.id, 'done11')
  assert.match(render(120, 36), /Item done11/)
  wheel(5)
  assert.equal(room.nav.id, 'done11', 'an empty lane under the pointer keeps the selection')
  wheel(30)
  assert.equal(room.nav.id, 'active')
})

test('wheeling over the last visible lane keeps the lanes in place', () => {
  const { room, render } = fixture()
  room.view = 'board'
  const task = (id: string, status: string) =>
    ({ id, owner: 'claude', description: 'Item ' + id, status, rounds: 0, note: '' }) as (typeof room.tasks)[number]
  room.tasks = [task('a', 'open'), task('b', 'claimed'), task('r0', 'review'), task('r1', 'review'), task('p', 'approved')]
  room.nav.open(room)
  render(80, 30)
  // 80 columns show three lanes, 26 wide plus a gap: OPEN, IN PROGRESS, REVIEW.
  const wheel = () => room.nav.input(room, '\x1b[<65;70;20M', 30, 80)
  wheel()
  render(80, 30)
  wheel()
  assert.equal(room.nav.id, 'r1', 'stays in REVIEW instead of jumping to APPROVED')
  assert.match(render(80, 30), /OPEN/)
})

test('Both keeps one speaker while steering, preserves errors and allows direct follow-up', async () => {
  const { room, render, sent } = fixture()
  room.send('Status?', room.focus)
  assert.deepEqual(sent, ['claude', 'codex'])
  const claude = room.events('claude'),
    codex = room.events('codex')
  claude.show('status', 'working')
  codex.show('status', 'working')
  room.send('Do it', room.focus)
  assert.deepEqual(sent, ['claude', 'codex', 'claude', 'codex'])
  codex.show('delta', 'second answer')
  codex.show('error', 'missing file')
  codex.show('diff', '+hello')
  claude.show('delta', 'public answer')
  const chat = render(100, 36)
  assert.doesNotMatch(chat, /second answer/)
  assert.match(chat, /missing file/)
  assert.match(chat, /public answer/)
  assert.match(chat, /hello/)
  room.send('@codex Explain', room.focus)
  codex.show('delta', 'direct reply')
  assert.match(render(100, 36), /direct reply/)
})

test('effort options use the selected model and do not send prompts', () => {
  const { room, render, sent } = fixture()
  for (const a of ['claude', 'codex'] as const) {
    const b = room.bots[a]
    b.model = 'demo'
    b.effort = 'medium'
    b.effortChoices = new Map([
      ['demo', ['low', 'high']],
      ['other', ['low']],
    ])
    b.models = ['demo', 'other']
  }
  assert.deepEqual(completions('/effort h', 'both', room.bots), [
    '@claude /effort high',
    '@codex /effort high',
  ])
  room.pickModel('@codex /effort high', 'both')
  assert.match(render(130, 30), /medium → high effort/)
  assert.equal(room.bots.claude.nextEffort, undefined)
  room.pickModel('@codex /model other', 'both')
  assert.equal(room.bots.codex.nextEffort, undefined)
  assert.deepEqual(sent, [])
})

test('activity clocks survive steering, switch views and stop for approvals, idle and offline', async () => {
  const { room, render } = fixture()
  const claude = room.events('claude'),
    codex = room.events('codex')
  claude.show('status', 'working')
  codex.show('status', 'working')
  const start = Date.now() - 65000
  room.startedAt.claude = start
  claude.show('status', 'working')
  assert.equal(room.startedAt.claude, start)
  const chat = render(120, 36)
  assert.match(chat, /working 1:05/)
  assert.match(chat, /working 0:00/)
  room.view = 'board'
  assert.match(render(120, 36), /working 1:05/)
  assert.match(render(36, 14), /1:05/)
  const approval = claude.approve('test', new AbortController().signal)
  const waiting = render(120, 36)
  assert.match(waiting, /Ⅱ approval/)
  assert.doesNotMatch(waiting, /working 1:05/)
  room.queue[0].resolve(false)
  await approval
  claude.show('status', 'idle')
  codex.show('status', 'offline')
  assert.deepEqual(room.startedAt, {})
  room.view = 'chat'
  claude.worker!({ id: 'helper', status: 'running' })
  assert.match(render(120, 36), /background 0:/)
  claude.worker!({ id: 'helper', status: 'done' })
  assert.doesNotMatch(render(120, 36), /background|working [0-9]/)
})

test('decision buttons follow the owner and reviewer at every layout width', async () => {
  const { room, render } = fixture()
  const { decisionHit } = await import('../src/decision.js')
  const task = (room.tasks[0] = {
    id: 'abcd1234',
    owner: 'codex',
    description: 'Parser',
    status: 'blocked',
    rounds: 2,
    note: 'Check tests',
  } as Room['tasks'][number])
  for (const width of [36, 60, 75, 76, 80, 109, 110, 160]) {
    for (const height of [14, 20, 30]) {
      const lines = render(width, height).split('\n')
      const row = height - 6
      for (const [choice, word] of [
        ['approve', 'Accept Codex'],
        ['revise', 'Request'],
        ['custom', 'instructions'],
      ]) {
        const y = lines.findIndex((l) => l.includes(word))
        assert(y >= 0, word + ' ' + width + 'x' + height)
        if (choice === 'revise') assert.match(lines[y], /Claude’s/)
        const x = lines[y].indexOf(word) + 1
        assert.equal(decisionHit('\x1b[<0;' + x + ';' + (y + 1) + 'M', width, row, task)?.choice, choice)
      }
    }
  }
})

test('compaction activity survives steering, stays per agent and clears at idle', () => {
  const { room, render } = fixture()
  const c = room.events('claude')
  c.show('status', 'working')
  c.compacting!(true)
  room.events('codex').show('status', 'working')
  c.show('status', 'working')
  assert.match(render(132, 30), /Compacting \(bathroom break\).*working/)
  for (const w of [36, 48, 64, 80]) assert.match(render(w, 24), /Compacting/)
  c.show('status', 'idle')
  assert.doesNotMatch(render(), /Compacting/)
})
