import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandNames, helpText } from '../src/commands.js'
import { completions, route } from '../src/ui.js'
import type { Adapter } from '../src/agent.js'

test('help and slash suggestions share the registry and respect addressed commands', () => {
  const bot = { commands: ['/review', '/model'] } as Adapter
  const bots = { claude: bot, codex: bot }
  const names = commandNames()
  assert.deepEqual(completions('/', 'both', bots), names)
  assert.deepEqual(helpText.split('\n').filter((line) => line.startsWith('/')).map((line) => line.split(' ')[0]), names)
  assert.deepEqual(completions('@codex /', 'both', bots), ['@codex /model', '@codex /effort', '@codex /review'])
  assert.deepEqual(completions('/pre', 'both', bots), ['/preview'])
  assert.deepEqual(route('@all hello', 'codex'), route('@both hello', 'claude'))
  assert.deepEqual(completions('@al', 'codex', bots), ['@all'])
  assert(!completions('@', 'codex', bots).includes('@both'))
})
