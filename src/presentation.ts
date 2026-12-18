import type { Task } from './tasks.js'
import { redact } from './profile.js'

type Cards = readonly Pick<Task, 'id' | 'description'>[]
const uuid = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi
const commit = /^[a-f\d]{7,40}$/i
const command = /^\s*(?:[$!>%]|\/(?:resolve|track|tasks|continue|link|reset|handoff)\b|(?:[\w.-]+=\S+\s+)*(?:git|gh|npm|npx|pnpm|yarn|curl|wget|echo|printf|cat|rm|mv|cp|ls|cd|sh|bash|zsh|node|python3?|tussle|sudo|env|docker|kubectl)\s)/
const source = /^(?: {4}|\t|[+-](?! )|@@ |diff --git |--- |\+\+\+ )|^\s*(?:const|var|let|class|function|def|import|export|return|SELECT|UPDATE|INSERT|DELETE)\s|^\s*[\[{"]|\w+\s*[:=]\s*["']/

function lookup(key: string, tasks: Cards) {
  const lower = key.toLowerCase()
  const matches = tasks.filter((t) => t.id.toLowerCase().startsWith(lower))
  return matches.length === 1 ? matches[0] : undefined
}

export function taskName(task: Cards[number], tasks: Cards) {
  const title = redact(task.description).replace(/[\p{C}]/gu, ' ').trim()
    .replace(uuid, (id) => id.slice(0, 8))
  const duplicate = tasks.some((t) => t.id !== task.id && t.description === task.description)
  return duplicate ? title + ' (' + task.id.slice(0, 8) + ')' : title
}

// A separate heading adds context without rewriting the exact request.
export function approvalContext(payload: string, tasks: Cards): string {
  const names = new Set<string>()
  for (const id of payload.match(uuid) ?? []) {
    const task = lookup(id, tasks)
    if (task && !payload.includes(task.description)) names.add(taskName(task, tasks))
  }
  return [...names].join(', ')
}

// Only use this on display copies of prose. Raw tool payloads, diffs, shell
// rows and copyable source data must bypass presentation entirely.
export function present(text: string, tasks: Cards): string {
  if (!/[\da-f]{8}/i.test(text)) return text
  let fence = ''
  let continuation = false
  let diff = false
  return text.split('\n').map((line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence)) fence = ''
      return line
    }
    if (marker) {
      fence = marker
      return line
    }
    if (/^(?:diff --git |@@ |--- |\+\+\+ )/.test(line)) diff = true
    if (!line.trim()) diff = false
    if (continuation || command.test(line) || /\b(?:run|execute|shell|command|terminal)\s*:\s*\S/i.test(line)) {
      continuation = line.trimEnd().endsWith('\\')
      return line
    }
    if (diff || source.test(line)) return line
    // Keep Markdown code spans, links, paths and URL query strings verbatim.
    const protectedPart = /(`+[^`]*`+|`[^`]*$|\]\([^)]*\)|(?<!\S)(?:www\.\S+|\S*[/=]\S+))/gi
    // Agents often style a task reference as a standalone Markdown code span.
    // Unwrap only a recognized card ID, never an expression or a command.
    const spans = line.split(protectedPart)
    for (let i = 1; i < spans.length; i += 2) {
      const part = spans[i]
      if (/^`[\da-f-]{36}`$/i.test(part)) {
        const key = part.slice(1, -1)
        if (key.match(uuid) && lookup(key, tasks)) spans[i] = key
      } else if (/^`[\da-f]{7,40}`$/i.test(part) && spans[i + 1]?.startsWith(')')) {
        const prefix = spans.slice(Math.max(0, i - 2), i).join('')
        const key = /([\da-f-]{36})\s+\($/i.exec(prefix)?.[1]
        if (key && lookup(key, tasks)) spans[i] = part.slice(1, -1)
      }
    }
    const prose = spans.join('')
    return prose.split(protectedPart).map((part, i) => {
      if (i % 2) return part
      const reference = /( \()?(?:\btask\s+)?\b([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{8})\b(?:\s+\([\da-f]{7,40}\))?(\))?/gi
      return part.replace(reference, (raw, left, id: string, right, offset: number) => {
        if (id.length === 8 && /(?:commit|sha|revision)\s+$/i.test(part.slice(0, offset))) return raw
        const task = lookup(id, tasks)
        if (!task) return id.length === 8 ? raw : raw.replace(id, id.slice(0, 8))
        const name = taskName(task, tasks)
        if (left && right &&
          part.slice(0, offset).toLowerCase().endsWith(name.toLowerCase())) return ''
        return (left ?? '') + name + (right ?? '')
      })
    }).join('')
  }).join('\n')
}

// Stored peer summaries append commit, paths and task ID after the message.
// Keep the original row for copying and task linkage, including on resume.
export function presentPeer(text: string, tasks: Cards): string {
  const [kind, message, ...rest] = text.split(' · ')
  if (!message || !/^(?:request|review|reply|fyi)$/.test(kind)) return present(text, tasks)
  // Work backwards in the same order as the stored summary. Do not split
  // arbitrary prose, inline code or commands containing the separator.
  const tail = () => rest.at(-1) ?? ''
  const task = tail().length === 36 && tail().match(uuid) ? rest.pop() : undefined
  const paths = /^[\w./-]+(?:, [\w./-]+)*$/.test(tail()) && /[./]/.test(tail()) ? rest.pop() : undefined
  const hash = commit.test(tail()) ? rest.pop() : undefined
  const body = [message, ...rest].join(' · ')
  const rendered = present(body, tasks)
  const parts = [rendered]
  const seen = rendered.toLowerCase()
  if (hash && !body.toLowerCase().includes(hash.slice(0, 7).toLowerCase())) parts.push(hash)
  const missing = paths?.split(', ').filter((p) => !rendered.includes(p))
  if (missing?.length) parts.push(missing.join(', '))
  if (task) {
    const name = present(task, tasks)
    if (!seen.includes(name.toLowerCase())) parts.push(name)
  }
  return parts.join(' · ')
}

export function presentRow(row: { label: string; text: string; literal?: boolean }, tasks: Cards) {
  const { label, text } = row
  if (row.literal || label.endsWith(' diff') || label.startsWith('Local shell') || label.startsWith('@you')) return text
  if (/^@\S+ → @(?!you\b|all\b|both\b)/.test(label)) return presentPeer(text, tasks)
  // /tasks and decisions already contain a title alongside the short ID.
  if (/^(Tasks|Decision|Activity)/.test(label))
    return text.split('\n').map((line) => {
      const prefix = /^(?:\w+ · )?([a-f\d]{8})[ ·]/i.exec(line)
      const task = prefix && lookup(prefix[1], tasks)
      if (!task || !line.includes(task.description)) return present(line, tasks)
      const start = line.indexOf(prefix[1])
      const rest = line.slice(start + 8).replace(/^ · |^ /, '')
      return line.slice(0, start) + present(rest, tasks)
    }).join('\n')
  return present(text, tasks)
}
