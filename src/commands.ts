// Keep completion order stable. Only model and effort also accept an @recipient.
const commands = [
  { name: '/model', help: 'Choose the next model', args: 'MODEL', addressed: true },
  { name: '/effort', help: 'Set reasoning effort', args: 'LEVEL', addressed: true },
  { name: '/help', help: 'Show commands and keyboard shortcuts' },
  { name: '/sessions', help: 'Pick a saved session pair' },
  { name: '/settings', help: 'Change names, colors and activity labels' },
  { name: '/new', help: 'Start a fresh pair' },
  { name: '/rename', help: 'Rename the session', args: 'NAME' },
  { name: '/link', help: 'Link a native session', args: 'AGENT' },
  { name: '/reset', help: 'Reset an agent context', args: 'AGENT' },
  { name: '/auto', help: 'Control automatic approvals', args: 'on|off' },
  { name: '/copy', help: 'Copy the latest agent reply' },
  { name: '/context', help: 'Show token estimates' },
  { name: '/capabilities', help: 'Search connected tools for all agents', args: '[QUERY]' },
  { name: '/artifacts', help: 'List shared sources and readers' },
  { name: '/continue', help: 'Continue from the last saved review decision' },
  { name: '/handoff', help: 'Request a handoff summary', args: 'claude|codex|antigravity' },
  { name: '/paths', help: 'Show working directories' },
  { name: '/preview', help: 'Compare worktrees and check committed heads for conflicts' },
  { name: '/tools', help: 'Toggle full tool details' },
  { name: '/diffs', help: 'Toggle full diffs' },
  { name: '/board', help: 'Open the task board (Ctrl+B)' },
  { name: '/agents', help: 'Expand agent panels' },
  { name: '/chat', help: 'Return to chat' },
  { name: '/comms', help: 'Show peer messages' },
  { name: '/bell', help: 'Pause peer messages' },
  { name: '/resume', help: 'Resume peer messages' },
  { name: '/tasks', help: 'Show task progress' },
  { name: '/activity', help: 'Show automatic cards and pending work' },
  { name: '/track', help: 'Link or dismiss activity', args: 'ACTIVITY TASK|dismiss' },
  { name: '/reconcile', help: 'Ask idle agents to check the board' },
  { name: '/decisions', help: 'List decisions' },
  { name: '/resolve', help: 'Resolve a review and resume work', args: '[ID] approve|revise [NOTE]' },
  { name: '/quit', help: 'Exit Tussle (also /exit)' },
]

export function commandNames(addressed = false) {
  return commands.filter((c) => !addressed || c.addressed).map((c) => c.name)
}

export const helpText = [
  'Use these commands in chat. For launch options, run tussle --help in your shell.',
  'Tab cycles recipients. @ overrides once. All agents work and one reports back. Type / to browse, ↑↓ to select and Tab to complete.',
  'Use !command in the launch directory. Esc stops it. ↑↓ recall chat messages. ← on empty input picks a session pair.',
  'Scroll with the wheel or PgUp/PgDn. Ctrl+T jumps to the top, Ctrl+G to the latest reply. Ctrl+F finds text. Enter finds older matches, ↓ newer, Esc closes. Drag to copy or click [Copy].',
  'On the board, I or a typed message returns to chat. Enter opens a card, Tab switches agents, M shows messages and D shows decisions.',
  '',
  ...commands.map(({ name, args, help }) => name + (args ? ' ' + args : '') + '  ' + help),
].join('\n')
