import widthOf from 'string-width'
import wrap from 'wrap-ansi'

function cells(line: string) {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll('\\|', '|'))
}

export function formatTable(rows: string[][], rules: string[], width: number) {
  const headers = rows[0]
  const available = width - 3 * headers.length - 1
  const sizes = headers.map((_, i) => rows.reduce((n, row) => Math.max(n, widthOf(row[i])), 1))
  // Keep short columns compact, sharing the remaining space between long ones.
  const total = (cap: number) => sizes.reduce((n, w) => n + Math.min(w, cap), 0)
  if (total(7) > available) {
    return rows
      .slice(1)
      .map((row) => row.map((value, i) => (headers[i] || 'Column ' + (i + 1)) + '  ·  ' + value).join('\n'))
      .join('\n' + '─'.repeat(width) + '\n')
  }
  let cap = 7
  while (cap < width && total(cap + 1) <= available && total(cap) < total(Infinity)) cap++
  const widths = sizes.map((w) => Math.min(w, cap))
  const rule = (left: string, join: string, right: string) =>
    left + widths.map((n) => '─'.repeat(n + 2)).join(join) + right
  const out = [rule('╭', '┬', '╮')]
  rows.forEach((row, index) => {
    const lines = row.map((cell, i) => wrap(cell, widths[i], { hard: true }).split('\n'))
    const height = Math.max(...lines.map((l) => l.length))
    for (let j = 0; j < height; j++) {
      const values = lines.map((column, i) => {
        const value = column[j] ?? ''
        const pad = Math.max(0, widths[i] - widthOf(value))
        const left = rules[i].endsWith(':') ? (rules[i].startsWith(':') ? Math.floor(pad / 2) : pad) : 0
        return ' '.repeat(left) + value + ' '.repeat(pad - left)
      })
      out.push('│ ' + values.join(' │ ') + ' │')
    }
    if (index === 0 || (index < rows.length - 1 && height > 1)) out.push(rule('├', '┼', '┤'))
  })
  return [...out, rule('╰', '┴', '╯')].join('\n')
}

// Leave code and incomplete streamed rows untouched until a full table is available.
export function renderTables(text: string, width: number) {
  if (width < 12 || !text.includes('|')) return text
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (mark && !fence) fence = mark
    else if (fence && mark?.startsWith(fence) && line.trim() === mark) fence = ''
    const divider = lines[i + 1]
    if (fence || !line.includes('|') || !divider?.includes('|') || !/^[ :|\t-]+$/.test(divider)) {
      out.push(line)
      continue
    }
    const rules = cells(divider)
    const rows = [cells(line)]
    if (rules.length < 2 || rows[0].length !== rules.length || !rules.every((s) => /^:?-+:?$/.test(s))) {
      out.push(line)
      continue
    }
    let next = i + 2
    while (lines[next]?.includes('|')) {
      const row = cells(lines[next])
      if (row.length !== rules.length) break
      rows.push(row)
      next++
    }
    if (rows.length === 1) out.push(line)
    else {
      out.push(formatTable(rows, rules, width))
      i = next - 1
    }
  }
  return out.join('\n')
}
