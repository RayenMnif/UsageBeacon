import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { adapters } from '../src/adapters/index.ts'
import type { UsageEvent } from '../src/types.ts'
import { claudeFile, claudeRow, codexCounts, codexFile, codexHead, lines, writers, type Call } from './logs.ts'
import { calls, readWith, tempHome, totalOf } from './setup.ts'

const adapter = (id: string) => adapters.find(a => a.id === id)!
const read = (home: string, id: string, env?: Record<string, string>) => readWith(home, adapter(id), env)
const put = (file: string, body: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)) }
const pick = (e: Pick<UsageEvent, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>) => [e.input, e.output, e.cacheRead ?? 0, e.cacheWrite ?? 0]
const iso = (ts: number) => new Date(ts).toISOString()

/** What each format leaves out. Everything not named here must come through exactly. */
const LACKS: Record<string, { cacheWrite?: true; cache?: true; project?: true; model?: true; reasoning?: true; cost?: true; session?: true; oneCallPerSession?: true; round?: true }> = {
  claude: { reasoning: true, cost: true }, codex: { cost: true }, opencode: {}, kilo: {}, copilot: { cost: true },
  cursor: { cache: true, project: true, reasoning: true, cost: true }, cline: { project: true, reasoning: true }, roo: { model: true, reasoning: true },
  continue: { cache: true, project: true, reasoning: true, cost: true, session: true }, amp: { reasoning: true, cost: true },
  droid: { cost: true, oneCallPerSession: true }, codebuff: { session: true, reasoning: true, cost: true, project: true },
  goose: { cache: true, reasoning: true, cost: true, oneCallPerSession: true }, hermes: { project: true, oneCallPerSession: true },
  pi: { reasoning: true }, openclaw: { reasoning: true }, qwen: { cacheWrite: true, cost: true }, antigravity: { cost: true }, grok: {},
  dsh: { reasoning: true, cost: true }, zcode: { reasoning: true, cost: true }, gemini: { cacheWrite: true, cost: true },
  kimi: { project: true, reasoning: true, cost: true }, aider: { cacheWrite: true, reasoning: true, session: true, round: true },
}

test('every adapter has a synthetic log, except the ones that say they are unsupported', () => {
  for (const a of adapters) assert.equal(!!writers[a.id], a.capabilities.tokens !== 'none', a.id)
  assert.equal(new Set(adapters.map(a => a.id)).size, adapters.length)
})

for (const [id, lacks] of Object.entries(LACKS)) test(`${id}: reads back exactly what its log holds`, async () => {
  const home = tempHome(), project = path.join(home, 'work/alpha')
  const list = calls(4, i => ({
    project, reasoning: 7, cost: 0.25, session: `s${lacks.oneCallPerSession ? i : i >> 1}`,
    ...(lacks.cacheWrite && { cacheWrite: 0 }), ...(lacks.round && { input: 12_000 + i * 1000, output: 1500, cacheRead: 3000 }),
  }))
  writers[id](home, list)
  const got = await read(home, id, id === 'aider' ? { AIDER_CHAT_HISTORY_FILE: path.join(project, '.aider.chat.history.md') } : {})
  assert.equal(got.length, list.length)
  got.forEach((e, i) => {
    const c = list[i]
    assert.deepEqual(pick(e), [c.input, c.output, lacks.cache ? 0 : c.cacheRead, lacks.cache ? 0 : c.cacheWrite])
    assert.equal(e.model, lacks.model ? undefined : c.model)
    if (!lacks.round) assert.equal(e.ts, c.ts)
    if (!lacks.project) assert.equal(e.project, c.project)
    if (!lacks.session) assert.equal(e.session, c.session)
    assert.equal(e.reasoning, lacks.reasoning ? undefined : c.reasoning)
    assert.equal(e.cost, lacks.cost ? undefined : c.cost)
  })
  assert.equal(new Set(got.map(e => e.key)).size, list.length)
})

