import fs from 'node:fs'
import path from 'node:path'
import type { Adapter, Context, Reader, UsageEvent } from '../types.ts'
import { exists, num, roots, str, time, walk } from '../util.ts'

const homes = (ctx: Context) => roots(ctx, 'CODEX_HOME', path.join(ctx.home, '.codex'))
const RELEVANT = /"(session_meta|turn_context|token_count|token_usage_record|thread_settings_applied)"/

const TIERS: Record<string, UsageEvent['tier']> = { priority: 'priority', fast: 'priority', ultrafast: 'priority', flex: 'flex' }

function counts(u: any) {
  const all = num(u.input_tokens)
  const cacheRead = Math.min(all, num(u.cached_input_tokens))
  const cacheWrite = Math.min(all - cacheRead, num(u.cache_write_input_tokens))
  return { input: all - cacheRead - cacheWrite, cacheRead, cacheWrite, output: num(u.output_tokens), reasoning: num(u.reasoning_output_tokens) }
}
const FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens']
const minus = (a: any, b: any) => Object.fromEntries(FIELDS.map(f => [f, Math.max(0, num(a[f]) - num(b?.[f]))]))

const parentOf = (meta: any): string | undefined =>
  str(meta.forked_from_id) ?? str(meta.source?.subagent?.thread_spawn?.parent_thread_id)

/** Follows fork parents to the first thread, because copied counters keep that thread's values. */
function rootThread(r: Reader, meta: any): string {
  let id: string = meta.id, parent = parentOf(meta)
  for (let hops = 0; parent && hops < 20; hops++) {
    id = parent
    parent = undefined
    for (const home of homes(r.ctx)) {
      const file = walk(home, n => n.includes(id) && n.endsWith('.jsonl'), 5)[0]
      if (!file) continue
      const fd = fs.openSync(file, 'r')
      try {
        // The header can be large (it holds the instructions), and only its ids matter here.
        const buf = Buffer.alloc(1 << 20)
        const line = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).split('\n', 1)[0]
        parent = parentOf(JSON.parse(line).payload)
      } catch {} finally { fs.closeSync(fd) }
      break
    }
  }
  return id
}

export const codex: Adapter = {
  id: 'codex',
  name: 'Codex CLI',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'none' },
  notes: 'Per-response usage from rollout logs, with history copied into forks counted once. Logs written before September 2025 contain no token counts. When a plan type is recorded, usage is marked as subscription usage.',
  detect: ctx => homes(ctx).filter(exists),
  sources: ctx => homes(ctx).flatMap(home => {
    // Codex prefers the active copy over the archived one, and plain text over compressed.
    const found = new Map<string, string>()
    for (const dir of ['sessions', 'archived_sessions'])
      for (const f of walk(path.join(home, dir), n => /\.jsonl(\.zst)?$/.test(n)).sort((a, b) => a.length - b.length)) {
        const name = path.basename(f).replace(/\.zst$/, '')
        if (!found.has(name)) found.set(name, f)
      }
    return [...found.values()].map(path => ({ path, mode: path.endsWith('.zst') ? 'replace' as const : 'append' as const }))
  }),
  async read(r) {
    const s = r.state
    const emit = (e: Pick<UsageEvent, 'key' | 'ts' | 'input' | 'output'> & Partial<UsageEvent>) => {
      if (!e.ts || !(e.input + e.output + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0))) return
      s.last = { session: s.id ?? path.basename(r.path), project: s.project, model: s.model, provider: s.provider, tier: s.tier, exec: s.exec, billing: s.plan && 'subscription', ...e }
      r.emit(s.last)
    }
    await r.lines(l => RELEVANT.test(l.toString('latin1', 0, 400)), row => {
      const p = row.payload
      if (!p) return
      if (row.type === 'session_meta') {
        // A fork repeats its parent's header after its own.
        if (s.id || !str(p.id)) return
        s.id = p.id
        s.root = rootThread(r, p)
        s.project = str(p.cwd)
        s.provider = str(p.model_provider)
        s.exec = p.originator === 'codex_exec' || p.source === 'exec'
      } else if (row.type === 'turn_context') {
        s.model = str(p.model) ?? s.model
        s.project ??= str(p.cwd)
      } else if (p.type === 'thread_settings_applied') {
        const t = p.thread_settings
        s.model = str(t?.model) ?? s.model
        if (t && 'service_tier' in t) s.tier = TIERS[t.service_tier]
      } else if (row.type === 'token_usage_record' && p.usage) {
        s.records = true
        emit({ ...counts(p.usage), ts: time(row.timestamp), key: str(p.response_id) ?? `${s.root}:${JSON.stringify(p.thread_token_usage ?? p.usage)}`, replay: !!(p.thread_id && s.id && p.thread_id !== s.id) })
      } else if (p.type === 'token_count') {
        if (!s.plan && str(p.rate_limits?.plan_type)) {
          s.plan = p.rate_limits.plan_type
          // The plan is only reported after the call it belongs to.
          if (s.last) emit({ ...s.last, billing: 'subscription' })
        }
        const info = p.info
        // Newer versions write a usage record just before the counter for the same response.
        if (!info || s.records) return
        const total = info.total_token_usage
        if (total && s.total && FIELDS.every(f => num(total[f]) === num(s.total[f]))) return
        const delta = info.last_token_usage ?? (total && minus(total, s.total))
        if (total) s.total = total
        // shortcut: sibling subagents whose first calls have identical counts merge into one, compare parent history line by line if that ever shows up in real logs.
        if (delta) emit({ ...counts(delta), ts: time(row.timestamp), key: `${s.root}:${total ? FIELDS.map(f => num(total[f])).join() : row.timestamp}:${FIELDS.map(f => num(delta[f])).join()}`, replay: s.root !== s.id })
      }
    })
  },
}
