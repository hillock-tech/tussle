import { execFile } from 'node:child_process'
import { useEffect, useRef, useState } from 'react'
import widthOf from 'string-width'
import { stripVTControlCharacters } from 'node:util'
import { redact } from './profile.js'

type Point = { x: number; y: number }
type Row = { text: string; heading?: boolean; copyRow?: { text: string } }
export const copyButton = '[Copy]'
// First column after the chat border, padding and the rounded message rail.
const copyX = 3 + widthOf('╰── ')
const onCopy = (p: Point) => p.x >= copyX && p.x < copyX + copyButton.length
type Drag<T> = { lines: T[]; from: Point; to: Point }
const segments = new Intl.Segmenter()

export function selection<T extends Row>({ lines, from, to }: Drag<T>, i: number) {
  const [a, b] = from.y < to.y || (from.y === to.y && from.x <= to.x) ? [from, to] : [to, from]
  const { text, heading } = lines[i]
  if (i < a.y || i > b.y) return [text, '', '']
  let x = heading ? 3 : 5
  let start = text.length,
    end = 0
  for (const { index, segment } of segments.segment(text)) {
    const next = x + widthOf(segment)
    if ((i > a.y || next > a.x) && (i < b.y || x <= b.x)) {
      start = Math.min(start, index)
      end = index + segment.length
    }
    x = next
  }
  return end ? [text.slice(0, start), text.slice(start, end), text.slice(end)] : [text, '', '']
}

function copy(text: string, done: (message: string) => void) {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['pbcopy']
      : process.platform === 'win32'
        ? ['clip.exe']
        : process.env.WAYLAND_DISPLAY
          ? ['wl-copy']
          : ['xclip', '-selection', 'clipboard']
  const proc = execFile(command, args, { timeout: 3000 }, (err) =>
    done(err ? 'Cannot copy with ' + command : 'Copied'),
  )
  proc.stdin?.on('error', () => {}).end(text)
}

export function useSelection<T extends Row>(
  lines: T[],
  top: number,
  width: number,
  height: number,
  disabled: boolean,
) {
  const current = useRef<Drag<T> | undefined>(undefined)
  const [, paint] = useState(0)
  const [notice, tell] = useState('')
  const cancel = () => {
    if (current.current) {
      current.current = undefined
      paint((n) => n + 1)
    }
  }
  useEffect(cancel, [width, height, disabled])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => tell(''), 1600)
    return () => clearTimeout(timer)
  }, [notice])
  function copyMessage(text?: string) {
    if (!text?.trim()) return tell('No reply to copy')
    const body = stripVTControlCharacters(text)
      .replace(/\r\n/g, '\n')
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    copy(redact(body), tell)
  }
  function handle(input: string) {
    const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(input)
    if (!match || disabled || Number(match[1]) >= 64) {
      cancel()
      return false
    }
    const point = { x: Number(match[2]), y: Number(match[3]) - top - 2 }
    if (match[1] === '0' && match[4] === 'M') {
      if (lines[point.y]) current.current = { lines, from: point, to: point }
      else cancel()
      return true
    }
    const drag = current.current
    if (!drag) return true
    drag.to = point
    if (match[4] === 'm') {
      const row = drag.lines[drag.from.y].copyRow
      if (row && onCopy(drag.from)) {
        if (onCopy(point) && point.y === drag.from.y && lines[point.y]?.copyRow === row) copyMessage(row.text)
      } else if (drag.from.x !== point.x || drag.from.y !== point.y) {
        const value = drag.lines
          .map((_, i) => selection(drag, i)[1])
          .join('\n')
          .replace(/^\n+|\n+$/g, '')
        if (value.trim()) copy(value, tell)
      }
      cancel()
    } else paint((n) => n + 1)
    return true
  }
  return { handle, copyMessage, notice, drag: current.current }
}
