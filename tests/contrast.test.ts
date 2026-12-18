import test from 'node:test'
import assert from 'node:assert/strict'
import { alike, contrast, separation } from '../src/contrast.js'
import { accent, palette } from '../src/settings.js'

// Default accents for every role, plus Lilac reserved for a third agent.
const roles = { ...accent, third: palette.Lilac }

test('default accents stay apart with protanopia, deuteranopia and tritanopia', () => {
  const entries = Object.entries(roles).filter(([k]) => k !== 'both')
  for (const [i, [a, x]] of entries.entries())
    for (const [b, y] of entries.slice(i + 1)) {
      if (x === y) continue
      assert.ok(!alike(x, y), `${a} and ${b} look alike (${separation(x, y).toFixed(1)})`)
    }
})

test('the old Rose and Sky picks are flagged', () => {
  assert.ok(alike(palette.Peach, palette.Rose))
  assert.ok(alike(palette.Sky, palette.Lilac))
})

test('default accents meet WCAG AAA contrast on a dark terminal', () => {
  for (const [role, color] of Object.entries(roles))
    assert.ok(contrast(color, '#1e1e1e') >= 7, `${role} contrast ${contrast(color, '#1e1e1e').toFixed(1)}`)
})
