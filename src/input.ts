import { useStdin, useStdout } from 'ink'
import { useEffect, useRef } from 'react'

const pasteStart = '\x1b[200~',
  pasteEnd = '\x1b[201~'
type Handle = (input: string, pasted: boolean) => void

// A terminal read can contain many keys, or just part of one escape sequence.
export function decoder(handle: Handle) {
  let pending = '',
    paste: string[] | undefined
  return {
    push(chunk: string) {
      // Older terminals can send a multiline paste as one unmarked read.
      if (!paste && !pending && !chunk.includes('\x1b') && /[\r\n][\s\S]/.test(chunk)) {
        handle(chunk.replace(/\r\n?/g, '\n'), true)
        return
      }
      let data = pending + chunk
      pending = ''
      while (data) {
        if (paste) {
          const end = data.indexOf(pasteEnd)
          if (end < 0) {
            const split = Math.max(0, data.length - pasteEnd.length + 1)
            paste.push(data.slice(0, split))
            pending = data.slice(split)
            return
          }
          paste.push(data.slice(0, end))
          handle(paste.join('').replace(/\r\n?/g, '\n'), true)
          paste = undefined
          data = data.slice(end + pasteEnd.length)
          continue
        }
        // Older terminals send X10 mouse reports with three encoded bytes.
        if (data.startsWith('\x1b[M')) {
          if (data.length < 6) {
            pending = data
            return
          }
          handle(data.slice(0, 6), false)
          data = data.slice(6)
          continue
        }
        if (/^\x1b(?:\[[0-?]*[ -/]*|O)?$/.test(data)) {
          pending = data
          return
        }
        const key = data.match(/^(?:\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|[\s\S])|[^\x00-\x1f\x7f]+|[\s\S])/u)![0]
        if (key === pasteStart) paste = []
        else handle(key, false)
        data = data.slice(key.length)
      }
    },
    flush() {
      if (!paste && pending === '\x1b') {
        pending = ''
        handle('\x1b', false)
      }
    },
  }
}

export function useTerminalInput(handle: Handle) {
  const { stdin, setRawMode } = useStdin()
  const { stdout } = useStdout()
  const latest = useRef(handle)
  latest.current = handle
  useEffect(() => {
    if (!('isTTY' in stdin && stdin.isTTY)) return
    const tty = 'isTTY' in stdout && stdout.isTTY
    const parser = decoder((...args) => latest.current(...args))
    let timer: NodeJS.Timeout
    const read = (chunk: string) => {
      clearTimeout(timer)
      parser.push(chunk)
      timer = setTimeout(parser.flush, 50)
    }
    setRawMode(true)
    stdin.on('data', read)
    const mouse =
      tty && process.env.TERM !== 'dumb' && !process.env.INK_SCREEN_READER && process.env.TUSSLE_MOUSE !== '0'
    if (tty) stdout.write('\x1b[?2004h' + (mouse ? '\x1b[?1006h\x1b[?1002h' : ''))
    return () => {
      clearTimeout(timer)
      stdin.off('data', read)
      if (tty) stdout.write((mouse ? '\x1b[?1002l\x1b[?1006l' : '') + '\x1b[?2004l')
      setRawMode(false)
    }
  }, [stdin, stdout, setRawMode])
}

const segments = new Intl.Segmenter()
export function move(text: string, pos: number, direction: -1 | 1) {
  const part = segments.segment(text).containing(direction < 0 ? pos - 1 : pos)
  return part ? part.index + (direction > 0 ? part.segment.length : 0) : pos
}

// SGR wheel reports. Ignore button releases, horizontal motion and ordinary clicks.
export function wheelDelta(key: string) {
  const match = /^\x1b\[<(\d+);\d+;\d+M$/.exec(key)
  const code = match ? Number(match[1]) : key.startsWith('\x1b[M') ? key.charCodeAt(3) - 32 : 0
  const button = code & ~28
  return button === 64 ? -1 : button === 65 ? 1 : 0
}

// Literal search. No user-supplied regular expressions.
export function findText(lines: { text: string; continued?: boolean }[], query: string) {
  const hits: { line: number; start: number; last: number; end: number }[] = []
  if (!query) return hits
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  // Join only soft wraps so resizing doesn't change which phrases can be found.
  for (let i = 0; i < lines.length;) {
    let line = i,
      base = 0
    let value = lines[i++].text
    while (lines[i]?.continued) value += lines[i++].text
    for (const match of value.matchAll(pattern)) {
      while (line < i - 1 && base + lines[line].text.length <= match.index) base += lines[line++].text.length
      let last = line,
        end = match.index + match[0].length - base
      while (last < i - 1 && end > lines[last].text.length) end -= lines[last++].text.length
      hits.push({ line, start: match.index - base, last, end })
    }
  }
  return hits
}
