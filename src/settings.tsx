import { Box, Text } from 'ink'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { all as agents, config, entry, expand, saveConfig, type Config, type Pair, type Agent } from './profile.js'
import { alike } from './contrast.js'
import { active, toggle } from './roster.js'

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
const defaults = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', both: 'All' }
export const names = { ...defaults }
export const accent = {
  claude: palette.Peach,
  codex: palette.Mint,
  antigravity: palette.Lilac,
  // Sky and Lilac blur together with deuteranopia, so your own messages use a paler
  // blue that stays apart from every agent.
  both: palette.Gold,
  you: '#b6e6ff',
  tussle: palette.Gold,
}
export type Appearance = { names: Pair; colors: Pair; playful: boolean }
const standard: Appearance = {
  names: { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' },
  colors: { claude: 'Peach', codex: 'Mint', antigravity: 'Lilac' },
  playful: true,
}
export let appearance = standard

function validate(p: Appearance) {
  for (const a of agents) {
    const name = p.names?.[a]
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]{0,10}$/i.test(name))
      throw Error('Use 1–11 letters, digits, _ or - and start with a letter.')
    const key = name.toLowerCase()
    if (['you', 'both', 'all', 'tussle', 'agy', ...agents].includes(key) && key !== a)
      throw Error('That handle is reserved.')
    if (!Object.hasOwn(palette, p.colors?.[a])) throw Error('Unknown color.')
  }
  if (new Set(agents.map((a) => p.names[a].toLowerCase())).size < agents.length) throw Error('Choose different names.')
  if (typeof p.playful !== 'boolean') throw Error('Invalid activity style.')
}
// Settings saved before an agent existed get that agent's defaults.
export function complete(
  p: { names?: Partial<Pair>; colors?: Partial<Pair>; playful?: boolean } | undefined,
): Appearance {
  return {
    names: { ...standard.names, ...p?.names },
    colors: { ...standard.colors, ...p?.colors },
    playful: p?.playful ?? standard.playful,
  }
}
export function applyAppearance(
  given: { names?: Partial<Pair>; colors?: Partial<Pair>; playful?: boolean } = standard,
) {
  const p = complete(given)
  validate(p)
  appearance = p
  for (const a of agents) names[a] = p.names[a]
  for (const a of agents) accent[a] = palette[p.colors[a] as keyof typeof palette]
}
export function handle(a: Agent) {
  return names[a] === defaults[a] ? a : names[a]
}
export function displayLabel(label: string) {
  return label.replace(/@(claude|codex|antigravity)\b/g, (_, a: Agent) => '@' + handle(a))
}
export function address(line: string) {
  const m = /^@[ \t]*([\w-]+)(?:\s+|$)/.exec(line)
  if (!m) return
  const key = m[1].toLowerCase()
  const target =
    key === 'both' || key === 'all' ? ('both' as const) : agents.find((a) => a === key || names[a].toLowerCase() === key || (a === 'antigravity' && key === 'agy'))
  if (target) return { target, prefix: m[0] }
}

// An agent is available when its default profile's program is installed.
export function available(a: Agent, c: Config = config(), path = process.env.PATH ?? '') {
  const binary = expand(entry(c, a).profiles[entry(c, a).default]?.binary ?? '')
  if (!binary) return false
  if (isAbsolute(binary) || binary.includes('/')) return existsSync(binary)
  return path.split(delimiter).some((dir) => dir && existsSync(join(dir, binary)))
}

