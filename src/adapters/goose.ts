import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { columns, dataHome, exists, num, str, time, upsert } from '../util.ts'

const files = (ctx: Context) => [
  ...(ctx.env.GOOSE_PATH_ROOT ? [path.join(ctx.env.GOOSE_PATH_ROOT, 'data')] : []),
  path.join(dataHome(ctx), 'goose'), path.join(dataHome(ctx), 'Block/goose'),
  path.join(ctx.home, 'Library/Application Support/goose'), path.join(ctx.home, 'Library/Application Support/Block/goose'),
  ...(ctx.env.APPDATA ? [path.join(ctx.env.APPDATA, 'Block/goose/data')] : []),
].map(d => path.join(d, 'sessions/sessions.db')).filter(exists)

export const goose: Adapter = {
  id: 'goose',
  localIds: true,
  name: 'Goose',
  capabilities: { tokens: 'partial', cache: 'none', models: 'partial', timestamps: 'partial', projects: 'exact', cost: 'none' },
  notes: 'One total per session, placed at the session start and under its configured model. A total without an input and output split counts as input. Cached input is not separated, so estimated cost can be too high.',
  detect: files,
  sources: ctx => upsert(files(ctx)),
  read(r) {
    r.db(db => {
      const has = columns(db, 'sessions')
      if (!has.has('total_tokens')) return
      const col = (c: string, as = c) => (has.has(c) ? `${c} ${as}` : `NULL ${as}`)
      const rows = db.prepare(`SELECT id, created_at, ${col('model_config_json', 'config')}, ${col('provider_name')}, ${col('working_dir')}, input_tokens, output_tokens, total_tokens,
        ${col('accumulated_input_tokens', 'ai')}, ${col('accumulated_output_tokens', 'ao')}, ${col('accumulated_total_tokens', 'at')} FROM sessions`)
      for (const s of rows.iterate() as Iterable<any>) {
        const ts = time(s.created_at)
        let input = num(s.ai ?? s.input_tokens), output = num(s.ao ?? s.output_tokens)
        // Some providers report only a total. Its split is unknown, so it is counted as input.
        if (!input && !output) input = num(s.at ?? s.total_tokens)
        let model
        try { model = str(JSON.parse(s.config).model_name) } catch {}
        if (ts && input + output) r.emit({ key: String(s.id), ts, session: String(s.id), project: str(s.working_dir), model, provider: str(s.provider_name), input, output, aggregate: true })
      }
    })
  },
}
