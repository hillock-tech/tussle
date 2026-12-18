import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Tasks } from '../src/tasks.js'
import { Work, files, phase, insights } from '../src/work.js'
import { Room } from '../src/ui.js'
import { collaborate } from '../src/collaboration.js'
import { agents, enlist, type Agent } from '../src/profile.js'
import type { Adapter } from '../src/agent.js'
import { createElement } from 'react'
import { renderToString } from 'ink'
import { stripVTControlCharacters } from 'node:util'
import { Kanban } from '../src/kanban.js'

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  db.exec(
    'CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT); CREATE TABLE decisions(id TEXT PRIMARY KEY,session TEXT,text TEXT);',
  )
  const root = mkdtempSync(join(tmpdir(), 'tussle-work-'))
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const tasks = new Tasks(db, 'test', () => {})
  const paths = { claude: root, codex: root }
  const room = new Room(
    { id: 'test', paths, history: () => [], record() {} } as unknown as Room['session'],
    paths,
    paths,
  )
  const work = (room.work = new Work(db, 'test', [files(paths)]))
  return { db, root, tasks, room, work }
}

test('a research dependency, document review and completion remain separate across resume', (t) => {
  const { db, tasks, work } = fixture(t)
  const research = tasks.create('codex', 'Compare survey sources', ['Cross-check dates'])
  const doc = tasks.create(
    'claude',
    'Draft onboarding guide',
    ['Write draft', 'Send to editors'],
    [research.id],
  )
  assert.throws(
    () => new Tasks(db, 'other', () => {}).create('claude', 'Write guide', [], [research.id]),
    /dependency/,
  )
  tasks.claim('claude', doc.id)
  const report = { artifact: { kind: 'document', ref: 'Google Docs · Draft 14' }, checked: [1] }
  tasks.update('claude', doc.id, 'progress', 'Draft ready', report)
  assert.throws(() => tasks.update('codex', doc.id, 'progress', 'Attempt', report), /owner/)
  assert.throws(
    () => tasks.update('claude', doc.id, 'progress', 'Bad criterion', { checked: [3] }),
    /criterion/,
  )
  assert.throws(() => tasks.update('claude', doc.id, 'complete', 'Sent'), /approval/)
  tasks.update('claude', doc.id, 'submit')
  tasks.update('codex', doc.id, 'request_changes', 'Update the dates')
  const revision = tasks.update('claude', doc.id, 'progress', 'Checking dates', report)
  assert.equal(phase(revision, tasks.list(), work), 'Waiting')
  tasks.update('claude', doc.id, 'submit')
  tasks.update('codex', doc.id, 'approve')
  assert.throws(() => tasks.update('claude', doc.id, 'complete', 'Sent'), /dependencies/)
  tasks.claim('codex', research.id)
  tasks.update('codex', research.id, 'progress', 'Checked', {
    checked: [1],
    artifact: { kind: 'source', ref: 'Quarterly report' },
  })
  tasks.update('codex', research.id, 'submit')
  tasks.update('claude', research.id, 'approve')
  tasks.update('codex', research.id, 'complete', 'Dates confirmed')
  const resumed = new Tasks(db, 'test', () => {})
  assert.equal(resumed.list()[1].status, 'approved')
  assert.equal(resumed.list()[1].details!.artifacts.length, 1)
  assert.throws(() => resumed.update('claude', doc.id, 'complete', 'Sent'), /criteria/)
  assert.match(insights(resumed.list(), work)[0].reason, /Criteria/)
  resumed.update('claude', doc.id, 'progress', 'Distributed', { checked: [1, 2] })
  assert.equal(resumed.update('claude', doc.id, 'complete', 'Editor received the guide').status, 'complete')
  assert.equal(insights(resumed.list(), work).length, 0)
})

