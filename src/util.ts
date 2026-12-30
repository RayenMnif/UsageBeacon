import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import type { Context, Source } from './types.ts'

/** No single record holds this many tokens. SQLite could not add up or return much larger numbers. */
export const MAX_COUNT = 1e12
/** Later times are not real, and would stretch every chart to reach them. */
export const MAX_TIME = Date.UTC(2100, 0)

/** A token count: anything that is not a positive number of a possible size is zero. */
export const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && n > 0 && n < MAX_COUNT ? Math.round(n) : 0
}
/** A recorded dollar amount, or undefined when the agent wrote none. */
export const usd = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

/** Milliseconds from an ISO string or from the seconds, milliseconds, microseconds or nanoseconds since 1970; 0 when invalid. */
export function time(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v < 1e11 ? v * 1000 : v < 1e14 ? v : v < 1e17 ? v / 1e3 : v / 1e6
    return ms > 0 && ms < MAX_TIME ? Math.round(ms) : 0
  }
  if (typeof v !== 'string' || !v) return 0
  if (/^\d+(\.\d+)?$/.test(v)) return time(Number(v))
  // SQLite's CURRENT_TIMESTAMP is UTC without a zone marker.
  const ms = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(v) ? v.replace(' ', 'T') + 'Z' : v)
  return ms > 0 && ms < MAX_TIME ? ms : 0
}

export const exists = (p: string) => fs.existsSync(p)
export const mtime = (p: string) => fs.statSync(p).mtimeMs

/** Comma-separated override from the environment, or the default roots. */
export function roots(ctx: Context, env: string, ...defaults: string[]): string[] {
  const list = (ctx.env[env] ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return list.length ? list.map(p => p.replace(/^~(?=[/\\]|$)/, ctx.home)) : defaults
}
export const dataHome = (ctx: Context) => ctx.env.XDG_DATA_HOME || path.join(ctx.home, '.local/share')

/** Per-user config folders of VS Code-like editors on every platform. */
export function editorDirs(ctx: Context, names: string[]): string[] {
  const base =
    ctx.platform === 'darwin' ? path.join(ctx.home, 'Library/Application Support')
    : ctx.platform === 'win32' ? ctx.env.APPDATA || path.join(ctx.home, 'AppData/Roaming')
    : ctx.env.XDG_CONFIG_HOME || path.join(ctx.home, '.config')
  return names.map(n => path.join(base, n))
}
export const EDITORS = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium']

/** All files below dir that match. Missing and unreadable directories count as empty. */
export function walk(dir: string, match: (name: string, full: string) => boolean, depth = 12): string[] {
  const out: string[] = []
  const linked = new Set<string>()
  const visit = (d: string, left: number) => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(d, e.name)
      let isDir = e.isDirectory(), isFile = e.isFile()
      if (e.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(full), st = fs.statSync(real)
          isDir = st.isDirectory()
          isFile = st.isFile()
          if (isDir) { if (linked.has(real)) continue; linked.add(real) }
        } catch { continue }
      }
      if (isDir) { if (left > 0) visit(full, left - 1) } else if (isFile && match(e.name, full)) out.push(full)
    }
  }
  visit(dir, depth)
  return out
}
export const append = (paths: string[]): Source[] => paths.map(path => ({ path, mode: 'append' }))
export const replace = (paths: string[]): Source[] => paths.map(path => ({ path, mode: 'replace' }))
export const upsert = (paths: string[]): Source[] => paths.filter(exists).map(path => ({ path, mode: 'upsert' }))

/**
 * Opens someone else's database without writing to it. A database with no pending
 * write-ahead log is opened as immutable, so SQLite does not create -shm or -wal files
 * next to it. With a log we must join as an ordinary reader to see the newest rows.
 */
export function openReadOnly(file: string): DatabaseSync {
  let wal = false
  try { wal = fs.statSync(file + '-wal').size > 0 } catch {}
  if (wal) return new DatabaseSync(file, { readOnly: true, timeout: 2000 })
  const url = pathToFileURL(file)
  url.searchParams.set('immutable', '1')
  return new DatabaseSync(url, { readOnly: true })
}
export const columns = (db: DatabaseSync, table: string): Set<string> =>
  new Set(db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table).map((r: any) => r.name))

const CHUNK = 4 << 20

async function* chunks(file: string, start: number): AsyncGenerator<Buffer> {
  if (/\.zstd?$/.test(file)) {
    // A torn last frame must not discard the frames before it.
    try { yield* fs.createReadStream(file).pipe(zlib.createZstdDecompress()) } catch {}
    return
  }
  const fd = fs.openSync(file, 'r')
  try {
    for (let pos = start; ; ) {
      const buf = Buffer.allocUnsafe(CHUNK)
      const n = fs.readSync(fd, buf, 0, CHUNK, pos)
      if (!n) return
      pos += n
      yield buf.subarray(0, n)
    }
  } finally { fs.closeSync(fd) }
}

/** Streams JSON lines and returns the offset just past the last complete one. */
export async function readLines(file: string, start: number, test: (l: Buffer) => boolean, fn: (row: any) => void, bad?: () => void): Promise<number> {
  let offset = start
  let carry: Buffer[] = []
  const handle = (line: Buffer): boolean => {
    if (!line.length || !test(line)) return true
    let row
    try { row = JSON.parse(line.toString('utf8')) } catch { return false }
    if (row && typeof row === 'object') fn(row)
    return true
  }
  for await (const chunk of chunks(file, start)) {
    let from = 0
    for (let nl; (nl = chunk.indexOf(10, from)) !== -1; from = nl + 1) {
      let line = chunk.subarray(from, nl)
      if (carry.length) { line = Buffer.concat([...carry, line]); carry = [] }
      offset += line.length + 1
      if (!handle(line)) bad?.()
    }
    if (from < chunk.length) carry.push(chunk.subarray(from))
  }
  // An unterminated last line counts only once it parses; until then it is still being written.
  if (carry.length) {
    const line = Buffer.concat(carry)
    if (test(line) && handle(line)) offset += line.length
  }
  return offset
}

/** Hash of the bytes just before offset: tells an appended file from a rewritten one. */
export function tailHash(file: string, offset: number): string {
  const len = Math.min(offset, 1024)
  const buf = Buffer.alloc(len)
  const fd = fs.openSync(file, 'r')
  try { fs.readSync(fd, buf, 0, len, offset - len) } finally { fs.closeSync(fd) }
  return crypto.createHash('sha1').update(buf).digest('hex')
}

const projectRoots = new Map<string, string>()
/** Folds a subdirectory or a linked worktree into its Git repository, if it still exists. */
export function projectRoot(dir: string, home: string): string {
  const clean = dir.length > 1 ? dir.replace(/[/\\]+$/, '') : dir
  let root = projectRoots.get(clean)
  if (root === undefined) {
    root = clean
    for (let d = clean; d !== home && d !== path.dirname(d); d = path.dirname(d))
      if (exists(path.join(d, '.git'))) {
        root = d
        // In a linked worktree .git is a file that points into the main repository, with forward slashes on Windows and sometimes a relative path.
        try { root = path.resolve(d, /^gitdir: (.+?)[/\\]\.git[/\\]worktrees[/\\]/.exec(fs.readFileSync(path.join(d, '.git'), 'utf8'))?.[1] ?? '') } catch {}
        break
      }
    projectRoots.set(clean, root)
  }
  return root
}
