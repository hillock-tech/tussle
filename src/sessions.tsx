import { Box, Text, useWindowSize } from 'ink'
import { useTerminalInput, wheelDelta, move as boundary } from './input.js'
import { useMemo, useRef, useState } from 'react'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { agents, members, type Agent, type Config, type Pair, type Launch, redact } from './profile.js'
import { accent, names } from './settings.js'
import { type Saved, type Store, sessionName } from './store.js'
import type { Codex } from './codex.js'

export type Choice = { id: string; title: string; detail: string }
function when(ms: number) {
  if (!ms) return 'Earlier'
  const minutes = Math.floor((Date.now() - ms) / 60000)
  return minutes < 1
    ? 'Just now'
    : minutes < 60
      ? minutes + 'm ago'
      : minutes < 1440
        ? Math.floor(minutes / 60) + 'h ago'
        : new Date(ms).toLocaleDateString()
}
// Context use for one session member, as a percentage.
function usage(row: Saved, a: Agent) {
  return a === 'claude' ? row.claudePct : a === 'codex' ? row.codexPct : (row.antigravityPct ?? null)
}
export function savedChoices(store: Store, trash = false, config?: Config) {
  const pct = (value: number | null) => (value == null ? '' : ' ' + value + '%')
  return store.list(trash).map((row) => {
    const profiles = JSON.parse(row.profiles)
    return {
      ...row,
      mode: config ? store.workspace(row, config) : undefined,
      saved: row,
      profiles,
      title: sessionName(row.name),
      detail: [
        when(row.updated),
        ...members(profiles).map((a) => names[a] + ' ' + profiles[a] + pct(usage(row, a))),
        row.tasks + ' tasks',
      ].join(' · '),
    }
  })
}
export async function nativeChoices(a: Agent, p: Launch, codex: Codex, dirs: string[]): Promise<Choice[]> {
  const paths = [...new Set(dirs)]
  if (a === 'claude') {
    // SDK discovery reads CLAUDE_CONFIG_DIR from the Node process. Isolate the profile.
    const code = `import {listSessions} from ${JSON.stringify(import.meta.resolve('@anthropic-ai/claude-agent-sdk'))};
  const rows=await Promise.all(process.argv.slice(1).map(dir=>listSessions({dir,includeWorktrees:false})))
  console.log(JSON.stringify(rows.flat().map(s=>({id:s.sessionId,title:s.summary,time:s.lastModified}))))`
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', code, ...paths],
      { env: p.env, encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
    )
    const rows: { id: string; title: string; time: number }[] = JSON.parse(stdout)
    return [
      ...new Map(
        rows
          .sort((a, b) => b.time - a.time)
          .map((s) => [
            s.id,
            { id: s.id, title: sessionName(s.title || s.id), detail: when(s.time) + ' · ' + s.id },
          ]),
      ).values(),
    ]
  }
  const choices: Choice[] = []
  let cursor: string | null = null
  do {
    const page = await codex.call('thread/list', {
      cwd: paths,
      currentAccountOnly: true,
      cursor,
      limit: 100,
      sortKey: 'updated_at',
    })
    for (const t of page.data)
      if (paths.includes(t.cwd))
        choices.push({
          id: t.id,
          title: sessionName(t.name || t.preview || t.id),
          detail: when(t.updatedAt * 1000) + ' · ' + t.id,
        })
    cursor = page.nextCursor
  } while (cursor)
  return choices
}

