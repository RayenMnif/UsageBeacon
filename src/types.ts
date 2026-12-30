/** One model API call (or one aggregate row, when that is all the agent records). */
export interface UsageEvent {
  /** Identifies the call within its agent. Copies of one call in several files share it. */
  key: string
  ts: number
  session: string
  project?: string
  model?: string
  provider?: string
  /** Input tokens billed at the full input rate: cache reads and writes are never included. */
  input: number
  /** All generated tokens, reasoning included. */
  output: number
  cacheRead?: number
  cacheWrite?: number
  /** The share of cacheWrite stored with a one-hour lifetime. */
  cacheWrite1h?: number
  /** The share of output spent on reasoning, when recorded. */
  reasoning?: number
  /** US dollars, exactly as the agent recorded them. */
  cost?: number
  tier?: 'priority' | 'flex' | 'fast'
  billing?: 'subscription' | 'api'
  /** The row sums several API calls, so per-request price tiers cannot apply. */
  aggregate?: boolean
  /** Shared by the replayed copies of a message that carry a different request id. */
  group?: string
  /** This copy came from a replayed history: prefer any other copy. */
  replay?: boolean
  /** Session in the Claude Code logs that records the same calls. */
  claudeSession?: string
  /** The session was started non-interactively, so another agent may have launched it. */
  exec?: boolean
}

export type Support = 'exact' | 'partial' | 'estimated' | 'none'

export interface Capabilities {
  tokens: Support
  cache: Support
  models: Support
  timestamps: Support
  projects: Support
  /** Dollar amounts written by the agent itself. */
  cost: Support
}

export interface Context {
  home: string
  env: Record<string, string | undefined>
  platform: string
  /** Project directories already seen in other agents' logs. */
  projects: string[]
}

export interface Source {
  path: string
  /**
   * append: only the new tail of the file is read.
   * replace: the whole file is read again and replaces what it contributed before.
   * upsert: rows are merged by key, and rows that vanish from the source are kept.
   */
  mode: 'append' | 'replace' | 'upsert'
}

export interface Reader {
  path: string
  ctx: Context
  /** Survives between runs, so an append read can continue where it stopped. */
  state: Record<string, any>
  emit(event: UsageEvent): void
  /** Calls fn for each complete JSON line that passes the cheap byte test. */
  lines(test: (line: Buffer) => boolean, fn: (row: any) => void): Promise<void>
  text(): string
  json(): any
  /** Opens the file as a read-only SQLite database. */
  db<T>(fn: (db: import('node:sqlite').DatabaseSync) => T, path?: string): T
}

export interface Adapter {
  id: string
  name: string
  capabilities: Capabilities
  /** What a reader must know before trusting the numbers. */
  notes: string
  /** Its ids are only unique on one computer, so usage from another machine must not be matched against them. */
  localIds?: boolean
  /** Paths whose existence means the agent is installed. */
  detect(ctx: Context): string[]
  sources(ctx: Context): Source[]
  read(r: Reader): void | Promise<void>
}
