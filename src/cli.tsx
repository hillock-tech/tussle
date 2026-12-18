#!/usr/bin/env node
import { parseInvocation, help } from './help.js'

async function main() {
  process.umask(0o077)
  const invocation = parseInvocation(process.argv.slice(2))
  if (invocation.values.help) {
    console.log(help(invocation.command, process.stdout.isTTY ? process.stdout.columns : 80))
    return
  }
  // Load providers and the terminal UI only for a valid command that needs them.
  const { launch } = await import('./launch.js')
  await launch(invocation)
}

main().catch(async (e) => {
  const { redact } = await import('./profile.js')
  console.error(redact(e.message))
  process.exitCode = 1
})
