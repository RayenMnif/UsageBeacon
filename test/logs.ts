import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * Writes synthetic logs in each agent's own format. The demo and the tests share these writers.
 * Every value is made up; nothing here comes from a real session.
 */
export interface Call {
  id: string; session: string; project: string; model: string; ts: number
  /** Uncached prompt tokens. The writers fold the cache back in where the agent's format does. */
  input: number; output: number; cacheRead?: number; cacheWrite?: number
  /** Share of output. */
  reasoning?: number
  /** Started by a command instead of a person. */
  exec?: boolean
  cost?: number
}
type Writer = (home: string, calls: Call[]) => void

const iso = (ts: number) => new Date(ts).toISOString()
const put = (file: string, text: string | Buffer) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
export const lines = (file: string, rows: unknown[]) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, rows.map(r => JSON.stringify(r) + '\n').join('')) }
const sessions = (calls: Call[]) => Object.entries(Object.groupBy(calls, c => c.session)) as [string, Call[]][]
const cr = (c: Call) => c.cacheRead ?? 0, cw = (c: Call) => c.cacheWrite ?? 0, prompt = (c: Call) => c.input + cr(c) + cw(c)
function database(file: string, schema: string, fill: (insert: (table: string, row: Record<string, unknown>) => void) => void) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`${schema}; BEGIN`)
  fill((table, row) => { db.prepare(`INSERT OR REPLACE INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?').join()})`).run(...Object.values(row) as any[]) })
  db.exec('COMMIT')
  db.close()
}

