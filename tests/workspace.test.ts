import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.js'
import { workspacePreview } from '../src/workspace.js'
import { Room } from '../src/ui.js'

test('workspace mode, excluded launch edits and previews across resume', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tussle-preview-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      '-c', 'commit.gpgSign=false', ...args], { cwd })
  git(root, 'init', '-q')
  const before = process.cwd()
  process.chdir(root)
  let store: Store
  try {
    store = new Store()
  } finally {
    process.chdir(before)
  }
  t.after(() => store.db.close())
  const pair = { claude: 'work', codex: 'work' }
  const profile = { default: 'work', profiles: { work: { binary: 'unused', args: [], env: {} } } }
  const config = { claude: profile, codex: profile, repos: {} }
  const open = (id = 'new', worktrees = false) => store.open(pair, config, id, worktrees)
  const shared = open()
  assert.equal(shared.isolated, false)
  assert.equal(shared.workspaceWarning, undefined)
  assert.match(await workspacePreview(shared), /Shared directory/)
  writeFileSync(join(root, 'file'), 'base\n')
  git(root, 'add', 'file')
  git(root, 'commit', '-qm', 'base')
  assert.equal(open(shared.id).isolated, false)
  assert.equal(open().isolated, false)
  const session = open('new', true)
  assert.equal(session.isolated, true)
  assert.equal(session.workspaceWarning, undefined)
  writeFileSync(join(root, 'file'), 'launch only\n')
  git(root, 'add', 'file')
  const dirty = open(session.id)
  assert.match(new Room(dirty, pair, pair).rows.at(-1)!.text, /excluded/)
  git(root, 'commit', '-qm', 'advance launch')
  writeFileSync(join(root, 'local'), 'untracked')
  assert.match(open(session.id).workspaceWarning!, /excluded/)
  writeFileSync(join(session.paths.claude, 'file'), 'first edit\n')
  git(session.paths.claude, 'commit', '-qam', 'edit')
  writeFileSync(join(session.paths.codex, 'file'), 'second edit\n')
  const resumed = open(session.id)
  writeFileSync(join(session.paths.codex, 'new\nfile'), 'private text')
  assert.equal(resumed.baseCommit, session.baseCommit)
  const preview = await workspacePreview(resumed)
  assert.match(preview, /claude · tussle\/.*\/claude vs .*\+first edit/s)
  assert.match(preview, /codex · tussle\/.*\/codex vs .*\+second edit/s)
  assert.doesNotMatch(preview, /launch only/)
  assert.match(preview, /Committed heads merge cleanly/)
  assert.match(preview, /codex · [^\n]+Untracked: 1/)
  assert.match(preview, /claude · [^\n]+Untracked: 0/)
  assert.doesNotMatch(preview, /private text/)
  git(session.paths.codex, 'commit', '-qam', 'conflict')
  const snapshot = () => [
    git(root, 'show-ref'),
    ...Object.values(session.paths).map((cwd) => git(cwd, 'status', '--porcelain')),
  ]
  const prior = snapshot()
  assert.match(await workspacePreview(resumed), /Merge conflicts between committed heads/)
  assert.deepEqual(snapshot(), prior)
})
