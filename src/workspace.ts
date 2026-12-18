import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { agents } from './profile.js'
import type { Store } from './store.js'

const run = promisify(execFile)

export async function workspacePreview(session: ReturnType<Store['open']>) {
  if (!session.isolated) return 'Shared directory. There are no separate agent branches to compare.'
  const previews = await Promise.all(
    agents.map(async (agent) => {
      const cwd = session.paths[agent]
      const git = async (...args: string[]) =>
        (await run('git', args, { cwd, timeout: 10000, maxBuffer: 256 * 1024 })).stdout.trimEnd()
      try {
        const branch = (await git('branch', '--show-current')) || 'detached HEAD'
        // Sessions created before base tracking have only the current launch HEAD for comparison.
        const base = session.baseCommit ?? (await git('merge-base', session.launchHead!, 'HEAD'))
        const title = agent + ' · ' + branch + ' vs ' + base.slice(0, 10) +
          (session.baseCommit ? '' : ' (merge base with launch HEAD)')
        const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative']
        const stat = await git(...args, '--stat=80,50,12', base, '--')
        if (!stat) return title + '\nNo tracked changes.'
        let patch: string
        try {
          patch = await git(...args, '--unified=2', base, '--')
        } catch (error: any) {
          if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
          return title + '\n' + stat + '\nPatch exceeds 256 KiB. Showing summary only.'
        }
        const lines = patch.split('\n')
        const snippet = lines.slice(0, 60).join('\n').slice(0, 6000)
        return title + '\n' + stat + '\n' + snippet + (snippet.length < patch.length ? '\n… truncated' : '')
      } catch {
        return agent + ' · Unable to compare this worktree. Check /paths and Git history.'
      }
    }),
  )
  return 'Includes committed and pending tracked changes. Untracked files omitted.\n' + previews.join('\n\n')
}
