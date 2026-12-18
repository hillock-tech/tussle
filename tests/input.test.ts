import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decoder, move, wheelDelta } from '../src/input.js'

test('paste is a single edit across every possible read boundary', () => {
  const sample = '╰───\r\n│ ❯ /resume▏\r│ ❯ /resum▏\n│ ❯ ▏Message Claude…\n↑↓ select → complete\t/quit\r\x19'
  const raw = '\x1b[200~' + sample + '\x1b[201~\x7f\x1b[D\x1b[3~'
  for (let i = 0; i <= raw.length; i++) {
    const events: [string, boolean][] = []
    const parser = decoder((...args) => events.push(args))
    parser.push(raw.slice(0, i))
    parser.push(raw.slice(i))
    assert.deepEqual(events, [
      [sample.replace(/\r\n?/g, '\n'), true],
      ['\x7f', false],
      ['\x1b[D', false],
      ['\x1b[3~', false],
    ])
  }
})

test('navigation and deletion move by whole graphemes', () => {
  for (const cluster of ['👩🏾‍💻', 'e\u0301', '🇨🇦', '字']) {
    const draft = 'a' + cluster + 'b'
    assert.equal(move(draft, 1, 1), draft.length - 1)
    assert.equal(move(draft, draft.length - 1, -1), 1)
    assert.equal(move(draft, 0, -1), 0)
    assert.equal(move(draft, draft.length, 1), draft.length)
  }
})

test('unmarked multiline input stays in the draft, a trailing Enter submits ordinary typing', () => {
  const events: [string, boolean][] = []
  const parser = decoder((...args) => events.push(args))
  parser.push('/resume\r/quit\r')
  parser.push('draft\r')
  assert.deepEqual(events, [
    ['/resume\n/quit\n', true],
    ['draft', false],
    ['\r', false],
  ])
})

test('wheel reports survive split reads and clicks do not type or scroll', () => {
  const events: number[] = []
  const input = decoder((key) => events.push(wheelDelta(key)))
  for (const char of '\x1b[<64;90;8M\x1b[<65;15;6M\x1b[<0;1;2M\x1b[<0;1;2m\x1b[M`!#\x1b[Ma!#')
    input.push(char)
  assert.deepEqual(events, [-1, 1, 0, 0, -1, 1])
})

test('backwards mouse selection preserves whole graphemes and omits chat borders', async () => {
  const { selection } = await import('../src/selection.js')
  const drag = { lines: [{ text: 'x界🙂' }, { text: 'abc' }], from: { x: 6, y: 1 }, to: { x: 7, y: 0 } }
  assert.equal(selection(drag, 0)[1], '界🙂')
  assert.equal(selection(drag, 1)[1], 'ab')
})

test('Find matches punctuation literally and counts repeated matches in display order', async () => {
  const { findText } = await import('../src/input.js')
  const lines = [{ text: 'Foo[1]. Foo[1].' }, { text: 'FOO[1].' }]
  assert.deepEqual(
    findText(lines, 'foo[1].').map((x) => [x.line, x.start]),
    [
      [0, 0],
      [0, 8],
      [1, 0],
    ],
  )
  assert.deepEqual(findText(lines, ''), [])
})

test('Find crosses soft wraps without matching separate lines', async () => {
  const { findText } = await import('../src/input.js')
  const lines = [{ text: 'the first ' }, { text: 'phrase', continued: true }, { text: 'second' }]
  assert.deepEqual(findText(lines, 'first phrase'), [{ line: 0, start: 4, last: 1, end: 6 }])
  assert.deepEqual(findText(lines, 'phrasesecond'), [])
})
