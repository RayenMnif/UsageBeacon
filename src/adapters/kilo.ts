import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { dataHome, exists, roots, upsert } from '../util.ts'
import { kiloExtension } from './cline.ts'
import { readOpenCodeDb } from './opencode.ts'

const dirs = (ctx: Context) => roots(ctx, 'KILO_DATA_DIR', path.join(dataHome(ctx), 'kilo'))

export const kilo: Adapter = {
  id: 'kilo',
  name: 'Kilo Code',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'partial', timestamps: 'exact', projects: 'partial', cost: 'partial' },
  notes: 'The CLI database is complete. Older VS Code extension tasks record tokens and cost but no model name.',
  detect: ctx => [...dirs(ctx).filter(exists), ...kiloExtension.dirs(ctx)],
  sources: ctx => [...upsert(dirs(ctx).map(d => path.join(d, 'kilo.db'))), ...kiloExtension.files(ctx)],
  read: r => (r.path.endsWith('.db') ? readOpenCodeDb(r) : kiloExtension.read(r)),
}
