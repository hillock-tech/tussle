import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startMessaging } from '../src/messaging.js'
import type { Adapter } from '../src/agent.js'
import { collaborate } from '../src/collaboration.js'
import { Store } from '../src/store.js'
import { Room } from '../src/ui.js'
import { all, agents, type Agent } from '../src/profile.js'
import { Tasks } from '../src/tasks.js'

const id = (i: number) => '00000002-0000-4000-8000-' + String(i).padStart(12, '0')

// Bulk-load history so setup doesn't benchmark thousands of full-board writes.
function seed(db: DatabaseSync, size: number, members: readonly Agent[]) {
  db.exec('CREATE TABLE tasks(id TEXT PRIMARY KEY,session TEXT,owner TEXT,description TEXT,status TEXT)')
  db.exec(`CREATE TABLE task_events(task TEXT,actor TEXT,action TEXT,note TEXT,rounds INTEGER,time TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE task_details(task TEXT PRIMARY KEY,data TEXT)`)
  const card = db.prepare("INSERT INTO tasks(id,session,owner,description,status) VALUES(?,'fixture',?,?,?)")
  const event = db.prepare("INSERT INTO task_events VALUES(?,?,?,?,0,'2026-01-01 00:00:00')")
  const detail = db.prepare('INSERT INTO task_details VALUES(?,?)')
  db.exec('BEGIN')
  for (let i = 0; i < size; i++) {
    const done = i >= 5
    const owner = members[i % members.length]
    card.run(id(i), owner, 'Check synthetic fixture ' + i, done ? 'complete' : 'claimed')
    event.run(id(i), owner, done ? 'complete' : 'claim', done ? 'Verified fixture' : '')
    detail.run(
      id(i),
      JSON.stringify({
        criteria: ['Verify output'],
        checked: done ? [1] : [],
        state: 'working',
        dependencies: i === 1 ? [id(0)] : [],
        artifacts: [],
      }),
    )
  }
  db.exec('COMMIT')
}

async function connect(tasks: Tasks, members: readonly Agent[]) {
  let peer = false
  const server = await startMessaging(
    {
      tools: tasks.tools,
      context: () => '',
      recordDecision: () => assert.fail(),
      approveWrite: async () => false,
      onMessage: () => assert.fail(),
      isPeerTurn: () => peer,
    },
    members,
  )
  const clients = new Map<Agent, Client>()
  async function close() {
    await Promise.all([...clients.values()].map((client) => client.close()))
    await server.stop()
  }
  try {
    for (const agent of members) {
      const { url, token } = server.connections[agent]
      const client = new Client({ name: 'fixture', version: '1' })
      clients.set(agent, client)
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: 'Bearer ' + token } },
        }),
      )
    }
    const schema = (await clients.get('claude')!.listTools()).tools.find((t) => t.name === 'list_tasks')
    assert.ok(schema)
    return {
      schema,
      close,
      async read(agent: Agent, peerTurn: boolean, args: Record<string, unknown>) {
        peer = peerTurn
        const result = await clients.get(agent)!.callTool({ name: 'list_tasks', arguments: args })
        const text = (result.content as { text: string }[])[0].text
        assert.ok(!result.isError, text)
        return text
      },
    }
  } catch (e) {
    await close()
    throw e
  }
}

type Card = { id: string; status: string; action?: string; details?: { artifacts: { ref: string }[] } }
type Page = { snapshot?: boolean; revision: number; changes: Card[]; removed?: string[]; next: string | null }

