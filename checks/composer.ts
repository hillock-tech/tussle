import { DatabaseSync } from 'node:sqlite'
import { Tasks } from '../src/tasks.js'
// Run with npx tsx checks/composer.ts on a machine with tmux.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const root = mkdtempSync(resolve(tmpdir(), 'tussle-composer-'))
const tmux = (...args: string[]) =>
  execFileSync('tmux', ['-S', root + '/socket', '-f', '/dev/null', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
const keys = (...args: string[]) => tmux('send-keys', ...args)
async function frame(expected: string) {
  let screen = ''
  for (let i = 0; i < 100; i++) {
    await wait(40)
    screen = tmux('capture-pane', '-p')
    // A capture can land between Ink clearing the old frame and painting the footer.
    // The board and agents views have no message box, only the board footer.
    const board = screen.match(/^ I message /gm)?.length ?? 0
    if (screen.includes(expected) && board && !screen.includes('│ ❯ ')) {
      assert.equal(board, 1, screen)
      return screen
    }
    if (screen.includes(expected) && screen.includes('│ ❯ ')) {
      const inputs = screen.match(/^│ ❯ /gm)
      const footers = screen.match(
        /^(?: ↑↓ select| ↵ older| ↵ send| ↑↓ history| ↑↓ scroll| Ctrl\+B chat| Ctrl\+G latest)/gm,
      )
      if (!inputs || !footers) continue
      assert.equal(inputs.length, 1, screen)
      assert.equal(footers.length, 1, screen)
      return screen
    }
  }
  assert.fail('Missing ' + expected + '\n' + screen)
}

try {
  mkdirSync(root + '/.config/tussle', { recursive: true })
  // Capture copy output locally without touching the user's clipboard.
  for (const command of ['pbcopy', 'xclip', 'wl-copy']) {
    writeFileSync(root + '/' + command, '#!/bin/sh\ncat > "$HOME/copied"\n', { mode: 0o700 })
  }
  function profile(key: string) {
    const path = root + '/' + key
    mkdirSync(path)
    writeFileSync(path + '/login', 'work')
    return {
      default: 'work',
      profiles: {
        work: {
          binary: resolve('tests/fake.mjs'),
          args: ['--test-work'],
          env: { [key]: path, FAKE_LOGIN: 'work' },
        },
      },
    }
  }
  writeFileSync(
    root + '/.config/tussle/config.json',
    JSON.stringify({ claude: profile('CLAUDE_CONFIG_DIR'), codex: profile('CODEX_HOME'), repos: {}, off: ['antigravity'] }),
  )
  const launch = (...args: string[]) =>
    tmux(
      'new-session',
      '-d',
      '-x',
      '269',
      '-y',
      '32',
      '-c',
      root,
      'env',
      'HOME=' + root,
      'PATH=' + root + ':' + process.env.PATH,
      'TSX_TSCONFIG_PATH=' + resolve('tsconfig.json'),
      process.execPath,
      '--import',
      import.meta.resolve('tsx'),
      resolve('src/cli.tsx'),
      ...args,
    )
  // Keep a parent shell alive to inspect the primary buffer after Tussle exits.
  mkdirSync(root + '/shell')
  async function restoreShell(...args: string[]) {
    tmux(
      'new-session',
      '-d',
      '-x',
      '100',
      '-y',
      '24',
      '-c',
      root + '/shell',
      'sh',
      '-c',
      'printf "before-tussle\\n"; stty -g >before; "$@"; stty -g >after; printf "after-tussle\\n"; read -r line; echo "$line"; sleep 5',
      'sh',
      'env',
      'HOME=' + root,
      'TSX_TSCONFIG_PATH=' + resolve('tsconfig.json'),
      process.execPath,
      '--import',
      import.meta.resolve('tsx'),
      resolve('src/cli.tsx'),
      ...args,
    )
    const capture = () => tmux('capture-pane', '-p', '-S', '-').trimEnd()
    async function untilVisible(part: string) {
      for (let i = 0; i < 100; i++) {
        await wait(50)
        if (capture().includes(part)) return
      }
      assert.fail('Missing ' + part)
    }
    await untilVisible(args.length ? 'TUSSLE / Sessions' : 'Message all agents')
    await wait(200)
    keys('C-c', 'C-c')
    await untilVisible('after-tussle')
    assert.equal(capture(), 'before-tussle\nafter-tussle')
    assert.equal(readFileSync(root + '/shell/before', 'utf8'), readFileSync(root + '/shell/after', 'utf8'))
    assert.equal(
      tmux(
        'display-message',
        '-p',
        '#{alternate_on} #{cursor_flag} #{mouse_button_flag} #{mouse_sgr_flag}',
      ).trim(),
      '0 1 0 0',
    )
    keys('shell-input', 'Enter')
    await untilVisible('shell-input\nshell-input')
    tmux('kill-session')
    await wait(250)
  }
  await restoreShell()
  await restoreShell('--resume')
  launch()
  assert.match(await frame('Message all agents'), /Peers live/)
  await frame('AUTO ON')
  async function sessions(busy = false, left = false) {
    if (left) keys('Left')
    else keys('/sessions', 'Enter')
    await wait(300)
    const screen = tmux('capture-pane', '-p')
    assert.match(screen, /TUSSLE \/ Sessions/)
    assert.match(screen, /Untitled|ping|status update/)
    assert.match(screen, /New session/)
    assert.match(screen, /Current · /)
    if (busy) {
      keys('n')
      await wait(150)
      assert.match(tmux('capture-pane', '-p'), /Agents are busy/)
    }
    keys('Escape')
    await frame('Message all agents')
  }
  await sessions(false, true)
  for (const [width, height] of [
    [269, 32],
    [80, 24],
    [36, 14],
    [120, 35],
  ]) {
    tmux('resize-window', '-x', String(width), '-y', String(height))
    await wait(150)
    for (const key of ['/', 'r', 'e', 's', 'u', 'm', 'e']) {
      keys(key)
      await wait(65)
    }
    await frame('❯ /resume▏')
    keys('BSpace')
    await frame('❯ /resum▏')
    keys('C-u')
    await frame('❯ ▏Message all agents')
    keys('abcdef', 'BSpace', 'BSpace', 'Left', 'Left', 'Delete')
    await frame('❯ ab▏d')
    keys('C-u', '/resum', 'Right')
    await frame('❯ /resume ▏')
    keys('C-u', '/sess', 'Tab')
    await frame('❯ /sessions ▏')
    keys('C-u', '@', 'Down', 'Tab')
    await frame('❯ @codex ▏')
    keys('C-u')
    await frame('Message all agents')
  }
  await sessions()
  keys('unfinished', 'C-b')
  // The board has no message box. The draft waits in chat.
  assert.doesNotMatch(await frame('SUBAGENTS'), /unfinished▏/)
  keys('C-b')
  assert.match(await frame('What are we working on?'), /unfinished▏/)
  keys('C-c')
  assert.doesNotMatch(await frame('Message all agents'), /Ctrl\+C again/)
  keys('4')
  await frame('No shared tasks yet')
  keys('/agents', 'Enter')
  await frame('SUBAGENTS')
  keys('/chat', 'Enter')
  await frame('What are we working on?')
  keys('C-b')
  await frame('I message')
  // Typing a command on the board returns to chat with it in the draft.
  keys('/')
  assert.doesNotMatch(await frame('❯ /▏'), /BOARD/)
  keys('C-c')
  assert.doesNotMatch(await frame('Message all agents'), /Ctrl\+C again/)
  keys('status update?', 'Enter')
  const joint = await frame('Joint answer delivered')
  assert.doesNotMatch(joint, /private test note|other private note/)
  keys('C-b')
  await frame('I message')
  keys('C-b')
  assert.match(await frame('Joint answer delivered'), /╰──/)
  keys('ping', 'Enter')
  await frame('@you → @all')
  const spinning = await frame('working 0:')
  const glyph = (s: string) => s.match(/([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]) working /)?.[1]
  assert(glyph(spinning))
  tmux('pipe-pane', 'cat > "' + root + '/redraw"')
  await wait(300)
  assert.notEqual(glyph(await frame('working 0:')), glyph(spinning))
  tmux('pipe-pane')
  await wait(80)
  const redraw = readFileSync(root + '/redraw', 'utf8')
  assert.match(redraw, /working/)
  assert.doesNotMatch(redraw, /TUSSLE|\x1b\[2[JK]/)
  keys('C-b')
  assert.match(await frame('BOARD'), /working 0:/)
  keys('C-b')
  await frame('working 0:')
  await sessions(true)
  keys('pong', 'Enter')
  keys('/resum')
  await frame('❯ /resum▏')
  await wait(350)
  const replies = await frame('❯ /resum▏')
  assert.doesNotMatch(replies, /other private note/)
  assert.match(replies, /@codex → @you/)
  keys('C-u')
  tmux('set-buffer', '│ ❯ /resume▏\n│ ❯ /resum▏\n│ ❯ ▏Message Claude…\n↑↓ select → complete\n↵ send /quit')
  tmux('paste-buffer', '-p')
  await frame('↵ send /quit▏')
  keys('C-u')
  await frame('Message all agents')
  keys('halfway', 'Left', 'Up')
  await frame('❯ pong▏')
  keys('Up')
  await frame('❯ ping▏')
  keys('Down', 'Down')
  await frame('❯ halfwa▏y')
  keys('C-u')
  keys('draft' + 'x'.repeat(1000))
  await frame('xxxx▏')
  tmux('send-keys', '-N', '1000', 'BSpace')
  await frame('❯ draft▏')
  keys('C-u')
  await frame('Message all agents')
  // Exercise the alternate screen with the same SGR reports a terminal sends.
  const wheel = (direction: 'up' | 'down', count = 1) =>
    tmux('send-keys', '-l', ('\x1b[<' + (direction === 'up' ? 64 : 65) + ';15;10M').repeat(count))
  assert.equal(tmux('display-message', '-p', '#{mouse_button_flag} #{mouse_sgr_flag}').trim(), '1 1')
  const numbered = Array.from({ length: 200 }, (_, i) => 'row-' + String(i).padStart(3, '0')).join('\n')
  tmux('set-buffer', '@claude ' + numbered)
  tmux('paste-buffer', '-p')
  await frame('row-199▏')
  keys('Enter')
  await frame('row-199')
  await wait(250)
  const screen = await frame('row-199')
  const line = screen.split('\n').findIndex((l) => l.includes('row-199')) + 1
  tmux('send-keys', '-l', '\x1b[<0;5;' + line + 'M\x1b[<32;11;' + line + 'M')
  await wait(120)
  assert.match(tmux('capture-pane', '-e', '-p'), /\x1b\[[0-9;]*7m(?:\x1b\[39m)?row-199/)
  tmux('send-keys', '-l', '\x1b[<0;11;' + line + 'm')
  await frame('Copied')
  assert.equal(readFileSync(root + '/copied', 'utf8'), 'row-199')
  const button = screen.split('\n')[line]
  const x = button.indexOf('[Copy]') + 2
  assert(x > 1)
  const clickCopy = (y: number) =>
    tmux('send-keys', '-l', '\x1b[<0;' + x + ';' + y + 'M\x1b[<0;' + x + ';' + y + 'm')
  const copied = async (expected: string) => {
    for (let tries = 0; tries < 50; tries++) {
      if (readFileSync(root + '/copied', 'utf8') === expected) return
      await wait(30)
    }
    assert.equal(readFileSync(root + '/copied', 'utf8'), expected)
  }
  clickCopy(line + 1)
  await copied(numbered)
  keys('/copy', 'Enter')
  await copied('work')
  await wait(1700)
  wheel('up', 4)
  await frame('12 lines up')
  wheel('up')
  await frame('15 lines up')
  wheel('down', 2)
  await frame('9 lines up')
  keys('PPage')
  await frame('30 lines up')
  keys('NPage')
  await frame('9 lines up')
  keys('/resum')
  await frame('❯ /resum▏')
  wheel('up')
  await frame('13 lines up')
  keys('C-u')
  await frame('12 lines up')
  keys('Home')
  await frame('ping')
  keys('End')
  await frame('row-199')
  keys('draft', 'C-t')
  assert.match(await frame('ping'), /❯ draft▏/)
  keys('C-g')
  assert.match(await frame('row-199'), /❯ draft▏/)
  keys('C-f', 'ROW-00')
  assert.match(await frame('10/10'), /row-009/)
  keys('Enter')
  await frame('9/10')
  keys('Down')
  await frame('10/10')
  keys('C-u', 'no-match-999')
  await frame('No matches')
  keys('Escape')
  assert.match(await frame('❯ draft▏'), /row-199/)
  keys('C-u', '@codex stream', 'Enter')
  await frame('stream-start')
  keys('draft')
  wheel('up', 12)
  const before = await frame('36 lines up')
  const firstNumber = before.match(/row-\d+/)?.[0]
  assert(firstNumber)
  await wait(800)
  const pinned = await frame('37 lines up')
  assert.equal(pinned.match(/row-\d+/)?.[0], firstNumber)
  tmux('resize-window', '-x', '75', '-y', '21')
  await wait(180)
  const resized = await frame('❯ draft▏')
  assert.equal(resized.match(/row-\d+/)?.[0], firstNumber)
  keys('C-g')
  assert.match(await frame('stream-end'), /❯ draft▏/)
  keys('C-u', '/auto off', 'Enter')
  await frame('AUTO OFF')
  keys('@codex long-write', 'Enter')
  await wait(300)
  const approval = () => tmux('capture-pane', '-p')
  assert.match(approval(), /Approval for codex/)
  keys('C-y')
  await wait(120)
  assert.match(approval(), /Read to end/)
  wheel('down', 10)
  await wait(200)
  assert.match(approval(), /last change/)
  assert.match(approval(), /Ctrl\+Y allow/)
  keys('C-n')
  await frame('decline')
  keys('@codex write', 'Enter')
  await wait(250)
  assert.match(approval(), /\+hi/)
  keys('C-y')
  await frame('accept')
  tmux('resize-window', '-x', '120', '-y', '35')
  await wait(180)
  await frame('@codex · 1 tool')
  keys('/tools', 'Enter')
  await frame('@codex tool')
  keys('/tools', 'Enter')
  await frame('@codex · 1 tool')
  keys('/rename', 'Space', 'Saved', 'Enter')
  await frame('Renamed to Saved')
  keys('/new', 'Enter')
  assert.match(await frame('Message all agents'), /AUTO OFF/)
  await wait(600)
  keys('/sessions', 'Enter')
  await wait(250)
  assert.match(tmux('capture-pane', '-p'), /Saved/)
  wheel('down')
  await wait(120)
  assert.match(tmux('capture-pane', '-p'), /❯ Saved/)
  keys('Enter')
  await frame('Message all agents')
  await frame('accept')
  keys('PPage')
  await frame('row-199')
  keys('Home')
  await frame('pong')
  keys('C-g')
  await frame('accept')
  keys('/comms', 'Enter')
  await frame('No peer messages yet')
  keys('/chat', 'Enter')
  await frame('accept')
  keys('/auto on', 'Enter')
  await frame('AUTO ON')
  keys('@claude auto-read', 'Enter')
  await frame('auto-read-allow')
  keys('@claude auto-search', 'Enter')
  await frame('auto-search-allow')
  keys('@codex write', 'Enter')
  await wait(250)
  const autoResult = await frame('AUTO ON')
  assert.match(autoResult, /search-allow[\s\S]*accept/)
  keys('/auto off', 'Enter')
  await frame('Auto-accept is off')
  keys('@claude auto-search', 'Enter')
  await wait(250)
  assert.match(approval(), /mcp__fixture__search/)
  keys('C-n')
  await frame('auto-search-deny')
  keys('C-c', 'C-c')
  await wait(800)
  assert.throws(() => tmux('list-panes'))
  launch('-c')
  await frame('Peers live')
  assert.match(await frame('AUTO ON'), /Saved/)
  await wait(700)
  keys('@claude auto-shell', 'Enter')
  await frame('auto-shell-allow')
  keys('@codex write', 'Enter')
  await wait(300)
  assert.match(await frame('AUTO ON'), /auto-shell-allow[\s\S]*accept/)
  keys('C-c', 'C-c')
  await wait(800)
  launch('-c', '--no-auto')
  await frame('Peers live')
  assert.match(await frame('AUTO OFF'), /Saved/)
  await wait(700)
  keys('@claude auto-shell', 'Enter')
  await wait(300)
  assert.match(approval(), /Auto off · \/auto on after review/)
  keys('C-n')
  await frame('auto-shell-deny')
  keys('@codex preview-diff', 'Enter')
  assert.doesNotMatch(await frame('+40 −1'), /hidden-tail/)
  keys('C-f', 'hidden-tail')
  assert.match(await frame('1/1'), /hidden-tail/)
  keys('Escape')
  await frame('+40 −1')
  keys('/diffs', 'Enter')
  await frame('+hidden-tail')
  keys('/diffs', 'Enter')
  assert.doesNotMatch(await frame('+40 −1'), /hidden-tail/)
  keys('C-c', 'C-c')
  await wait(800)
  assert.throws(() => tmux('list-panes'))
  // Exercise real mouse coordinates with a blocked review in the temporary pair.
  const db = new DatabaseSync(root + '/.tussle/tussle.db')
  const session = String(db.prepare('SELECT id FROM session_info ORDER BY updated DESC LIMIT 1').get()!.id)
  const tasks = new Tasks(db, session, () => {})
  for (const choice of ['Custom', 'Approve', 'Revise']) {
    const { id } = tasks.create('claude', 'Review fixture')
    const owner = choice === 'Revise' ? 'codex' : 'claude'
    tasks.claim(owner, id)
    for (let i = 0; i < 2; i++) {
      tasks.update(owner, id, 'submit', 'Ready to ship')
      tasks.update(owner === 'claude' ? 'codex' : 'claude', id, 'request_changes', 'Need tests')
    }
    launch('-c')
    await frame('DECISION NEEDED')
    if (choice === 'Revise') keys('C-b')
    if (choice === 'Revise') await frame('BOARD')
    if (choice === 'Revise') tmux('resize-window', '-x', '60', '-y', '30')
    const label =
      choice === 'Custom'
        ? 'Give my own instructions'
        : choice === 'Approve'
          ? 'Accept Claude’s implementation'
          : 'Request Claude’s changes'
    const lines = (await frame(label)).split('\n')
    const y = lines.findIndex((l) => l.includes(label)) + 1
    const x = lines[y - 1].indexOf(label) + 2
    const click = (end: number) =>
      tmux('send-keys', '-l', '\x1b[<0;' + x + ';' + y + 'M\x1b[<0;' + end + ';' + y + 'm')
    click(1)
    await wait(120)
    assert.equal(tasks.list().at(-1)?.status, 'blocked')
    click(x)
    if (choice === 'Custom') {
      await frame('/resolve ' + id.slice(0, 8) + ' revise ')
      keys('Add regression coverage', 'Enter')
    }
    await frame('Decision · @you')
    await frame((owner === 'claude' ? 'Claude' : 'Codex') + ' received decision')
    assert.match(await frame('@tussle → @all'), /Peers live/)
    assert.equal(tasks.list().at(-1)?.status, choice === 'Approve' ? 'approved' : 'changes')
    if (choice === 'Custom') assert.equal(tasks.list().at(-1)?.note, 'Add regression coverage')
    keys('C-c', 'C-c')
    await wait(900)
  }
  db.close()
  launch('-c')
  await frame('Message all agents')
  keys('/settings', 'Enter')
  await wait(240)
  assert.match(tmux('capture-pane', '-p'), /TUSSLE \/ Settings/)
  // Each agent has name, color and on/off rows, then activity style, Save and Reset.
  keys('Enter', 'C-u', 'Nova', 'Enter', 'Down', 'Right', ...Array(9).fill('Down'), 'Enter')
  await frame('Nova')
  keys('@nov', 'Tab')
  await frame('@Nova ▏')
  keys('check', 'Enter')
  await frame('@Nova → @you')
  keys('@codex scroll-fixture', 'Enter')
  await frame('after-tools')
  wheel('up')
  assert.match(await frame('3 lines up'), /@codex · 2 tools/)
  keys('C-c', 'C-c')
  await wait(850)
  launch('-c', '--no-auto')
  await frame('Message all agents')
  await wait(450)
  keys('@ NOVA auto-search', 'Enter')
  for (let tries = 0; tries < 40 && !approval().includes('mcp__fixture__search'); tries++) await wait(50)
  assert.match(approval(), /mcp__fixture__search/)
  keys('C-n')
  await frame('auto-search-deny')
  keys('/capa', 'Tab')
  await frame('❯ /capabilities ▏')
  keys('jira', 'Enter')
  const filtered = await frame('getJiraIssue')
  assert.match(filtered, /atlassian/)
  assert.doesNotMatch(filtered, /screenshot|DO NOT EXPOSE|example.invalid/)
  keys('/capabilities', 'Enter')
  await frame('screenshot')
  writeFileSync(root + '/local-tool', '#!/bin/sh\necho expanded-home-path\n', { mode: 0o700 })
  keys('!~/local-tool', 'Enter')
  await frame('expanded-home-path')
  keys('!/bin/pwd; echo stderr-check >&2; exit 7')
  await frame('Enter runs directly')
  keys('Enter')
  const shellFrame = await frame('Local shell · exit 7')
  assert(shellFrame.includes(root))
  assert.match(shellFrame, /stderr-check\s+│/)
  keys('!echo live-$((8+1)); sleep 30', 'Enter')
  await frame('live-9')
  keys('Escape')
  await frame('Local shell · stopped')
  keys('!echo $$ > shell-pid; sleep 30', 'Enter')
  await frame('Local shell · running')
  await wait(200)
  const pid = Number(readFileSync(root + '/shell-pid', 'utf8'))
  assert(pid > 1)
  keys('C-c', 'C-c')
  await wait(1600)
  assert.throws(() => process.kill(-pid, 0), { code: 'ESRCH' })
  launch('-c')
  await frame('Message all agents')
  await wait(500)
  const picker = async (pattern: RegExp) => {
    let screen = ''
    for (let tries = 0; tries < 80; tries++) {
      await wait(50)
      screen = tmux('capture-pane', '-p')
      if (pattern.test(screen)) return screen
    }
    assert.match(screen, pattern)
    return screen
  }
  keys('ping', 'Enter')
  await frame('working 0:')
  keys('Left')
  await picker(/CURRENT SESSION/)
  keys('/', 'Saved')
  await picker(/Search › Saved/)
  keys('Enter')
  await picker(/Showing matches/)
  keys('Escape')
  await wait(110)
  keys('d')
  await picker(/Stop all agents/)
  keys('n')
  await picker(/D Delete/)
  keys('d')
  await picker(/Stop all agents/)
  tmux('pipe-pane', 'cat > "' + root + '/switch-screen"')
  keys('y')
  const after = await picker(/TUSSLE \/ Sessions(?![\s\S]*CURRENT SESSION)/)
  assert.doesNotMatch(after, /❯ Saved/)
  keys('t')
  await picker(/❯ Saved/)
  keys('Enter')
  await picker(/Restored/)
  keys('t')
  await picker(/❯ Saved/)
  keys('Enter')
  await frame('Message all agents')
  tmux('pipe-pane')
  await wait(100)
  const transition = readFileSync(root + '/switch-screen', 'utf8')
  assert(transition.length > 100, 'Missing terminal capture')
  assert(!transition.includes('\x1b[?1049l'), 'Session switch exposed the shell')
  assert(!transition.includes('\x1b[?1049h'), 'Session switch re-entered the alternate screen')
  keys('C-c', 'C-c')
  await wait(850)
  assert.throws(() => tmux('list-panes'))
  // A conversation started before git init must stay in the launch directory.
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args],
      { cwd: root, encoding: 'utf8' },
    )
  git('init', '-q')
  git('commit', '--allow-empty', '-qm', 'base')
  launch('-c')
  assert.match(await frame('Shared directory'), /Saved/)
  keys('C-c', 'C-c')
  await wait(900)
  launch()
  await frame('Shared directory')
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1)
  keys('C-c', 'C-c')
  await wait(900)
  launch('--worktree')
  await frame('Separate worktrees')
  assert.equal(git('worktree', 'list').trim().split('\n').length, 3)
  keys('C-c', 'C-c')
  await wait(900)
  launch('-c')
  await frame('Separate worktrees')
  keys('C-c', 'C-c')
  await wait(900)
  const database = new DatabaseSync(root + '/.tussle/tussle.db')
  database.exec(
    "UPDATE sessions SET fingerprint='changed' WHERE id=(SELECT id FROM session_info ORDER BY updated DESC LIMIT 1)",
  )
  database.close()
  launch('-c')
  await picker(/Saved profiles changed/)
  keys('Enter')
  await picker(/Saved profiles changed/)
  keys('Down', 'Enter')
  await frame('Shared directory')
  keys('C-c', 'C-c')
  await wait(900)
  console.log('Composer checks passed')
} finally {
  try {
    tmux('kill-server')
  } catch {}
  rmSync(root, { recursive: true, force: true })
}
