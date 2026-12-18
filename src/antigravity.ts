import { createInterface } from 'node:readline'
import { Base, levels, rules, peerRules, type Events } from './agent.js'

// Antigravity CLI speaks the Agent Client Protocol (JSON-RPC over stdio) through `agy acp`.
// Tussle advertises no file system or terminal capabilities, so agy runs its own tools and
// asks through session/request_permission before every edit or command.
type Pending = { resolve: (r: any) => void; reject: (e: Error) => void }
type Option = { optionId: string; kind: string; name?: string }

const actions = new Map([
  ['claim_task', 'Claim task'], ['create_task', 'Create task'], ['list_tasks', 'Check board'],
  ['get_context', 'Check session context'], ['send_message', 'Send peer message'],
  ['progress', 'Report progress'], ['submit', 'Submit for review'], ['approve', 'Approve task'],
  ['request_changes', 'Request changes'], ['complete', 'Complete task'],
])

function heading(call: any, taskLabel: Events['taskLabel']) {
  const input = call?.rawInput ?? call?.args
  if (input?.ServerName !== 'tussle') return
  const args = input.Arguments
  const action = actions.get(input.ToolName === 'update_task' ? args?.action : input.ToolName)
  if (!action) return
  const id = args?.id ?? args?.taskId
  const task = typeof id === 'string' ? taskLabel?.(id) : undefined
  return task ? action + ' · ' + task : action
}

function describe(call: any, taskLabel: Events['taskLabel']) {
  const lines = [heading(call, taskLabel), call?.title || call?.kind || 'Tool call']
  for (const c of call?.content ?? []) {
    if (c.type === 'diff') lines.push(diff(c))
    else if (c.type === 'content' && c.content?.type === 'text') lines.push(c.content.text)
  }
  if (call?.rawInput !== undefined) lines.push(JSON.stringify(call.rawInput))
  return lines.filter(Boolean).join('\n')
}

function diff(c: { path: string; oldText?: string | null; newText: string }) {
  const before = c.oldText ? c.oldText.split('\n').map((l) => '-' + l) : []
  const after = c.newText.split('\n').map((l) => '+' + l)
  return ['--- ' + (c.oldText == null ? '/dev/null' : c.path), '+++ ' + c.path, ...before, ...after].join(
    '\n',
  )
}

