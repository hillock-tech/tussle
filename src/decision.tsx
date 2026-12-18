import { Box, Text } from 'ink'
import type { Task } from './tasks.js'
import { agents, redact } from './profile.js'
import { next, title } from './roster.js'

const choices = ['approve', 'revise', 'custom'] as const
type Choice = (typeof choices)[number]
const colors = ['#54efaa', '#ff9164', '#c7a4ff']
const clean = (text: string) => redact(text).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')

export function buttonRows(width: number) {
  return width < 76 ? 3 : 1
}

function buttons(task: Task, width: number) {
  const o = task.owner ?? agents[0]
  const [owner, reviewer] = [title(o), title(next(o, agents))]
  const stacked = buttonRows(width) > 1
  const labels =
    width >= 110
      ? [
          `Accept ${owner}’s implementation`,
          `Request changes per ${reviewer}’s review`,
          'Give my own instructions',
        ]
      : stacked
        ? [`Accept ${owner}’s work`, `Request ${reviewer}’s changes`, 'Give my own instructions']
        : [`Accept ${owner}’s work`, `Request ${reviewer}’s changes`, 'My instructions']
  let left = 2
  return choices.map((choice, i) => {
    const text = ' ' + labels[i] + ' '
    const start = stacked ? 2 : left
    left += text.length + 2
    return { choice, text, start, offset: stacked ? i - 2 : 0, color: colors[i] }
  })
}

// The same layout drives both rendering and mouse hit testing.
export function decisionHit(input: string, width: number, row: number, task: Task) {
  const match = /^\x1b\[<0;(\d+);(\d+)([Mm])$/.exec(input)
  if (!match) return
  const x = Number(match[1])
  const button = buttons(task, width).find(
    (b) => Number(match[2]) === row + b.offset && x >= b.start && x < b.start + b.text.length,
  )
  if (button) return { choice: button.choice, down: match[3] === 'M' }
}
export type Press = { task: Task; choice: Choice; row: number; width: number }

export function Decision({
  task,
  width,
  height,
  proposal,
}: {
  task: Task
  width: number
  height: number
  proposal?: string
}) {
  const lines = height - buttonRows(width)
  const reviewer = next(task.owner ?? agents[0], agents)
  return (
    <Box height={height} flexDirection="column" flexShrink={0}>
      <Text backgroundColor="#ff5687" color="#170d22" bold wrap="truncate">
        {' '}
        🚨 DECISION NEEDED {task.id.slice(0, 8)} {clean(task.description)}
      </Text>
      {lines >= 3 && (
        <Text color="#ffce7b" wrap="truncate">
          {' '}
          @{task.owner} submitted · {clean(proposal || task.description)}
        </Text>
      )}
      {lines >= 2 && (
        <Text color="#ff93af" wrap="truncate">
          {' '}
          @{reviewer} objects · {clean(task.note)}
        </Text>
      )}
      <Box flexDirection={buttonRows(width) > 1 ? 'column' : 'row'}>
        {buttons(task, width).map((b) => (
          <Text key={b.choice} wrap="truncate">
            {' '}
            <Text bold color="#121126" backgroundColor={b.color}>
              {b.text}
            </Text>{' '}
          </Text>
        ))}
      </Box>
    </Box>
  )
}
