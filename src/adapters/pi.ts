import path from 'node:path'
import type { Adapter, Context, Reader } from '../types.ts'
import { append, columns, exists, num, roots, str, time, upsert, usd, walk } from '../util.ts'

/** Shared by pi-agent and OpenClaw, which is built on it. */
function entry(r: Reader, row: any, at?: number) {
  const s = r.state
  if (row.type === 'session') { s.session ??= str(row.id); s.project ??= str(row.cwd); return }
  const snapshot = row.type === 'custom' && row.customType === 'model-snapshot' ? row.data : row.type === 'model_change' ? row : undefined
  if (snapshot) { s.model = str(snapshot.modelId) ?? s.model; s.provider = str(snapshot.provider) ?? s.provider; return }
  const m = row.message ?? row, u = m.usage ?? row.usage
  const ts = time(row.timestamp) || time(m.timestamp) || (at ?? 0)
  if (!u || !ts) return
  const t = { input: num(u.input), output: num(u.output), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite) }
  if (!(t.input + t.output + t.cacheRead + t.cacheWrite)) return
  // Compaction and branch summaries do not name their model.
  const own = m.role === 'assistant' || str(m.model)
  // Forks copy entries together with their ids.
  r.emit({ key: `${str(row.id) ?? s.session}:${ts}`, ts, session: s.session ?? path.basename(r.path).split('.jsonl')[0], project: s.project, model: str(m.model) ?? (own ? s.model : undefined), provider: str(m.provider) ?? (own ? s.provider : undefined), ...t, cacheWrite1h: num(u.cacheWrite1h), reasoning: num(u.reasoning), cost: usd(u.cost?.total) || undefined })
}
const wanted = (l: Buffer) => l.includes('"usage"') || l.includes('"session"') || l.includes('"model_change"') || l.includes('"model-snapshot"')

const piDirs = (ctx: Context) => roots(ctx, 'PI_AGENT_DIR', path.join(ctx.home, '.pi/agent'), path.join(ctx.home, '.omp/agent'))

export const pi: Adapter = {
  id: 'pi',
  name: 'pi-agent',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'exact' },
  notes: 'Per-message usage with the cost pi calculated. Also reads the oh-my-pi fork. History copied into forked sessions is counted once.',
  detect: ctx => piDirs(ctx).filter(exists),
  sources: ctx => append(piDirs(ctx).flatMap(d => walk(path.basename(d) === 'sessions' ? d : path.join(d, 'sessions'), (n, f) => n.endsWith('.jsonl') && !f.includes('subagent-artifacts')))),
  read: r => r.lines(wanted, row => entry(r, row)),
}

const clawDirs = (ctx: Context) => roots(ctx, 'OPENCLAW_DIR', ...['.openclaw', '.clawdbot', '.moltbot', '.moldbot'].map(d => path.join(ctx.home, d)))

export const openclaw: Adapter = {
  id: 'openclaw',
  name: 'OpenClaw',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'partial', cost: 'partial' },
  notes: 'Per-message usage from the session logs or the newer SQLite store. Work OpenClaw hands to another CLI appears under that CLI.',
  detect: ctx => clawDirs(ctx).filter(exists),
  sources: ctx => clawDirs(ctx).flatMap(d => [
    ...append(walk(path.join(d, 'agents'), (n, f) => /\.jsonl(\.|$)/.test(n) && path.basename(path.dirname(f)) === 'sessions', 3)),
    ...upsert(walk(path.join(d, 'agents'), n => n === 'openclaw-agent.sqlite', 3)),
  ]),
  read(r) {
    if (!r.path.endsWith('.sqlite')) return r.lines(wanted, row => entry(r, row))
    r.db(db => {
      if (!columns(db, 'transcript_events').has('event_json')) return
      // Sessions run side by side, so each keeps its own current model between reads.
      const bySession = (r.state.sessions ??= {})
      for (const e of db.prepare(`SELECT rowid n, session_id, event_json, created_at FROM transcript_events WHERE rowid > ? ORDER BY rowid`).iterate(r.state.n ?? 0) as Iterable<any>) {
        r.state.n = e.n
        let row
        try { row = JSON.parse(e.event_json) } catch { continue }
        entry({ ...r, state: (bySession[e.session_id] ??= { session: e.session_id }) }, row, time(e.created_at))
      }
    })
  },
}
