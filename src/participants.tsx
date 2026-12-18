import { Text } from 'ink'

import { accent, handle, address } from './settings.js'
export { accent }
const display = (a: string, raw: string) => (a === 'claude' || a === 'codex' ? '@' + handle(a) : raw)
// Keep the underlying transcript plain for find, copy, wrapping and history.
export function Participants({ text }: { text: string }) {
  const match = /^((?:\d\d:\d\d\s+)?)(@([\w-]+)) → (@([\w-]+))(.*)$/.exec(text)
  if (!match) return text
  const [, prefix, from, rawSender, to, rawRecipient, suffix] = match
  const sender = address(from)?.target ?? rawSender
  const recipient = address(to)?.target ?? rawRecipient
  if (!Object.hasOwn(accent, sender) || !Object.hasOwn(accent, recipient)) return text
  return (
    <Text color="#95a3bc">
      {prefix}
      <Text bold color={accent[sender as keyof typeof accent]}>
        {display(sender, from)}
      </Text>{' '}
      →{' '}
      <Text bold color={accent[recipient as keyof typeof accent]}>
        {display(recipient, to)}
      </Text>
      {suffix}
    </Text>
  )
}
