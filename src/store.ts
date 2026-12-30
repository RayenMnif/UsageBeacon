import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ADAPTER_VERSION, adapters as allAdapters } from './adapters/index.ts'
import { costOf, type Dated, type Pricing } from './pricing.ts'
import type { Adapter, Context, Reader, Source, UsageEvent } from './types.ts'
import { openReadOnly, projectRoot, readLines, tailHash } from './util.ts'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY, path TEXT NOT NULL, agent TEXT NOT NULL, sig TEXT NOT NULL, offset INTEGER NOT NULL, tail TEXT, state TEXT NOT NULL, version INTEGER NOT NULL, bad INTEGER NOT NULL DEFAULT 0, merged INTEGER NOT NULL DEFAULT 0, UNIQUE (agent, path));
CREATE TABLE IF NOT EXISTS events (
  file INTEGER NOT NULL, key TEXT NOT NULL, agent TEXT NOT NULL, ts INTEGER NOT NULL, session TEXT NOT NULL, project TEXT, model TEXT, provider TEXT,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cr INTEGER NOT NULL, cw INTEGER NOT NULL, cw1h INTEGER NOT NULL, reasoning INTEGER NOT NULL,
  rec REAL, tier TEXT, billing TEXT, agg INTEGER NOT NULL, grp TEXT, replay INTEGER NOT NULL, claude_session TEXT, exec INTEGER NOT NULL,
  est REAL, uncached REAL, priced INTEGER NOT NULL DEFAULT 0, dup TEXT,
  PRIMARY KEY (file, key)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS events_key ON events (agent, key);
CREATE INDEX IF NOT EXISTS events_grp ON events (agent, grp) WHERE grp IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_unpriced ON events (priced) WHERE priced = 0;
CREATE INDEX IF NOT EXISTS events_mirror ON events (claude_session) WHERE claude_session IS NOT NULL;
CREATE TABLE IF NOT EXISTS touched (agent TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (agent, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS prices (key TEXT NOT NULL, since INTEGER NOT NULL, rate TEXT NOT NULL, PRIMARY KEY (key, since)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`

export interface AgentStatus { id: string; detected: boolean; paths: string[]; files: number; /** Files deleted since they were read. Their usage is kept. */ gone: number; errors: { path: string; message: string }[] }
export interface Cell {
  /** Start of a 15-minute slot, which every time zone's hours line up with. */
  slot: number
  agent: string; model: string | null; project: string | null; session: string; billing: string | null
  first: number; last: number
  input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number
  /** API-equivalent estimate; the agent's own figure stands in where the model has no known price. */
  cost: number
  uncached: number
  recorded: number
  recordedTokens: number
  unpriced: number
  calls: number
  exec: number
  /** Calls that had to resend a prompt whose cache ran out during a pause, those tokens, and the extra dollars. */
  expired: number
  expiredTokens: number
  expiredCost: number
}
/** Part of what one file contributed. dup says why it was left out of the totals, if it was. */
export interface TraceRow { path: string; bad: number; merged: number; agent: string; model: string | null; project: string | null; session: string; dup: string | null; calls: number; tokens: number; first: number; last: number }
/** What the records of an agent lack. Duplicates are not included. */
export interface Quality { agent: string; records: number; duplicates: number; noModel: number; noProject: number; summed: number; badLines: number; imported: number }
/** Path prefix of usage that came from another computer. */
export const MACHINE = 'machine:'
export interface Machine { name: string; calls: number; duplicates: number; last: number }
export interface Duplicates { agent: string; reason: string; calls: number; tokens: number }

const signature = (file: string): string => {
  const s = fs.statSync(file)
  let wal = ''
  try { const w = fs.statSync(file + '-wal'); wal = `:${w.size}:${w.mtimeMs}` } catch {}
  return `${s.size}:${s.mtimeMs}:${s.ino}${wal}`
}

export class Store {
  readonly db: DatabaseSync
  status: AgentStatus[] = []
  private ctx: Omit<Context, 'projects'>
  private adapters: Adapter[]
  /** When the open transaction of readSource began, 0 when there is none. */
  private since = 0
  constructor(file: string, ctx: Omit<Context, 'projects'>, adapters: Adapter[] = allAdapters) {
    this.ctx = ctx
    this.adapters = adapters
    // Project paths are private, so only the owner may read the database.
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(file, { timeout: 30_000 })
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -65536; ${SCHEMA}`)
    fs.chmodSync(file, 0o600)
  }
  close() { this.db.close() }
  /** Changes whenever another running copy writes to the database. */
  get outside(): number { return (this.db.prepare('PRAGMA data_version').get() as any).data_version }
  meta(key: string): string | undefined { return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as any)?.value }
  setMeta(key: string, value: string) { this.db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(key, value) }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const v = fn(); this.db.exec('COMMIT'); return v } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  /** Reads what changed since the last run. Returns true when any usage changed. */
  async ingest(progress?: (p: { agent: string; done: number; files: number }) => void): Promise<boolean> {
    const { db } = this
    const status: AgentStatus[] = []
    let changed = false
    for (const adapter of this.adapters) {
      const s: AgentStatus = { id: adapter.id, detected: false, paths: [], files: 0, gone: 0, errors: [] }
      status.push(s)
      try {
        // Looked up only by the adapters that ask, because it goes through the whole table.
        const ctx: Context = { ...this.ctx, get projects() { return db.prepare('SELECT DISTINCT project FROM events WHERE project IS NOT NULL').all().map((r: any) => r.project as string) } }
        s.paths = adapter.detect(ctx)
        s.detected = s.paths.length > 0
        const sources = adapter.sources(ctx), listed = new Set(sources.map(x => x.path))
        s.files = sources.length
        const known = new Map(this.db.prepare('SELECT path, sig, version FROM files WHERE agent = ?').all(adapter.id).map((f: any) => [f.path as string, f]))
        for (const [i, source] of sources.entries()) {
          try {
            const sig = signature(source.path), old = known.get(source.path)
            if (old?.sig === sig && old.version === ADAPTER_VERSION) continue
            progress?.({ agent: adapter.name, done: i, files: sources.length })
            await this.readSource(adapter, source, sig, ctx)
            changed = true
          } catch (e) { s.errors.push({ path: source.path, message: (e as Error).message }) }
        }
        this.commit()
        // A file that is gone keeps its usage. One that still exists was superseded by a better source.
        for (const file of known.keys()) {
          if (listed.has(file) || file.startsWith(MACHINE)) continue
          if (fs.existsSync(file)) { this.forget(adapter.id, file); changed = true } else s.gone++
        }
      } catch (e) { s.errors.push({ path: s.paths[0] ?? adapter.name, message: (e as Error).message }) }
    }
    this.status = status
    if (this.db.prepare('SELECT 1 FROM touched LIMIT 1').get()) { this.dedupe(); changed = true }
    return changed
  }

  forget(agent: string, file: string) {
    this.transaction(() => {
      this.dropEvents((this.db.prepare('SELECT id FROM files WHERE agent = ? AND path = ?').get(agent, file) as any).id)
      this.db.prepare('DELETE FROM files WHERE agent = ? AND path = ?').run(agent, file)
    })
  }
  private dropEvents(file: number) {
    this.db.prepare('INSERT OR IGNORE INTO touched SELECT agent, key FROM events WHERE file = ?').run(file)
    this.db.prepare('DELETE FROM events WHERE file = ?').run(file)
  }

  private commit() {
    if (!this.since) return
    this.since = 0
    try { this.db.exec('COMMIT') } catch (e) { try { this.db.exec('ROLLBACK') } catch {} throw e }
  }
  /**
   * Reads one file into a transaction that files share for up to a second. Call ids are random, so saving
   * after each file would rewrite most of the index each time, which takes minutes on a slow disk.
   */
  private async readSource(adapter: Adapter, { path: file, mode }: Source, sig: string, ctx: Context) {
    const db = this.db
    // The lock covers the read as well, so two running copies never both append the same lines.
    if (!this.since) { db.exec('BEGIN IMMEDIATE'); this.since = Date.now() }
    db.exec('SAVEPOINT file')
    try {
      const old: any = db.prepare('SELECT * FROM files WHERE agent = ? AND path = ?').get(adapter.id, file)
      if (old?.sig === sig && old.version === ADAPTER_VERSION) return void db.exec('RELEASE file')
      const current = old?.version === ADAPTER_VERSION
      const resume = current && (mode === 'upsert' || (mode === 'append' && old.offset > 0 && fs.statSync(file).size >= old.offset && tailHash(file, old.offset) === old.tail))
      const id: number = old?.id ?? Number(db.prepare(`INSERT INTO files (path, agent, sig, offset, state, version) VALUES (?, ?, '', 0, '{}', 0)`).run(file, adapter.id).lastInsertRowid)
      if (old && !resume && mode !== 'upsert') this.dropEvents(id)

      const state = resume ? JSON.parse(old.state) : {}
      let offset = resume ? old.offset : 0, bad = resume ? old.bad : 0
      let emitted = 0
      const rows = () => (db.prepare('SELECT count(*) n FROM events WHERE file = ?').get(id) as { n: number }).n
      const before = rows(), write = this.writer(id, adapter.id), emit = (e: UsageEvent) => { emitted += +write(e) }
      const reader: Reader = {
        path: file, ctx, state, emit: e => emit(e.project ? { ...e, project: projectRoot(e.project, ctx.home) } : e),
        lines: async (test, fn) => { offset = await readLines(file, offset, test, fn, () => bad++) },
        text: () => fs.readFileSync(file, 'utf8'),
        json: () => JSON.parse(fs.readFileSync(file, 'utf8')),
        db: fn => { const other = openReadOnly(file); try { return fn(other) } finally { other.close() } },
      }
      await adapter.read(reader)
      db.prepare('UPDATE files SET sig = ?, offset = ?, tail = ?, state = ?, version = ?, bad = ?, merged = ? WHERE id = ?')
        .run(sig, offset, mode === 'append' ? tailHash(file, offset) : null, JSON.stringify(reader.state), ADAPTER_VERSION, bad, mode === 'upsert' ? 0 : (resume ? old.merged : 0) + emitted - (rows() - before), id)
      db.exec('RELEASE file')
    } catch (e) {
      // SQLite may have undone the whole transaction already, when the disk is full for one.
      try { db.exec('ROLLBACK TO file; RELEASE file') } catch { this.since = 0 }
      throw e
    } finally { if (Date.now() - this.since > 1000) this.commit() }
  }

  private writer(file: number, agent: string) {
    const insert = this.db.prepare(`INSERT INTO events (file, key, agent, ts, session, project, model, provider, input, output, cr, cw, cw1h, reasoning, rec, tier, billing, agg, grp, replay, claude_session, exec)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET ts = excluded.ts, session = excluded.session, project = excluded.project, model = excluded.model, provider = excluded.provider, input = excluded.input, output = excluded.output,
          cr = excluded.cr, cw = excluded.cw, cw1h = excluded.cw1h, reasoning = excluded.reasoning, rec = excluded.rec, tier = excluded.tier, billing = excluded.billing, replay = excluded.replay,
          claude_session = excluded.claude_session, priced = 0
        WHERE excluded.input + excluded.output + excluded.cr + excluded.cw >= input + output + cr + cw`)
    const touch = this.db.prepare('INSERT OR IGNORE INTO touched VALUES (?, ?)')
    /** Returns false for a record without usage. */
    return (e: UsageEvent): boolean => {
      if (!e.ts || !(e.input + e.output + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0))) return false
      touch.run(agent, e.key)
      insert.run(file, e.key, agent, e.ts, e.session, e.project ?? null, e.model ?? null, e.provider ?? null,
        e.input, e.output, e.cacheRead ?? 0, e.cacheWrite ?? 0, e.cacheWrite1h ?? 0, e.reasoning ?? 0, e.cost ?? null, e.tier ?? null, e.billing ?? null,
        +!!e.aggregate, e.group ?? null, +!!e.replay, e.claudeSession ?? null, +!!e.exec)
      return true
    }
  }

  /** This computer's own calls, one copy each. */
  *own(): Generator<UsageEvent & { agent: string }> {
    const rows = this.db.prepare(`SELECT e.* FROM events e JOIN files f ON f.id = e.file WHERE f.path NOT LIKE '${MACHINE}%' AND (e.dup IS NULL OR e.dup = 'also logged by Claude Code') ORDER BY e.ts`)
    for (const e of rows.iterate() as Iterable<any>) {
      yield {
        agent: e.agent, key: e.key, ts: e.ts, session: e.session, project: e.project ?? undefined, model: e.model ?? undefined, provider: e.provider ?? undefined,
        input: e.input, output: e.output, cacheRead: e.cr || undefined, cacheWrite: e.cw || undefined, cacheWrite1h: e.cw1h || undefined, reasoning: e.reasoning || undefined,
        cost: e.rec ?? undefined, tier: e.tier ?? undefined, billing: e.billing ?? undefined, aggregate: !!e.agg || undefined, group: e.grp ?? undefined, claudeSession: e.claude_session ?? undefined, exec: !!e.exec || undefined,
      }
    }
  }
  /** Tells this computer's own exports from others, whatever the machines are called. */
  get machineId(): string {
    if (!this.meta('machine')) this.setMeta('machine', crypto.randomUUID())
    return this.meta('machine')!
  }
  machines(): Machine[] {
    return this.db.prepare(`SELECT substr(f.path, ${MACHINE.length + 1}) name, sum(e.dup IS NULL) calls, sum(e.dup IS NOT NULL) duplicates, max(e.ts) last FROM files f JOIN events e ON e.file = f.id WHERE f.path LIKE '${MACHINE}%' GROUP BY 1`).all() as unknown as Machine[]
  }
  /** Replaces what an earlier import from the same machine contributed. */
  importMachine(name: string, machineId: string, events: Iterable<UsageEvent & { agent: string }>): number {
    const file = MACHINE + name, local = new Set(this.adapters.filter(a => a.localIds).map(a => a.id)), writers = new Map<string, (e: UsageEvent) => boolean>()
    const other = this.db.prepare('SELECT 1 FROM files WHERE path = ? AND sig <> ?').get(file, machineId)
    if (other) throw new Error(`another machine called "${name}" was already imported; export again with a different --name`)
    this.forgetMachine(name)
    let n = 0
    this.transaction(() => {
      for (const { agent, ...e } of events) {
        let write = writers.get(agent)
        if (!write) writers.set(agent, write = this.writer(Number(this.db.prepare(`INSERT INTO files (path, agent, sig, offset, state, version) VALUES (?, ?, ?, 0, '{}', 0)`).run(file, agent, machineId).lastInsertRowid), agent))
        write(local.has(agent) ? { ...e, key: `${name}:${e.key}`, session: `${name}:${e.session}` } : e)
        n++
      }
    })
    return n
  }
  /** Like importMachine, this leaves the matching of copies to the next ingest, which then also reports a change. */
  forgetMachine(name: string): boolean {
    const agents = this.db.prepare('SELECT agent FROM files WHERE path = ?').all(MACHINE + name) as { agent: string }[]
    for (const { agent } of agents) this.forget(agent, MACHINE + name)
    return agents.length > 0
  }

  /** Marks every copy of a call but one. Copies stay stored, so the count of what was left out can be shown. */
  private dedupe() {
    this.transaction(() => this.db.exec(`
      UPDATE events SET dup = CASE WHEN r.n > 1 THEN 'copied history' END
      FROM (SELECT e.file f, e.key k, row_number() OVER (PARTITION BY e.agent, e.key ORDER BY e.replay, e.input + e.output + e.cr + e.cw DESC, e.file) n
            FROM touched t JOIN events e ON e.agent = t.agent AND e.key = t.key) r
      WHERE events.file = r.f AND events.key = r.k;
      UPDATE events SET dup = 'replayed by a subagent'
      WHERE dup IS NULL AND replay = 1 AND grp IN (SELECT e.grp FROM touched t JOIN events e ON e.agent = t.agent AND e.key = t.key WHERE e.grp IS NOT NULL)
        AND EXISTS (SELECT 1 FROM events m WHERE m.agent = events.agent AND m.grp = events.grp AND m.replay = 0 AND m.input = events.input AND m.cr = events.cr AND m.cw = events.cw);
      UPDATE events SET dup = 'also logged by Claude Code'
      WHERE dup IS NULL AND claude_session IS NOT NULL AND claude_session IN (SELECT DISTINCT session FROM events WHERE agent = 'claude');
      DELETE FROM touched;`))
  }

  priceHistory() {
    return {
      get: (key: string): Dated[] => this.db.prepare('SELECT since, rate FROM prices WHERE key = ? ORDER BY since').all(key).map((r: any) => ({ since: r.since, rate: JSON.parse(r.rate) })),
      add: (key: string, d: Dated) => { this.db.prepare('INSERT OR REPLACE INTO prices VALUES (?, ?, ?)').run(key, d.since, JSON.stringify(d.rate)) },
    }
  }

  /** Estimates cost for new usage, or for all of it when the prices changed. */
  price(pricing: Pricing): boolean {
    return this.transaction(() => {
      if (this.meta('pricing') !== pricing.id) {
        this.db.exec('UPDATE events SET priced = 0')
        this.setMeta('pricing', pricing.id)
      }
      const rows: any[] = this.db.prepare('SELECT file, key, ts, model, provider, input, output, cr, cw, cw1h, tier, agg FROM events WHERE priced = 0').all()
      const update = this.db.prepare('UPDATE events SET est = ?, uncached = ?, priced = 1 WHERE file = ? AND key = ?')
      for (const e of rows) {
        const found = e.model && pricing.rateAt(e.model, e.provider, e.ts)
        const c = found && costOf({ input: e.input, output: e.output, cacheRead: e.cr, cacheWrite: e.cw, cacheWrite1h: e.cw1h }, found.rate, e.tier, !!e.agg)
        update.run(c ? c.cost : null, c ? c.uncached : null, e.file, e.key)
      }
      return rows.length > 0
    })
  }

  cells(pricing: Pricing): Cell[] {
    const cells = this.db.prepare(`SELECT ts / 900000 * 900000 slot, agent, model, project, session, billing, min(ts) first, max(ts) last,
        sum(input) input, sum(output) output, sum(cr) cacheRead, sum(cw) cacheWrite, sum(reasoning) reasoning,
        total(coalesce(est, rec)) cost, total(coalesce(uncached, rec)) uncached, total(rec) recorded,
        sum(CASE WHEN rec IS NOT NULL THEN input + output + cr + cw ELSE 0 END) recordedTokens,
        sum(CASE WHEN est IS NULL AND rec IS NULL THEN input + output + cr + cw ELSE 0 END) unpriced, count(*) calls, max(exec) exec, 0 expired, 0 expiredTokens, 0 expiredCost
      FROM events WHERE dup IS NULL GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1`).all() as unknown as Cell[]
    // SQLite rows are slow to read again and again. Plain copies make every report about four times faster.
    return [...cells.map(c => ({ ...c })), ...this.expiries(pricing)].sort((a, b) => a.slot - b.slot)
  }
  /** Cells without tokens of their own, so the calls they describe are not counted twice. */
  private expiries(pricing: Pricing): Cell[] {
    const rows: any[] = this.db.prepare(`SELECT * FROM (
        SELECT ts, agent, model, provider, project, session, billing, input, cr, cw, cw1h,
          ts - lag(ts) OVER w pause, lag(cr + cw) OVER w cached, lag(input + cr + cw) OVER w prompt, max(cw1h) OVER (PARTITION BY agent, session, model) hour
        FROM events WHERE dup IS NULL AND agg = 0 WINDOW w AS (PARTITION BY agent, session, model ORDER BY ts))
      WHERE cached > 0 AND pause > CASE WHEN hour > 0 THEN 3600000 ELSE 300000 END
        AND cr * 2 < cached AND (input + cr + cw) * 5 >= prompt * 4`).all()
    return rows.map(e => {
      const tokens = Math.min(e.cached - e.cr, e.input + e.cw), cacheWrite = Math.min(tokens, e.cw), none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }
      const rate = e.model && pricing.rateAt(e.model, e.provider, e.ts)?.rate
      const extra = rate ? costOf({ ...none, input: tokens - cacheWrite, cacheWrite, cacheWrite1h: Math.min(cacheWrite, e.cw1h) }, rate, null, true).cost - costOf({ ...none, cacheRead: tokens }, rate, null, true).cost : 0
      return {
        slot: Math.floor(e.ts / 9e5) * 9e5, agent: e.agent, model: e.model, project: e.project, session: e.session, billing: e.billing, first: e.ts, last: e.ts,
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, uncached: 0, recorded: 0, recordedTokens: 0, unpriced: 0, calls: 0, exec: 0,
        expired: 1, expiredTokens: tokens, expiredCost: Math.max(0, extra),
      }
    })
  }
  /** Which files the calls between two times came from. */
  trace(from: number, to: number): TraceRow[] {
    return this.db.prepare(`SELECT f.path, f.bad, f.merged, e.agent, e.model, e.project, e.session, e.dup, count(*) calls, sum(e.input + e.output + e.cr + e.cw) tokens, min(e.ts) first, max(e.ts) last
      FROM events e JOIN files f ON f.id = e.file WHERE e.ts >= ? AND e.ts < ? GROUP BY e.file, e.model, e.project, e.session, e.dup`).all(from, to) as unknown as TraceRow[]
  }
  quality(): Quality[] {
    return this.db.prepare(`SELECT e.agent, count(*) records, sum(e.dup IS NOT NULL) duplicates, sum(e.dup IS NULL AND e.model IS NULL) noModel, sum(e.dup IS NULL AND e.project IS NULL) noProject, sum(e.dup IS NULL AND e.agg = 1) summed,
      (SELECT sum(bad) FROM files WHERE agent = e.agent) badLines, sum(f.path LIKE '${MACHINE}%') imported
      FROM events e JOIN files f ON f.id = e.file GROUP BY e.agent`).all() as unknown as Quality[]
  }
  duplicates(): Duplicates[] {
    return this.db.prepare(`SELECT agent, dup reason, count(*) calls, sum(input + output + cr + cw) tokens FROM events WHERE dup IS NOT NULL GROUP BY 1, 2 ORDER BY 4 DESC`).all() as unknown as Duplicates[]
  }
  models(): { model: string; provider: string | null }[] {
    return this.db.prepare('SELECT DISTINCT model, provider FROM events WHERE model IS NOT NULL').all() as any
  }
}
