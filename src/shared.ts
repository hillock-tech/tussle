import { randomUUID } from 'node:crypto'
import type { Agent } from './profile.js'
import type { Task } from './tasks.js'

// One shared round spans the two native turns. A steer keeps the same speaker.
// Closing or replacing a round releases waiting MCP calls without forwarding stale notes.
export class SharedReply {
  speaker: Agent = 'codex'
  active = new Set<Agent>()
  private id = ''
  private result?: string
  private waiting = new Set<() => void>()
  start(tasks: Task[], text: string) {
    const owner = tasks.find((t) => t.owner && text.includes(t.id.slice(0, 8)))?.owner
    if (!this.active.size) this.speaker = owner ?? (this.speaker === 'claude' ? 'codex' : 'claude')
    this.pause()
    this.id = randomUUID()
    this.active = new Set(['claude', 'codex'])
  }
  isContributor(a: Agent) {
    return this.active.has(a) && this.speaker !== a
  }
  prompt(a: Agent, text: string, live: boolean) {
    const role = this.isContributor(a) ? 'contributor' : 'speaker'
    const comms = live ? 'round ' + this.id : 'Messaging paused. Do not exchange notes.'
    return (
      '[Tussle Both] You are the ' +
      role +
      '. @' +
      this.speaker +
      ' reports to the user. ' +
      comms +
      '\n' +
      text
    )
  }
  done(a: Agent) {
    if (!this.active.delete(a)) return
    for (const release of this.waiting) release()
  }
  pause() {
    this.id = ''
    this.result = undefined
    for (const release of this.waiting) release()
  }
  note(a: Agent, id: string, text: string) {
    if (id !== this.id || !this.isContributor(a)) return
    this.result = text
    for (const release of this.waiting) release()
  }
  async read(a: Agent, id: string) {
    if (a !== this.speaker || !this.active.has(a) || this.id !== id) return null
    if (!this.result && this.active.size === 2)
      await new Promise<void>((resolve) => {
        const release = () => {
          clearTimeout(timer)
          this.waiting.delete(release)
          resolve()
        }
        const timer = setTimeout(release, 20000)
        this.waiting.add(release)
      })
    return this.id === id && this.active.has(a) ? (this.result ?? null) : null
  }
}
