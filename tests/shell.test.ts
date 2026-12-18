import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runShell } from '../src/shell.js'
import { Room, completions } from '../src/ui.js'

test('absolute executables, quotes, shell expansion and streams stay local', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tussle shell '))
  try {
    const tool = join(dir, 'print args')
    writeFileSync(tool, '#!/bin/sh\nprintf "%s\\n" "$1" "$2"\necho diagnostic >&2\nexit 7\n', { mode: 0o700 })
    const pair = { claude: 'work', codex: 'work' }
    const room = new Room({ history: () => [] } as unknown as Room['session'], pair, pair)
    assert.deepEqual(completions('!/bin/echo @cl', 'both', room.bots), [])
    room.runLocal('"' + tool + '" "two words" ~')
    await room.shell!.done
    assert.equal(room.rows[0].label, 'Local shell · exit 7')
    assert(room.rows[0].text.includes('two words\n' + process.env.HOME))
    assert.match(room.rows[0].text, /diagnostic/)
    room.runLocal('/bin/echo $((5+3))')
    await room.shell!.done
    assert.match(room.rows[1].text, /\n8$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('denied post-exit group cleanup preserves the shell result', async (t) => {
  const kill = process.kill.bind(process)
  let denied = false
  t.mock.method(process, 'kill', (pid: number, signal: NodeJS.Signals) => {
    if (pid >= 0 || signal !== 'SIGKILL') return kill(pid, signal)
    denied = true
    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
  })
  let result = ''
  await runShell('exit 7', (_, status) => { result = status }).done
  assert.equal(denied, true)
  assert.equal(result, 'exit 7')
})

test('shell strips terminal control codes, masks secrets and limits output', async () => {
  let output = ''
  await runShell("printf '%070000d' 1; printf '\\033[31mBearer abcdefghijklmnop\\033[0m'", (text) => {
    output = text
  }).done
  assert.match(output, /Earlier output trimmed/)
  assert.match(output, /redacted/)
  assert.doesNotMatch(output, /\x1b|abcdefghijklmnop/)
})
