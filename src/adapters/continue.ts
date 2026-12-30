import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { columns, exists, num, roots, str, time, upsert } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'CONTINUE_GLOBAL_DIR', path.join(ctx.home, '.continue'))

export const continueDev: Adapter = {
  id: 'continue',
  localIds: true,
  name: 'Continue',
  capabilities: { tokens: 'estimated', cache: 'none', models: 'exact', timestamps: 'exact', projects: 'none', cost: 'none' },
  notes: "Continue counts tokens with its own local tokenizer instead of the provider's numbers. It records no sessions or projects, so each day is shown as one session.",
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => upsert(dirs(ctx).map(d => path.join(d, 'dev_data/devdata.sqlite'))),
  read(r) {
    r.db(db => {
      if (!columns(db, 'tokens_generated').has('tokens_prompt')) return
      for (const m of db.prepare('SELECT * FROM tokens_generated WHERE id > ? ORDER BY id').iterate(r.state.id ?? 0) as Iterable<any>) {
        r.state.id = m.id
        const ts = time(m.timestamp), input = num(m.tokens_prompt), output = num(m.tokens_generated)
        if (ts && input + output) r.emit({ key: String(m.id), ts, session: `continue-${new Date(ts).toISOString().slice(0, 10)}`, model: str(m.model), provider: str(m.provider), input, output })
      }
    })
  },
}
