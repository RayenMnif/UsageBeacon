import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Store } from './store.ts'
import type { UsageEvent } from './types.ts'
import { MAX_COUNT, MAX_TIME } from './util.ts'

/** Moves usage between computers as a file the user carries. Only token metadata is in it. */

const FORMAT = 1
type Row = UsageEvent & { agent: string }

/** Home folders differ between machines, so paths inside them are stored relative to home. */
const toPortable = (p: string, home: string) => (p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}`.replaceAll('\\', '/') : p)
const toLocal = (p: string, home: string) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p)

const goodName = (s: unknown): s is string => typeof s === 'string' && /^[^/\\\p{Cc}]{1,100}$/u.test(s)

export function exportUsage(store: Store, file: string, machine = os.hostname(), home = os.homedir()): number {
  if (!goodName(machine)) throw new Error('a machine name can have up to 100 characters, and no slashes or control characters')
  const lines = [JSON.stringify({ usagebeacon: FORMAT, machine, id: store.machineId, exported: new Date().toISOString() })]
  for (const e of store.own()) lines.push(JSON.stringify({ ...e, project: e.project && toPortable(e.project, home) }))
  fs.writeFileSync(file, zlib.gzipSync(lines.join('\n') + '\n'), { mode: 0o600 })
  return lines.length - 1
}

const STRINGS = ['project', 'model', 'provider', 'group', 'claudeSession'] as const, NUMBERS = ['cacheRead', 'cacheWrite', 'cacheWrite1h', 'reasoning', 'cost'] as const
function check(e: any, home: string): Row {
  const count = (v: unknown) => typeof v === 'number' && v >= 0 && v < MAX_COUNT, text = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length < 4096
  if (![e?.agent, e?.key, e?.session].every(text) || !(Number.isInteger(e.ts) && e.ts > 0 && e.ts < MAX_TIME) || ![e.input, e.output].every(count) || !STRINGS.every(k => e[k] === undefined || text(e[k])) || !NUMBERS.every(k => e[k] === undefined || count(e[k]))) throw new Error('it holds a record that is not valid usage')
  return { ...e, project: e.project && toLocal(e.project, home), tier: ['priority', 'flex', 'fast'].includes(e.tier) ? e.tier : undefined, billing: ['subscription', 'api'].includes(e.billing) ? e.billing : undefined }
}

export function importUsage(store: Store, file: string, home = os.homedir()): { machine: string; calls: number } {
  const raw = fs.readFileSync(file)
  let head: any, rows: Row[]
  try {
    // shortcut: the whole file is held in memory, stream it if exports ever pass a million calls.
    const [first, ...rest] = (raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString('utf8').trimEnd().split('\n')
    head = JSON.parse(first)
    if (head?.usagebeacon !== FORMAT || !goodName(head.machine) || typeof head.id !== 'string') throw new Error('it was not written by this version of "usagebeacon export"')
    if (head.id === store.machineId) throw new Error('it was exported from this computer')
    rows = rest.map(l => check(JSON.parse(l), home))
    return { machine: head.machine, calls: store.importMachine(head.machine, head.id, rows) }
  } catch (e) { throw new Error(`Cannot import ${file}: ${(e as Error).message}`) }
}
