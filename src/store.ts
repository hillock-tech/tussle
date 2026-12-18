import type { Usage } from './agent.js'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { entry, members, redact, type Agent, type Pair, type Config as Settings } from './profile.js'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
}
function discover(cwd: string) {
  try {
    return git(cwd, 'rev-parse', '--show-toplevel')
  } catch (e: any) {
    if (e.code === 'ENOENT' || e.status === 128) return undefined
    throw e
  }
}
function privateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) throw Error('Expected a local directory at ' + path)
  chmodSync(path, 0o700)
  return path
}
function rejectLink(path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error('Refusing to follow a symbolic link at ' + path)
}
export type Saved = {
  id: string
  profiles: string
  fingerprint: string
  claude: string | null
  codex: string | null
  antigravity?: string | null
  name: string
  updated: number
  preview: string | null
  prompts: number
  tasks: number
  claudePct: number | null
  codexPct: number | null
  antigravityPct?: number | null
}
// Older sessions included the compaction preference in the profile fingerprint.
function fingerprint(pair: Partial<Pair>, c: Settings, mode: 'shared' | 'worktrees', legacy = false) {
  const chosen = members(pair)
  const profiles = structuredClone(chosen.map((a) => entry(c, a).profiles[pair[a]!]))
  if (!legacy && chosen.includes('claude'))
    delete profiles[chosen.indexOf('claude')].env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
  return createHash('sha256').update(mode).update(JSON.stringify(profiles)).digest('hex')
}
export function sessionName(name: string) {
  const clean = redact(name)
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
  if (!clean) throw Error('Enter a session name.')
  return Array.from(clean).slice(0, 80).join('')
}
export class Store {
  root = process.cwd()
  repo = discover(this.root)
  profileRoots = this.repo
    ? [
        this.root,
        this.repo,
        dirname(git(this.root, 'rev-parse', '--path-format=absolute', '--git-common-dir')),
      ]
    : [this.root]
  dir = join(this.root, '.tussle')
  db: DatabaseSync
  constructor() {
    if (this.repo && git(this.root, 'ls-files', '--', '.tussle'))
      throw Error('Remove tracked .tussle files from Git before storing private session data here.')
    privateDir(this.dir)
    const ignore = join(this.dir, '.gitignore')
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n', { flag: 'wx', mode: 0o600 })
    const db = join(this.dir, 'tussle.db')
    rejectLink(db)
    this.db = new DatabaseSync(db)
    chmodSync(db, 0o600)
    this.db.exec(`PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, profiles TEXT, fingerprint TEXT, claude TEXT, codex TEXT);
   CREATE TABLE IF NOT EXISTS messages(session TEXT, agent TEXT, kind TEXT, text TEXT, time TEXT);
   CREATE TABLE IF NOT EXISTS trash(id TEXT PRIMARY KEY);
   CREATE TABLE IF NOT EXISTS session_info(id TEXT PRIMARY KEY,name TEXT,updated INTEGER);
   CREATE TABLE IF NOT EXISTS workspace_base(session TEXT PRIMARY KEY, sha TEXT);
   CREATE INDEX IF NOT EXISTS message_session ON messages(session);
   INSERT OR IGNORE INTO session_info(id,updated)
     SELECT id,coalesce((SELECT max(unixepoch(time))*1000 FROM messages WHERE session=s.id),0) FROM sessions s;
   CREATE TABLE IF NOT EXISTS meters(session TEXT,agent TEXT,used INTEGER,capacity INTEGER,PRIMARY KEY(session,agent));
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, session TEXT, owner TEXT, description TEXT, status TEXT);
   CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY, session TEXT, text TEXT);`)
    // Sessions from before the third agent have no column for its native session id.
    const columns = this.db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]
    if (!columns.some((c) => c.name === 'antigravity'))
      this.db.exec('ALTER TABLE sessions ADD COLUMN antigravity TEXT')
  }
  list(trashed = false) {
    return this.db
      .prepare(
        `SELECT s.*,coalesce(i.name,
      (SELECT substr(text,1,64) FROM messages WHERE session=s.id AND kind IN ('prompt','both') ORDER BY rowid LIMIT 1),'Untitled '||substr(s.id,1,8)) AS name,i.updated,
      (SELECT substr(text,1,360) FROM messages WHERE session=s.id AND kind IN ('prompt','both') ORDER BY rowid DESC LIMIT 1) AS preview,
      (SELECT count(*) FROM messages WHERE session=s.id AND kind IN ('prompt','both')) AS prompts,
      (SELECT count(*) FROM tasks WHERE session=s.id) AS tasks,
      (SELECT round(used*100.0/capacity) FROM meters WHERE session=s.id AND agent='claude') AS claudePct,
      (SELECT round(used*100.0/capacity) FROM meters WHERE session=s.id AND agent='codex') AS codexPct,
      (SELECT round(used*100.0/capacity) FROM meters WHERE session=s.id AND agent='antigravity') AS antigravityPct
      FROM sessions s JOIN session_info i ON i.id=s.id WHERE s.id ${trashed ? 'IN' : 'NOT IN'} (SELECT id FROM trash) ORDER BY i.updated DESC,s.rowid DESC`,
      )
      .all() as Saved[]
  }
  latest() {
    return this.list()[0] as Saved | undefined
  }
  trash(id: string, restore = false) {
    this.db
      .prepare(restore ? 'DELETE FROM trash WHERE id=?' : 'INSERT OR IGNORE INTO trash VALUES(?)')
      .run(id)
  }
  rename(id: string, name: string) {
    const title = sessionName(name)
    if (!this.db.prepare('UPDATE session_info SET name=? WHERE id=?').run(title, id).changes)
      throw Error('Unknown session.')
    return title
  }
  touch(id: string) {
    this.db
      .prepare(
        `INSERT INTO session_info(id,updated) VALUES(?,max(?,coalesce((SELECT max(updated)+1 FROM session_info),0)))
    ON CONFLICT(id) DO UPDATE SET updated=excluded.updated`,
      )
      .run(id, Date.now())
  }
  workspace(saved: Saved, c: Settings) {
    const pair: Pair = JSON.parse(saved.profiles)
    if (members(pair).some((a) => !Object.hasOwn(entry(c, a).profiles, pair[a]!))) return
    for (const mode of ['shared', 'worktrees'] as const) {
      if (
        saved.fingerprint === fingerprint(pair, c, mode) ||
        saved.fingerprint === fingerprint(pair, c, mode, true)
      )
        return mode
    }
  }
  resumeProblem(saved: Saved, c: Settings) {
    const mode = this.workspace(saved, c)
    if (!mode) return 'Saved profiles changed. Restore their settings or press N for a new session.'
    if (mode === 'worktrees') {
      if (!this.repo) return 'This session requires its original Git checkout.'
      for (const agent of members(JSON.parse(saved.profiles))) {
        if (!existsSync(join(this.dir, 'worktrees', saved.id, agent, '.git')))
          return 'Missing ' + agent + ' worktree. Restore it or press N for a new session.'
      }
    }
  }
  open(pair: Partial<Pair>, c: Settings, choice?: string, worktrees = false) {
    const prev =
      choice === 'new' ? undefined : choice ? this.list().find((s) => s.id === choice) : this.latest()
    const profiles = JSON.stringify(pair)
    const savedPair = prev && JSON.parse(prev.profiles)
    const expanding = savedPair && !savedPair.antigravity && !!pair.antigravity &&
      JSON.stringify({ ...savedPair, antigravity: pair.antigravity }) === profiles
    const mode = prev && (prev.profiles === profiles || expanding) ? this.workspace(prev, c) : undefined
    const resume = !!prev && !!mode
    if (choice && choice !== 'new' && !resume)
      throw Error(
        'Saved profiles changed or the session is unavailable. Restore the original settings or start a new session.',
      )
    if (resume) {
      const problem = this.resumeProblem(prev, c)
      if (problem) throw Error(problem)
    }
    const isolated = resume ? mode === 'worktrees' : worktrees
    let launchHead: string | undefined
    if (isolated) {
      if (!this.repo)
        throw Error('Worktrees require a Git repository. Run tussle without --worktree to use this folder.')
      try {
        launchHead = git(this.root, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')
      } catch (e: any) {
        if (e.status !== 1) throw e
        throw Error('Worktrees require a commit. Run tussle without --worktree to use this folder.')
      }
    }
    const id = resume ? prev.id : randomUUID()
    const paths = Object.fromEntries(members(pair).map((a) => [a, this.root])) as Pair
    let workspaceWarning: string | undefined
    let baseCommit = launchHead
    if (launchHead && this.repo) {
      if (resume) {
        const saved = this.db.prepare('SELECT sha FROM workspace_base WHERE session=?').get(id)
        baseCommit = saved?.sha as string | undefined
      }
      try {
        if (git(this.root, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'))
          workspaceWarning =
            'Uncommitted changes in the launch checkout are excluded from agent worktrees. Use /paths to see where agents work.'
      } catch {
        workspaceWarning = 'Could not check the launch checkout. Worktrees exclude uncommitted changes.'
      }
      const trees = privateDir(join(this.dir, 'worktrees'))
      const base = privateDir(join(trees, id))
      const start = relative(this.repo, this.root)
      for (const a of members(pair)) {
        const tree = join(base, a)
        if (!resume || (expanding && a === 'antigravity'))
          git(this.root, 'worktree', 'add', '-b', 'tussle/' + id + '/' + a, tree, baseCommit ?? launchHead)
        if (!existsSync(join(tree, '.git'))) throw Error('Missing worktree ' + tree)
        paths[a] = join(tree, start)
        mkdirSync(paths[a], { recursive: true })
      }
      if (!resume) this.db.prepare('INSERT INTO workspace_base VALUES(?,?)').run(id, launchHead)
    }
    if (!resume)
      this.db
        .prepare('INSERT INTO sessions(id,profiles,fingerprint) VALUES(?,?,?)')
        .run(id, profiles, fingerprint(pair, c, isolated ? 'worktrees' : 'shared'))
    else if (expanding)
      this.db.prepare('UPDATE sessions SET profiles=?, fingerprint=? WHERE id=?')
        .run(profiles, fingerprint(pair, c, mode), id)
    this.touch(id)
    const ids: Partial<Pair> = resume
      ? Object.fromEntries(members(pair).map((a) => [a, prev[a] || undefined]))
      : {}
    const log = join(privateDir(join(this.dir, 'logs')), id + '.jsonl')
    rejectLink(log)
    writeFileSync(log, '', { flag: 'a', mode: 0o600 })
    chmodSync(log, 0o600)
    const record = (agent: Agent, kind: string, value: unknown, from?: Agent | 'tussle') => {
      const time = new Date().toISOString()
      const data = JSON.parse(
        JSON.stringify(value, (key, v) =>
          /^(?:.*_)?(api_?key|token|secret|password|authorization|cookie|private_?key)$/i.test(key)
            ? '[redacted]'
            : typeof v === 'string'
              ? redact(v)
              : v,
        ),
      )
      const entry = {
        time,
        agent,
        profile: pair[agent],
        sessionId: ids[agent] || id,
        session: id,
        startedBy: from || 'user',
        kind,
        data,
      }
      appendFileSync(log, JSON.stringify(entry) + '\n')
      if (kind === 'prompt' || kind === 'both' || kind === 'continuation') this.touch(id)
      if (
        kind === 'both' ||
        kind === 'continuation' ||
        (!from && kind === 'prompt') ||
        kind === 'artifact' ||
        kind === 'response' ||
        kind.startsWith('peer:') ||
        kind.startsWith('note:')
      )
        this.db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(id, agent, kind, String(data), time)
    }
    return {
      id,
      paths,
      name: prev && resume ? sessionName(prev.name) : 'Untitled ' + id.slice(0, 8),
      replace: (a: Agent, nativeId?: string) => {
        const prior = ids[a]
        this.db.exec('BEGIN IMMEDIATE')
        try {
          this.db.prepare('UPDATE sessions SET ' + a + '=? WHERE id=?').run(nativeId ?? null, id)
          this.db.prepare('DELETE FROM meters WHERE session=? AND agent=?').run(id, a)
          this.db
            .prepare('INSERT INTO messages VALUES(?,?,?,?,?)')
            .run(id, a, 'event', nativeId ? 'Linked ' + nativeId : 'Fresh context', new Date().toISOString())
          this.db.exec('COMMIT')
        } catch (e) {
          this.db.exec('ROLLBACK')
          throw e
        }
        ids[a] = nativeId
        record(a, nativeId ? 'link' : 'reset', { prior, nativeId })
      },
      // Save the members after an agent is turned on or off, so resume brings back the same set.
      roster: (next: Partial<Pair>) => {
        this.db.prepare('UPDATE sessions SET profiles=?, fingerprint=? WHERE id=?')
          .run(JSON.stringify(next), fingerprint(next, c, isolated ? 'worktrees' : 'shared'), id)
      },
      isolated,
      baseCommit,
      launchHead,
      workspaceWarning,
      ids,
      log,
      record,
      usage: Object.fromEntries(
        this.db
          .prepare('SELECT * FROM meters WHERE session=?')
          .all(id)
          .map((r) => [r.agent, { used: Number(r.used), limit: Number(r.capacity) }]),
      ) as Partial<Record<Agent, Usage>>,
      saveUsage: (a: Agent, stats: Usage) =>
        this.db.prepare('INSERT OR REPLACE INTO meters VALUES(?,?,?,?)').run(id, a, stats.used, stats.limit),
      save: (a: Agent, s: string) => {
        ids[a] = s
        this.db.prepare('UPDATE sessions SET ' + a + '=? WHERE id=?').run(s, id)
      },
      history: () =>
        this.db
          .prepare('SELECT agent,kind,text,time FROM messages WHERE session=? ORDER BY rowid')
          .all(id)
          .map((r) => ({
            label:
              r.kind === 'artifact'
                ? 'Artifact · @' + r.agent
                : r.kind === 'continuation'
                  ? '@tussle → @all'
                  : r.kind === 'both'
                    ? '@you → @all'
                    : String(r.kind).startsWith('note:')
                      ? '@' + r.agent + ' → @' + String(r.kind).slice(5) + ' · note'
                      : r.kind === 'event'
                        ? 'Session · @' + r.agent
                        : String(r.kind).startsWith('peer:')
                          ? '@' + r.agent + ' → @' + String(r.kind).slice(5)
                          : r.kind === 'prompt'
                            ? '@you → @' + r.agent
                            : '@' + r.agent + ' → @you',
            text: String(r.text),
            time: String(r.time),
          })),
    }
  }
}
