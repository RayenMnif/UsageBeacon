import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import priceHistory from '../assets/price-history.json' with { type: 'json' }
import bundledPrices from '../assets/prices.json' with { type: 'json' }
import { adapters } from './adapters/index.ts'
import { addDays, analyze, findLaunches, listSessions, listSources, sessionTimeline, type Filters, type Meta, type SourcePage } from './analytics.ts'
import { exportUsage, importUsage } from './machines.ts'
import { loadPrices, Pricing, readConfig, refreshPrices, savePlans, type Plan, type PriceHistory, type PriceTable } from './pricing.ts'
import { MACHINE, Store, type Cell } from './store.ts'
import type { Adapter } from './types.ts'

export interface AppOptions { home?: string; env?: Record<string, string | undefined>; platform?: string; offline?: boolean; adapters?: Adapter[] }

/** Joins the layers: finds and reads logs, prices them, and holds the cells every view is computed from. */
export class App {
  cells: Cell[] = []
  meta!: Meta
  readonly dataDir: string
  readonly configFile: string
  private store: Store
  private pricing!: Pricing
  private table: PriceTable
  private list: Adapter[]
  private offline: boolean
  private home: string
  private running?: Promise<boolean>
  private priceCheck = 0
  private outside?: number
  constructor(o: AppOptions = {}) {
    const home = o.home ?? os.homedir(), env = o.env ?? process.env, platform = o.platform ?? process.platform
    this.dataDir = env.USAGEBEACON_HOME || path.join(platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData/Local') : env.XDG_DATA_HOME || path.join(home, '.local/share'), 'usagebeacon')
    this.configFile = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'usagebeacon/config.json')
    this.offline = !!o.offline
    this.home = home
    this.list = o.adapters ?? adapters
    this.table = loadPrices(this.priceFile, bundledPrices as unknown as PriceTable)
    this.store = new Store(path.join(this.dataDir, 'usage.db'), { home, env, platform }, this.list)
  }
  private get priceFile() { return path.join(this.dataDir, 'prices.json') }
  close() { this.store.close() }

  /** Reads new usage. Returns true when any number may have changed. Overlapping calls share one run. */
  update(progress?: Parameters<Store['ingest']>[0]): Promise<boolean> {
    return (this.running ??= this.run(progress).finally(() => { this.running = undefined }))
  }
  private async run(progress?: Parameters<Store['ingest']>[0]) {
    const read = await this.store.ingest(progress)
    const pricing = new Pricing(this.table, readConfig(this.configFile), this.store.priceHistory(), priceHistory as unknown as PriceHistory)
    const priced = this.store.price(pricing)
    this.pricing = pricing
    const outside = this.store.outside, changed = read || priced || outside !== this.outside
    this.outside = outside
    if (changed) this.cells = this.store.cells(pricing)
    this.meta = this.describe(changed ? Date.now() : this.meta.generatedAt)
    return changed
  }
  /** Fetches newer prices in the background, at most once an hour if the network fails. */
  async updatePrices(force = false): Promise<boolean> {
    if (this.offline || (!force && Date.now() - this.priceCheck < 36e5)) return false
    this.priceCheck = Date.now()
    const table = await refreshPrices(this.priceFile, this.table, force)
    if (!table) return false
    this.table = table
    await this.running?.catch(() => {})
    return this.update()
  }

  report(f: Filters = {}, now = Date.now()) { return analyze(this.cells, this.meta, f, now) }
  sessions(f: Parameters<typeof listSessions>[1] = {}) { return listSessions(this.cells, f) }
  /** Sessions that this one started, or may have. */
  startedBy(id: string) {
    return [...findLaunches(this.cells)].filter(([, l]) => l.candidates.some(c => `${c.agent}:${c.session}` === id)).map(([child, l]) => ({ id: child, confidence: l.confidence }))
  }
  timeline(id: string) { return sessionTimeline(this.cells, id) }
  /** The log files behind the numbers of a range or of one session. */
  sources(f: Filters & { session?: string; limit?: number } = {}): SourcePage {
    const page = listSources(this.store.trace(f.from ? +new Date(`${f.from}T00:00:00`) : 0, f.to ? +new Date(`${addDays(f.to, 1)}T00:00:00`) : Number.MAX_SAFE_INTEGER), f)
    page.sources = page.sources.slice(0, f.limit ?? 100).map(s => ({ ...s, onDisk: s.path.startsWith(MACHINE) || fs.existsSync(s.path) }))
    return page
  }
  async setPlans(plans: Plan[]) {
    savePlans(this.configFile, plans)
    await this.running?.catch(() => {})
    await this.update()
  }
  export(file: string, machine?: string) { return exportUsage(this.store, file, machine, this.home) }
  import(file: string) { return importUsage(this.store, file, this.home) }
  forgetMachine(name: string) { return this.store.forgetMachine(name) }

  private describe(generatedAt: number): Meta {
    const matched = new Map<string, Meta['pricing']['matched'][number]>()
    for (const { model, provider } of this.store.models()) {
      if (matched.get(model)?.key) continue
      const found = this.pricing.resolve(model, provider)
      matched.set(model, { model, key: found?.key ?? null, prices: found?.prices.map(p => ({ since: p.since, input: p.rate.input, output: p.rate.output, cacheRead: p.rate.cacheRead ?? p.rate.input })) ?? [] })
    }
    const quality = new Map(this.store.quality().map(q => [q.agent, q]))
    return {
      generatedAt,
      agents: this.list.map(a => {
        const s = this.store.status.find(x => x.id === a.id)!
        return { id: a.id, name: a.name, detected: s.detected, files: s.files, gone: s.gone, quality: quality.get(a.id) ?? null, paths: s.paths, errors: s.errors, capabilities: a.capabilities, notes: a.notes }
      }),
      duplicates: this.store.duplicates(),
      pricing: { updated: this.table.updated, source: this.table.source, matched: [...matched.values()].sort((a, b) => a.model.localeCompare(b.model)) },
      billing: this.pricing.config.billing ?? {},
      plans: this.pricing.config.plans ?? [],
      machines: this.store.machines(),
      home: this.home,
      configFile: this.configFile,
    }
  }
}

export const packageVersion = (): string => JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
