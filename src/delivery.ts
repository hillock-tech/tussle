import type { PeerMessage } from './messaging.js'
import type { Task } from './tasks.js'
import { PeerCancelled } from './agent.js'

export class PeerDelivery {
  private latest = new Map<string, string>()
  constructor(private tasks: () => Task[]) {}

  prepare(message: PeerMessage) {
    const { taskId, type, from, replyTo, id } = message
    // Only duplicate reviews and replies with the same parent supersede each other.
    const key = type === 'review' && taskId ? from + ':review:' + taskId
      : type === 'reply' && replyTo ? from + ':reply:' + replyTo : undefined
    if (key) this.latest.set(key, id)
    const lookup = () => {
      if (!taskId) return
      const matches = this.tasks().filter((t) => t.id.startsWith(taskId))
      return matches.length === 1 ? matches[0] : undefined
    }
    const initial = lookup()
    return {
      refresh: () => {
        const current = lookup()
        const superseded = key && this.latest.get(key) !== id
        const closed = current && ['approved', 'complete'].includes(current.status)
        if (type === 'review' && (superseded || closed)) throw new PeerCancelled()
        return JSON.stringify({
          ...message,
          taskStatus: taskId ? current?.status ?? 'unknown' : undefined,
          stale: superseded || closed || current?.status !== initial?.status ||
            current?.rounds !== initial?.rounds || undefined,
        })
      },
      release: () => {
        if (key && this.latest.get(key) === id) this.latest.delete(key)
      },
    }
  }
}
