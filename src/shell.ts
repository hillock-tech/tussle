import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { redact } from './profile.js'

// Local terminal output stays in memory and never enters an agent's transcript.
export function runShell(command: string, update: (text: string, status: string) => void) {
  const child = spawn(process.env.SHELL || '/bin/sh', ['-c', command], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1' },
  })
  let output = ''
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  const paint = (status: string) => {
    clearTimeout(timer)
    timer = undefined
    const text = stripVTControlCharacters(output).replace(/\r\n?/g, '\n').trimEnd()
    update(redact(text), status)
  }
  const append = (chunk: string) => {
    output += chunk
    if (output.length > 65536) output = '[Earlier output trimmed]\n' + output.slice(-65000)
    if (!timer) timer = setTimeout(() => paint('running'), 50)
  }
  child.stdout.setEncoding('utf8').on('data', append)
  child.stderr.setEncoding('utf8').on('data', append)
  child.on('error', (e) => append(e.message))
  // A pipeline may keep the pipes open after the shell itself exits.
  const signal = (sig: NodeJS.Signals) => {
    if (!child.pid) return
    try {
      process.kill(-child.pid, sig)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      // macOS can deny cleanup of a detached process group after its leader exits.
      if (code === 'EPERM' && (child.exitCode !== null || child.signalCode !== null)) return
      if (code !== 'ESRCH') throw e
    }
  }
  let force: NodeJS.Timeout | undefined
  const done = new Promise<void>((resolve) => {
    child.once('exit', () => signal('SIGKILL'))
    child.once('close', (code, sig) => {
      clearTimeout(force)
      paint(stopped ? 'stopped' : sig || 'exit ' + code)
      resolve()
    })
  })
  return {
    done,
    stop() {
      if (!stopped) {
        stopped = true
        signal('SIGINT')
        force = setTimeout(() => signal('SIGKILL'), 700)
      }
      return done
    },
  }
}
