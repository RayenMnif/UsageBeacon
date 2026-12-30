import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { append, exists, num, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'QWEN_DATA_DIR', path.join(ctx.home, '.qwen'))

export const qwen: Adapter = {
  id: 'qwen',
  name: 'Qwen Code',
  capabilities: { tokens: 'exact', cache: 'partial', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'none' },
  notes: 'Per-message usage from the chat logs. Cache writes are not reported.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => append(dirs(ctx).flatMap(d => walk(path.join(d, 'projects'), n => n.endsWith('.jsonl'), 4))),
  read: r => r.lines(l => l.includes('"usageMetadata"'), row => {
    const u = row.usageMetadata, ts = time(row.timestamp)
    if (row.type !== 'assistant' || !u || !ts) return
    const all = num(u.promptTokenCount), cacheRead = Math.min(all, num(u.cachedContentTokenCount)), visible = num(u.candidatesTokenCount), thoughts = num(u.thoughtsTokenCount)
    // Some providers already count thoughts as candidates; the total tells which.
    const extra = u.totalTokenCount === undefined ? thoughts : Math.min(thoughts, Math.max(0, num(u.totalTokenCount) - all - visible))
    if (!(all + visible + extra)) return
    const session = str(row.sessionId) ?? path.basename(r.path, '.jsonl')
    r.emit({ key: str(row.uuid) ?? `${session}:${ts}`, ts, session, project: str(row.cwd), model: str(row.model), provider: 'qwen', input: all - cacheRead, output: visible + extra, cacheRead, reasoning: thoughts })
  }),
}
