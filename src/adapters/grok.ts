import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { append, exists, num, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'GROK_HOME', path.join(ctx.home, '.grok'))

export const grok: Adapter = {
  id: 'grok',
  name: 'Grok Build CLI',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'exact' },
  notes: 'Per-turn totals for each model, with the cost Grok recorded.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => append(dirs(ctx).flatMap(d => walk(path.join(d, 'sessions'), n => n === 'updates.jsonl', 4))),
  async read(r) {
    const dir = path.dirname(r.path), session = path.basename(dir)
    let project: string | undefined
    try { project = decodeURIComponent(path.basename(path.dirname(dir))) } catch {}
    await r.lines(l => l.includes('"turn_completed"'), row => {
      const p = row.params, u = p?.update
      if (u?.sessionUpdate !== 'turn_completed') return
      const ts = time(p._meta?.agentTimestampMs ?? u._meta?.agentTimestampMs ?? u.agentTimestampMs) || time(row.timestamp)
      const id = str(p._meta?.eventId) ?? str(u._meta?.eventId) ?? String(ts)
      for (const [model, m] of Object.entries<any>(u.usage?.modelUsage ?? {})) {
        const all = num(m.inputTokens), cacheRead = Math.min(all, num(m.cachedReadTokens)), cacheWrite = Math.min(all - cacheRead, num(m.cacheCreationTokens))
        if (ts && all + num(m.outputTokens)) r.emit({ key: `${session}:${id}:${model}`, ts, session, project, model, provider: 'xai', input: all - cacheRead - cacheWrite, output: num(m.outputTokens), cacheRead, cacheWrite, reasoning: num(m.reasoningTokens), cost: num(m.costUsdTicks) / 1e10 || undefined, aggregate: true })
      }
    })
  },
}
