import { inventory } from './capabilities.js'
import {
  query,
  type Query,
  type EffortLevel,
  type BaseHookInput,
  type SDKUserMessage,
  type PreToolUseHookInput,
  type SyncHookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { Base, rules, peerRules } from './agent.js'
export function describe(name: string, input: Record<string, any>, cwd: string) {
  if (name === 'Bash') return input.command
  if (name === 'Write' || name === 'Edit') {
    const file = resolve(cwd, input.file_path)
    let old = ''
    try {
      old = readFileSync(file, 'utf8')
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e
    }
    const next =
      name === 'Write'
        ? input.content
        : input.replace_all
          ? old.replaceAll(input.old_string, () => input.new_string)
          : old.replace(input.old_string, () => input.new_string)
    const patch = createTwoFilesPatch(file, file, old, next)
    if (old !== next) return patch
  }
  return name + ' ' + JSON.stringify(input, null, 2)
}
export class Claude extends Base {
  private interrupted = false
  q?: Query
  queue: string[] = []
  wake = () => {}
  id = ''
  async *input(): AsyncGenerator<SDKUserMessage> {
    while (!this.stopping) {
      if (!this.queue.length) await new Promise<void>((r) => (this.wake = r))
      if (this.queue.length)
        yield {
          type: 'user',
          session_id: this.id,
          message: { role: 'user', content: this.queue.shift()! },
          parent_tool_use_id: null,
        }
    }
  }
  protected async checkPeer() {
    if (!this.mcp) throw Error('Claude messaging is not configured')
    const init = await this.q?.initializationResult()
    if (!init?.hooks_applied || !init.hook_on_failure_supported)
      throw Error('Claude cannot enforce peer approvals. Update Claude Code.')
  }
  private settings(h: BaseHookInput) {
    if (h.agent_id) return
    if (h.model) this.model = h.model
    if (h.effort) this.effort = h.effort.level
    this.events.settings?.()
  }
  async gate(h: PreToolUseHookInput): Promise<SyncHookJSONOutput> {
    this.settings(h)
    const name = h.tool_name
    const input = h.tool_input as Record<string, any>
    const deny = (reason: string): SyncHookJSONOutput => ({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
    const local =
      this.mcp &&
      h.mcp_server?.name === 'tussle' &&
      h.mcp_server.source === 'dynamic' &&
      name.startsWith('mcp__tussle__')
    if (!local) {
      if (!this.peer || ['Read', 'Grep', 'Glob', 'ToolSearch'].includes(name)) return {}
      if (!(await this.ask(describe(name, input, this.cwd), name !== 'AskUserQuestion')))
        return deny('User denied this peer request.')
    }
    // The local MCP server independently gates all state mutations.
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
  }
  async discover() {
    const list = await this.q!.mcpServerStatus()
    return {
      pending: list.some((s) => s.status === 'pending'),
      servers: list
        .filter((s) => s.status === 'connected')
        .map((s) => ({
          server: s.name,
          tools: s.tools?.map((t) => t.name) ?? [],
        })),
    }
  }
  async start(resume?: string) {
    const { binary, args, env } = this.p
    const exe = execFileSync('which', [binary], { env, encoding: 'utf8' }).trim()
    this.id = resume || randomUUID()
    const q = (this.q = query({
      prompt: this.input(),
      options: {
        cwd: this.cwd,
        env,
        pathToClaudeCodeExecutable: exe,
        ...(resume ? { resume } : { sessionId: this.id }),
        spawnClaudeCodeProcess: (o) => {
          const argv = [...o.args]
          argv.splice(argv.indexOf(exe) + 1, 0, ...args)
          return this.launch(argv, { binary: o.command, env: o.env })
        },
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: rules + (this.mcp ? peerRules : '') },
        includeHookEvents: true,
        forwardSubagentText: true,
        includePartialMessages: true,
        permissionMode: 'default',
        ...(this.mcp
          ? {
              mcpServersDelivery: 'initialize' as const,
              mcpServers: {
                tussle: {
                  type: 'http' as const,
                  url: this.mcp.url,
                  headers: { Authorization: 'Bearer ' + this.mcp.token },
                },
              },
            }
          : {}),
        hooks: {
          Stop: [
            {
              hooks: [
                async (h) => {
                  this.settings(h)
                  return {}
                },
              ],
            },
          ],
          PreToolUse: [
            {
              ...(this.mcp ? { onFailure: 'block' as const } : {}),
              timeout: 600,
              hooks: [async (h) => (h.hook_event_name === 'PreToolUse' ? this.gate(h) : {})],
            },
          ],
        },
        canUseTool: async (name, input) => {
          const text = describe(name, input, this.cwd)
          return (await this.ask(text, name !== 'AskUserQuestion'))
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'Tool request denied.' }
        },
      },
    }))
    const a = await q.accountInfo()
    if (
      !a.subscriptionType ||
      a.apiProvider !== 'firstParty' ||
      (a.apiKeySource && a.apiKeySource !== 'none')
    )
      throw Error('Claude requires a plan login')
    for (const m of await q.supportedModels()) {
      if (m.value) this.models.push(m.value)
      for (const key of [m.value, m.resolvedModel])
        if (key) this.effortChoices.set(key, m.supportedEffortLevels ?? [])
    }
    this.commands = (await q.supportedCommands())
      .filter((c) => !c.name.includes(' '))
      .map((c) => '/' + c.name)
    if (resume) this.events.save(this.id)
    if (this.mcp) void inventory(this)
    this.idle()
    this.read(q).catch((e) => this.fail(e))
    this.refreshUsage(q)
  }
  private usageRequest = 0
  private refreshUsage(q: Query) {
    const request = ++this.usageRequest
    if (!this.events.usage || this.stopping) return
    void q
      .getContextUsage({ detail: 'summary' })
      .then((u) => {
        if (request !== this.usageRequest) return
        if (u.model) this.model = u.model
        if (!this.stopping)
          this.events.usage?.({
            used: u.totalTokens,
            limit: u.rawMaxTokens || u.maxTokens,
            breakdown: u.categories
              ?.filter((c) => c.kind === 'used' && c.tokens > 0)
              .map(({ name, tokens }) => ({ name, tokens })),
          })
      })
      .catch(() => {})
  }
  async read(q: Query) {
    const { show } = this.events,
      log = this.log
    let streamed = false
    for await (const m of q) {
      if (m.type === 'system') {
        if (m.subtype === 'status') {
          this.events.compacting?.(m.status === 'compacting')
          if (m.compact_result === 'success') this.refreshUsage(q)
          if (m.compact_result === 'failed') show('error', m.compact_error || 'Claude compaction failed.')
        }
        if (m.subtype === 'compact_boundary') {
          this.events.compacting?.(false)
          this.refreshUsage(q)
        }
        if (m.subtype === 'init') {
          this.model = m.model
          if (m.effort !== undefined) this.effort = m.effort ?? undefined
          this.events.settings?.()
        }
        if (m.subtype === 'task_started' && (m.task_type === 'local_agent' || m.subagent_type))
          this.worker({
            id: m.task_id,
            name: m.subagent_type || 'Agent',
            task: m.description,
            status: 'running',
            detail: '',
          })
        if (m.subtype === 'task_progress' && (this.workers.has(m.task_id) || m.subagent_type))
          this.worker({ id: m.task_id, detail: m.last_tool_name || m.description })
        if (m.subtype === 'task_updated' && this.workers.has(m.task_id)) {
          const status = m.patch.status
          if (status)
            this.worker({
              id: m.task_id,
              status:
                status === 'completed'
                  ? 'done'
                  : status === 'killed'
                    ? 'stopped'
                    : status === 'pending'
                      ? 'running'
                      : status,
            })
        }
        if (
          m.subtype === 'task_notification' &&
          (this.workers.has(m.task_id) || m.task_type === 'local_agent')
        )
          this.worker({ id: m.task_id, status: m.status === 'completed' ? 'done' : m.status, detail: '' })
        if (m.subtype === 'background_tasks_changed')
          for (const task of m.tasks)
            if (task.task_type === 'local_agent' && !this.workers.has(task.task_id))
              this.worker({ id: task.task_id, name: task.subagent_type || 'Agent', task: task.description })
      }
      if (m.type === 'system' && m.subtype === 'hook_response')
        log('hook', { event: m.hook_event, outcome: m.outcome })
      if (
        m.type === 'stream_event' &&
        !m.parent_tool_use_id &&
        m.event.type === 'content_block_delta' &&
        m.event.delta.type === 'text_delta'
      ) {
        streamed = true
        show('delta', m.event.delta.text)
      }
      if (m.type === 'assistant') {
        if (!m.parent_tool_use_id) this.refreshUsage(q)
        for (const b of m.message.content) {
          if (b.type === 'text') {
            if (m.parent_tool_use_id) {
              log('subagent response', { parent: m.parent_tool_use_id, text: b.text })
              continue
            }
            log('response', b.text)
            if (!streamed) show('delta', b.text)
          }
          if (b.type === 'tool_use') {
            log('tool', b)
            if (!m.parent_tool_use_id) show('tool', b.name)
            if (['Write', 'Edit'].includes(b.name)) {
              try {
                show('diff', describe(b.name, b.input as Record<string, any>, this.cwd))
              } catch {}
            }
          }
        }
        if (!m.parent_tool_use_id) streamed = false
      }
      if (m.type === 'user' && Array.isArray(m.message.content))
        for (const b of m.message.content) if (b.type === 'tool_result') log('tool result', b)
      if (m.type === 'result') {
        this.refreshUsage(q)
        if (m.is_error) {
          const raw = 'result' in m ? m.result : m.errors.join('\n')
          log('turn error', { subtype: m.subtype, detail: raw, interrupted: this.interrupted })
          const message = raw
            .split('\n')
            .filter((line) => !line.startsWith('[ede_diagnostic]'))
            .join('\n')
            .trim()
          if (this.interrupted) show('notice', 'Turn interrupted. Completed tool actions may still apply.')
          else
            show(
              'error',
              message ||
                'Claude stopped before its final reply. Check recent tool actions before asking it to continue.',
            )
        }
        this.interrupted = false
        this.idle()
      }
    }
    if (!this.stopping) throw Error('Claude exited')
  }
  protected async dispatch(text: string, newTurn = true) {
    if (newTurn) this.interrupted = false
    const model = this.nextModel
    if (newTurn && model) {
      await this.q!.setModel(model)
      this.selected(model)
      this.effort = undefined
    }
    const effort = this.nextEffort
    if (newTurn && effort) {
      await this.q!.applyFlagSettings({ effortLevel: effort as EffortLevel })
      this.effort = effort + ' requested'
      this.selectedEffort(effort)
    }
    this.events.save(this.id)
    this.log('prompt', text)
    this.events.show('status', 'working')
    this.queue.push(text)
    this.wake()
  }
  async interrupt() {
    this.discardPeers()
    this.queue = []
    this.reset()
    this.interrupted = true
    await this.q?.interrupt()
    this.events.show('status', 'idle')
  }
  async stop() {
    this.stopping = true
    this.q?.close()
    this.wake()
    await super.stop()
  }
}
