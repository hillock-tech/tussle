import { Box, Text } from 'ink'
import { agents, config, saveConfig, type Pair, type Agent } from './profile.js'
import { alike } from './contrast.js'

export const palette = {
  Peach: '#ff996e',
  Mint: '#51dcb6',
  Sky: '#78bcff',
  Lilac: '#b79aff',
  Gold: '#ffcf70',
  Rose: '#ff83b4',
  Lime: '#c1ed75',
  Ice: '#8eeeff',
}
const defaults = { claude: 'Claude', codex: 'Codex', both: 'Both' }
export const names = { ...defaults }
export const accent = {
  claude: palette.Peach,
  codex: palette.Mint,
  // Lilac stays free for a third agent. Sky and Lilac blur together with
  // deuteranopia, so your own messages use a paler blue that stays apart from every agent.
  both: palette.Gold,
  you: '#b6e6ff',
  tussle: palette.Gold,
}
export type Appearance = { names: Pair; colors: Pair; playful: boolean }
const standard: Appearance = {
  names: { claude: 'Claude', codex: 'Codex' },
  colors: { claude: 'Peach', codex: 'Mint' },
  playful: true,
}
export let appearance = standard

function validate(p: Appearance) {
  for (const a of agents) {
    const name = p.names?.[a]
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]{0,9}$/i.test(name))
      throw Error('Use 1–10 letters, digits, _ or - and start with a letter.')
    const key = name.toLowerCase()
    if (['you', 'both', 'all', 'tussle', ...agents].includes(key) && key !== a)
      throw Error('That handle is reserved.')
    if (!Object.hasOwn(palette, p.colors?.[a])) throw Error('Unknown color.')
  }
  if (p.names.claude.toLowerCase() === p.names.codex.toLowerCase()) throw Error('Choose different names.')
  if (typeof p.playful !== 'boolean') throw Error('Invalid activity style.')
}
export function applyAppearance(p = standard) {
  validate(p)
  appearance = p
  for (const a of agents) names[a] = p.names[a]
  for (const a of agents) accent[a] = palette[p.colors[a] as keyof typeof palette]
}
export function handle(a: Agent) {
  return names[a] === defaults[a] ? a : names[a]
}
export function displayLabel(label: string) {
  return label.replace(/@(claude|codex)\b/g, (_, a: Agent) => '@' + handle(a))
}
export function address(line: string) {
  const m = /^@[ \t]*([\w-]+)(?:\s+|$)/.exec(line)
  if (!m) return
  const key = m[1].toLowerCase()
  const target =
    key === 'both' || key === 'all' ? ('both' as const) : agents.find((a) => a === key || names[a].toLowerCase() === key)
  if (target) return { target, prefix: m[0] }
}

export class SettingsMenu {
  draft = structuredClone(appearance)
  index = 0
  editing?: string
  error = ''
  input(key: string, pasted: boolean) {
    this.error = ''
    const a = this.index < 2 ? 'claude' : 'codex'
    if (!pasted && key === '\x03') return 'close'
    if (this.editing !== undefined) {
      if (!pasted && key === '\x1b') this.editing = undefined
      else if (!pasted && key === '\r') {
        this.draft.names[a] = this.editing || defaults[a]
        this.editing = undefined
      } else if (!pasted && ['\x7f', '\b'].includes(key)) this.editing = this.editing.slice(0, -1)
      else if (!pasted && key === '\x15') this.editing = ''
      else if (/^[a-z0-9_-]+$/i.test(key) && this.editing.length + key.length <= 10) this.editing += key
      else this.error = 'Up to 10 letters, digits, _ or -'
      return
    }
    if (pasted) return
    if (key === '\x1b') return 'close'
    if (['\x1b[A', '\x1b[B', '\t'].includes(key)) this.index = (this.index + (key === '\x1b[A' ? 6 : 1)) % 7
    else if (['\x1b[D', '\x1b[C', '\r'].includes(key)) {
      if (this.index === 1 || this.index === 3) {
        const colors = Object.keys(palette)
        this.draft.colors[a] =
          colors[
            (colors.indexOf(this.draft.colors[a]) + colors.length + (key === '\x1b[D' ? -1 : 1)) %
              colors.length
          ]
      } else if (this.index === 4) this.draft.playful = !this.draft.playful
      else if (key === '\r') {
        if (this.index === 6) this.draft = structuredClone(standard)
        else if (this.index === 5) {
          try {
            validate(this.draft)
            saveConfig({ ...config(), appearance: this.draft })
            applyAppearance(this.draft)
            return 'saved'
          } catch (e) {
            this.error = String(e)
          }
        } else this.editing = this.draft.names[a]
      }
    }
  }
}

export function Settings({ menu, width, rows }: { menu: SettingsMenu; width: number; rows: number }) {
  const { draft, index, editing, error } = menu
  const clash = agents.flatMap((a, i) =>
    agents
      .slice(i + 1)
      .filter((b) =>
        alike(
          palette[draft.colors[a] as keyof typeof palette],
          palette[draft.colors[b] as keyof typeof palette],
        ),
      )
      .map((b) => defaults[a] + ' and ' + defaults[b]),
  )[0]
  const items = agents.flatMap((a) => {
    const color = palette[draft.colors[a] as keyof typeof palette]
    return [
      <Text>
        {defaults[a].padEnd(7)} name{' '}
        <Text bold color={color}>
          @{index === (a === 'claude' ? 0 : 2) && editing !== undefined ? editing + '▏' : draft.names[a]}
        </Text>
      </Text>,
      <Text>
        {defaults[a].padEnd(7)} color <Text color={color}>◀ ● {draft.colors[a]} ▶</Text>
      </Text>,
    ]
  })
  items.push(
    <Text>Activity {draft.playful ? 'Bathroom break' : 'Plain'}</Text>,
    <Text bold>Save settings</Text>,
    <Text>Reset to defaults</Text>,
  )
  return (
    <Box height={rows} justifyContent="center" alignItems="center">
      <Box
        width={Math.min(width, 58)}
        flexDirection="column"
        borderStyle="round"
        borderColor={accent.both}
        paddingX={1}
      >
        <Text bold color={accent.both}>
          TUSSLE / Settings
        </Text>
        {rows >= 16 && (
          <Text dimColor wrap="truncate">
            Nicknames work as @mentions in every session.
          </Text>
        )}
        <Box height={1} />
        {items.map((item, i) => (
          <Text key={i} wrap="truncate" inverse={i === index}>
            {index === i ? ' › ' : '   '}
            {item}{' '}
          </Text>
        ))}
        {rows >= 15 && <Box height={1} />}
        <Text color={error ? 'red' : clash ? 'yellow' : undefined} wrap="truncate">
          {error ||
            (clash && editing === undefined ? clash + ' look alike to some color-blind users' : '') ||
            (editing !== undefined ? 'Ctrl+U clear  ↵ set  Esc back' : '↑↓ move  ←→ change  ↵ select')}
        </Text>
        <Text dimColor>Esc cancel</Text>
      </Box>
    </Box>
  )
}
