import { inventory, type ServerTools } from './capabilities.js'
import { createInterface } from 'node:readline'
import { Base, rules, peerRules } from './agent.js'
export class Codex extends Base {
  skills = new Map<string, string>()
  threadId = ''
  turnId = ''
  seq = 0
  pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>()
  items = new Map<string, any>()
  streamed = new Set<string>()
  write(msg: object) {
    this.child!.stdin!.write(JSON.stringify(msg) + '\n')
  }
  call(method: string, params: object) {
    const id = ++this.seq
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error(method + ' timed out'))
      }, 45000)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.write({ id, method, params })
    })
  }
  async discover() {
    const servers: ServerTools[] = []
    const seen = new Set<string>()
    let cursor: string | undefined,
      pending = false
    do {
      const page = await this.call('mcpServerStatus/list', { threadId: this.threadId, cursor })
      for (const s of page.data) {
        if (s.runtimeStatus === 'starting' || s.runtimeStatus === 'notStarted') pending = true
        if (
          s.authStatus === 'notLoggedIn' ||
          s.toolsError ||
          (s.runtimeStatus && s.runtimeStatus !== 'connected')
        )
          continue
        const tools = Object.keys(s.tools ?? {})
        if (s.runtimeStatus === 'connected' || tools.length) servers.push({ server: s.name, tools })
      }
      cursor = page.nextCursor
      if (cursor && seen.has(cursor)) throw Error('Repeated MCP inventory page')
      if (cursor) seen.add(cursor)
    } while (cursor && !this.stopping)
    return { servers, pending }
  }
  async start(resume?: string) {
    const args = [...this.p.args, 'app-server']
    const env = { ...this.p.env }
    if (this.mcp) {
      env.TUSSLE_MCP_TOKEN = this.mcp.token
      args.push(
        '-c',
        'features.multi_agent_v2=true',
        '-c',
        'mcp_servers.tussle.url=' + JSON.stringify(this.mcp.url),
        '-c',
        'mcp_servers.tussle.bearer_token_env_var="TUSSLE_MCP_TOKEN"',
        '-c',
        'shell_environment_policy.ignore_default_excludes=false',
      )
    }
    const proc = this.launch(args, { env })
    proc.on('close', () => {
      const e = Error('Codex exited')
      for (const p of this.pending.values()) p.reject(e)
      this.pending.clear()
      this.fail(e)
    })
    createInterface({ input: proc.stdout }).on('line', (line) =>
      this.receive(line).catch((e) => this.fail(e)),
    )
    await this.call('initialize', {
      clientInfo: { name: 'tussle', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    this.write({ method: 'initialized' })
    const { account } = await this.call('account/read', {})
    if (account?.type !== 'chatgpt') throw Error('Codex requires a ChatGPT login')
    const opts = {
      cwd: this.cwd,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      developerInstructions: rules + (this.mcp ? peerRules : ''),
    }
    const r = resume
      ? await this.call('thread/resume', { ...opts, threadId: resume })
      : await this.call('thread/start', opts)
    this.threadId = r.thread.id
    this.model = r.model
    this.effort = r.reasoningEffort ?? undefined
    let cursor: string | undefined
    do {
      const page = await this.call('model/list', { cursor, includeHidden: false })
      for (const m of page.data) {
        if (!m.hidden) this.models.push(m.model)
        this.effortChoices.set(
          m.model,
          (m.supportedReasoningEfforts || []).map((o: { reasoningEffort: string }) => o.reasoningEffort),
        )
      }
      cursor = page.nextCursor
    } while (cursor)
    const skills = await this.call('skills/list', { cwds: [this.cwd] })
    for (const skill of skills.data.flatMap((row: any) => row.skills))
      if (skill.enabled) this.skills.set('/' + skill.name, skill.path)
    this.commands = [...this.skills.keys()]
    if (resume) this.events.save(this.threadId)
    if (this.mcp) void inventory(this)
    this.idle()
  }
  async receive(line: string) {
    const { id, method, params: p, result, error } = JSON.parse(line)
    const { show } = this.events,
      log = this.log
    if (!method) {
      const request = this.pending.get(id)
      this.pending.delete(id)
      if (error) request?.reject(Error(error.message))
      else request?.resolve(result)
      return
    }
    // Resolve approval item IDs within their own thread. A child's turn must never
    // replace the main turn ID used for steer and interrupt.
    const thread = p?.threadId || p?.thread?.id
    const child = thread && thread !== this.threadId
    const key = (itemId: string) => (thread || this.threadId) + '/' + itemId
    if (id != null) {
      if (method === 'mcpServer/elicitation/request') {
        // Authorize only transport to our own server. It gates every peer mutation independently.
        const meta = p._meta
        if (
          p.serverName !== 'tussle' &&
          p.mode === 'form' &&
          meta?.codex_approval_kind === 'mcp_tool_call' &&
          typeof meta.tool_name === 'string'
        ) {
          const detail =
            'MCP ' + p.serverName + ' / ' + meta.tool_name + '\n' + p.message + '\n' + JSON.stringify(meta)
          const yes = await this.ask(detail)
          this.write({
            id,
            result: { action: yes ? 'accept' : 'decline', content: yes ? {} : null, _meta: null },
          })
          return
        }
        const local =
          this.mcp &&
          p.threadId === this.threadId &&
          p.turnId === this.turnId &&
          p.serverName === 'tussle' &&
          p.mode === 'form' &&
          meta?.codex_approval_kind === 'mcp_tool_call' &&
          [
            'send_message',
            'read_messages',
            'get_context',
            'list_capabilities',
            'share_artifact',
            'read_artifact',
            'record_decision',
            'list_tasks',
            'create_task',
            'claim_task',
            'update_task',
            'link_activity',
          ].includes(meta.tool_name)
        const inventory = local
          ? await this.call('mcpServerStatus/list', { threadId: this.threadId, serverName: 'tussle' }).catch(
              () => null,
            )
          : null
        const ok =
          !!inventory?.data.some((s: any) => s.name === 'tussle' && s.httpUrl === this.mcp?.url) &&
          this.turnId === p.turnId
        log(ok ? 'local MCP dispatch' : 'denial', { method, server: p.serverName, tool: meta?.tool_name })
        if (!ok) show('error', 'Denied an unverified MCP request.')
        this.write({
          id,
          result: { action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: null },
        })
        return
      }
      const item = this.items.get(key(p.itemId))
      if (
        method === 'item/fileChange/requestApproval' ||
        method === 'item/commandExecution/requestApproval'
      ) {
        const details = method.includes('fileChange')
          ? item?.changes
              ?.map(
                (c: any) =>
                  c.kind.type +
                  ' ' +
                  c.path +
                  (c.kind.move_path ? ' → ' + c.kind.move_path : '') +
                  '\n' +
                  c.diff,
              )
              .join('\n')
          : p.command || item?.command
        const yes = details ? await this.ask(details) : false
        if (!details) {
          log('denial', p)
          show('error', 'Denied because no command or diff was provided.')
        }
        this.write({ id, result: { decision: yes ? 'accept' : 'decline' } })
      } else {
        log('denial', { method, p })
        show('error', 'Denied unsupported request ' + method)
        this.write({ id, error: { code: -32601, message: 'Unsupported request' } })
      }
      return
    }
    if (method === 'thread/started' && p.thread.parentThreadId) {
      this.worker({
        id: thread,
        name: p.thread.agentNickname || p.thread.agentRole || 'Agent',
        status: 'running',
      })
      return
    }
    if (method === 'item/started' || method === 'item/completed') {
      const i = p.item
      if (method === 'item/started') this.items.set(key(i.id), i)
      else this.items.delete(key(i.id))
      if (i.type === 'subAgentActivity' && i.agentThreadId !== this.threadId) {
        this.worker({
          id: i.agentThreadId,
          name: i.agentPath,
          status: i.kind === 'completed' ? 'done' : i.kind === 'interrupted' ? 'stopped' : 'running',
        })
      }
      if (i.type === 'collabAgentToolCall') {
        const states = i.agentsStates || {}
        for (const id of new Set<string>([...(i.receiverThreadIds || []), ...Object.keys(states)])) {
          if (id === this.threadId) continue
          const status = states[id]?.status
          if (!status && i.tool === 'wait') continue
          const task = i.tool === 'spawnAgent' && i.prompt ? { task: i.prompt } : {}
          this.worker({
            id,
            ...task,
            status:
              status === 'completed'
                ? 'done'
                : status === 'errored' || status === 'notFound' || i.status === 'failed'
                  ? 'failed'
                  : status === 'interrupted' || status === 'shutdown' || i.tool === 'closeAgent'
                    ? 'stopped'
                    : 'running',
          })
        }
      }
    }
    if (child) {
      if (method === 'turn/started') this.worker({ id: thread, status: 'running' })
      if (method === 'turn/completed')
        this.worker({
          id: thread,
          status:
            p.turn.error || p.turn.status === 'failed'
              ? 'failed'
              : p.turn.status === 'interrupted'
                ? 'stopped'
                : 'done',
        })
      if (method === 'item/started' || method === 'item/completed') {
        log('subagent ' + method, p)
        if (method === 'item/started') this.worker({ id: thread, detail: p.item.type })
      }
      if (method === 'turn/diff/updated') {
        log('diff', p.diff)
        show('diff', p.diff)
      }
      if (method === 'error' && !p.willRetry) show('error', p.error.message)
      return
    }
    if (
      method === 'thread/tokenUsage/updated' &&
      p.threadId === this.threadId &&
      p.tokenUsage?.modelContextWindow
    ) {
      this.events.usage?.({ used: p.tokenUsage.last.totalTokens, limit: p.tokenUsage.modelContextWindow })
    }
    if (method === 'thread/settings/updated' && thread === this.threadId) {
      this.model = p.threadSettings.model
      this.effort = p.threadSettings.effort ?? undefined
      this.events.settings?.()
    }
    if (method === 'thread/compacted') this.events.compacting?.(false)
    if (method === 'turn/started') {
      this.turnId = p.turn.id
      this.started()
    }
    if (method === 'turn/completed') {
      if (this.turnId && this.turnId !== p.turn.id) return
      if (p.turn.error) show('error', p.turn.error.message)
      this.turnId = ''
      this.idle()
    }
    if (method === 'error' && !p.willRetry) show('error', p.error.message)
    if (method === 'hook/completed') log('hook', p.run)
    if (method === 'turn/diff/updated') {
      log('diff', p.diff)
      show('diff', p.diff)
    }
    if (method === 'item/agentMessage/delta') {
      this.streamed.add(p.itemId)
      show('delta', p.delta)
    }
    if (method === 'item/started' || method === 'item/completed') {
      const i = p.item,
        begin = method === 'item/started'
      if (i.type === 'contextCompaction') {
        this.events.compacting?.(begin)
        return
      }
      if (i.type === 'agentMessage' && !begin) {
        log('response', i.text)
        if (!this.streamed.delete(i.id)) show('delta', i.text)
      } else if (!['userMessage', 'agentMessage', 'reasoning'].includes(i.type)) {
        log(begin ? 'tool' : 'tool result', i)
        if (begin && !['subAgentActivity', 'collabAgentToolCall'].includes(i.type))
          show('tool', i.command || i.type, i.command ? 'literal' : undefined)
      }
    }
  }
  protected async dispatch(text: string) {
    const cmd = text.split(/\s+/)[0],
      path = this.skills.get(cmd)
    const input: object[] = [{ type: 'text', text: path ? '$' + text.slice(1) : text, text_elements: [] }]
    if (path) input.push({ type: 'skill', name: cmd.slice(1), path })
    const params = { threadId: this.threadId, input }
    this.events.save(this.threadId)
    this.log('prompt', text)
    if (this.turnId) await this.call('turn/steer', { ...params, expectedTurnId: this.turnId })
    else {
      this.started()
      const model = this.nextModel,
        effort = this.nextEffort
      await this.call('turn/start', {
        ...params,
        model,
        effort,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      })
      if (model) this.selected(model)
      if (effort) {
        this.effort = effort
        this.selectedEffort(effort)
      }
      this.events.settings?.()
    }
  }
  async interrupt() {
    this.discardPeers()
    if (this.turnId) await this.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId })
    this.reset()
  }
}