export const claudeFile = (home: string, project: string, session: string) => path.join(home, '.claude/projects', project.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`)
export const claudeRow = (c: Call, over: Record<string, unknown> = {}, usage: Record<string, unknown> = {}) => ({
  type: 'assistant', uuid: `u-${c.id}`, sessionId: c.session, cwd: c.project, timestamp: iso(c.ts), requestId: `req_${c.id}`, entrypoint: c.exec ? 'sdk-cli' : 'cli', isSidechain: false,
  message: {
    id: `msg_${c.id}`, type: 'message', role: 'assistant', model: c.model, content: [{ type: 'text', text: 'synthetic' }],
    usage: { input_tokens: c.input, output_tokens: c.output, cache_read_input_tokens: cr(c), cache_creation_input_tokens: cw(c), cache_creation: { ephemeral_5m_input_tokens: cw(c), ephemeral_1h_input_tokens: 0 }, ...usage },
  },
  ...over,
})

export const codexFile = (home: string, session: string, ts: number) => path.join(home, '.codex/sessions', iso(ts).slice(0, 10).replaceAll('-', '/'), `rollout-${iso(ts).slice(0, 19).replaceAll(':', '-')}-${session}.jsonl`)
export const codexHead = (c: Call, over: Record<string, unknown> = {}) => [
  { timestamp: iso(c.ts), type: 'session_meta', payload: { id: c.session, timestamp: iso(c.ts), cwd: c.project, originator: c.exec ? 'codex_exec' : 'codex_cli_rs', source: c.exec ? 'exec' : 'cli', model_provider: 'openai', ...over } },
  { timestamp: iso(c.ts), type: 'turn_context', payload: { cwd: c.project, model: c.model } },
]
const codexUsage = (c: Call) => ({ input_tokens: prompt(c), cached_input_tokens: cr(c), cache_write_input_tokens: cw(c), output_tokens: c.output, reasoning_output_tokens: c.reasoning ?? 0, total_tokens: prompt(c) + c.output })
/** Codex logs a counter after each response, with both that response and the running total. */
export function codexCounts(calls: Call[], plan: string | null = 'plus') {
  const total: Record<string, number> = {}
  return calls.map(c => {
    const last = codexUsage(c)
    for (const [k, v] of Object.entries(last)) total[k] = (total[k] ?? 0) + v
    return { timestamp: iso(c.ts), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { ...total }, last_token_usage: last, model_context_window: 400000 }, rate_limits: { plan_type: plan } } }
  })
}

const task = (home: string, extension: string, session: string) => path.join(home, '.config/Code/User/globalStorage', extension, 'tasks', session)
const uiMessages = (calls: Call[], tokensIn: (c: Call) => number, modelInfo: boolean) => JSON.stringify(calls.flatMap(c => [
  { ts: c.ts - 1, type: 'say', say: 'text', text: 'synthetic' },
  { ts: c.ts, type: 'say', say: 'api_req_started', text: JSON.stringify({ request: 'synthetic', tokensIn: tokensIn(c), tokensOut: c.output, cacheReads: cr(c), cacheWrites: cw(c), cost: c.cost }), ...(modelInfo && { modelInfo: { modelId: c.model, providerId: 'anthropic', mode: 'act' } }) },
]))
const piRows = (session: string, calls: Call[]) => [
  { type: 'session', version: 3, id: session, timestamp: iso(calls[0].ts), cwd: calls[0].project },
  { type: 'model_change', id: 'm0', provider: 'anthropic', modelId: calls[0].model },
  ...calls.map(c => ({ type: 'message', id: c.id, timestamp: iso(c.ts), message: { role: 'assistant', provider: 'anthropic', model: c.model, usage: { input: c.input, output: c.output, cacheRead: cr(c), cacheWrite: cw(c), cost: { total: c.cost ?? 0 } } } })),
]
const openCodeTables = 'CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, directory TEXT); CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)'
const openCodeDb = (file: string, calls: Call[]) => database(file, openCodeTables, insert => {
  for (const [id, list] of sessions(calls)) insert('session', { id, directory: list[0].project })
  for (const c of calls) insert('message', { id: c.id, session_id: c.session, time_created: c.ts, time_updated: c.ts, data: JSON.stringify({ role: 'assistant', modelID: c.model, providerID: 'anthropic', cost: c.cost ?? 0, path: { cwd: c.project }, time: { created: c.ts }, tokens: { input: c.input, output: c.output - (c.reasoning ?? 0), reasoning: c.reasoning ?? 0, cache: { read: cr(c), write: cw(c) } } }) })
})

/** Protobuf wire format: a number is a varint, anything else is a length-prefixed field. */
export function encode(fields: [field: number, value: number | string | Buffer][]): Buffer {
  const varint = (n: number) => { const out: number[] = []; for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) + 128); return Buffer.from([...out, n]) }
  return Buffer.concat(fields.flatMap(([f, v]) => {
    if (typeof v === 'number') return [varint(f * 8), varint(v)]
    const b = Buffer.from(v as string)
    return [varint(f * 8 + 2), varint(b.length), b]
  }))
}

export const writers: Record<string, Writer> = {
  claude: (home, calls) => { for (const [file, list] of Object.entries(Object.groupBy(calls, c => claudeFile(home, c.project, c.session)))) lines(file, list!.flatMap(c => [{ type: 'user', sessionId: c.session, cwd: c.project, timestamp: iso(c.ts - 1), message: { role: 'user', content: 'synthetic' } }, claudeRow(c)])) },
  codex: (home, calls) => { for (const [id, list] of sessions(calls)) lines(codexFile(home, id, list[0].ts), [...codexHead(list[0]), ...codexCounts(list)]) },
  opencode: (home, calls) => openCodeDb(path.join(home, '.local/share/opencode/opencode.db'), calls),
  kilo: (home, calls) => openCodeDb(path.join(home, '.local/share/kilo/kilo.db'), calls),
  copilot(home, calls) {
    for (const [id, list] of sessions(calls)) lines(path.join(home, '.copilot/session-state', id, 'events.jsonl'), [
      { type: 'session.start', timestamp: iso(list[0].ts), data: { sessionId: id, context: { cwd: list[0].project, gitRoot: list[0].project } } },
      ...list.map((c, i) => ({ type: 'session.usage_record', timestamp: iso(c.ts), data: { usage: { model: c.model, inputTokens: prompt(c), outputTokens: c.output, cacheReadTokens: cr(c), cacheWriteTokens: cw(c), reasoningTokens: c.reasoning ?? 0, accounting: { usageId: c.id, sourceSessionId: id, sequence: i } } } })),
    ])
  },
  cursor: (home, calls) => database(path.join(home, '.config/Cursor/User/globalStorage/state.vscdb'), 'CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)', insert => {
    for (const c of calls) insert('cursorDiskKV', { key: `bubbleId:${c.session}:${c.id}`, value: JSON.stringify({ tokenCount: { inputTokens: c.input, outputTokens: c.output }, modelInfo: { modelName: c.model }, createdAt: iso(c.ts) }) })
  }),
  cline: (home, calls) => { for (const [id, list] of sessions(calls)) put(path.join(task(home, 'saoudrizwan.claude-dev', id), 'ui_messages.json'), uiMessages(list, c => c.input, true)) },
  roo(home, calls) {
    for (const [id, list] of sessions(calls)) {
      put(path.join(task(home, 'rooveterinaryinc.roo-cline', id), 'ui_messages.json'), uiMessages(list, prompt, false))
      put(path.join(task(home, 'rooveterinaryinc.roo-cline', id), 'history_item.json'), JSON.stringify({ id, workspace: list[0].project }))
    }
  },
  continue: (home, calls) => database(path.join(home, '.continue/dev_data/devdata.sqlite'), 'CREATE TABLE IF NOT EXISTS tokens_generated (id INTEGER PRIMARY KEY AUTOINCREMENT, model TEXT, provider TEXT, tokens_generated INTEGER, tokens_prompt INTEGER, timestamp DATETIME)', insert => {
    for (const c of calls) insert('tokens_generated', { model: c.model, provider: 'anthropic', tokens_generated: c.output, tokens_prompt: c.input, timestamp: iso(c.ts).replace('T', ' ').replace('Z', '') })
  }),
  amp(home, calls) {
    for (const [id, list] of sessions(calls)) put(path.join(home, '.local/share/amp/threads', `${id}.json`), JSON.stringify({
      id, created: list[0].ts, env: { initial: { trees: [{ uri: `file://${list[0].project}` }] } },
      messages: list.map((c, i) => ({ role: 'assistant', messageId: i, usage: { model: c.model, inputTokens: c.input, outputTokens: c.output, cacheReadInputTokens: cr(c), cacheCreationInputTokens: cw(c) } })),
      usageLedger: { events: list.map((c, i) => ({ id: c.id, timestamp: iso(c.ts), model: c.model, credits: 1, tokens: { input: c.input, output: c.output }, toMessageId: i })) },
    }))
  },
  droid(home, calls) {
    for (const [id, [c]] of sessions(calls)) {
      put(path.join(home, '.factory/sessions/p', `${id}.settings.json`), JSON.stringify({ model: `custom:${c.model}`, providerLock: 'anthropic', providerLockTimestamp: iso(c.ts), tokenUsage: { inputTokens: c.input, outputTokens: c.output, cacheReadTokens: cr(c), cacheCreationTokens: cw(c), thinkingTokens: c.reasoning ?? 0 } }))
      lines(path.join(home, '.factory/sessions/p', `${id}.jsonl`), [{ type: 'session_start', id, cwd: c.project }])
    }
  },
  codebuff(home, calls) {
    for (const [, list] of sessions(calls)) put(path.join(home, '.config/manicode/projects', path.basename(list[0].project), 'chats', iso(list[0].ts).replaceAll(':', '-'), 'chat-messages.json'), JSON.stringify([
      { id: 'user', variant: 'user', content: 'synthetic' },
      ...list.map(c => ({ id: c.id, variant: 'ai', timestamp: iso(c.ts), metadata: { model: c.model, usage: { inputTokens: c.input, outputTokens: c.output, cacheReadInputTokens: cr(c), cacheCreationInputTokens: cw(c) } } })),
    ]))
  },
  goose: (home, calls) => database(path.join(home, '.local/share/goose/sessions/sessions.db'), 'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at TIMESTAMP, working_dir TEXT, provider_name TEXT, model_config_json TEXT, total_tokens INTEGER, input_tokens INTEGER, output_tokens INTEGER, accumulated_total_tokens INTEGER, accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER)', insert => {
    for (const c of calls) insert('sessions', { id: c.session, created_at: iso(c.ts).slice(0, 19).replace('T', ' '), working_dir: c.project, provider_name: 'anthropic', model_config_json: JSON.stringify({ model_name: c.model }), total_tokens: 1, input_tokens: 1, output_tokens: 0, accumulated_total_tokens: c.input + c.output, accumulated_input_tokens: c.input, accumulated_output_tokens: c.output })
  }),
  hermes: (home, calls) => database(path.join(home, '.hermes/state.db'), 'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, model TEXT, started_at REAL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, billing_provider TEXT, estimated_cost_usd REAL, actual_cost_usd REAL)', insert => {
    for (const c of calls) insert('sessions', { id: c.session, model: c.model, started_at: c.ts / 1000, input_tokens: c.input, output_tokens: c.output, cache_read_tokens: cr(c), cache_write_tokens: cw(c), reasoning_tokens: c.reasoning ?? 0, billing_provider: 'anthropic', estimated_cost_usd: c.cost ?? null })
  }),
  pi: (home, calls) => { for (const [id, list] of sessions(calls)) lines(path.join(home, '.pi/agent/sessions/p', `${id}.jsonl`), piRows(id, list)) },
  openclaw: (home, calls) => { for (const [id, list] of sessions(calls)) lines(path.join(home, '.openclaw/agents/main/sessions', `${id}.jsonl`), piRows(id, list)) },
  qwen(home, calls) {
    for (const c of calls) lines(path.join(home, '.qwen/projects/p/chats', `${c.session}.jsonl`), [{ uuid: c.id, sessionId: c.session, cwd: c.project, type: 'assistant', model: c.model, timestamp: iso(c.ts), usageMetadata: { promptTokenCount: prompt(c), cachedContentTokenCount: cr(c), candidatesTokenCount: c.output - (c.reasoning ?? 0), thoughtsTokenCount: c.reasoning ?? 0, totalTokenCount: prompt(c) + c.output } }])
  },
  antigravity(home, calls) {
    for (const [id, list] of sessions(calls)) database(path.join(home, '.gemini/antigravity/conversations', `${id}.db`), 'CREATE TABLE IF NOT EXISTS gen_metadata (data BLOB); CREATE TABLE IF NOT EXISTS steps (metadata BLOB); CREATE TABLE IF NOT EXISTS trajectory_metadata_blob (data BLOB)', insert => {
      insert('trajectory_metadata_blob', { data: encode([[1, encode([[1, `file://${list[0].project}`]])]]) })
      for (const c of list) {
        const usage = encode([[2, c.input], [3, c.output], [4, cw(c)], [5, cr(c)], [9, c.reasoning ?? 0], [11, c.id]])
        const at = encode([[1, Math.floor(c.ts / 1000)], [2, (c.ts % 1000) * 1e6]])
        insert('gen_metadata', { data: encode([[1, encode([[4, usage], [9, encode([[4, at]])], [19, c.model]])]]) })
      }
    })
  },
  grok(home, calls) {
    for (const c of calls) lines(path.join(home, '.grok/sessions', encodeURIComponent(c.project), c.session, 'updates.jsonl'), [{ timestamp: iso(c.ts), params: { _meta: { eventId: c.id, agentTimestampMs: c.ts }, update: { sessionUpdate: 'turn_completed', usage: { modelUsage: { [c.model]: { inputTokens: prompt(c), outputTokens: c.output, cachedReadTokens: cr(c), cacheCreationTokens: cw(c), reasoningTokens: c.reasoning ?? 0, costUsdTicks: Math.round((c.cost ?? 0) * 1e10) } } } } } }])
  },
  dsh(home, calls) {
    for (const [id, list] of sessions(calls)) lines(path.join(home, '.dsh/sessions', id, 'session.v2.jsonl'), [
      { type: 'session', id, cwd: list[0].project },
      ...list.flatMap((c, i) => [{ type: 'request/header', data: { header: { config: { model: c.model, provider: 'deepseek' } } } }, { type: 'assistant/message', seq: i, time: c.ts, data: { usage: { inputTokens: c.input, outputTokens: c.output, cacheReadTokens: cr(c), cacheWriteTokens: cw(c) } } }]),
    ])
  },
  zcode: (home, calls) => database(path.join(home, '.zcode/cli/db/db.sqlite'), 'CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, directory TEXT); CREATE TABLE IF NOT EXISTS model_usage (id TEXT PRIMARY KEY, session_id TEXT, started_at INTEGER, model_id TEXT, provider_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER)', insert => {
    for (const c of calls) {
      insert('session', { id: c.session, directory: c.project })
      insert('model_usage', { id: c.id, session_id: c.session, started_at: c.ts, model_id: c.model, provider_id: 'zai', status: 'completed', input_tokens: prompt(c), output_tokens: c.output, cache_creation_input_tokens: cw(c), cache_read_input_tokens: cr(c) })
      insert('model_usage', { id: `${c.id}-failed`, session_id: c.session, started_at: c.ts, model_id: c.model, provider_id: 'zai', status: 'failed', input_tokens: 999, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 })
    }
  }),
  gemini(home, calls) {
    for (const [id, list] of sessions(calls)) {
      const dir = path.join(home, '.gemini/tmp', path.basename(list[0].project))
      put(path.join(dir, '.project_root'), list[0].project)
      lines(path.join(dir, 'chats', `session-${id}.jsonl`), [{ sessionId: id, projectHash: 'x', startTime: iso(list[0].ts) }, ...list.map(c => ({ id: c.id, timestamp: iso(c.ts), type: 'gemini', model: c.model, content: 'synthetic', tokens: { input: prompt(c), output: c.output - (c.reasoning ?? 0), cached: cr(c), thoughts: c.reasoning ?? 0, tool: 0, total: prompt(c) + c.output } }))])
    }
  },
  kimi(home, calls) {
    for (const c of calls) lines(path.join(home, '.kimi/sessions/p', c.session, 'wire.jsonl'), [{ timestamp: c.ts / 1000, model: c.model, message: { type: 'StatusUpdate', payload: { message_id: c.id, token_usage: { input_other: c.input, output: c.output, input_cache_read: cr(c), input_cache_creation: cw(c) } } } }])
  },
  aider(home, calls) {
    // Aider's history sits in the project, so the project must be a folder that exists.
    for (const [, list] of sessions(calls)) {
      const local = new Date(list[0].ts - new Date(list[0].ts).getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace('T', ' ')
      const file = path.join(list[0].project, '.aider.chat.history.md')
      fs.mkdirSync(list[0].project, { recursive: true })
      fs.appendFileSync(file, `\n# aider chat started at ${local}\n\n> Main model: ${list[0].model} with diff edit format\n\n${list.map(c => `#### synthetic\n\n> Tokens: ${(prompt(c) / 1000).toFixed(0)}k sent, ${(cr(c) / 1000).toFixed(0)}k cache hit, ${(c.output / 1000).toFixed(1)}k received. Cost: $${(c.cost ?? 0).toFixed(2)} message, $1.00 session.\n`).join('\n')}`)
    }
  },
}
