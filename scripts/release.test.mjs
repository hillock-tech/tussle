import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { names, needsPublish, pack } from './release.mjs'

test('releases publish only the plain name for now', () => {
  assert.deepEqual(names, ['tussle'])
})

test('both tarballs contain the CLI and the same files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tussle-pack-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const packages = pack(dir, ['@hillock-tech/tussle', 'tussle'])
  assert.deepEqual(packages.map((p) => p.name), ['@hillock-tech/tussle', 'tussle'])
  const [a, b] = packages
  assert.equal(a.version, b.version)
  const files = (p) => p.files.filter((f) => f.path !== 'package.json')
  assert.deepEqual(files(a), files(b))
  assert.ok(files(a).some((f) => f.path === 'dist/cli.js' && (f.mode & 0o111)))
  assert.ok(files(a).some((f) => f.path === 'LICENSE'), 'ships the license')
})

test('retry skips identical packages and stops on conflicts or registry failures', async () => {
  const pkg = { name: '@hillock-tech/tussle', version: '0.1.0', integrity: 'sha512-example' }
  const response = (status, integrity) => async () => Response.json({ dist: { integrity } }, { status })
  assert.equal(await needsPublish(pkg, response(404)), true)
  assert.equal(await needsPublish(pkg, response(200, pkg.integrity)), false)
  await assert.rejects(needsPublish(pkg, response(200, 'other')), /different contents/)
  await assert.rejects(needsPublish(pkg, response(403)), /403/)
})