test('automatic cards group a turn, respect explicit focus and never imply completion', (t) => {
  const { tasks, work } = fixture(t)
  work.autoTrack(tasks)
  work.observe('claude', 'tool', { name: 'mcp__tussle__list_tasks' })
  work.observe('antigravity', 'tool', { name: 'call_mcp_tool', rawInput: { ServerName: 'tussle' } })
  assert.equal(tasks.list().length, 0)
  work.observe('claude', 'tool', { name: 'Read', input: 'private' })
  work.observe('claude', 'diff', 'private')
  work.observe('codex', 'tool', { type: 'commandExecution' })
  const cards = tasks.list()
  assert.deepEqual(cards.map((t) => t.owner), ['claude', 'codex'])
  assert(!JSON.stringify(cards).includes('private'))
  assert.equal(work.summary(cards[0]).count, 2)
  assert.equal(phase(cards[0], cards, work), 'Working')
  assert.throws(() => tasks.update('claude', cards[0].id, 'complete', 'Done'), /approval/)
  work.idle('claude')
  assert.equal(phase(tasks.list()[0], tasks.list(), work), 'Recorded')
  assert.deepEqual(insights(cards, work, Date.now() + 3600000), [])
  work.observe('claude', 'tool', { name: 'Write' })
  const task = tasks.create('claude', 'Selected task')
  tasks.claim('claude', task.id)
  work.focus('claude', task.id)
  assert.equal(work.observe('claude', 'tool', { name: 'Read' })!.task, task.id)
  assert.equal(tasks.list().length, 4)
  assert.equal(work.untracked().length, 0)
  tasks.update('codex', cards[1].id, 'submit')
  work.idle('codex')
  assert.equal(insights(tasks.list(), work)[0].reason, 'Review pending')
})

test('one shared prompt gets one card until the last participant finishes', (t) => {
  const { tasks, work } = fixture(t)
  work.autoTrack(tasks)
  work.begin(['claude', 'codex'], 'Check the guide\nprivate detail')
  work.observe('claude', 'tool', { name: 'Read' })
  work.idle('claude')
  assert.equal(tasks.list()[0].status, 'claimed')
  work.observe('codex', 'tool', { name: 'Write' })
  work.idle('codex')
  const cards = tasks.list()
  assert.equal(cards.length, 1)
  assert.equal(cards[0].description, 'Check the guide')
  assert.equal(cards[0].status, 'recorded')
  assert.equal(work.summary(cards[0]).count, 2)
  work.begin(['claude'], 'Check the guide')
  const id = work.observe('claude', 'tool', { name: 'Read' })!.task!
  tasks.update('claude', id, 'progress', 'Taking ownership')
  work.idle('claude')
  assert.equal(tasks.list()[1].status, 'claimed')
  work.begin(['codex'], 'token=supersecret')
  work.observe('codex', 'tool', { name: 'Read' })
  assert.equal(tasks.list()[2].description, 'Session activity')
})

test('resuming automatically cards old activity once and shows new cards immediately', async (t) => {
  const { db, tasks, work, room } = fixture(t)
  work.observe('codex', 'tool', { type: 'commandExecution' })
  work.idle('codex')
  work.observe('codex', 'diff', 'private')
  const other = new Work(db, 'other')
  other.observe('claude', 'tool', { name: 'Read' })
  for (const a of agents) room.bots[a] = { discardPeers: () => 0 } as unknown as Adapter
  const server = await collaborate(room, db)
  try {
    assert.equal(room.tasks.length, 1)
    const card = room.tasks[0]
    assert.equal(card.status, 'recorded')
    assert.equal(room.work!.summary(card).count, 2)
    assert.equal(room.work!.active.codex, undefined)
    work.autoTrack(tasks)
    assert.equal(tasks.list().length, 1)
    assert.equal(tasks.history(card.id).length, 1)
    room.events('claude').log('tool', { name: 'Write' })
    assert.equal(room.tasks.length, 2)
    assert.equal(new Work(db, 'test').untracked().length, 0)
    assert.equal(new Work(db, 'other').untracked().length, 1)
  } finally {
    await server.stop()
  }
})

test('untracked activity only raises attention while the agent owns unfinished work', (t) => {
  const { tasks, work } = fixture(t)
  const untracked = () => insights(tasks.list(), work).filter((i) => /untracked/.test(i.reason))
  work.observe('claude', 'tool', { name: 'Bash' })
  assert.equal(untracked().length, 0, 'no tasks at all')
  const { id } = tasks.create('claude', 'Fix it', ['done'])
  tasks.claim('claude', id)
  assert.equal(untracked().length, 1, 'owns a claimed task')
  assert.equal(untracked()[0].agent, 'claude')
  tasks.update('claude', id, 'progress', undefined, { checked: [1] })
  tasks.update('claude', id, 'submit')
  assert.equal(untracked().length, 0, 'task is with the reviewer')
  tasks.update('codex', id, 'approve')
  assert.equal(untracked().length, 1, 'approved but not yet complete')
  tasks.update('claude', id, 'complete', 'Shipped')
  assert.equal(untracked().length, 0, 'every task complete')
})

