import { test } from 'node:test'
import assert from 'node:assert/strict'
import widthOf from 'string-width'
import { renderTables } from '../src/tables.js'

test('table cells align using display width and preserve escaped pipes', () => {
  const table = 'Name | Score\n--- | ---:\n👋 | 100\na\\|b | 5\n字 | 65'
  const output = renderTables(table, 20)
  assert.match(output, /a\|b/)
  assert.match(output, /  5 │/)
  const lines = output.split('\n')
  assert(lines.every((line) => widthOf(line) === widthOf(lines[0]) && widthOf(line) <= 20))
})

test('code fences and unfinished tables stay literal', () => {
  const partial = 'A | B\n---|---'
  for (const original of [partial, '~~~md\n' + partial + '\nfoo|bar\n~~~', 'a | b\n---\nhello'])
    assert.equal(renderTables(original, 60), original)
})
