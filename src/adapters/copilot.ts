import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { append, exists, num, roots, str, time, walk } from '../util.ts'

const homes = (ctx: Context) => roots(ctx, 'COPILOT_HOME', path.join(ctx.home, '.copilot'))
const otelFiles = (ctx: Context) => [...new Set([
  ...homes(ctx).flatMap(h => walk(path.join(h, 'otel'), n => n.endsWith('.jsonl'))),
  ...(ctx.env.COPILOT_OTEL_FILE_EXPORTER_PATH && exists(ctx.env.COPILOT_OTEL_FILE_EXPORTER_PATH) ? [ctx.env.COPILOT_OTEL_FILE_EXPORTER_PATH] : []),
])]
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']

/** Input includes both cache buckets, and output includes reasoning. */
function split(all: number, output: number, read: number, write: number, reasoning: number) {
  const cacheRead = Math.min(all, read), cacheWrite = Math.min(all - cacheRead, write)
  return { input: all - cacheRead - cacheWrite, output, cacheRead, cacheWrite, reasoning }
}
const total = (t: ReturnType<typeof split>) => t.input + t.output + t.cacheRead + t.cacheWrite

export const copilot: Adapter = {
  id: 'copilot',
  name: 'GitHub Copilot CLI',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'partial', projects: 'partial', cost: 'none' },
  notes: 'Current versions log every request. Older versions only wrote totals when a session closed, so that usage appears at the closing time and sessions that crashed are missing. Copilot bills premium requests, not tokens.',
  detect: ctx => homes(ctx).filter(exists),
  sources: ctx => append([...homes(ctx).flatMap(h => walk(path.join(h, 'session-state'), n => n === 'events.jsonl', 2)), ...otelFiles(ctx)]),
  async read(r) {
    const s = r.state
    if (path.basename(r.path) !== 'events.jsonl') {
      await r.lines(l => l.includes('gen_ai.usage'), row => {
        const a = row.attributes ?? {}, session = str(a['gen_ai.conversation.id']) ?? str(a['session.id'])
        if (a['gen_ai.operation.name'] !== 'chat') return
        // The session log is the better record of the same calls.
        if (session && homes(r.ctx).some(h => exists(path.join(h, 'session-state', session, 'events.jsonl')))) return
        const end = row.endTime ?? row.hrTime
        const ts = Array.isArray(end) ? Math.round(num(end[0]) * 1000 + num(end[1]) / 1e6) : time(end ?? row.timestamp)
        const t = split(num(a['gen_ai.usage.input_tokens']), num(a['gen_ai.usage.output_tokens']), num(a['gen_ai.usage.cache_read.input_tokens']),
          num(a['gen_ai.usage.cache_creation.input_tokens']) || num(a['gen_ai.usage.cache_write.input_tokens']), num(a['gen_ai.usage.reasoning.output_tokens']) || num(a['gen_ai.usage.reasoning_tokens']))
        if (ts && total(t)) r.emit({ key: str(a['gen_ai.response.id']) ?? `${row.traceId ?? session}:${row.spanId ?? ts}`, ts, session: session ?? str(row.traceId) ?? 'unknown', model: str(a['gen_ai.response.model']) ?? str(a['gen_ai.request.model']), provider: 'github-copilot', ...t })
      })
      return
    }
    const session = path.basename(path.dirname(r.path))
    await r.lines(l => /"session\.(start|resume|usage_record|shutdown)"/.test(l.toString('latin1', 0, 4096)), row => {
      const d = row.data ?? {}, ts = time(row.timestamp)
      if (row.type === 'session.start' || row.type === 'session.resume') s.project ??= str(d.context?.gitRoot) ?? str(d.context?.cwd)
      else if (row.type === 'session.usage_record' && d.usage) {
        const u = d.usage, acc = u.accounting ?? {}
        s.records = true
        const t = split(num(u.inputTokens), num(u.outputTokens), num(u.cacheReadTokens), num(u.cacheWriteTokens), num(u.reasoningTokens))
        // A resumed session repeats the records of the session it came from under the same accounting ids.
        if (ts && total(t)) r.emit({ key: str(acc.usageId) ?? str(u.apiCallId) ?? `${acc.sourceSessionId ?? session}:${acc.sequence ?? row.id ?? ts}`, ts, session: str(acc.sourceSessionId) ?? session, project: s.project, model: str(u.model), provider: 'github-copilot', ...t })
      } else if (row.type === 'session.shutdown') {
        for (const [model, m] of Object.entries<any>(d.modelMetrics ?? {})) {
          const now = FIELDS.map(f => num(m?.usage?.[f])), before: number[] = s.closed?.[model] ?? [0, 0, 0, 0, 0]
          // Totals are cumulative across resumes unless the counter restarted.
          const [i, o, cr, cw, th] = now.every((v, k) => v >= before[k]) ? now.map((v, k) => v - before[k]) : now
          s.closed = { ...s.closed, [model]: now }
          const t = split(i, o, cr, cw, th)
          if (!s.records && ts && total(t)) r.emit({ key: `${session}:${row.id ?? ts}:${model}`, ts, session, project: s.project, model, provider: 'github-copilot', aggregate: true, ...t })
        }
      }
    })
  },
}
