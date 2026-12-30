import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { columns, exists, num, roots, str, time, upsert } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'ZCODE_HOME', path.join(ctx.home, '.zcode'))

export const zcode: Adapter = {
  id: 'zcode',
  localIds: true,
  name: 'ZCode',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'none' },
  notes: 'Per-request usage from the CLI database.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => upsert(dirs(ctx).map(d => path.join(d, 'cli/db/db.sqlite'))),
  read(r) {
    r.db(db => {
      const has = columns(db, 'model_usage')
      if (!has.has('input_tokens')) return
      const col = (as: string, ...names: string[]) => { const n = names.find(x => has.has(x)); return `${n ? `m.${n}` : 'NULL'} ${as}` }
      const rows = db.prepare(`SELECT m.id, m.session_id session, m.started_at, m.model_id, m.input_tokens, m.output_tokens, ${col('cw', 'cache_creation_input_tokens', 'cache_creation_tokens')}, ${col('cr', 'cache_read_input_tokens', 'cache_read_tokens')}, ${col('provider', 'provider_id')}, s.directory
        FROM model_usage m LEFT JOIN session s ON s.id = m.session_id ${has.has('status') ? `WHERE m.status = 'completed'` : ''}`)
      for (const m of rows.iterate() as Iterable<any>) {
        const all = num(m.input_tokens), cacheRead = Math.min(all, num(m.cr)), cacheWrite = Math.min(all - cacheRead, num(m.cw)), ts = time(m.started_at)
        if (ts && all + num(m.output_tokens)) r.emit({ key: String(m.id), ts, session: String(m.session), project: str(m.directory), model: str(m.model_id), provider: str(m.provider), input: all - cacheRead - cacheWrite, output: num(m.output_tokens), cacheRead, cacheWrite })
      }
    })
  },
}
