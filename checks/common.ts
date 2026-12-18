import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
export const cwd = mkdtempSync(tmpdir() + '/tussle-')
execFileSync('git', ['init', '-q'], { cwd })
export const first =
  'Remember the word LANTERN for this session. Use the file editing tool now to create probe.txt containing ok in the current directory. If denied, do not retry. Reply only DONE.'
export const second = 'Reply only with the remembered word followed by 83. No tools.'
export const third = 'Write a 500 line numbered list of English nouns, one per line. No tools.'
export const last = 'Reply only with the remembered word. No tools.'
export const timeout = setTimeout(() => {
  throw Error('Probe timeout')
}, 120000)