test('only explicit links assign work, with persisted observations and independent providers', (t) => {
  const { db, root, tasks, work, room } = fixture(t)
  const { id } = tasks.create('claude', 'Plan a vacation', ['Compare routes'])
  tasks.claim('claude', id)
  assert(!work.observe('claude', 'tool', { name: 'mcp__tussle__list_tasks' }))
  assert(!work.observe('codex', 'tool', { type: 'mcpToolCall', server: 'tussle' }))
  const r = work.observe('claude', 'tool', { name: 'mcp__maps__lookup', input: { secret: 'never store' } })!
  assert(!JSON.stringify(r).includes('never store'))
  assert.throws(() => work.attach(r.id, tasks.list()[0], 'codex'))
  work.attach(r.id, tasks.list()[0], 'claude')
  work.focus('claude', id)
  work.observe('claude', 'tool', { name: 'Write' })
  work.idle('claude')
  work.observe('claude', 'diff', 'private content')
  const resumed = new Work(db, 'test')
  assert.equal(resumed.untracked().length, 1)
  assert.equal(resumed.summary(tasks.list()[0]).count, 2)
  assert.equal(new Work(db, 'other').records.length, 0)
  writeFileSync(join(root, 'trip.md'), 'draft')
  symlinkSync(root, join(root, 'alias'))
  for (const ref of ['trip.md', 'alias/trip.md', '../trip.md'])
    tasks.update('claude', id, 'progress', 'Draft', { artifact: { kind: 'file', ref } })
  tasks.update('claude', id, 'progress', 'Waiting on travel dates', {
    state: 'waiting',
    artifact: { kind: 'doc', ref: 'Map' },
  })
  room.tasks = tasks.list()
  work.verify(room.tasks)
  assert.equal(work.evidence.get(id)!.length, 1)
  assert.match(work.evidence.get(id)![0].fact, /File present/)
  const custom = new Work(db, 'test', [
    { name: 'Mock docs', check: (k) => (k === 'doc' ? 'Shared with editor' : undefined) },
  ])
  custom.verify(room.tasks)
  assert.equal(custom.evidence.get(id)![0].source, 'Mock docs')
  assert.equal(tasks.list()[0].status, 'claimed')
  const frame = () =>
    stripVTControlCharacters(
      renderToString(createElement(Kanban, { room, nav: room.nav, width: 130, rows: 34, exit: false }), {
        columns: 130,
      }),
    )
  room.nav.open(room)
  room.nav.input(room, '\r', 34, 130)
  assert.match(frame(), /REPORTED · Waiting[\s\S]*OBSERVED · 2 events[\s\S]*VERIFIED · Workspace/)
  room.nav.input(room, 'u', 34, 130)
  assert.match(frame(), /UNTRACKED ACTIVITY[\s\S]*Diff received/)
  tasks.update('claude', id, 'progress', 'Paused', { state: 'paused' })
  assert.equal(phase(tasks.list()[0], tasks.list(), work), 'Paused')
  tasks.update('claude', id, 'progress', 'Working')
  assert(insights(tasks.list(), work, Date.now() + 16 * 60000).some((i) => i.reason.includes('15m')))
})

