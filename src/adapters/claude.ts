import path from 'node:path'
import type { Adapter } from '../types.ts'
import { append, exists, num, roots, str, time, usd, walk } from '../util.ts'

const dirs = (ctx: Parameters<Adapter['detect']>[0]) =>
  roots(ctx, 'CLAUDE_CONFIG_DIR', path.join(ctx.home, '.config/claude'), path.join(ctx.home, '.claude'))
    .map(d => (path.basename(d) === 'projects' ? d : path.join(d, 'projects')))

export const claude: Adapter = {
  id: 'claude',
  name: 'Claude Code',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'none' },
  notes: 'Per-request usage from the session transcripts. Claude Code deletes transcripts after 30 days by default; usage already indexed here is kept. The logs do not say whether a request was billed to a subscription or an API key.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => append(dirs(ctx).flatMap(d => walk(d, n => n.endsWith('.jsonl')))),
  async read(r) {
    await r.lines(l => l.includes('"usage"'), row => {
      // Older subagents report through "progress" rows that wrap the assistant row.
      const rec = row.type === 'progress' ? row.data?.message : row
      const msg = rec?.message, u = msg?.usage
      if (rec?.type !== 'assistant' || !u || msg.model === '<synthetic>') return
      const ts = time(rec.timestamp ?? row.timestamp)
      if (!ts) return
      const session = str(row.sessionId) ?? path.basename(r.path, '.jsonl')
      const requestId = str(rec.requestId)
      const copiedFrom = str(row.forkedFrom?.sessionId)
      if (!requestId && copiedFrom && copiedFrom !== session) return

      const split = u.cache_creation ?? {}
      const oneHour = num(split.ephemeral_1h_input_tokens)
      const cacheWrite = u.cache_creation_input_tokens === undefined
        ? oneHour + num(split.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens)
      const input = num(u.input_tokens), output = num(u.output_tokens), cacheRead = num(u.cache_read_input_tokens)
      // A transcript continued after auto-compact opens with a zeroed copy of the last row.
      if (!(input + output + cacheRead + cacheWrite)) return

      r.state.project ??= str(row.cwd)
      const id = str(msg.id) ?? str(rec.uuid) ?? String(ts)
      const base = {
        ts, session, project: r.state.project, provider: 'anthropic', group: id,
        replay: !!(row.isSidechain && !row.agentId),
        // "claude -p" and the SDK, as opposed to a person at the terminal.
        exec: /^sdk/.test(row.entrypoint ?? ''),
        // shortcut: without a request id, equal counts under one message id are taken for one response, follow parentUuid if gateways that reuse ids turn out to repeat counts.
        key: requestId ? `${id}:${requestId}` : `${id}:${session}:${input}:${cacheRead}:${cacheWrite}`,
        tier: u.speed === 'fast' ? ('fast' as const) : undefined,
      }
      r.emit({
        ...base, model: str(msg.model), input, output, cacheRead, cacheWrite,
        cacheWrite1h: Math.min(cacheWrite, oneHour), reasoning: num(u.output_tokens_details?.thinking_tokens),
        cost: usd(rec.costUSD),
      })
      // Advisor calls run on another model and are not part of the top-level counts.
      const advisors = Array.isArray(u.iterations) ? u.iterations.filter((i: any) => i?.type === 'advisor_message') : []
      advisors.forEach((a: any, i: number) => r.emit({
        ...base, key: `${base.key}:advisor${i}`, group: undefined, model: str(a.model),
        input: num(a.input_tokens), output: num(a.output_tokens), cacheRead: num(a.cache_read_input_tokens),
        cacheWrite: num(a.cache_creation_input_tokens),
        cacheWrite1h: Math.min(num(a.cache_creation_input_tokens), num(a.cache_creation?.ephemeral_1h_input_tokens)),
      }))
    })
  },
}