test('the README says the same about every agent', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8'), words = { exact: 'yes', partial: 'partly', estimated: 'estimated', none: 'no' }
  for (const { name, capabilities: c, notes } of adapters) {
    const row = `| ${name} | ${[c.tokens, c.cache, c.models, c.timestamps, c.projects, c.cost].map(v => words[v]).join(' | ')} | ${notes} |`
    assert.ok(readme.includes(row), `README.md needs this row:\n${row}`)
  }
  assert.ok(readme.includes(`and ${adapters.filter(a => a.capabilities.tokens !== 'none').length - 5} other agents`))
})

test('an agent that is not installed is not detected and gives no error', () => {
  const home = tempHome()
  for (const a of adapters) {
    const ctx = { home, env: {}, platform: 'linux', projects: [] }
    assert.deepEqual(a.detect(ctx), [], a.id)
    assert.deepEqual(a.sources(ctx), [], a.id)
  }
})

test('folders can be moved with the variables the agents themselves use', async () => {
  const home = tempHome(), other = tempHome(), [c] = calls(1)
  writers.claude(other, [c]); writers.codex(other, [c])
  assert.equal((await read(home, 'claude', { CLAUDE_CONFIG_DIR: path.join(other, '.claude') })).length, 1)
  assert.equal((await read(home, 'codex', { CODEX_HOME: path.join(other, '.codex') })).length, 1)
})

