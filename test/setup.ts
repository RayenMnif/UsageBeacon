import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import { App, type AppOptions } from '../src/app.ts'
import { Store } from '../src/store.ts'
import type { Adapter, UsageEvent } from '../src/types.ts'
import type { Call } from './logs.ts'

export const HOUR = 36e5, DAY = 864e5
const made: string[] = []
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })

/** An empty folder that stands in for a home folder, removed after the tests of the file. */
export function tempHome(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'usagebeacon-test-')))
  made.push(dir)
  return dir
}
/** Never reads the real home folder, the real environment or the network. */
export const openApp = (home: string, o: AppOptions = {}) => new App({ home, env: {}, platform: 'linux', offline: true, ...o })

export const calls = (n: number, over: Partial<Call> | ((i: number) => Partial<Call>) = {}): Call[] => Array.from({ length: n }, (_, i) => ({
  id: `c${i}`, session: 's1', project: '/work/alpha', model: 'claude-sonnet-4-5', ts: Date.parse('2026-03-02T10:00:00Z') + i * 60_000,
  input: 100 + i, output: 40 + i, cacheRead: 1000 + i, cacheWrite: 10 + i, ...(typeof over === 'function' ? over(i) : over),
}))

/** Everything one adapter reads from a home folder, oldest first. */
export async function readWith(home: string, adapter: Adapter, env: Record<string, string> = {}): Promise<UsageEvent[]> {
  const store = new Store(path.join(tempHome(), 'usage.db'), { home, env, platform: 'linux' }, [adapter])
  await store.ingest()
  const errors = store.status.flatMap(s => s.errors)
  if (errors.length) throw new Error(`${errors[0].path}: ${errors[0].message}`)
  const events = [...store.own()].map(({ agent, ...e }) => e)
  store.close()
  return events
}
export const totalOf = (e: { input: number; output: number; cacheRead?: number; cacheWrite?: number }) => e.input + e.output + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0)