export class Antigravity extends Base {
  sessionId = ''
  seq = 0
  pending = new Map<number, Pending>()
  prompting = false
  // ACP has no steer, so text sent mid-turn waits for the current prompt to end.
  queued: string[] = []
  // Rules go with the first prompt of each session. ACP has no standard system prompt field.
  private primed = false
  private replaying = false
  private reply = ''
  // Updates can arrive before the session/new response is handled. Hold them until the ID is known.
  private early: string[] = []
  write(msg: object) {
    this.child!.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  }
  call(method: string, params: object, timeout = 45000) {
    const id = ++this.seq
    return new Promise<any>((resolve, reject) => {
      const timer = timeout ? setTimeout(() => fail(Error(method + ' timed out')), timeout) : undefined
      const fail = (e: Error) => {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e)
      }
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: fail,
      })
      this.write({ id, method, params })
    })
  }
  async start(resume?: string) {
    const proc = this.launch([...this.p.args, 'acp'])
    proc.on('close', () => {
      const e = Error('Antigravity exited')
      for (const p of this.pending.values()) p.reject(e)
      this.pending.clear()
      this.fail(e)
    })
    createInterface({ input: proc.stdout! }).on('line', (line) =>
      this.receive(line).catch((e) => this.fail(e)),
    )
    const init = await this.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'tussle', version: '0.1.0' },
    })
    const mcpServers = this.mcp
      ? [
          {
            type: 'http',
            name: 'tussle',
            url: this.mcp.url,
            headers: [{ name: 'Authorization', value: 'Bearer ' + this.mcp.token }],
          },
        ]
      : []
    const params = { cwd: this.cwd, mcpServers }
    let r
    if (resume) {
      // Resume restores the conversation without replaying it. Load replays history as
      // updates, which must not reach the chat again.
      const caps = init?.agentCapabilities?.sessionCapabilities ?? {}
      this.replaying = !caps.resume
      try {
        r = await this.call(caps.resume ? 'session/resume' : 'session/load', { ...params, sessionId: resume })
      } finally {
        this.replaying = false
      }
      this.sessionId = resume
      this.primed = true
    } else {
      r = await this.call('session/new', params)
      this.sessionId = r.sessionId
    }
    this.options(r?.configOptions)
    // New sessions start at medium effort. Resumed sessions keep their saved level.
    if (!resume && !this.nextEffort && this.effort !== 'medium' && levels(this).includes('medium'))
      this.nextEffort = 'medium'
    for (const line of this.early.splice(0)) await this.receive(line)
    this.events.save(this.sessionId)
    this.idle()
  }
  private options(list: any[] | undefined) {
    if (!list) return
    const model = list.find((o) => o.category === 'model' || o.id === 'model')
    const level = list.find((o) => o.category === 'thought_level' || o.id === 'thought_level')
    if (model) {
      this.models = (model.options ?? []).map((o: any) => o.value)
      this.model = model.currentValue
    }
    if (level) {
      this.effort = level.currentValue
      const choices = (level.options ?? []).map((o: any) => o.value)
      for (const m of this.models) this.effortChoices.set(m, choices)
    }
    this.events.settings?.()
  }
  async receive(line: string) {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const { id, method, params: p, result, error } = msg
    if (!method) {
      const request = this.pending.get(id)
      this.pending.delete(id)
      if (error) request?.reject(Error(error.message || 'Antigravity error'))
      else request?.resolve(result)
      return
    }
    if (id != null) return this.request(id, method, p)
    if (method !== 'session/update' || this.replaying) return
    if (!this.sessionId) {
      if (this.early.length < 100) this.early.push(line)
      return
    }
    if (p?.sessionId !== this.sessionId) return
    const u = p.update ?? {}
    const { show } = this.events
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content?.type === 'text') {
          this.reply += u.content.text
          show('delta', u.content.text)
        }
        break
      case 'tool_call':
        this.log('tool', u)
        show('tool', heading(u, this.events.taskLabel) || u.title || u.kind || 'tool',
          u.name === 'run_command' || (u.kind === 'execute' && u.name !== 'call_mcp_tool') ? 'literal' : undefined)
        break
      case 'tool_call_update':
        if (u.status === 'completed' || u.status === 'failed') this.log('tool result', u)
        for (const c of u.content ?? [])
          if (c.type === 'diff') {
            this.log('diff', c.path)
            show('diff', diff(c))
          }
        break
      case 'available_commands_update':
        this.commands = (u.availableCommands ?? []).map((c: { name: string }) => '/' + c.name)
        break
      case 'usage_update':
        if (u.size) this.events.usage?.({ used: u.used ?? 0, limit: u.size })
        break
      case 'config_option_update':
        this.options(u.configOptions)
        break
    }
  }
  private async request(id: number | string, method: string, p: any) {
    if (method === 'session/request_permission' && p?.sessionId === this.sessionId) {
      const options: Option[] = p.options ?? []
      const allow =
        options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always')
      const reject =
        options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.kind === 'reject_always')
      // Only one-time choices are offered, so a single approval never widens later access.
      const yes = allow?.kind === 'allow_once' ? await this.ask(describe(p.toolCall, this.events.taskLabel)) : false
      const choice = yes ? allow : reject
      this.write({
        id,
        result: {
          outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' },
        },
      })
      if (!yes && allow?.kind !== 'allow_once')
        this.events.show('error', 'Denied a request without a one-time option.')
      return
    }
    this.log('denial', { method })
    this.events.show('error', 'Denied unsupported request ' + method)
    this.write({ id, error: { code: -32601, message: 'Unsupported request' } })
  }
  protected async dispatch(text: string) {
    if (this.prompting) {
      this.queued.push(text)
      return
    }
    this.prompting = true
    this.started()
    try {
      if (this.nextModel) {
        const r = await this.call('session/set_config_option', {
          sessionId: this.sessionId,
          configId: 'model',
          value: this.nextModel,
        })
        this.selected(this.nextModel)
        this.options(r?.configOptions)
      }
      if (this.nextEffort) {
        const effort = this.nextEffort
        const r = await this.call('session/set_config_option', {
          sessionId: this.sessionId,
          configId: 'thought_level',
          value: effort,
        })
        this.effort = effort
        this.selectedEffort(effort)
        this.options(r?.configOptions)
      }
    } catch (e) {
      this.prompting = false
      throw e
    }
    const body = this.primed ? text : rules + (this.mcp ? peerRules : '') + '\n\n' + text
    this.primed = true
    this.reply = ''
    this.events.save(this.sessionId)
    this.log('prompt', text)
    // The prompt request resolves when the turn ends, so it runs in the background.
    this.call(
      'session/prompt',
      { sessionId: this.sessionId, prompt: [{ type: 'text', text: body }] },
      0,
    ).then(
      (r) => this.finish(r?.stopReason),
      (e) => {
        this.events.show('error', String(e))
        this.finish('error')
      },
    )
  }
  private finish(reason?: string) {
    if (this.reply) this.log('response', this.reply)
    this.reply = ''
    if (reason === 'refusal') this.events.show('error', 'Antigravity refused this request.')
    if (reason === 'max_tokens' || reason === 'max_turn_requests')
      this.events.show('notice', 'Antigravity stopped: ' + reason.replaceAll('_', ' ') + '.')
    this.prompting = false
    const next = this.queued.shift()
    if (next && !this.stopping) {
      this.dispatch(next).catch((e) => {
        this.events.show('error', String(e))
        this.idle()
      })
      return
    }
    this.idle()
  }
  async interrupt() {
    this.discardPeers()
    this.queued = []
    if (this.prompting && this.sessionId)
      this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } })
    this.reset()
  }
}
