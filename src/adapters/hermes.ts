import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { columns, exists, num, roots, str, time, upsert, usd } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'HERMES_HOME', path.join(ctx.home, '.hermes'))

export const hermes: Adapter = {
  id: 'hermes',
  localIds: true,
  name: 'Hermes Agent',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'partial', timestamps: 'partial', projects: 'none', cost: 'partial' },
  notes: 'One total per session, placed at the session start and under its main model.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => upsert(dirs(ctx).map(d => path.join(d, 'state.db'))),
  read(r) {
    r.db(db => {
      const has = columns(db, 'sessions')
      if (!has.has('input_tokens')) return
      const col = (c: string) => (has.has(c) ? c : `NULL ${c}`)
      const rows = db.prepare(`SELECT id, ${['model', 'started_at', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens', 'billing_provider', 'estimated_cost_usd', 'actual_cost_usd'].map(col).join()} FROM sessions`)
      for (const s of rows.iterate() as Iterable<any>) {
        const t = { input: num(s.input_tokens), output: num(s.output_tokens), cacheRead: num(s.cache_read_tokens), cacheWrite: num(s.cache_write_tokens) }
        if (time(s.started_at) && t.input + t.output + t.cacheRead + t.cacheWrite)
          r.emit({ key: String(s.id), ts: time(s.started_at), session: String(s.id), model: str(s.model), provider: str(s.billing_provider), ...t, reasoning: num(s.reasoning_tokens), cost: usd(s.actual_cost_usd) || usd(s.estimated_cost_usd) || undefined, aggregate: true })
      }
    })
  },
}
