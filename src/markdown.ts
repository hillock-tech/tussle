import { marked, type Token, type Tokens } from 'marked'
import { stripVTControlCharacters } from 'node:util'
import { formatTable } from './tables.js'
import { renderCharts } from './charts.js'
import { compactDiff } from './board.js'

// Only emit our own SGR styles. Links and HTML are inert terminal text.
const style = (open: number, close: number, value: string) =>
  '\x1b[' + open + 'm' + value + '\x1b[' + close + 'm'
const bold = (s: string) => style(1, 22, s)
const tint = (code: number, s: string) => style(code, 39, s)
function inline(tokens: Token[]): string {
  return tokens
    .map((t) => {
      const value = () => ('tokens' in t && t.tokens ? inline(t.tokens) : 'text' in t ? t.text : t.raw)
      switch (t.type) {
        case 'strong':
          return bold(value())
        case 'em':
          return style(3, 23, value())
        case 'del':
          return style(9, 29, value())
        case 'codespan':
          return tint(96, t.text)
        case 'image':
        case 'link': {
          const title = value() || t.href
          return style(4, 24, tint(94, title)) + (title === t.href ? '' : ' (' + t.href + ')')
        }
        case 'br':
          return '\n'
        case 'escape':
        case 'text':
          return value()
        case 'checkbox':
          return ''
        default:
          return t.raw
      }
    })
    .join('')
}

export function markdown(text: string, width: number, compact: boolean) {
  const source = text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replaceAll('\t', '    ')
  function blocks(tokens: Token[], indent = 0): string {
    return tokens
      .map((t) => {
        switch (t.type) {
          case 'space':
            return ''
          case 'heading':
            return bold(tint(t.depth < 3 ? 95 : 96, inline(t.tokens ?? [])))
          case 'paragraph':
          case 'text':
            return t.tokens ? inline(t.tokens) : t.text
          case 'checkbox':
            return ''
          case 'hr':
            return tint(90, '─'.repeat(Math.max(1, width - indent)))
          case 'blockquote':
            return blocks(t.tokens ?? [], indent + 2)
              .split('\n')
              .map((line) => tint(95, '▌ ') + line)
              .join('\n')
          case 'list':
            return t.items
              .map((item: Tokens.ListItem, i: number) => {
                const bullet = item.task
                  ? item.checked
                    ? '☑ '
                    : '☐ '
                  : t.ordered
                    ? String(Number(t.start) + i) + '. '
                    : '• '
                const body = blocks(
                  item.tokens.filter((k) => k.type !== 'checkbox'),
                  indent + bullet.length,
                )
                return (
                  tint(item.checked ? 92 : 96, bullet) +
                  body.replaceAll('\n', '\n' + ' '.repeat(bullet.length))
                )
              })
              .join('\n')
          case 'table': {
            if (!t.rows.length) return t.raw.trimEnd()
            const rows = [t.header, ...t.rows].map((row) =>
              row.map((c: Tokens.TableCell) =>
                stripVTControlCharacters(inline(c.tokens)).replaceAll('\n', ' '),
              ),
            )
            return formatTable(
              rows,
              t.align.map((a: string | null) => (a === 'center' ? ':-:' : a === 'right' ? '-:' : '-')),
              Math.max(12, width - indent),
            )
          }
          case 'code': {
            const lang = t.lang?.split(/\s/)[0] || 'code'
            if (lang === 'chart') return renderCharts(t.raw, width - indent).trimEnd()
            const diff = lang === 'diff' || lang === 'patch'
            if (diff && compact) {
              const { summary, preview } = compactDiff(t.text)
              return [tint(95, 'diff  ' + summary + '  ·  /diffs'), ...preview].join('\n')
            }
            const body = t.text
              .split('\n')
              .map(
                (s: string) =>
                  tint(90, '│ ') +
                  tint(diff && s.startsWith('+') ? 92 : diff && s.startsWith('-') ? 91 : 96, s),
              )
              .join('\n')
            return tint(90, '╭─ ' + lang) + '\n' + body + '\n' + tint(90, '╰──')
          }
          default:
            return t.raw.trimEnd()
        }
      })
      .join('\n')
  }
  try {
    return blocks(marked.lexer(source, { gfm: true })).trimEnd()
  } catch {
    return source
  }
}
