import { appearance } from './settings.js'
import { Text } from 'ink'
import { useEffect, useState } from 'react'
import type { Agent } from './profile.js'
import type { Room } from './ui.js'

const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
function Spinner({ since, label }: { since: number; label: string }) {
  const [frame, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => (n + 1) % frames.length), 120)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000))
  return (
    <Text bold>
      {frames[frame]} {label}
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </Text>
  )
}

export function Activity({
  room,
  a,
  compact = false,
  short = false,
}: {
  room: Room
  a: Agent
  compact?: boolean
  short?: boolean
}) {
  const status = room.status[a]
  if (room.queue.some((item) => item.agent === a)) return <Text color="yellow">Ⅱ approval</Text>
  const since = room.compactingAt[a]
  if (since !== undefined)
    return (
      <Spinner
        since={since}
        label={short || !appearance.playful ? 'Compacting ' : 'Compacting (bathroom break) '}
      />
    )
  if (status === 'working')
    return <Spinner since={room.startedAt[a] ?? Date.now()} label={compact ? '' : 'working '} />
  if (status === 'idle' && room.running(a))
    return <Spinner since={room.backgroundAt[a] ?? Date.now()} label={compact ? '' : 'background '} />
  return <Text>{status}</Text>
}
