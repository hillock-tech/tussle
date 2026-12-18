import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { resumeCandidates } from '../src/profile.js'
import { Store } from '../src/store.js'

const pair = { claude: 'work', codex: 'work' }
const trio = { ...pair, antigravity: 'regular' }
const profile = { default: 'work', profiles: { work: { binary: 'fake', args: [], env: {} } } }
const config = { claude: profile, codex: profile, repos: {} }

test('resume considers the new provider only when enabled or already saved', () => {
  assert.deepEqual(resumeCandidates(pair), Object.keys(trio))
  assert.deepEqual(resumeCandidates(pair, ['antigravity']), Object.keys(pair))
  assert.deepEqual(resumeCandidates(trio, ['antigravity']), Object.keys(trio))
})

for (const isolated of [false, true]) {
  test('add a new conversation on resume without losing ' + (isolated ? 'worktrees' : 'shared history'), (t) => {
    const root = mkdtempSync(join(tmpdir(), 'tussle-resume-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
        '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8' }).trim()
    if (isolated) {
      git(root, 'init', '-q')
      git(root, 'commit', '--allow-empty', '-qm', 'base')
    }
    const cwd = process.cwd()
    process.chdir(root)
    let store: Store
    try {
      store = new Store()
    } finally {
      process.chdir(cwd)
    }
    t.after(() => store.db.close())
    const open: (profiles: typeof pair, c: typeof config, id: string, worktrees: boolean) =>
      ReturnType<Store['open']> = store.open.bind(store)
    const old = open(pair, config, 'new', isolated)
    old.save('claude', 'first')
    old.save('codex', 'second')
    old.record('codex', 'prompt', 'Earlier question')
    if (isolated) git(root, 'commit', '--allow-empty', '-qm', 'new head')
    assert.equal(store.open(pair, config, old.id).id, old.id)
    const changed = structuredClone(config)
    changed.codex.profiles.work.binary = 'changed'
    assert.throws(() => store.open(trio, changed, old.id), /profiles changed|profiles or workspace/i)
    const upgraded = store.open(trio, config, old.id)
    assert.equal(upgraded.id, old.id)
    assert.equal(upgraded.isolated, isolated)
    assert.equal(upgraded.ids.claude, 'first')
    assert.equal(upgraded.ids.codex, 'second')
    assert.equal(upgraded.ids.antigravity, undefined)
    assert.equal(upgraded.history()[0].text, 'Earlier question')
    assert.equal(upgraded.paths.codex, old.paths.codex)
    if (isolated) assert.equal(git(upgraded.paths.antigravity, 'rev-parse', 'HEAD'), old.baseCommit)
    else assert.equal(upgraded.paths.antigravity, old.paths.claude)
    upgraded.save('antigravity', 'third')
    assert.equal(store.open(trio, config, old.id).ids.antigravity, 'third')
    assert.deepEqual(JSON.parse(store.latest()!.profiles), trio)
  })
}