test('claude: streaming rows, retries, empty rows and advisor calls', async () => {
  const home = tempHome(), [a, b] = calls(2), file = claudeFile(home, a.project, 's1')
  lines(file, [
    // One response is written once per content block, and only the last row has the final count.
    claudeRow({ ...a, output: 1 }), claudeRow({ ...a, output: 9 }), claudeRow(a),
    claudeRow({ ...b, id: 'zero', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
    claudeRow({ ...b, id: 'fake', model: '<synthetic>' }),
    claudeRow(b, {}, { speed: 'fast', cache_creation: { ephemeral_1h_input_tokens: 4 }, iterations: [{ type: 'message', input_tokens: 5 }, { type: 'advisor_message', model: 'claude-opus-4-5', input_tokens: 70, output_tokens: 8 }] }),
  ])
  const got = await read(home, 'claude')
  assert.deepEqual(got.map(pick).sort(), [pick(a), pick(b), [70, 8, 0, 0]].sort())
  assert.equal(got.find(e => e.cacheWrite1h)?.cacheWrite1h, 4)
  assert.equal(got.find(e => e.input === b.input)?.tier, 'fast')
  assert.equal(got.find(e => e.input === 70)?.model, 'claude-opus-4-5')
})
test('claude: rows of older subagents, forks and gateways without request ids', async () => {
  const home = tempHome(), [a, b, c] = calls(3), file = claudeFile(home, a.project, 's1')
  const bare = (x: Call) => { const { requestId, ...row } = claudeRow(x); return row }
  lines(file, [
    { type: 'progress', sessionId: 's1', timestamp: iso(a.ts), data: { message: claudeRow(a) } },
    { ...bare(b), forkedFrom: { sessionId: 'older' } },
    bare(c), { ...bare(c), uuid: 'again' },
  ])
  assert.deepEqual((await read(home, 'claude')).map(pick), [pick(a), pick(c)])
})

test('codex: repeated counters, records, tiers, compressed and archived logs', async () => {
  const home = tempHome(), list = calls(3), counts = codexCounts(list)
  lines(codexFile(home, 's1', list[0].ts), [...codexHead(list[0]), counts[0], counts[0], counts[1], { timestamp: iso(list[2].ts), type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { model: 'gpt-5.4', service_tier: 'fast' } } }, counts[2], counts[2]])
  const got = await read(home, 'codex')
  assert.deepEqual(got.map(pick), list.map(pick))
  assert.deepEqual(got.map(e => [e.model, e.tier]), [[list[0].model, undefined], [list[0].model, undefined], ['gpt-5.4', 'priority']])

  const packed = tempHome(), rows = [...codexHead(list[0]), ...counts].map(r => JSON.stringify(r) + '\n').join('')
  put(path.join(packed, '.codex/archived_sessions/rollout-x-s1.jsonl.zst'), zlib.zstdCompressSync(rows))
  assert.deepEqual((await read(packed, 'codex')).map(pick), list.map(pick))
  // The plain copy of the same session wins over the compressed one.
  put(path.join(packed, '.codex/sessions/2026/03/02/rollout-x-s1.jsonl'), rows)
  assert.equal((await read(packed, 'codex')).length, 3)

  const records = tempHome(), usage = (c: Call) => counts[list.indexOf(c)].payload.info.last_token_usage
  lines(codexFile(records, 's1', list[0].ts), [...codexHead(list[0]), ...list.flatMap((c, i) => [{ timestamp: iso(c.ts), type: 'token_usage_record', payload: { response_id: `r${i}`, thread_id: 's1', usage: usage(c) } }, counts[i]])])
  assert.deepEqual((await read(records, 'codex')).map(e => [e.key, ...pick(e)]), list.map((c, i) => [`r${i}`, ...pick(c)]))
})
test('codex: a fork and a subagent count the history they copied once', async () => {
  const home = tempHome(), list = calls(5), parent = list.slice(0, 3), child = list.slice(3).map(c => ({ ...c, session: 's2' }))
  const counts = codexCounts(list, null)
  lines(codexFile(home, 's1', parent[0].ts), [...codexHead(parent[0]), ...counts.slice(0, 3)])
  lines(codexFile(home, 's2', child[0].ts), [...codexHead(child[0], { forked_from_id: 's1' }), ...codexHead(parent[0]), ...counts])
  lines(codexFile(home, 's3', child[0].ts), [...codexHead({ ...child[0], session: 's3' }, { source: { subagent: { thread_spawn: { parent_thread_id: 's2' } } } }), ...counts])
  const got = await read(home, 'codex')
  assert.deepEqual(got.map(pick), list.map(pick))
  assert.deepEqual(got.map(e => e.session).slice(0, 3), ['s1', 's1', 's1'])
  assert.equal(got[0].billing, undefined)
})

test('opencode: the newer tables, copied forks, and the older JSON files', async () => {
  const home = tempHome(), [a, b] = calls(2), dir = path.join(home, '.local/share/opencode')
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'opencode.db'))
  db.exec('CREATE TABLE session_v2 (id TEXT, directory TEXT, fork_session_id TEXT); CREATE TABLE session_message (id TEXT, session_id TEXT, seq INTEGER, type TEXT, time_updated INTEGER, data TEXT)')
  const message = (c: Call, provider = 'anthropic', native?: string) => JSON.stringify({ model: { id: c.model, providerID: provider }, time: { created: c.ts }, tokens: { input: c.input, output: c.output, reasoning: 0, cache: { read: c.cacheRead, write: c.cacheWrite } }, content: [{ native: { sessionID: native } }] })
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?), (?, ?, ?)').run('p', '/work/alpha', null, 'f', '/work/alpha', 'p')
  const add = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
  add.run('m1', 'p', 1, 'assistant', a.ts, message(a)); add.run('m2', 'f', 1, 'assistant', a.ts, message(a)); add.run('m3', 'f', 2, 'assistant', b.ts, message(b, 'claude-agent', 'native-1'))
  add.run('m4', 'p', 2, 'user', b.ts, '{}')
  db.close()
  const got = await read(home, 'opencode')
  assert.deepEqual(got.map(e => [e.key, e.claudeSession, ...pick(e)]), [['m1', undefined, ...pick(a)], ['m3', 'native-1', ...pick(b)]])

  const old = tempHome()
  put(path.join(old, '.local/share/opencode/storage/message/s1/m1.json'), { id: 'm1', sessionID: 's1', role: 'assistant', modelID: a.model, providerID: 'anthropic', cost: 0.5, path: { root: '/work/alpha' }, time: { created: a.ts }, tokens: { input: a.input, output: a.output, reasoning: 5, cache: { read: a.cacheRead, write: a.cacheWrite } } })
  const [m] = await read(old, 'opencode')
  assert.deepEqual([m.output, m.reasoning, m.cost, m.project], [a.output + 5, 5, 0.5, '/work/alpha'])
})