async function run(t: TestContext, size: number, members: readonly Agent[], scoped: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'board-cost-'))
  const path = join(dir, 'board.db')
  let db = new DatabaseSync(path)
  let connection: Awaited<ReturnType<typeof connect>> | undefined
  const stats = {
    size,
    agents: members.length,
    scoped,
    requests: 0,
    requestBytes: 0,
    schemaBytes: 0,
    directBytes: 0,
    peerBytes: 0,
    emptyReads: 0,
    detailReads: 0,
    extraPages: 0,
    recoverySnapshots: 0,
    retries: 0,
    duplicateDeliveries: 0,
    turns: { initial: 0, review: 0, revision: 0, completion: 0 },
    firstActionMs: null as number | null,
    elapsedMs: 0,
    providerTokens: null,
  }
  let start = performance.now()
  try {
    seed(db, size, members)
    start = performance.now()
    let tasks = new Tasks(db, 'fixture', () => assert.fail())
    async function restart() {
      if (connection) {
        await connection.close()
        db.close()
        db = new DatabaseSync(path)
        tasks = new Tasks(db, 'fixture', () => assert.fail())
      }
      connection = await connect(tasks, members)
      const schema = scoped
        ? connection.schema
        : {
            name: 'list_tasks',
            description: 'List tasks, owners, status and latest review notes.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          }
      stats.schemaBytes += members.length * Buffer.byteLength(JSON.stringify(schema))
    }
    await restart()
    const views = new Map<string, { revision: number; cards: Map<string, Card> }>()
    async function read(agent: Agent, peer: boolean, retry = false) {
      const key = agent + peer
      const previous = views.get(key)
      const cards = new Map(scoped ? previous?.cards : undefined)
      async function call(args: Record<string, unknown>) {
        const text = await connection!.read(agent, peer, args)
        stats.requests++
        stats.requestBytes += Buffer.byteLength(JSON.stringify({ name: 'list_tasks', arguments: args }))
        stats[peer ? 'peerBytes' : 'directBytes'] += Buffer.byteLength(text)
        if (!peer) assert.doesNotMatch(text, /synthetic fixture|Verified fixture|Verify output|mix-v/)
        return JSON.parse(text)
      }
      let revision = 0
      if (scoped) {
        let cursor: string | null = null
        do {
          if (cursor) {
            stats.extraPages++
            assert.ok(stats.extraPages < 100, 'pagination failed to terminate')
          }
          const page: Page = await call({
            version: 1,
            limit: 1,
            ...(cursor ? { cursor } : previous ? { since: previous.revision } : {}),
          })
          if (!cursor && page.snapshot) cards.clear()
          if (!page.changes.length && !page.removed?.length) stats.emptyReads++
          for (const card of page.changes) {
            if (retry) stats.duplicateDeliveries++
            cards.set(card.id, card)
          }
          for (const removed of page.removed ?? []) cards.delete(removed)
          revision = page.revision
          cursor = page.next
        } while (cursor)
      } else {
        const rows: Card[] = await call({})
        assert.equal(rows.length, size)
        if (!rows.length) stats.emptyReads++
        if (retry) stats.duplicateDeliveries += rows.length
        for (const row of rows) cards.set(row.id, row)
      }
      if (retry) {
        stats.retries++
        assert.deepEqual(cards, previous!.cards)
      }
      views.set(key, { revision, cards })
      return {
        cards,
        async evidence() {
          if (!scoped) return cards.get(id(0))!
          stats.detailReads++
          return (await call({ version: 1, ids: [id(0)] })).tasks[0] as Card
        },
      }
    }

    async function snapshot() {
      for (const agent of members) {
        for (const peer of [false, true]) {
          await read(agent, peer)
          await read(agent, peer, true)
        }
      }
    }
    stats.turns.initial = members.length
    await snapshot()
    if (size) {
      const owner = 'claude'
      const reviewer = 'codex'
      const focus = id(0)
      assert.equal(views.get(owner + false)!.cards.get(focus)?.status, 'claimed')
      stats.firstActionMs = Math.round(performance.now() - start)
      for (const ref of ['mix-v1', 'mix-v2']) {
        tasks.update(owner, focus, 'submit', 'Check the mix at 0:42', {
          checked: [1],
          artifact: { kind: 'audio', ref },
        })
        stats.turns.review++
        const review = await read(reviewer, true)
        assert.equal(review.cards.get(focus)?.status, 'review')
        const evidence = await review.evidence()
        assert.equal(evidence.details!.artifacts.at(-1)?.ref, ref)
        if (ref === 'mix-v1') {
          tasks.update(reviewer, focus, 'request_changes', 'Reduce the bass at 0:42')
          stats.turns.revision++
          assert.equal((await read(owner, true)).cards.get(focus)?.status, 'changes')
        } else {
          tasks.update(reviewer, focus, 'approve', 'Second mix verified', undefined, {
            submission: 2,
            refs: [{ kind: 'audio', ref }],
          })
          stats.turns.completion++
          assert.equal((await read(owner, true)).cards.get(focus)?.status, 'approved')
        }
      }
      tasks.update(owner, focus, 'complete', 'Second mix delivered')
      for (const agent of members) {
        await read(agent, true)
        await read(agent, false)
      }
    }
    const before = new Map(views)
    views.clear()
    await restart()
    await snapshot()
    stats.recoverySnapshots = members.length * 2
    for (const agent of members) {
      for (const peer of [false, true]) {
        assert.deepEqual(views.get(agent + peer)!.cards, before.get(agent + peer)!.cards)
      }
    }
    if (size) {
      assert.equal(tasks.list().find((t) => t.id === id(0))?.status, 'complete')
      const actions = tasks.history(id(0)).map((e) => e.action)
      assert.deepEqual(actions, ['claim', 'submit', 'request_changes', 'submit', 'approve', 'complete'])
    }
    stats.elapsedMs = Math.round(performance.now() - start)
    const bytes = stats.directBytes + stats.peerBytes + stats.requestBytes + stats.schemaBytes
    return { ...stats, bytes, estimatedTokens: Math.ceil(bytes / 4), outcome: size ? 'verified' : 'idle' }
  } catch (error) {
    t.diagnostic(
      JSON.stringify({ ...stats, elapsedMs: Math.round(performance.now() - start), outcome: 'failed' }),
    )
    throw error
  } finally {
    await connection?.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

// Legacy list_tasks text, calls and schema at f425dbe. Pin totals to catch drift in
// the comparison arm (including unintentional legacy response shape changes).
const pinned = [
  [1272, 60831, 590931, 5904531],
  [1908, 85853, 833963, 8332163],
]
const sizes = [0, 10, 100, 1000]
for (const count of [2, 3]) {
  for (const size of sizes) {
    test('board read cost with ' + count + ' agents and ' + size + ' cards', async (t) => {
      const members = all.slice(0, count)
      const baseline = await run(t, size, members, false)
      const scoped = await run(t, size, members, true)
      const savings = 1 - scoped.bytes / baseline.bytes
      t.diagnostic(JSON.stringify({ baseline, scoped, savings }))
      assert.equal(baseline.bytes, pinned[count - 2][sizes.indexOf(size)])
      assert.deepEqual(scoped.turns, baseline.turns)
      assert.equal(scoped.outcome, baseline.outcome)
      if (size) {
        assert.equal(scoped.duplicateDeliveries, 0)
        assert.equal(scoped.detailReads, 2)
        assert.ok(scoped.extraPages > 0)
        assert.ok(scoped.bytes < 30000, 'fixed active set exceeded the board read budget')
      }
      if (size === 1000) assert.ok(savings >= 0.8)
    })
  }
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

// Only the provider is scripted. Use the real session store, room, peer delivery,
// tool permissions and authenticated MCP transport. Every run has a fresh directory.
async function exercise(scoped: boolean, denyReview: boolean) {
  const cwd = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), 'tussle-coordination-'))
  const clients = new Map<Agent, Client>()
  let store: Store | undefined
  let channel: Awaited<ReturnType<typeof collaborate>> | undefined
  const stats = {
    scoped,
    requests: 0,
    schemaBytes: 0,
    requestBytes: 0,
    responseBytes: 0,
    promptBytes: 0,
    turns: { direct: 0, review: 0, reply: 0, reminder: 0 },
    compactions: 0,
    staleCursors: 0,
    evidenceReads: 0,
    denied: 0,
    providerTokens: null,
  }
  try {
    process.chdir(dir)
    store = new Store()
    const pair = { claude: 'fake', codex: 'fake' }
    const setting = { default: 'fake', profiles: { fake: { binary: 'fake', args: [], env: {} } } }
    const session = store.open(pair, { claude: setting, codex: setting, repos: {} })
    const tasks = new Tasks(store.db, session.id, () => assert.fail())
    for (let i = 0; i < 10; i++) {
      const { id } = tasks.create('claude', 'Archived example ' + i)
      tasks.claim('claude', id)
      tasks.update('claude', id, 'submit')
      tasks.update('codex', id, 'approve')
      tasks.update('claude', id, 'complete', 'Reviewed and delivered')
    }
    const room = new Room(session, pair, pair)
    for (const a of agents) {
      room.status[a] = 'idle'
      room.bots[a] = {
        commands: [],
        send: async (text: string) => {
          stats.promptBytes += Buffer.byteLength(text)
          if (text.startsWith('[Tussle board')) stats.turns.reminder++
          else stats.turns.direct++
        },
        sendPeer: async (text: string, from: Agent, refresh?: () => string) => {
          const delivered = refresh?.() ?? text
          stats.promptBytes += Buffer.byteLength(delivered)
          const message = JSON.parse(delivered)
          assert.equal(message.from, from)
          if (message.type === 'review') stats.turns.review++
          else stats.turns.reply++
          room.bots[a].peer = from
        },
        ask: async () => !(denyReview && a === 'codex'),
        discardPeers: () => 0,
      } as unknown as Adapter
    }
    const start = performance.now()
    channel = await collaborate(room, store.db, [])
    for (const a of agents) {
      const { url, token } = channel.connections[a]
      const client = new Client({ name: 'synthetic', version: '1' })
      clients.set(a, client)
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: 'Bearer ' + token } },
        }),
      )
      stats.schemaBytes += bytes((await client.listTools()).tools)
    }
    async function invoke(a: Agent, name: string, args: Record<string, unknown>) {
      const request = { name, arguments: args }
      stats.requests++
      stats.requestBytes += bytes(request)
      const result = await clients.get(a)!.callTool(request)
      stats.responseBytes += bytes(result.content)
      const text = (result.content as { text: string }[])[0].text
      if (result.isError) {
        if (text === 'Denied') stats.denied++
        throw Error(text)
      }
      return result.content as { text: string }[]
    }
    async function call(a: Agent, name: string, args: Record<string, unknown> = {}) {
      return JSON.parse((await invoke(a, name, args))[0].text)
    }
    room.send('Check the synthetic mix', 'claude')
    await call('claude', 'get_context')
    const { id } = await call('claude', 'create_task', {
      description: 'Check synthetic mix',
      criteria: ['Verify the mix at 0:42'],
    })
    const firstActionMs = Math.round(performance.now() - start)
    await call('claude', 'claim_task', { id })
    await call('claude', 'update_task', {
      id,
      action: 'submit',
      report: {
        artifact: { kind: 'audio', ref: 'mix-v2' },
        checked: [1],
      },
    })
    const { id: request } = await call('claude', 'send_message', {
      type: 'review',
      taskId: id,
      text: 'Verify mix-v2 at 0:42',
    })
    assert.equal(stats.turns.review, 1)
    let previousRevision: number | undefined
    const snapshot = async () => {
      const context = await call('codex', 'get_context')
      assert.equal(context.agent, 'codex')
      const board = await call('codex', 'list_tasks', scoped ? { version: 1 } : {})
      if (scoped) {
        assert.equal(board.snapshot, true)
        assert.ok(Number.isInteger(board.revision))
        previousRevision = board.revision
      }
      const cards = scoped ? board.changes : board
      const review = cards.find((c: { status: string }) => c.status === 'review')
      assert.equal(review.id, id)
      if (scoped) assert.equal(review.action, 'review')
      return scoped ? (await call('codex', 'list_tasks', { version: 1, ids: [review.id] })).tasks[0] : review
    }
    await snapshot()
    const stale = scoped
      ? (await call('codex', 'list_tasks', { version: 1, scope: 'all', limit: 1 })).next
      : undefined
    if (scoped) {
      // A saved wider-board cursor cannot continue the reviewer's personal view.
      assert.ok(stale)
      await assert.rejects(
        call('codex', 'list_tasks', { version: 1, scope: 'mine', cursor: stale }),
        /fresh snapshot/,
      )
      stats.staleCursors++
    }
    const events = room.events('codex')
    events.compacting!(true)
    stats.compactions++
    events.compacting!(false)
    if (scoped) {
      // Even a matching scope cannot resume an unfinished page after memory loss.
      await assert.rejects(
        call('codex', 'list_tasks', { version: 1, scope: 'all', cursor: stale }),
        /fresh snapshot/i,
      )
      stats.staleCursors++
      await assert.rejects(
        call('codex', 'list_tasks', { version: 1, since: previousRevision }),
        /fresh snapshot/i,
      )
    }
    // Rebuild using only a new snapshot. A prior revision cannot establish memory.
    const recovered = await snapshot()
    assert.deepEqual(recovered.details.criteria, ['Verify the mix at 0:42'])
    assert.deepEqual(recovered.details.artifacts, [{ kind: 'audio', ref: 'mix-v2' }])
    const owner = room.events('claude')
    owner.log('tool', { type: 'tool_use', id: 'mix', name: 'mcp__audio__inspect' })
    owner.log('tool result', { type: 'tool_result', tool_use_id: 'mix', content: 'mix-v2 at 0:42 verified' })
    const [artifact] = await call('claude', 'share_artifact')
    await call('claude', 'share_artifact', { id: artifact.id })
    const evidence = await invoke('codex', 'read_artifact', { id: artifact.id })
    assert.equal(evidence[1].text, 'mix-v2 at 0:42 verified')
    stats.evidenceReads++
    const approve = () =>
      call('codex', 'update_task', { id: recovered.id, action: 'approve', note: 'Verified mix-v2' })
    if (denyReview) {
      await assert.rejects(approve, /^Error: Denied$/)
      assert.equal(stats.denied, 1)
      assert.equal(tasks.list().find((t) => t.id === id)?.status, 'review')
    } else {
      await approve()
      await call('codex', 'send_message', {
        type: 'reply',
        replyTo: request,
        taskId: id,
        text: 'Verified mix-v2 at 0:42',
      })
      assert.equal(stats.turns.reply, 1)
      const board = await call('claude', 'list_tasks', scoped ? { version: 1 } : {})
      const card = (scoped ? board.changes : board).find((c: { id: string }) => c.id === id)
      assert.equal(card.status, 'approved')
      await call('claude', 'update_task', { id, action: 'complete', note: 'Second mix verified' })
      assert.deepEqual(
        tasks.history(id).map((e) => e.action),
        ['create', 'claim', 'submit', 'approve', 'complete'],
      )
    }
    assert.equal(stats.turns.direct, 1)
    assert.equal(stats.turns.review, 1)
    assert.equal(stats.turns.reply, denyReview ? 0 : 1)
    const total = stats.schemaBytes + stats.requestBytes + stats.responseBytes + stats.promptBytes
    return {
      ...stats,
      outcome: denyReview ? 'denied' : 'verified',
      total,
      firstActionMs,
      elapsedMs: Math.round(performance.now() - start),
    }
  } finally {
    await Promise.all([...clients.values()].map((client) => client.close()))
    await channel?.stop()
    store?.db.close()
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
}

