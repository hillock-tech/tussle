import { homedir } from 'node:os'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse } from 'shell-quote'
import type { Interface } from 'node:readline/promises'

export const configPath = homedir() + '/.config/tussle/config.json'
export const agents = ['claude', 'codex'] as const
export type Agent = (typeof agents)[number]
export type Profile = { binary: string; args: string[]; env: Record<string, string> }
export type Pair = Record<Agent, string>
export type Config = Record<Agent, { default: string; profiles: Record<string, Profile> }> & {
  appearance?: import('./settings.js').Appearance
  repos: Record<string, Partial<Pair>>
}
export const expand = (s: string) => s.replace(/^~\//, homedir() + '/')
function base(binary: string) {
  return { default: 'regular', profiles: { regular: { binary, args: [], env: {} } } }
}
export function config(): Config {
  if (!existsSync(configPath)) return { claude: base('claude'), codex: base('codex'), repos: {} }
  const c = JSON.parse(readFileSync(configPath, 'utf8'))
  c.repos ??= {}
  return c
}
const forbidden = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION/i
export const redact = (s: string) =>
  s
    .replace(
      /(?<![\w-])((?:[\w-]*(?:key|token|password|secret|authorization|credential|cookie)[\w-]*)["']?\s*[:=]\s*["']?(?:Bearer )?)[^"'\s,}]+/gi,
      '$1[redacted]',
    )
    .replace(
      /(?:Bearer\s+|sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|eyJ)[\w./+=-]{8,}/gi,
      '[redacted]',
    )
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/g, '$1[redacted]@')
export function prepare(p: Profile) {
  if (!p?.binary || !Array.isArray(p.args) || !p.env) throw Error('Invalid profile')
  const raw = JSON.stringify(p)
  if (
    redact(raw) !== raw ||
    p.args.some((a) => forbidden.test(a) || /--(yolo|dangerously|permission-mode|sandbox|full-auto)/.test(a))
  )
    throw Error('Remove credentials or permission overrides from the profile')
  const env = { ...process.env }
  for (const key of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'CODEX_THREAD_ID',
    'CODEX_SESSION_ID',
    'CODEX_TOOL_CALL_ID',
  ])
    delete env[key]
  for (const [key, val] of Object.entries(p.env)) {
    if (forbidden.test(key)) throw Error('Forbidden environment variable ' + key)
    env[key] = expand(val)
  }
  return { binary: expand(p.binary), args: p.args, env }
}
export function profile(agent: Agent, name: string, c = config()) {
  const p = c[agent].profiles[name]
  if (!p) throw Error('Unknown ' + agent + ' profile ' + name)
  return prepare(p)
}
export type Launch = ReturnType<typeof prepare>
export function select(c: Config, roots: string[], flags: Partial<Pair>, previous?: Pair) {
  const repo = roots
    .map((root) => Object.entries(c.repos).find(([path]) => resolve(expand(path)) === root)?.[1])
    .find(Boolean)
  const pair = {} as Pair,
    overrides: string[] = []
  for (const a of agents) {
    const selected = flags[a] ?? repo?.[a] ?? previous?.[a] ?? c[a].default
    profile(a, selected, c)
    pair[a] = selected
    if (flags[a] && repo?.[a] && selected !== repo[a]) overrides.push(a + ' ' + repo[a] + ' → ' + selected)
  }
  return { pair, overrides }
}
export function inspect(a: Agent, p: Launch) {
  const run = (...args: string[]) =>
    spawnSync(p.binary, [...p.args, ...args], { env: p.env, encoding: 'utf8', timeout: 15000 })
  const version = run('--version').stdout?.trim().split('\n')[0] || 'unavailable'
  const r = a === 'claude' ? run('auth', 'status') : run('login', 'status')
  let login = ''
  if (r.status === 0) {
    if (a === 'claude') {
      const s = JSON.parse(r.stdout)
      if (
        s.loggedIn &&
        s.authMethod === 'claude.ai' &&
        s.subscriptionType &&
        (!s.apiKeySource || s.apiKeySource === 'none')
      )
        login = 'Claude ' + s.subscriptionType
    } else if (/Logged in using ChatGPT/i.test(r.stdout + r.stderr)) login = 'ChatGPT'
  }
  return { version, login }
}
export function fromWords(line: string): Profile {
  const words = parse(line, { HOME: homedir() })
  if (words.some((w) => typeof w !== 'string') || /\$(?!HOME\b|\{HOME\})|\x60/.test(line))
    throw Error('Only simple aliases with literal flags and environment assignments are supported')
  const list = words as string[],
    env: Profile['env'] = {}
  if (list[0] === 'env') list.shift()
  while (/^\w+=/.test(list[0])) {
    const entry = list.shift()!,
      i = entry.indexOf('=')
    env[entry.slice(0, i)] = entry.slice(i + 1)
  }
  if (list[0] === 'command') list.shift()
  const p = { binary: list.shift()!, args: list, env }
  prepare(p)
  return p
}
export async function add(c: Config, rl: Interface) {
  const a = (await rl.question('Agent (claude/codex) ')) as Agent
  if (!agents.includes(a)) throw Error('Unknown agent')
  const name = await rl.question('New profile name ')
  if (!/^[\w-]+$/.test(name) || name in c[a].profiles) throw Error('Choose a new profile name')
  const alias = await rl.question('Shell alias, or Enter for manual setup ')
  let line: string
  if (alias) {
    if (!/^[\w-]+$/.test(alias)) throw Error('Invalid alias name')
    const r = spawnSync(process.env.SHELL || '/bin/sh', ['-ic', 'alias ' + alias], { encoding: 'utf8' })
    const raw = r.stdout
      .trim()
      .split('\n')
      .at(-1)!
      .replace(/^alias /, '')
    if (r.status || !raw.startsWith(alias + '=')) throw Error('Alias not found')
    line = String(parse(raw.slice(alias.length + 1))[0])
  } else line = await rl.question('Command with optional ENV=value and flags (no secrets) ')
  const p = fromWords(line)
  c[a].profiles[name] = p
  saveConfig(c)
}
export function saveConfig(c: Config) {
  for (const agent of agents) for (const item of Object.values(c[agent].profiles)) prepare(item)
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 })
  const tmp = configPath + '.' + process.pid
  writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(tmp, configPath)
}
