import path from 'node:path'
import type { Adapter, Context, UsageEvent } from '../types.ts'
import { exists, num, replace, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'DSH_HOME', path.join(ctx.home, '.dsh'))
const generation = (f: string) => Number(/session\.v(\d+)\./.exec(f)?.[1] ?? 0)

export const dsh: Adapter = {
  id: 'dsh',
  name: 'DeepSeek Harness',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'none' },
  notes: 'Per-request usage, including retries and compaction. Other DeepSeek-based agents are covered by the agent that runs them, such as OpenCode or Cline.',
  detect: ctx => dirs(ctx).filter(exists),
  sources(ctx) {
    // A format upgrade rewrites the session beside the old file, so only the newest generation counts.
    const newest = new Map<string, string>()
    for (const f of dirs(ctx).flatMap(d => walk(path.join(d, 'sessions'), n => /^session(\.v\d+)?\.jsonl(\.zstd?)?$/.test(n))))
      if (generation(f) >= generation(newest.get(path.dirname(f)) ?? '')) newest.set(path.dirname(f), f)
    return replace([...newest.values()])
  },
  async read(r) {
    let session = path.basename(path.dirname(r.path)), project: string | undefined, config: any = {}
    let events: UsageEvent[] = []
    await r.lines(() => true, row => {
      const d = row.data ?? {}
      if (row.type === 'session') { session = str(row.id) ?? session; project = str(row.cwd) }
      else if (row.type === 'request/header') config = d.header?.config ?? config
      else if (row.type === 'request/context') config = d
      // Everything before this marker was copied from the parent session.
      else if (row.type === 'session/end-seed') { if (d.inherited) events = [] }
      else if (['assistant/message', 'assistant/attempt', 'compaction/summary'].includes(row.type)) {
        const u = d.usage ?? d.stream?.findLast?.((x: any) => x?.chunk?.type === 'usage')?.chunk.usage, ts = time(row.time)
        if (!u || !ts) return
        const t = { input: num(u.inputTokens), output: num(u.outputTokens), cacheRead: num(u.cacheReadTokens), cacheWrite: num(u.cacheWriteTokens) }
        const from = row.type === 'compaction/summary' ? d : config
        if (t.input + t.output + t.cacheRead + t.cacheWrite) events.push({ key: `${session}:${row.seq}`, ts, session, project, model: str(d.message?.source?.replayState?.response?.responseModel) ?? str(from.model), provider: str(from.provider), ...t })
      }
    })
    events.forEach(r.emit)
  },
}