test('copilot: closing totals of older versions, and telemetry files', async () => {
  const home = tempHome(), ts = Date.parse('2026-03-02T10:00:00Z')
  const shutdown = (at: number, input: number, output: number) => ({ type: 'session.shutdown', id: `e${at}`, timestamp: iso(ts + at), data: { modelMetrics: { 'gpt-5.4': { usage: { inputTokens: input, outputTokens: output, cacheReadTokens: 0 } } } } })
  lines(path.join(home, '.copilot/session-state/s1/events.jsonl'), [{ type: 'session.start', timestamp: iso(ts), data: { context: { cwd: '/work/alpha' } } }, shutdown(1, 100, 10), shutdown(2, 150, 30)])
  assert.deepEqual((await read(home, 'copilot')).map(pick), [[100, 10, 0, 0], [50, 20, 0, 0]])

  const otel = tempHome(), span = (session: string, id: string) => ({ traceId: 't', spanId: id, endTime: [ts / 1000, 0], attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.conversation.id': session, 'gen_ai.response.model': 'gpt-5.4', 'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 10, 'gen_ai.usage.cache_read.input_tokens': 60 } })
  lines(path.join(otel, '.copilot/otel/a.jsonl'), [span('s1', 'a'), span('s2', 'b')])
  // s2 also has a session log, which is the better record.
  lines(path.join(otel, '.copilot/session-state/s2/events.jsonl'), [{ type: 'session.start', timestamp: iso(ts), data: {} }])
  assert.deepEqual((await read(otel, 'copilot')).map(e => [e.session, e.ts, ...pick(e)]), [['s1', ts, 40, 10, 60, 0]])
})

test('cursor: an exported CSV replaces the incomplete local data', async () => {
  const home = tempHome()
  writers.cursor(home, calls(2))
  put(path.join(home, '.config/usagebeacon/cursor/usage.csv'), '﻿Date,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost\r\n"2026-03-02T10:00:00.000Z","Included","claude-4.5-sonnet","1,200",300,"5,000",70,"$0.42"\r\n"2026-03-02T11:00:00.000Z","On-Demand","a ""quoted"", name",0,10,0,5,-\r\n')
  const got = await read(home, 'cursor')
  assert.deepEqual(got.map(pick), [[300, 70, 5000, 1200], [10, 5, 0, 0]])
  assert.deepEqual(got.map(e => [e.model, e.cost, e.billing]), [['claude-4.5-sonnet', 0.42, 'subscription'], ['a "quoted", name', undefined, undefined]])
  // Team exports name the user, which must not end up in the database or in an export.
  assert.ok(got.every(e => /^[0-9a-f]{40}$/.test(e.key)))
})

test('cline command line, kilo extension, and openclaw database', async () => {
  const home = tempHome(), [a] = calls(1)
  put(path.join(home, '.cline/data/s1.messages.json'), { sessionId: 's1', cwd: '/work/alpha', messages: [{ role: 'user', ts: a.ts }, { id: 'm1', role: 'assistant', ts: a.ts, modelInfo: { id: a.model, provider: 'anthropic' }, metrics: { inputTokens: a.input + a.cacheRead! + a.cacheWrite!, outputTokens: a.output, cacheReadTokens: a.cacheRead, cacheWriteTokens: a.cacheWrite, cost: 0.1 } }] })
  assert.deepEqual((await read(home, 'cline')).map(e => [e.project, e.cost, ...pick(e)]), [['/work/alpha', 0.1, ...pick(a)]])

  put(path.join(home, '.config/Code/User/globalStorage/kilocode.kilo-code/tasks/t1/ui_messages.json'), [{ ts: a.ts, type: 'say', say: 'api_req_started', text: JSON.stringify({ tokensIn: a.input + a.cacheRead! + a.cacheWrite!, tokensOut: a.output, cacheReads: a.cacheRead, cacheWrites: a.cacheWrite }) }, { ts: a.ts, type: 'say', say: 'api_req_started', text: 'not json' }])
  assert.deepEqual((await read(home, 'kilo')).map(pick), [pick(a)])

  const file = path.join(home, '.openclaw/agents/main/openclaw-agent.sqlite')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE transcript_events (session_id TEXT, event_json TEXT, created_at INTEGER)')
  const add = db.prepare('INSERT INTO transcript_events VALUES (?, ?, ?)'), usage = { input: 5, output: 6, cacheRead: 7, cacheWrite: 8 }
  for (const [s, model] of [['s1', 'gpt-5.4'], ['s2', 'claude-sonnet-4-5']]) add.run(s, JSON.stringify({ type: 'model_change', provider: 'x', modelId: model }), a.ts)
  for (const s of ['s1', 's2']) add.run(s, JSON.stringify({ type: 'message', id: `m-${s}`, message: { role: 'assistant', usage } }), a.ts)
  db.close()
  assert.deepEqual((await read(home, 'openclaw')).map(e => [e.session, e.model, ...pick(e)]).sort(), [['s1', 'gpt-5.4', 5, 6, 7, 8], ['s2', 'claude-sonnet-4-5', 5, 6, 7, 8]])
})

