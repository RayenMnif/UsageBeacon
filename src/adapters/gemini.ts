import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Adapter, Context, Reader } from '../types.ts'
import { exists, num, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'GEMINI_DATA_DIR', path.join(ctx.home, '.gemini/tmp'))

/** Gemini CLI names project folders by a slug or a hash of the path; the path itself is in a marker file. */
function projectOf(r: Reader, hash?: string) {
  const dir = path.dirname(path.dirname(r.path))
  try { return fs.readFileSync(path.join(dir, '.project_root'), 'utf8').trim() || undefined } catch {}
  const wanted = hash ?? path.basename(dir)
  return r.ctx.projects.find(p => crypto.createHash('sha256').update(p).digest('hex') === wanted)
}

function emit(r: Reader, m: any) {
  const t = m.tokens, s = r.state, ts = time(m.timestamp)
  if (!t || !ts || (m.type && m.type !== 'gemini')) return
  const all = num(t.input), cacheRead = Math.min(all, num(t.cached)), reasoning = num(t.thoughts)
  // "tool" is prompt space taken by tool results, reported apart from "input".
  const input = all - cacheRead + num(t.tool), output = num(t.output) + reasoning
  if (!(input + output + cacheRead)) return
  r.emit({ key: `${s.session}:${str(m.id) ?? ts}`, ts, session: s.session, project: s.project, model: str(m.model), provider: 'google', input, output, cacheRead, reasoning })
}

function header(r: Reader, row: any) {
  r.state.session = str(row.sessionId) ?? path.basename(r.path).replace(/\.jsonl?$/, '')
  r.state.project = projectOf(r, str(row.projectHash))
}

export const gemini: Adapter = {
  id: 'gemini',
  name: 'Gemini CLI',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'partial', cost: 'none' },
  notes: 'Per-message usage from saved chats. Cache writes are not reported. Older chats identify the project only by a hash, which is resolved when another agent used the same folder.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => dirs(ctx).flatMap(d => walk(d, n => /^session-.*\.jsonl?$/.test(n), 6))
    .map(path => ({ path, mode: path.endsWith('l') ? 'append' as const : 'replace' as const })),
  async read(r) {
    if (r.path.endsWith('.json')) {
      const doc = r.json()
      if (!doc || !Array.isArray(doc.messages)) return
      header(r, doc)
      for (const m of doc.messages) emit(r, m)
      return
    }
    // A message is written again as it grows; the store keeps the largest copy of each id.
    await r.lines(l => l.includes('"tokens"') || l.includes('"sessionId"'), row => {
      if (row.sessionId && !row.tokens) return header(r, row)
      if (!r.state.session) header(r, {})
      for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) emit(r, m)
    })
  },
}
