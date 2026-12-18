import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const registry = 'https://registry.npmjs.org/'
const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const names = ['@hillock-tech/tussle', 'tussle']

// A retry may follow a successful first publish and a failed second publish.
// Never silently accept an unrelated package already occupying this version.
export async function needsPublish(pkg, request = fetch) {
  const url = registry + encodeURIComponent(pkg.name) + '/' + pkg.version
  const response = await request(url)
  if (response.status === 404) return true
  if (!response.ok) throw Error('Registry lookup failed for ' + pkg.id + ': ' + response.status)
  const existing = await response.json()
  if (!pkg.integrity || existing.dist?.integrity !== pkg.integrity)
    throw Error(pkg.id + ' already exists with different contents')
  return false
}

export function pack(dir) {
  for (const file of [...manifest.files, 'README.md'])
    cpSync(join(root, file), join(dir, file), { recursive: true })
  return names.map((name) => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...manifest, name }, null, 2) + '\n')
    const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json'], {
      cwd: dir, encoding: 'utf8',
    }))
    if (pkg.name !== name || !pkg.files.some((f) => f.path === manifest.bin.tussle))
      throw Error('Invalid CLI package for ' + name)
    return pkg
  })
}

async function main() {
  const publish = process.argv[2] === '--publish'
  if (process.argv.length > (publish ? 3 : 2)) throw Error('Usage: node scripts/release.mjs [--publish]')
  if (publish && (!process.env.NODE_AUTH_TOKEN || process.env.GITHUB_REF_NAME !== 'v' + manifest.version))
    throw Error('Publishing requires NODE_AUTH_TOKEN and a matching release tag')
  const dir = mkdtempSync(join(tmpdir(), 'tussle-release-'))
  try {
    const packages = pack(dir)
    const pending = publish ? await Promise.all(packages.map((pkg) => needsPublish(pkg))) : [true, true]
    for (const [index, pkg] of packages.entries()) {
      if (!pending[index]) {
        console.log('Already published ' + pkg.id)
        continue
      }
      execFileSync('npm', [
        'publish', join(dir, pkg.filename), '--access', 'public', '--ignore-scripts',
        '--registry', registry, ...(publish ? [] : ['--dry-run']),
      ], { stdio: 'inherit' })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
