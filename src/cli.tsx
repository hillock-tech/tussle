#!/usr/bin/env node
import { render, type Instance } from 'ink'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import {
  agents,
  all,
  enlist,
  entry,
  members,
  resumeCandidates,
  add,
  config,
  inspect,
  profile,
  redact,
  select,
  type Agent,
  type Pair,
  type Config,
} from './profile.js'
import { Claude } from './claude.js'
import { Codex } from './codex.js'
import { Antigravity } from './antigravity.js'
import { active, minimum } from './roster.js'
import { Store } from './store.js'
import { collaborate } from './collaboration.js'
import { Library, Picker, nativeChoices } from './sessions.js'
import type { Adapter } from './agent.js'
import { applyAppearance } from './settings.js'
import { Room, Screen } from './ui.js'

// Keep every interactive view, including the standalone picker, off the shell buffer.
const terminalOptions = {
  exitOnCtrlC: false,
  incrementalRendering: true,
  alternateScreen: process.env.TERM !== 'dumb' && !process.env.INK_SCREEN_READER,
}

async function main() {
  process.umask(0o077)
  const { values, positionals } = parseArgs({
    options: {
      new: { type: 'boolean' },
      worktree: { type: 'boolean', short: 'w' },
      worktrees: { type: 'boolean' },
      auto: { type: 'boolean' },
      'no-auto': { type: 'boolean' },
      continue: { type: 'boolean', short: 'c' },
      resume: { type: 'boolean' },
      claude: { type: 'string' },
      codex: { type: 'string' },
      antigravity: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  })
  const c = config()
  applyAppearance(c.appearance)
  if (values.help) {
    console.log(
      'tussle [--new | -c | --resume] [--worktree] [--auto | --no-auto] [--claude NAME] [--codex NAME] [--antigravity NAME]\ntussle profiles [add]\nNew sessions share the launch directory. Use --worktree for separate Git branches. Resume keeps the saved workspace.\nAntigravity joins when agy is installed and signed in.\nAuto starts on for every agent and peer turn. Use --no-auto for manual approvals.',
    )
    return
  }
  if (positionals[0] === 'profiles') {
    if (positionals[1] === 'add') {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        await add(c, rl)
      } finally {
        rl.close()
      }
    } else
      for (const a of all)
        for (const name of Object.keys(entry(c, a).profiles)) {
          const p = profile(a, name, c),
            info = inspect(a, p)
          console.log(a, name, p.binary, info.version, info.login || 'No verified plan login')
        }
    return
  }
  if (positionals.length) throw Error('Unknown command. Run tussle --help.')
  if (values.auto && values['no-auto']) throw Error('Choose either --auto or --no-auto.')
  if (!process.stdin.isTTY) throw Error('Open tussle in an interactive terminal.')
  if ([values.new, values.continue, values.resume].filter(Boolean).length > 1)
    throw Error('Choose only one of --new, -c or --resume.')
  const store = new Store()
  // Switching sessions changes the view, never the terminal's screen buffer.
  const app = render(null, terminalOptions)
  try {
    let choice: string | undefined = 'new'
    let notice = ''
    if (values.continue) {
      const saved = store.latest()
      if (saved) {
        const pair = JSON.parse(saved.profiles)
        if (!members(pair).some((a) => values[a] && values[a] !== pair[a]))
          notice = store.resumeProblem(saved, c) ?? ''
        choice = notice ? 'picker' : saved.id
      }
    }
    const permissions = { auto: !values['no-auto'] }
    if (values.resume) choice = 'picker'
    while (choice) {
      if (choice !== 'picker') {
        choice = await run(app, store, c, values, choice, permissions)
        if (choice === 'picker') notice = 'Moved to Trash. Press T to restore.'
        continue
      }
      const selection = Promise.withResolvers<string>()
      app.rerender(
        <Library
          key="library"
          store={store}
          config={c}
          flags={values}
          notice={notice}
          pick={selection.resolve}
          cancel={app.unmount}
        />,
      )
      notice = ''
      choice = await Promise.race([selection.promise, app.waitUntilExit().then(() => undefined)])
    }
  } finally {
    app.cleanup()
    store.db.close()
  }
}
async function run(
  app: Instance,
  store: Store,
  c: Config,
  flags: Partial<Pair> & { worktree?: boolean; worktrees?: boolean },
  choice: string,
  permissions: { auto: boolean },
): Promise<string | undefined> {
  const saved = store.list().find((r) => r.id === choice)
  const prior = saved ? JSON.parse(saved.profiles) : undefined
  // Keep saved members. Older sessions can also opt into the newly available agent.
  const candidates = prior ? resumeCandidates(prior, c.off) : active(all, c.off)
  const { pair, overrides } = select(c, store.profileRoots, { ...prior, ...flags }, undefined, candidates)
  if (prior && members(prior).some((a) => prior[a] !== pair[a])) choice = 'new'
  if (overrides.length) {
    // Release the previous view's raw input listener before readline takes over.
    app.rerender(null)
    await app.waitUntilRenderFlush()
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      if (
        !/^y(es)?$/i.test(
          await rl.question('Override repo settings for ' + overrides.join(', ') + '? [y/N] '),
        )
      )
        return
    } finally {
      rl.close()
    }
  }
  const login = {} as Pair,
    missing: string[] = []
  for (const a of candidates) {
    login[a] = inspect(a, profile(a, pair[a], c)).login
    if (!login[a]) {
      missing.push(a + ' (' + pair[a] + ') needs a verified plan login. API keys are not supported.')
      delete pair[a]
    }
  }
  // Resumed sessions need every saved member. New sessions run without agents that cannot sign in.
  if (missing.length && (members(pair).length < minimum || (prior && members(prior).some((a) => !pair[a]))))
    throw Error(missing[0])
  enlist(members(pair))
  const session = store.open(pair, c, choice, flags.worktree || flags.worktrees)
  const room = new Room(session, pair, login)
  room.auto = permissions.auto
  for (const m of missing)
    room.add('Warning', m.replace('API keys are not supported.', 'Starting without it.'))
  const create = (a: Agent) => {
    const Bot = a === 'claude' ? Claude : a === 'codex' ? Codex : Antigravity
    return new Bot(profile(a, pair[a], c), session.paths[a], room.events(a))
  }
  for (const a of agents) room.bots[a] = create(a)
  const channel = await collaborate(room, store.db)
  const switchView = Promise.withResolvers<string>()
  let next: string | undefined,
    leaving = false,
    pending: Adapter | undefined
  const quit = () => {
    leaving = true
    app.unmount()
  }
  app.rerender(<Screen key={session.id} room={room} quit={quit} />)
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const sig of signals) process.once(sig, quit)
  const back = () => {
    if (!leaving) app.rerender(<Screen key={session.id} room={room} quit={quit} />)
  }
  const report = (e: unknown) => {
    room.add('Error', String(e))
    back()
  }
  const change = (id: string, reopen = false) => {
    if (leaving) return
    if (id === session.id && !reopen) {
      room.session.name = store.list().find((s) => s.id === id)!.name
      back()
      return
    }
    leaving = true
    switchView.resolve(id)
  }
  async function replace(a: Agent, id?: string) {
    const old = room.bots[a]
    const bot = (pending = create(a))
    bot.mcp = channel.connections[a]
    const events = bot.events
    bot.events = {
      save() {},
      show: (...event) => {
        if (room.bots[a] === bot) events.show(...event)
      },
      log() {},
      approve: async () => false,
    }
    try {
      if (id) await bot.resume(id)
      else await bot.start()
      if (leaving) return
      session.replace(a, id)
      await old.stop()
      if (leaving) return
      bot.events = events
      room.bots[a] = bot
      pending = undefined
      room.workers[a].clear()
      delete room.usage[a]
      room.status[a] = 'idle'
      room.add('Session · @' + a, id ? 'Linked ' + id : 'Fresh context')
      back()
    } catch (e) {
      await bot.stop()
      pending = undefined
      report(e)
    }
  }
  // Settings changed which agents are on. Agents launched with this session stop or
  // start in place. Antigravity joining a session that started without it reopens
  // the session. Claude or Codex joining one that started without them waits for a new session.
  room.roster = async (on) => {
    c.off = config().off
    const leaving = agents.filter((a) => !on.includes(a))
    const joining = on.filter((a) => !agents.includes(a))
    const returning = joining.filter((a) => channel.connections[a])
    const reopen = joining.includes('antigravity') && !returning.includes('antigravity')
    const later = joining.filter((a) => !returning.includes(a) && a !== 'antigravity')
    if (agents.length - leaving.length + returning.length + (reopen ? 1 : 0) < minimum)
      throw Error('Keep at least ' + minimum + ' agents running in this session.')
    if (reopen && agents.some((a) => !leaving.includes(a) && (room.running(a) > 0 || room.status[a] === 'working')))
      throw Error('Wait for the agents to finish before adding Antigravity.')
    for (const a of leaving) {
      const bot = room.bots[a]
      if (room.status[a] === 'working') await bot.interrupt().catch(() => {})
      for (const q of room.queue) if (q.agent === a) q.resolve(false)
      room.queue = room.queue.filter((q) => q.agent !== a)
      const before = [...agents]
      enlist(agents.filter((x) => x !== a))
      await bot.stop()
      room.events(a).show('status', 'offline')
      const moved = room.collaboration?.release?.(a, before) ?? []
      room.add('Session · @' + a, 'Turned off.' + (moved.length ? ' ' + moved.length + ' of its tasks moved on the board.' : ''))
    }
    for (const a of returning) {
      const bot = create(a)
      bot.mcp = channel.connections[a]
      room.bots[a] = bot
      room.status[a] = 'starting'
      enlist([...agents, a])
      const id = session.ids[a]
      ;(id ? bot.resume(id) : bot.start()).catch((e) => {
        room.events(a).show('error', String(e))
        room.events(a).show('status', 'offline')
        void bot.stop()
      })
      room.add('Session · @' + a, 'Turned on. It sees the board and chat history on its next turn.')
    }
    session.roster(Object.fromEntries(agents.map((a) => [a, pair[a]])))
    for (const a of later) room.add('Session · @' + a, 'Joins your next new session.')
    if (reopen) change(session.id, true)
    else back()
  }
  room.control = async (line) => {
    const [cmd, which, wanted] = line.split(/\s+/)
    if (cmd === '/rename') {
      room.session.name = store.rename(session.id, line.slice(7))
      room.add('Session', 'Renamed to ' + room.session.name)
      return
    }
    const busy = () =>
      agents.some((a) => room.running(a) > 0 || !['idle', 'offline'].includes(room.status[a])) ||
      room.queue.length > 0
    if (room.shell) throw Error('Wait for the local shell command or press Esc to stop it first.')
    if (cmd === '/sessions') {
      app.rerender(
        <Library
          store={store}
          config={c}
          flags={flags}
          current={session.id}
          onTrashCurrent={() => change('picker')}
          pick={(id) => {
            if (id !== session.id && busy())
              return 'Agents are busy. Press Esc to return to chat and finish or interrupt them before switching.'
            change(id)
          }}
          quit={quit}
          cancel={() => change(session.id)}
        />,
      )
      return
    }
    if (busy()) throw Error('Wait for the agents to finish or interrupt them first.')
    if (cmd === '/new') return change('new')
    const a = which as Agent
    if (!agents.includes(a)) {
      if (cmd === '/link' && !which) {
        app.rerender(
          <Picker
            title="Link a native session"
            choices={agents.map((id) => ({ id, title: id, detail: pair[id] }))}
            onCancel={back}
            quit={quit}
            onPick={(id) => void room.control!('/link ' + id).catch(report)}
          />,
        )
        return
      }
      throw Error('Use ' + cmd + ' claude or ' + cmd + ' codex.')
    }
    const reset = cmd === '/reset'
    const options = reset
      ? [
          {
            id: 'reset',
            title: 'Start fresh with ' + a,
            detail: 'Keep the other context, transcript, tasks and working directories.',
          },
        ]
      : await nativeChoices(a, profile(a, pair[a], c), room.bots.codex as Codex, [
          store.root,
          session.paths[a],
        ])
    if (leaving) return
    if (agents.some((x) => room.status[x] === 'working' || room.running(x) > 0) || room.queue.length)
      throw Error('An agent started working. Try again when idle.')
    const choices = options.filter((o) => !wanted || o.id === wanted)
    app.rerender(
      <Picker
        key={a}
        title={(reset ? 'Reset ' : 'Link ') + a + ' · ' + pair[a]}
        choices={choices}
        confirm
        notice={
          reset
            ? 'The existing native conversation is retained.'
            : 'Close the original client first. This continues the selected native conversation.'
        }
        onCancel={back}
        quit={quit}
        onPick={(id) => {
          if (id === session.ids[a] && !reset) return back()
          app.rerender(
            <Picker key="opening" title="Opening session…" choices={[]} onPick={() => {}} onCancel={quit} />,
          )
          void replace(a, reset ? undefined : id)
        }}
      />,
    )
  }
  try {
    for (const a of agents) {
      const id = session.ids[a],
        bot = room.bots[a]
      ;(id ? bot.resume(id) : bot.start()).catch((e) => {
        room.events(a).show('error', String(e))
        room.events(a).show('status', 'offline')
        void bot.stop()
      })
    }
    next = await Promise.race([switchView.promise, app.waitUntilExit().then(() => undefined)])
  } finally {
    leaving = true
    for (const sig of signals) process.off(sig, quit)
    room.collaboration?.cancel()
    room.shared.pause()
    channel.pause()
    await Promise.all([...agents.map((a) => room.bots[a].stop()), pending?.stop(), room.shell?.stop()])
    await channel.stop()
  }
  if (next === 'picker') store.trash(session.id)
  permissions.auto = room.auto
  return next
}
main().catch((e) => {
  console.error(redact(e.message))
  process.exitCode = 1
})
