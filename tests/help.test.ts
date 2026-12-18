import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { help, options } from '../src/help.js'

const commands = ['tussle', 'tussle profiles', 'tussle profiles add'] as const
const snapshot = readFileSync(new URL('./fixtures/help-after.txt', import.meta.url), 'utf8')

test('help covers the parser and keeps labels before descriptions at each width', () => {
  for (const width of [40, 80, 120]) {
    for (const command of commands) {
      const text = help(command, width)
      for (const line of text.split('\n')) assert(line.length <= width, line)
      assert.match(text, /-h, --help\s+Show this help/)
      if (command !== 'tussle') {
        assert.doesNotMatch(text, /--auto/)
        assert.match(text, /Manual setup[\s\S]+Shell alias[\s\S]+Verify and use/)
        continue
      }
      for (const [name, option] of Object.entries(options)) {
        assert.match(text, new RegExp('--' + name + '\\b'))
        if ('short' in option) assert(text.includes('-' + option.short + ', --' + name))
      }
      assert.match(text, /Quick start[\s\S]+Approvals[\s\S]+--auto\s+Auto-approve[\s\S]+Sessions/)
    }
  }
})

for (const mode of ['missing', 'broken', 'configured']) {
  test('built CLI handles help and usage errors without startup: ' + mode, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'tussle-help-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const config = join(cwd, '.config/tussle/config.json')
    const profile = (binary: string) => ({
      default: 'private-name',
      profiles: { 'private-name': { binary, args: [], env: {} } },
    })
    const contents =
      mode === 'broken'
        ? '{'
        : JSON.stringify({
            claude: profile('claude'),
            codex: profile('codex'),
            antigravity: profile('agy'),
            repos: {},
          })
    if (mode !== 'missing') {
      mkdirSync(join(cwd, '.config/tussle'), { recursive: true })
      writeFileSync(config, contents)
      for (const bin of ['claude', 'codex', 'agy', 'git'])
        writeFileSync(join(cwd, bin), '#!/bin/sh\necho called >> "$HOME/calls"\n', { mode: 0o755 })
    }
    const before = readdirSync(cwd, { recursive: true })
    function run(args: string[]) {
      return spawnSync(process.execPath, [resolve('dist/cli.js'), ...args], {
        cwd,
        encoding: 'utf8',
        timeout: 5000,
        env: {
          HOME: cwd,
          PATH: cwd,
          ...(mode === 'broken'
            ? { NO_COLOR: '1', TERM: 'dumb', INK_SCREEN_READER: '1', COLUMNS: '40' }
            : { TERM: 'xterm-256color' }),
        },
      })
    }
    for (const command of commands) {
      for (const flag of ['-h', '--help']) {
        const result = run([...command.split(' ').slice(1), flag])
        assert.equal(result.status, 0, result.stderr)
        assert.equal(result.stderr, '')
        assert.equal(result.stdout, command === 'tussle' ? snapshot : help(command, 80) + '\n')
        assert(!result.stdout.includes(cwd))
        assert.doesNotMatch(result.stdout, /private-name|\x1b/)
      }
    }
    for (const args of [
      'typo',
      'profiles typo',
      'profiles add typo',
      'profiles --bad',
      'profiles --auto',
      '--bad',
      '--codex',
      '--claude=',
      '--antigravity --new',
      '--new -c',
      '--resume --continue',
      '--auto --no-auto',
    ]) {
      const result = run(args.split(' '))
      assert.equal(result.status, 1, args)
      assert.equal(result.stdout, '')
      const command = commands.findLast((c) => ('tussle ' + args).startsWith(c))
      assert(result.stderr.endsWith('Run ' + command + ' --help.\n'), result.stderr)
      if (args.startsWith('--codex')) assert.match(result.stderr, /profile name/)
    }
    assert.deepEqual(readdirSync(cwd, { recursive: true }), before)
    if (mode !== 'missing') assert.equal(readFileSync(config, 'utf8'), contents)
  })
}