export class SettingsMenu {
  draft = structuredClone(complete(appearance))
  missing: Agent[]
  // Agents on in this session, or in new sessions before one starts. At least two stay on.
  on: Agent[]
  private initial: Agent[]
  constructor(current?: readonly Agent[], c = config(), path?: string) {
    this.missing = agents.filter((a) => !available(a, c, path))
    this.on = current ? [...current] : active(agents.filter((a) => !this.missing.includes(a)), c.off)
    this.initial = [...this.on]
  }
  index = 0
  // Three rows per agent (name, color, on or off), then activity style, save and reset.
  get rows() {
    return agents.length * 3 + 3
  }
  editing?: string
  error = ''
  input(key: string, pasted: boolean) {
    this.error = ''
    const a = agents[Math.min(agents.length - 1, Math.floor(this.index / 3))]
    const n = agents.length * 3
    if (!pasted && key === '\x03') return 'close'
    if (this.editing !== undefined) {
      if (!pasted && key === '\x1b') this.editing = undefined
      else if (!pasted && key === '\r') {
        this.draft.names[a] = this.editing || defaults[a]
        this.editing = undefined
      } else if (!pasted && ['\x7f', '\b'].includes(key)) this.editing = this.editing.slice(0, -1)
      else if (!pasted && key === '\x15') this.editing = ''
      else if (/^[a-z0-9_-]+$/i.test(key) && this.editing.length + key.length <= 11) this.editing += key
      else this.error = 'Up to 11 letters, digits, _ or -'
      return
    }
    if (pasted) return
    if (key === '\x1b') return 'close'
    if (['\x1b[A', '\x1b[B', '\t'].includes(key)) this.index = (this.index + (key === '\x1b[A' ? this.rows - 1 : 1)) % this.rows
    else if (['\x1b[D', '\x1b[C', '\r'].includes(key)) {
      if (this.index < n && this.index % 3 === 2) {
        try {
          if (this.missing.includes(a) && !this.on.includes(a))
            throw Error('Install ' + entry(config(), a).profiles[entry(config(), a).default]?.binary + ', then run tussle profiles add.')
          this.on = toggle(this.on, a, agents)
        } catch (e) {
          this.error = (e as Error).message
        }
      } else if (this.index < n && this.index % 3 === 1) {
        const colors = Object.keys(palette)
        this.draft.colors[a] =
          colors[
            (colors.indexOf(this.draft.colors[a]) + colors.length + (key === '\x1b[D' ? -1 : 1)) %
              colors.length
          ]
      } else if (this.index === n) this.draft.playful = !this.draft.playful
      else if (key === '\r') {
        if (this.index === n + 2) {
          this.draft = structuredClone(standard)
          this.on = agents.filter((x) => !this.missing.includes(x)).slice(0, 3)
        }
        else if (this.index === n + 1) {
          try {
            validate(this.draft)
            // Only the agents you changed update the saved off list, so an agent that
            // couldn't sign in at launch isn't turned off for later sessions.
            const c = config()
            const off = agents.filter((x) => !this.on.includes(x) && (this.initial.includes(x) || !!c.off?.includes(x)))
            saveConfig({ ...c, appearance: this.draft, off })
            applyAppearance(this.draft)
            return 'saved'
          } catch (e) {
            this.error = String(e)
          }
        } else if (this.index < n) this.editing = this.draft.names[a]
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
  const items = agents.flatMap((a, i) => {
    const color = palette[draft.colors[a] as keyof typeof palette]
    return [
      <Text>
        {defaults[a].padEnd(11)} name{' '}
        <Text bold color={color}>
          @{index === i * 3 && editing !== undefined ? editing + '▏' : draft.names[a]}
        </Text>
      </Text>,
      <Text>
        {defaults[a].padEnd(11)} color <Text color={color}>◀ ● {draft.colors[a]} ▶</Text>
      </Text>,
      <Text>
        {defaults[a].padEnd(11)}{' '}
        {menu.on.includes(a) ? (
          <Text color={color}>● On</Text>
        ) : menu.missing.includes(a) ? (
          <Text dimColor>○ Unavailable</Text>
        ) : (
          <Text dimColor>○ Off</Text>
        )}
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
            (editing !== undefined
              ? 'Ctrl+U clear  ↵ set  Esc back'
              : index < agents.length * 3 && index % 3 === 2
                ? menu.missing.includes(agents[Math.floor(index / 3)])
                  ? 'Not installed. Run tussle profiles add.'
                  : 'Save to apply now and in new sessions'
                : '↑↓ move  ←→ change  ↵ select')}
        </Text>
        <Text dimColor>Esc cancel</Text>
      </Box>
    </Box>
  )
}
