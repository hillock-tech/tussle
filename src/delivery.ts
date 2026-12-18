import type { PeerMessage } from './messaging.js'
import type { Task } from './tasks.js'
import { PeerCancelled } from './agent.js'

export class PeerDelivery {
  private latest = new Map<string, string>()
  constructor(
    private tasks: () => Task[],
    private revision?: (id: string) => number | undefined,
  ) {}

  prepare(message: PeerMessage, extra?: { cause?: string; revision?: number }) {
    const { taskId, type, from, replyTo, id } = message
    // Only duplicate reviews and replies with the same parent supersede each other.
    // Keying by sender keeps independent reviews from multiple reviewers distinct.
    const key =
      type === 'review' && taskId
        ? from + ':review:' + taskId
        : type === 'reply' && replyTo
          ? from + ':reply:' + replyTo
          : undefined
    if (key) this.latest.set(key, id)
    const lookup = () => {
      if (!taskId) return
      const matches = this.tasks().filter((t) => t.id.startsWith(taskId))
      return matches.length === 1 ? matches[0] : undefined
    }
    const initial = lookup()
    const initialRevision = extra?.revision ?? (initial ? this.revision?.(initial.id) : undefined)
    return {
      refresh: () => {
        const current = lookup()
        const currentRevision = current ? this.revision?.(current.id) : undefined
        const superseded = key && this.latest.get(key) !== id
        const closed = current && ['approved', 'complete', 'blocked'].includes(current.status)
        const reviewOver =
          type === 'review' &&
          initial?.status === 'review' &&
          from === initial.owner &&
          current &&
          current.status !== 'review'
        if (type === 'review' && (superseded || closed || reviewOver)) throw new PeerCancelled()
        return JSON.stringify({
          ...message,
          ...(extra?.cause ? { cause: extra.cause } : {}),
          taskStatus: taskId ? current?.status ?? 'unknown' : undefined,
          taskRevision: taskId ? currentRevision : undefined,
          stale:
            superseded ||
            closed ||
            current?.status !== initial?.status ||
            current?.rounds !== initial?.rounds ||
            (initialRevision !== undefined && currentRevision !== undefined && currentRevision !== initialRevision) ||
            undefined,
        })
      },
      release: () => {
        if (key && this.latest.get(key) === id) this.latest.delete(key)
      },
    }
  }
}
