import { parseArgs } from 'node:util'
import wrap from 'wrap-ansi'

export const options = {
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
} as const

type Command = 'tussle' | 'tussle profiles' | 'tussle profiles add'
function scope(words: string[]): Command {
  if (words[0] !== 'profiles') return 'tussle'
  return words[1] === 'add' ? 'tussle profiles add' : 'tussle profiles'
}

function invalid(command: Command, reason: string): never {
  throw Error(reason + ' Run ' + command + ' --help.')
}

export function parseInvocation(args: string[]) {
  let parsed
  try {
    parsed = parseArgs({ args, options, allowPositionals: true })
  } catch (error) {
    // Node's full diagnostic can include raw arguments and multiple lines.
    const flag = error instanceof Error ? error.message.match(/'(--?[\w-]+)(?: <value>)?'/)?.[1] : undefined
    const name = flag?.slice(2)
    if (name && Object.hasOwn(options, name) && options[name as keyof typeof options].type === 'string')
      invalid(scope(args), 'Expected a profile name after ' + flag + '.')
    invalid(scope(args), 'Unknown or invalid option' + (flag ? ' ' + flag : '') + '.')
  }
  const { values, positionals } = parsed
  const command = scope(positionals)
  if (positionals.length && positionals[0] !== 'profiles') invalid(command, 'Unknown command.')
  if (positionals.length > 1 && (positionals[1] !== 'add' || positionals.length > 2))
    invalid(command, 'Unexpected profiles subcommand or argument.')
  if (positionals.length && Object.keys(values).some((key) => key !== 'help'))
    invalid(command, 'Only help flags are supported here.')
  for (const [key, value] of Object.entries(values))
    if (typeof value === 'string' && !value.trim())
      invalid(command, 'Expected a profile name after --' + key + '.')
  if (values.auto && values['no-auto']) invalid(command, 'Choose either --auto or --no-auto.')
  if ([values.new, values.continue, values.resume].filter(Boolean).length > 1)
    invalid(command, 'Choose only one of --new, -c/--continue or --resume.')
  return { command, values, positionals }
}
export type Invocation = ReturnType<typeof parseInvocation>

function label(name: keyof typeof options) {
  const option = options[name]
  return (
    ('short' in option ? '-' + option.short + ', ' : '') +
    '--' +
    name +
    (option.type === 'string' ? ' NAME' : '')
  )
}

export function help(command: Command, columns = 80) {
  const width = Math.max(40, Math.min(columns, 120))
  const lines: string[] = []
  function paragraph(text: string, indent = 2) {
    const prefix = ' '.repeat(indent)
    lines.push(
      ...wrap(text, width - indent)
        .split('\n')
        .map((line) => prefix + line),
    )
  }
  function section(title: string) {
    lines.push('', title)
  }
  function row(key: string, description: string) {
    if (width < 72 || key.length > 24) {
      paragraph(key)
      paragraph(description, 4)
      return
    }
    const prefix = '  ' + key.padEnd(26)
    lines.push(
      prefix + wrap(description, width - prefix.length).replaceAll('\n', '\n' + ' '.repeat(prefix.length)),
    )
  }
  const config = '~/.config/tussle/config.json'
  if (command === 'tussle') {
    paragraph('Tussle — run coding agents together in one terminal', 0)
    section('Usage')
    paragraph('tussle [options]')
    paragraph('tussle profiles [add]')
    section('Quick start')
    row('tussle', 'Start fresh in this folder with Auto on.')
    row('tussle -c', 'Continue here or start fresh if no session exists.')
    row('tussle --resume', 'Choose a saved session.')
    row('tussle -w --no-auto', 'Use separate worktrees and review requests.')
    section('Approvals (choose one)')
    row(label('auto'), 'Auto-approve eligible actions on user and peer turns (default).')
    row(label('no-auto'), 'Start with Auto off. Review requests that reach Tussle.')
    paragraph(
      'Native provider rules still apply. Some actions may run without a prompt. In chat, /auto off disables Auto until you turn it on or quit.',
    )
    section('Sessions (choose one)')
    row(label('new'), 'Start fresh (default).')
    row(label('continue'), 'Continue the latest session in this folder.')
    row(label('resume'), 'Open the session picker.')
    paragraph(
      'Resume keeps the saved workspace and profiles. Selecting a different profile for a saved agent starts a new session.',
    )
    section('Workspace')
    paragraph('Agents share this folder by default, including uncommitted files.')
    row(
      label('worktree'),
      'Give each agent a Git worktree at HEAD. Requires a commit and excludes uncommitted changes. Alias ' +
        label('worktrees') +
        '.',
    )
    section('Agents and profiles')
    paragraph(
      'Claude Code and Codex participate by default. Antigravity joins when enabled, installed (agy) and signed in. At least two enabled agents must be signed in.',
    )
    row('tussle profiles', 'Check binaries, versions and sign-in.')
    row('tussle profiles add', 'Create a profile interactively.')
    row(label('claude'), 'Select a Claude Code configuration.')
    row(label('codex'), 'Select a Codex configuration.')
    row(label('antigravity'), 'Select an Antigravity configuration.')
    paragraph(
      'New sessions use the flag, then repo setting, then default in ' +
        config +
        '. Confirm repo overrides when prompted.',
    )
    paragraph('Try tussle --codex studio with a profile named studio.')
  } else {
    const add = command === 'tussle profiles add'
    paragraph(add ? 'Create a named agent configuration' : 'Check agent profiles and sign-in', 0)
    section('Usage')
    paragraph(command)
    if (!add) {
      paragraph(
        'Show each profile’s agent, name, binary, version and login status. Sign in with the provider CLI if needed.',
      )
      section('Create a profile')
      row('tussle profiles add', 'Choose an agent and a new name.')
    } else paragraph('Choose an agent and a new name such as studio.')
    section('Setup options')
    row('Manual setup', 'Press Enter at the alias prompt, then enter a command such as codex.')
    row('Shell alias', 'Enter a simple alias name. Use literal flags and environment assignments only.')
    paragraph(
      'Tussle saves the binary, arguments and environment variables in ' +
        config +
        '. Never include secrets.',
    )
    section('Verify and use')
    if (!add) paragraph('Run tussle profiles add --help for setup instructions.')
    row('tussle profiles', 'Check the new profile and sign-in.')
    row('tussle --codex studio', 'Start with the example Codex profile.')
  }
  section('Help')
  row(label('help'), 'Show this help and exit.')
  if (command === 'tussle') {
    row('tussle profiles --help', 'Learn how to check sign-in and add profiles.')
    row('/help', 'List commands inside a running session.')
  } else row('tussle --help', 'Show launch options in the shell.')
  return lines.join('\n')
}