test('gemini: whole-file sessions, messages that grow, and hashed projects', async () => {
  const home = tempHome(), [a, b] = calls(2, { cacheWrite: 0 }), dir = path.join(home, '.gemini/tmp', crypto.createHash('sha256').update('/work/alpha').digest('hex'))
  const message = (c: Call, output = c.output) => ({ id: c.id, timestamp: iso(c.ts), type: 'gemini', model: 'gemini-3-pro', tokens: { input: c.input + c.cacheRead!, output, cached: c.cacheRead, thoughts: 0, tool: 0 } })
  put(path.join(dir, 'chats/session-old.json'), { sessionId: 'old', messages: [{ id: 'q', type: 'user' }, message(a)] })
  lines(path.join(dir, 'chats/session-new.jsonl'), [{ sessionId: 'new' }, message(b, 1), message(b), { $set: { messages: [message(b)] } }])
  assert.deepEqual((await read(home, 'gemini')).map(e => [e.session, ...pick(e)]), [['old', ...pick(a)], ['new', ...pick(b)]])
})

test('kimi and dsh: newer records, copied history and older generations', async () => {
  const home = tempHome(), [a, b] = calls(2), usage = (c: Call) => ({ inputOther: c.input, output: c.output, inputCacheRead: c.cacheRead, inputCacheCreation: c.cacheWrite })
  put(path.join(home, '.kimi-code/config.json'), { model: 'kimi-k2' })
  lines(path.join(home, '.kimi-code/sessions/p/s1/wire.jsonl'), [{ type: 'usage.record', usageScope: 'turn', time: a.ts, usage: usage(a) }, { type: 'usage.record', usageScope: 'session', time: a.ts, usage: usage(a) }])
  assert.deepEqual((await read(home, 'kimi')).map(e => [e.model, ...pick(e)]), [['kimi-k2', ...pick(a)]])

  const row = (c: Call, seq: number) => ({ type: 'assistant/message', seq, time: c.ts, data: { usage: { inputTokens: c.input, outputTokens: c.output, cacheReadTokens: c.cacheRead, cacheWriteTokens: c.cacheWrite } } })
  lines(path.join(home, '.dsh/sessions/s1/session.v1.jsonl'), [row(a, 0)])
  lines(path.join(home, '.dsh/sessions/s1/session.v2.jsonl'), [row(a, 0), { type: 'session/end-seed', data: { inherited: true } }, row(b, 1)])
  assert.deepEqual((await read(home, 'dsh')).map(pick), [pick(b)])
})

test('values that make no sense are never turned into usage', async () => {
  const home = tempHome(), [a, b, c] = calls(3), file = claudeFile(home, a.project, 's1')
  lines(file, [
    claudeRow(a, {}, { input_tokens: -5, output_tokens: 'many', cache_read_input_tokens: null, cache_creation_input_tokens: Infinity }),
    claudeRow(b, { timestamp: 'yesterday' }), claudeRow(c), { type: 'assistant', message: { usage: 'none' } }, null, 5,
  ])
  const got = await read(home, 'claude')
  assert.deepEqual(got.map(pick), [pick(c)])
  assert.equal(got.reduce((n, e) => n + totalOf(e), 0), totalOf(c))
})