test('coordination cost per verified goal includes denied work and recovery', async (t) => {
  async function measure(scoped: boolean) {
    const runs = [await exercise(scoped, false), await exercise(scoped, true)]
    const successes = runs.filter((r) => r.outcome === 'verified').length
    assert.equal(successes, 1)
    t.diagnostic(
      JSON.stringify({
        runs,
        failedRuns: runs.length - successes,
        completionRate: successes / runs.length,
        estimatedTokensPerSuccess: Math.ceil(runs.reduce((sum, r) => sum + r.total, 0) / (4 * successes)),
      }),
    )
    return runs.map(({ outcome, turns, denied, evidenceReads, compactions }) => ({
      outcome,
      turns,
      denied,
      evidenceReads,
      compactions,
    }))
  }
  assert.deepEqual(await measure(true), await measure(false))
})

// Fault injection runs outside the byte comparison so the pinned workload stays fixed.
test('lost and duplicate pages converge after a concurrent claim across all board sizes', async () => {
  for (const count of [2, 3]) {
    const members = all.slice(0, count)
    for (const size of sizes) {
      const db = new DatabaseSync(':memory:')
      let connection: Awaited<ReturnType<typeof connect>> | undefined
      try {
        seed(db, size, members)
        const tasks = new Tasks(db, 'fixture', () => assert.fail())
        const server = await connect(tasks, members)
        connection = server
        const readers = members.flatMap((agent) =>
          [false, true].map((peer) => {
            const cards = new Map<string, Card>()
            async function read(args: Record<string, unknown> = {}): Promise<Page> {
              const text = await server.read(agent, peer, { version: 1, ...args })
              if (!peer) assert.doesNotMatch(text, /private example|synthetic fixture/)
              return JSON.parse(text)
            }
            function apply(page: Page) {
              for (const card of page.changes) cards.set(card.id, card)
              for (const id of page.removed ?? []) cards.delete(id)
            }
            return { agent, cards, read, apply }
          }),
        )
        const base = tasks.revision()
        for (const reader of readers) reader.apply(await reader.read())
        const first = tasks.create('claude', 'private example one')
        const second = tasks.create('claude', 'private example two')
        const high = tasks.revision()
        const retries = []
        for (const reader of readers) {
          const page = await reader.read({ since: base, limit: 1 })
          assert.ok(page.next)
          assert.equal(page.changes[0].id, first.id)
          reader.apply(page)
          const cursor = page.next
          await reader.read({ cursor }) // Lost after the server returned it.
          retries.push({ reader, cursor })
        }
        tasks.claim('claude', first.id)
        for (const { reader, cursor } of retries) {
          const retry = await reader.read({ cursor })
          assert.equal(retry.revision, high)
          assert.equal(retry.next, null)
          assert.deepEqual(
            retry.changes.map((c) => c.id),
            [second.id],
          )
          reader.apply(retry)
          const duplicate = await reader.read({ cursor })
          assert.deepEqual(duplicate, retry)
          reader.apply(duplicate)
          // Advance only after the missing page has arrived.
          reader.apply(await reader.read({ since: retry.revision }))
          assert.equal(reader.cards.get(first.id)?.status, reader.agent === 'claude' ? 'claimed' : undefined)
          assert.equal(reader.cards.get(second.id)?.action, 'claim')
          const fresh = await reader.read()
          assert.equal(fresh.next, null)
          assert.deepEqual(reader.cards, new Map(fresh.changes.map((c) => [c.id, c])))
        }
      } finally {
        await connection?.close()
        db.close()
      }
    }
  }
})
