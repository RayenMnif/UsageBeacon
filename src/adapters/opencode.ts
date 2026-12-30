import path from 'node:path'
import type { Adapter, Context, Reader, Source } from '../types.ts'
import { columns, dataHome, exists, num, replace, roots, str, time, upsert, usd, walk } from '../util.ts'

const J = (f: string) => `json_extract(m.data,'$.${f}')`
const fields = (cols: Set<string>) => `${J('tokens.input')} i, ${J('tokens.output')} o, ${J('tokens.reasoning')} r, ${J('tokens.cache.read')} cr, ${J('tokens.cache.write')} cw, ${J('cost')} cost, ${J('time.created')} created, m.id, m.session_id session, ${cols.has('time_updated') ? 'm.time_updated' : 0} updated`

function emitRow(r: Reader, m: any) {
  const input = num(m.i), cacheRead = num(m.cr), cacheWrite = num(m.cw), reasoning = num(m.r)
  const output = num(m.o) + reasoning // OpenCode keeps reasoning out of "output"
  const ts = time(m.created)
  if (!ts || !(input + output + cacheRead + cacheWrite)) return
  // A cost of zero means the price was unknown or the route is free, not that the call was billed at $0.
  const cost = usd(m.cost) || undefined
  r.emit({ key: m.id, ts, session: m.session, project: str(m.dir), model: str(m.model), provider: str(m.provider), input, output, cacheRead, cacheWrite, reasoning, cost, billing: cost ? 'api' : undefined, claudeSession: str(m.native) })
}

/** Only token metadata is selected, so message contents never leave SQLite. */
export function readOpenCodeDb(r: Reader) {
  r.db(db => {
    const since = r.state.since ?? {}
    const run = (table: string, sql: string) => {
      for (const m of db.prepare(sql).iterate(since[table] ?? 0) as Iterable<any>) {
        emitRow(r, m)
        since[table] = Math.max(since[table] ?? 0, m.updated)
      }
    }
    const v2 = columns(db, 'session_message'), sessions = columns(db, 'session_v2')
    if (v2.has('data')) {
      // Forks copy their parent's rows under new ids but keep the sequence number and creation time.
      const notCopied = sessions.has('fork_session_id') && v2.has('seq')
        ? `AND NOT EXISTS (SELECT 1 FROM session_message p WHERE p.session_id = s.fork_session_id AND p.seq = m.seq AND p.type = m.type
             AND json_extract(p.data,'$.time.created') IS ${J('time.created')} AND json_extract(p.data,'$.tokens') IS ${J('tokens')})` : ''
      const native = columns(db, 'session_part').has('data')
        ? `coalesce(${J('content[0].native.sessionID')}, (SELECT json_extract(p.data,'$.native.sessionID') FROM session_part p WHERE p.message_id = m.id AND json_extract(p.data,'$.native.sessionID') <> '' ORDER BY p.ordinal LIMIT 1))`
        : J('content[0].native.sessionID')
      run('session_message', `SELECT ${fields(v2)}, ${J('model.id')} model, ${J('model.providerID')} provider, s.directory dir,
          CASE WHEN ${J('model.providerID')} = 'claude-agent' THEN ${native} END native
        FROM session_message m LEFT JOIN session_v2 s ON s.id = m.session_id
        WHERE updated >= ? AND (m.type = 'assistant' OR (m.type = 'compaction' AND ${J('status')} = 'completed')) ${notCopied}`)
    }
    const v1 = columns(db, 'message')
    if (v1.has('data')) {
      const joined = columns(db, 'session').has('directory')
      run('message', `SELECT ${fields(v1)}, ${J('modelID')} model, ${J('providerID')} provider, ${joined ? `coalesce(s.directory, ${J('path.cwd')})` : J('path.cwd')} dir, NULL native
        FROM message m ${joined ? 'LEFT JOIN session s ON s.id = m.session_id' : ''} WHERE updated >= ? AND ${J('role')} = 'assistant'`)
    }
    r.state.since = since
  })
}

const dirs = (ctx: Context) => roots(ctx, 'OPENCODE_DATA_DIR', path.join(dataHome(ctx), 'opencode'))

export const opencode: Adapter = {
  id: 'opencode',
  name: 'OpenCode',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'exact', cost: 'partial' },
  notes: 'Per-message usage from the SQLite store (both schemas) and the older JSON files. Recorded cost is kept only when it is above zero. Turns that OpenCode ran through Claude Code are counted under Claude Code when its transcript exists.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => dirs(ctx).flatMap((d): Source[] => [
    ...upsert(walk(d, n => /^opencode(-.+)?\.db$/.test(n), 0)),
    ...replace(walk(path.join(d, 'storage/message'), n => n.endsWith('.json'), 2)),
  ]),
  read(r) {
    if (!r.path.endsWith('.json')) return readOpenCodeDb(r)
    const m = r.json()
    if (m?.role !== 'assistant' || !str(m.id)) return
    emitRow(r, { id: m.id, session: str(m.sessionID) ?? path.basename(path.dirname(r.path)), dir: m.path?.root ?? m.path?.cwd, model: m.modelID, provider: m.providerID, created: m.time?.created, cost: m.cost, i: m.tokens?.input, o: m.tokens?.output, r: m.tokens?.reasoning, cr: m.tokens?.cache?.read, cw: m.tokens?.cache?.write })
  },
}