test('idle review reminder is targeted, bounded and cancelled by pause and interrupt', async (t) => {
  const { db, room } = fixture(t)
  const prompts: string[] = []
  for (const a of agents) {
    room.status[a] = 'idle'
    room.bots[a] = {
      discardPeers: () => 0,
      send: async (text: string) => {
        prompts.push(a + ' ' + text)
      },
    } as unknown as Adapter
  }
  const server = await collaborate(room, db)
  try {
    const call = async (a: Agent, name: string, args: object) => {
      const { url, token } = server.connections[a]
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      const { result } = (await res.json()) as any
      assert(!result.isError, result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const submit = async () => {
      const { id } = await call('claude', 'create_task', {
        description: 'Private draft topic',
        criteria: ['Received feedback'],
      })
      await call('claude', 'claim_task', { id })
      room.events('claude').log('tool', { name: 'mcp__docs__update' })
      assert.equal(room.work!.summary(room.tasks.at(-1)!).count, 1)
      await call('claude', 'update_task', { id, action: 'submit' })
      return id
    }
    const id = await submit()
    t.mock.timers.tick(15000)
    assert.equal(prompts.length, 1)
    assert.match(prompts[0], /^codex .*Review pending/)
    assert(prompts[0].includes(id))
    assert(!prompts[0].includes('Private draft topic'))
    assert.equal(room.work!.active.codex, id)
    room.events('codex').log('tool', { type: 'commandExecution', command: 'git diff -- private' })
    assert.equal(room.tasks.length, 1)
    assert.match(room.work!.current('codex').reason!, /Board · Review pending/)
    room.work!.idle('codex')
    const second = await submit()
    t.mock.timers.tick(30000)
    assert.equal(prompts.length, 2)
    assert(prompts[1].includes(second))
    assert(!prompts[1].includes(id))
    room.collaboration!.resetReminders!()
    await submit()
    room.collaboration!.command('/bell')
    t.mock.timers.tick(15000)
    room.collaboration!.command('/resume')
    await submit()
    room.collaboration!.cancel()
    t.mock.timers.tick(15000)
    assert.equal(prompts.length, 2)
  } finally {
    t.mock.timers.reset()
    await server.stop()
  }
})

test('turning a reviewer off wakes the next reviewer even after its own reminder fired', async (t) => {
  enlist(['claude', 'codex', 'antigravity'])
  t.after(() => enlist(['claude', 'codex']))
  const { db, room } = fixture(t)
  const prompts: string[] = []
  for (const a of agents) {
    room.status[a] = 'idle'
    room.bots[a] = {
      discardPeers: () => 0,
      send: async (text: string) => {
        prompts.push(a + ' ' + text)
      },
    } as unknown as Adapter
  }
  const server = await collaborate(room, db)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const call = async (a: Agent, name: string, args: object) => {
      const { url, token } = server.connections[a]
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })
      const { result } = (await res.json()) as any
      assert(!result.isError, result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
    const { id } = await call('claude', 'create_task', { description: 'Ship toggles' })
    await call('claude', 'claim_task', { id })
    await call('claude', 'update_task', { id, action: 'submit' })
    t.mock.timers.tick(15000)
    assert.match(prompts.at(-1)!, /^codex .*Review pending/)
    const before = [...agents]
    enlist(['claude', 'antigravity'])
    room.collaboration!.release!('codex', before)
    t.mock.timers.tick(15000)
    assert.match(prompts.at(-1)!, /^antigravity .*Review pending/)
  } finally {
    t.mock.timers.reset()
    await server.stop()
  }
})

test('review activity follows the card across resume, without leaking arguments or changing ownership', (t) => {
  const { tasks, work, room, db } = fixture(t)
  for (const a of agents) room.bots[a] = {} as Adapter
  work.autoTrack(tasks)
  const { id } = tasks.create('claude', 'Fix keyboard')
  tasks.claim('claude', id)
  const card = tasks.update('claude', id, 'submit')
  work.followup('codex', 'Review from @claude', card)
  work.observe('codex', 'tool', { type: 'commandExecution', command: "/bin/zsh -lc 'git diff private'" })
  work.observe('codex', 'tool', { type: 'commandExecution', command: 'npm test -- private' })
  room.tasks = tasks.list()
  assert.equal(room.tasks.length, 1)
  assert.equal(room.tasks[0].owner, 'claude')
  assert.equal(work.current('codex').record?.task, id)
  const frame = (width = 130) => stripVTControlCharacters(
    renderToString(createElement(Kanban, { room, nav: room.nav, width, rows: 34, exit: false }), {
      columns: width,
    }),
  )
  room.nav.open(room)
  assert.match(frame(), /#01  Review from @claude · Fix keyboard/)
  room.nav.input(room, '\r', 34, 130)
  assert.match(frame(), /LIVE +@codex · Review from @claude/)
  work.idle('codex')
  work.observe('claude', 'tool', { name: 'Bash', input: { command: 'rg private' } })
  work.idle('claude')
  room.work = new Work(db, 'test')
  room.tasks = tasks.list()
  room.nav.open(room)
  assert.match(frame(), /0 DONE/)
  assert.match(frame(64), /U activity/)
  room.nav.input(room, 'u', 34, 130)
  assert.match(frame(), /Review from @claude · #01 Fix keyboard/)
  assert.match(frame(64), /Review from @claude · #01 Fix keyboard/)
  assert.match(frame(), /Inspect Git changes → Test run · 2 events/)
  assert.match(frame(), /Unlinked · Search files/)
  assert.doesNotMatch(frame(), /private|LIVE/)
  assert.doesNotMatch(JSON.stringify(room.work.records), /private/)
})
