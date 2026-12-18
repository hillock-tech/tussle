import { agents, redact } from './profile.js'
import type { Adapter } from './agent.js'
import type { Room } from './ui.js'

export type ServerTools = { server: string; tools: string[] }
type Snapshot = { state: 'ready' | 'pending' | 'unavailable'; servers: ServerTools[] }
const cache = new WeakMap<Adapter, { until: number; result: Promise<Snapshot> }>()
const unavailable: Snapshot = { state: 'unavailable', servers: [] }

// Never publish connection details, schemas, descriptions or raw discovery errors.
function identifier(value: string) {
  return (
    typeof value === 'string' &&
    /^[\p{L}\p{N}_.:() -]{1,128}$/u.test(value) &&
    !/[a-zA-Z0-9_-]{64,}/.test(value) &&
    redact(value) === value
  )
}
async function scan(bot: Adapter): Promise<Snapshot> {
  if (!bot.discover) return unavailable
  let timer: NodeJS.Timeout | undefined
  try {
    const { servers, pending } = await Promise.race([
      bot.discover(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(reject, 5000)
      }),
    ])
    const safe = servers
      .filter((s) => s.server !== 'tussle' && identifier(s.server))
      .map((s) => ({
        server: s.server,
        tools: [...new Set(s.tools.filter(identifier))].sort(),
      }))
    return { state: pending ? 'pending' : 'ready', servers: safe }
  } catch {
    return unavailable
  } finally {
    clearTimeout(timer)
  }
}

// Key by adapter so replacing a linked session cannot reuse the old catalog.
export function inventory(bot: Adapter, refresh = false) {
  const prior = cache.get(bot)
  if (prior && (prior.until === Infinity || (!refresh && prior.until > Date.now()))) return prior.result
  const entry = { until: Infinity, result: scan(bot) }
  cache.set(bot, entry)
  void entry.result.then((r) => {
    entry.until = Date.now() + (r.state === 'ready' ? 30000 : 1500)
  })
  return entry.result
}

export async function capabilities(room: Room, query = '', refresh = false) {
  const filter = query.toLowerCase()
  return Promise.all(
    agents.map(async (agent) => {
      const bot = room.bots[agent]
      const status = room.status[agent]
      if (status === 'starting' || status === 'offline') return { agent, state: status, servers: [] }
      const snapshot = await inventory(bot, refresh)
      if (room.bots[agent] !== bot || room.status[agent] === 'offline')
        return { agent, state: 'unavailable', servers: [] }
      const servers = snapshot.servers.flatMap(({ server, tools }) => {
        const all = server.toLowerCase().includes(filter)
        const matches = all ? tools : tools.filter((t) => t.toLowerCase().includes(filter))
        if (!all && !matches.length) return []
        return [{ server, tools: matches.slice(0, 40), more: Math.max(0, matches.length - 40) }]
      })
      return { agent, state: snapshot.state, servers }
    }),
  )
}

export async function describeCapabilities(room: Room, query: string) {
  const rows = await capabilities(room, query, true)
  return rows
    .map(({ agent, state, servers }) =>
      [
        '@' + agent + ' · ' + state,
        ...servers.map(
          (s) =>
            s.server +
            ' · ' +
            (s.tools.join(', ') || 'No tools listed') +
            (s.more ? ' · +' + s.more + ' more' : ''),
        ),
        ...(!servers.length && state === 'ready'
          ? [query ? 'No matches' : 'No connected external MCP servers']
          : []),
      ].join('\n'),
    )
    .join('\n\n')
}