export function Picker({
  title,
  choices,
  onPick,
  onCancel,
  notice,
  confirm = false,
  quit,
}: {
  title: string
  choices: Choice[]
  onPick: (id: string) => void
  onCancel: () => void
  notice?: string
  confirm?: boolean
  quit?: () => void
}) {
  const terminal = useWindowSize()
  const [, refresh] = useState(0)
  const state = useRef({ index: 0, exitAt: 0 }).current
  const { index } = state
  const move = (value: number) => {
    state.index = Math.max(0, Math.min(choices.length - 1, value))
    refresh((v) => v + 1)
  }
  const [confirming, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const item = choices[index]
  const rows = Math.max(1, Math.floor(((terminal.rows || 24) - 9) / 3))
  const first = Math.max(0, index - rows + 1)
  const compact = (terminal.columns || 80) < 50
  useTerminalInput((input, pasted) => {
    const { index, exitAt } = state
    const item = choices[index]
    if (pasted) return
    const wheel = wheelDelta(input)
    if (wheel && !confirming && choices.length) {
      return move(index + wheel)
    }
    if (input === '\x03') {
      if (Date.now() < exitAt) return (quit || onCancel)()
      state.exitAt = Date.now() + 2000
      setError('Press Ctrl+C again to exit.')
      return
    }
    state.exitAt = 0
    setError('')
    if (input === '\x1b') {
      if (confirming) return setConfirm(false)
      return onCancel()
    }
    if (confirming) {
      if (input === 'y') onPick(item.id)
      else if (input === 'n') setConfirm(false)
      return
    }
    if (!item) return
    if (input === '\x1b[A' || input === '\x1bOA') move(index - 1)
    if (input === '\x1b[B' || input === '\x1bOB') move(index + 1)
    if (input === '\x1b[5~') move(index - rows)
    if (input === '\x1b[6~') move(index + rows)
    if (input === '\x1b[H' || input === '\x1bOH') move(0)
    if (input === '\x1b[F' || input === '\x1bOF') move(choices.length - 1)
    if (input === '\r') {
      if (confirm) setConfirm(true)
      else onPick(item.id)
    }
  })
  return (
    <Box
      height={Math.max(8, (terminal.rows || 24) - 1)}
      flexDirection="column"
      borderStyle="round"
      borderColor="#b79aff"
      paddingX={2}
    >
      <Text bold color="#b79aff" wrap="truncate">
        TUSSLE / {title}
      </Text>
      <Text wrap="truncate" color="#95a3bc">
        {notice || 'Each session keeps every agent conversation together.'}
      </Text>
      <Box flexDirection="column" flexGrow={1} marginTop={1}>
        {!item && !title.startsWith('Opening') && <Text>No matching sessions found.</Text>}
        {choices.slice(first, first + rows).map((option, i) => (
          <Box key={option.id} height={3} flexDirection="column">
            <Text
              bold={index === first + i}
              color={index === first + i ? '#51dcb6' : undefined}
              wrap="truncate"
            >
              {index === first + i ? '❯ ' : '  '}
              {option.title}
            </Text>
            <Text color="#95a3bc" wrap="truncate">
              {' '}
              {redact(option.detail)}
            </Text>
          </Box>
        ))}
      </Box>
      {error && <Text wrap="truncate">{error}</Text>}
      <Text wrap="truncate">
        {confirming
          ? 'Replace context? Y yes  N no'
          : compact
            ? '↑↓ select  Enter open  Esc'
            : '↑↓ select   Enter open   Esc cancel'}
      </Text>
    </Box>
  )
}

const purple = '#b79aff',
  mint = '#51dcb6',
  muted = '#95a3bc',
  coral = '#ff9782'
export function Library({
  store,
  config,
  flags,
  notice = '',
  pick,
  cancel,
  current,
  quit,
  onTrashCurrent,
}: {
  store: Store
  config: Config
  flags: Partial<Pair>
  notice?: string
  pick: (id: string) => string | void
  cancel: () => void
  current?: string
  quit?: () => void
  onTrashCurrent?: () => void
}) {
  const { columns, rows } = useWindowSize()
  const wide = columns >= 94 && rows >= 19
  const compact = columns < 79
  const height = Math.max(11, rows - 1)
  const stride = height >= 20 ? 3 : 2
  const page = Math.max(1, Math.floor((height - 9) / stride))
  const [, refresh] = useState(0)
  const state = useRef({
    index: 0,
    trash: false,
    query: '',
    mode: 'browse' as 'browse' | 'search' | 'rename' | 'delete',
    draft: '',
    notice,
    closing: false,
    revision: 0,
    exit: 0,
  }).current
  const saved = useMemo(
    () => savedChoices(store, state.trash, config),
    [store, config, state.trash, state.revision],
  )
  function matches() {
    const query = state.query.trim().toLowerCase()
    return query
      ? saved.filter((s) => [s.title, s.id, s.detail, s.preview].join(' ').toLowerCase().includes(query))
      : saved
  }
  const list = matches()
  state.index = Math.min(state.index, Math.max(0, list.length - 1))
  const item = list[state.index]
  const first = Math.max(0, Math.min(state.index - Math.floor(page / 2), list.length - page))
  const active = item?.id === current && !!current
  function input(key: string, pasted: boolean) {
    if (state.closing) return
    if (!pasted && state.mode === 'browse' && key.startsWith('/') && key.length > 1) {
      state.mode = 'search'
      key = key.slice(1)
    }
    const options = matches()
    const selected = options[state.index]
    const move = (n: number) => (state.index = Math.max(0, Math.min(options.length - 1, n)))
    const mode = state.mode
    const editing = mode === 'search' || mode === 'rename'
    if (pasted && !editing) return
    state.notice = ''
    if (!pasted && key === '\x03' && mode === 'browse') {
      if (state.exit > Date.now()) return (quit ?? cancel)()
      state.exit = Date.now() + 2000
      state.notice = 'Press Ctrl+C again to exit.'
      return
    }
    state.exit = 0
    if (!pasted && (key === '\x1b' || key === '\x03')) {
      if (mode === 'search' || (mode === 'browse' && state.query)) {
        state.query = ''
        move(0)
      } else if (mode === 'browse') return cancel()
      state.mode = 'browse'
      return
    }
    if (mode === 'delete') {
      if (key.toLowerCase() === 'n') state.mode = 'browse'
      if (key.toLowerCase() !== 'y' || !selected) return
      if (selected.id === current) {
        state.closing = true
        state.notice = 'Stopping agents and moving session to Trash…'
        return onTrashCurrent?.()
      }
      store.trash(selected.id)
      state.notice = 'Moved to Trash. Press T to restore.'
      state.revision++
      state.mode = 'browse'
      return
    }
    if (editing) {
      if (key === '\r' && !pasted) {
        if (mode === 'rename') {
          store.rename(selected.id, state.draft)
          state.revision++
          state.notice = 'Session renamed.'
        }
        state.mode = 'browse'
        return
      }
      const field = mode === 'search' ? 'query' : 'draft'
      let text = state[field]
      if (key === '\x7f' || key === '\b') text = text.slice(0, boundary(text, text.length, -1))
      else if (key === '\x15') text = ''
      else if (pasted || !/[\x00-\x1f\x7f]/.test(key)) text += key.replace(/[\x00-\x1f\x7f]/g, ' ')
      state[field] = Array.from(text).slice(0, 80).join('')
      if (mode === 'search') move(0)
      return
    }
    const wheel = wheelDelta(key)
    if (wheel) return move(state.index + wheel)
    const click = /^\x1b\[<0;(\d+);(\d+)M$/.exec(key)
    if (click) {
      const n = Math.floor((Number(click[2]) - 6) / stride)
      if (n >= 0 && n < page && first + n < options.length && Number(click[1]) < columns - (wide ? 40 : 0))
        move(first + n)
      return
    }
    switch (key.toLowerCase()) {
      case '/':
      case '\x06':
        state.mode = 'search'
        return
      case 't':
      case '\t':
        state.trash = !state.trash
        state.query = ''
        move(0)
        return
      case 'n':
        state.notice = pick('new') || ''
        return
      case 'r':
        if (selected && !state.trash) {
          state.mode = 'rename'
          state.draft = selected.title
        }
        return
      case 'd':
      case '\x1b[3~':
        if (selected && !state.trash) state.mode = 'delete'
        return
      case '\x1b[a':
      case '\x1boa':
      case 'k':
        return move(state.index - 1)
      case '\x1b[b':
      case '\x1bob':
      case 'j':
        return move(state.index + 1)
      case '\x1b[5~':
        return move(state.index - page)
      case '\x1b[6~':
        return move(state.index + page)
      case '\x1b[h':
      case '\x1boh':
        return move(0)
      case '\x1b[f':
      case '\x1bof':
        return move(options.length - 1)
      case '\r':
        if (!selected) return
        if (!state.trash) {
          if (selected.id !== current && !agents.some((a) => flags[a] && flags[a] !== selected.profiles[a])) {
            const problem = store.resumeProblem(selected.saved, config)
            if (problem) {
              state.notice = problem
              return
            }
          }
          state.notice = pick(selected.id) || ''
          return
        }
        store.trash(selected.id, true)
        state.revision++
        state.notice = 'Restored. Press T to return to Sessions.'
    }
  }
  useTerminalInput((key, paste) => {
    try {
      input(key, paste)
    } catch (e) {
      state.notice = String(e)
    }
    refresh((n) => n + 1)
  })
  const { mode, trash, index, query } = state
  const deleting = mode === 'delete'
  const context = (n: number | null) => (n == null ? '—' : n + '%')
  const hint = deleting
    ? 'Y confirm   N cancel'
    : mode !== 'browse'
      ? (mode === 'search' ? 'Enter apply' : 'Enter save') + '   Esc cancel   Ctrl+U clear'
      : trash
        ? '↵ Restore   T Sessions   Esc Back'
        : compact
          ? '↵ Open  N New  R Rename  D Trash'
          : '↑↓ Select   ↵ Open   N New session   R Rename   D Delete   T Trash   Esc Back'
  return (
    <Box height={height} flexDirection="column" paddingX={1} overflow="hidden">
      <Box justifyContent="space-between" height={1}>
        <Text color={purple} bold>
          TUSSLE / {trash ? 'Trash' : 'Sessions'}
        </Text>
        <Text color={muted}>
          {item ? index + 1 : 0} / {list.length}
        </Text>
      </Box>
      <Text color={mode === 'search' ? mint : muted} wrap="truncate">
        {mode === 'search'
          ? 'Search › ' + query + '▏'
          : query
            ? 'Filter · ' + query + '    Esc clear'
            : compact
              ? '/ Find   T Trash   Esc Back'
              : '/ Search by title, prompt, profile or ID    ·    Tab switches Sessions / Trash'}
      </Text>
      <Box height={height - 5} marginTop={1} gap={1}>
        <Box
          flexDirection="column"
          flexGrow={1}
          flexBasis={0}
          borderStyle="round"
          borderColor={deleting ? coral : purple}
          paddingX={1}
          overflow="hidden"
        >
          <Text color={muted} wrap="truncate">
            {trash ? 'TRASH  ·  Enter to restore' : 'RECENT  ·  ' + saved.length + ' saved'}
          </Text>
          {!item && (
            <Text wrap="truncate">
              {query
                ? 'No matches. Esc clears the filter.'
                : trash
                  ? 'Trash is empty.'
                  : 'No saved pairs. N starts a new session.'}
            </Text>
          )}
          {list.slice(first, first + page).map((s, i) => {
            const focus = s.id === item.id
            return (
              <Box
                key={s.id}
                height={stride}
                flexDirection="column"
                backgroundColor={focus ? '#203b46' : undefined}
              >
                <Text bold={focus} color={focus ? mint : undefined} wrap="truncate">
                  {focus ? '❯ ' : '  '}
                  {s.title}
                </Text>
                <Text color={s.id === current ? mint : muted} wrap="truncate">
                  {' '}
                  {s.id === current ? 'Current · ' : ''}
                  {s.mode === 'shared'
                    ? 'Shared · '
                    : s.mode === 'worktrees'
                      ? 'Worktrees · '
                      : 'Profile changed · '}
                  {compact || wide
                    ? when(s.updated) + ' · ' + s.prompts + ' prompts · ' + s.tasks + ' tasks'
                    : redact(s.detail)}
                </Text>
              </Box>
            )
          })}
        </Box>
        {wide && item && (
          <Box
            width={40}
            flexDirection="column"
            borderStyle="round"
            borderColor="#53627b"
            paddingX={1}
            overflow="hidden"
          >
            <Text color={active ? mint : purple} bold>
              {active ? '● CURRENT SESSION' : trash ? 'IN TRASH' : 'SESSION DETAILS'}
            </Text>
            <Text wrap="truncate" bold>
              {item.title}
            </Text>
            <Text color={muted}>
              {when(item.updated)} · {item.id.slice(0, 8)}
            </Text>
            <Text> </Text>
            {members(item.profiles).map((a) => (
              <Text key={a} color={accent[a]} wrap="truncate">
                {names[a]} {context(usage(item, a))} {item.profiles[a]}
              </Text>
            ))}
            <Text>
              {item.prompts} prompts · {item.tasks} tasks
            </Text>
            <Text> </Text>
            <Text bold color={muted}>
              LAST PROMPT
            </Text>
            <Text>{redact(item.preview || 'No prompts yet.').replace(/[\p{C}\s]+/gu, ' ')}</Text>
          </Box>
        )}
      </Box>
      <Text color={deleting ? coral : mint} bold wrap="truncate">
        {state.notice ||
          (deleting
            ? (active
                ? compact
                  ? 'Stop all and trash current?'
                  : 'Stop all agents and move this session to Trash?'
                : 'Move to Trash?') +
              ' ' +
              item.title
            : mode === 'rename'
              ? 'Rename › ' + state.draft + '▏'
              : query
                ? 'Showing matches for “' + query + '”'
                : trash
                  ? 'Restoring keeps every conversation.'
                  : item
                    ? 'Selected · ' + item.title
                    : 'N New session')}
      </Text>
      <Text color={muted} wrap="truncate">
        {state.closing ? '' : hint}
      </Text>
    </Box>
  )
}
