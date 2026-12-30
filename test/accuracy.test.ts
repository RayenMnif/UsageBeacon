import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { random } from './demo.ts'
import { claudeFile, claudeRow, codexCounts, codexFile, codexHead, lines, type Call } from './logs.ts'
import { openApp, tempHome, totalOf } from './setup.ts'

/**
 * A published check of the numbers. It invents 6,000 calls, keeps the list as the truth, and writes them the
 * way Claude Code and Codex really do: with the repeats, copies and partial lines that make naive counters
 * wrong. UsageBeacon must return the truth to the token and to the cent. Run it with "npm run accuracy".
 */
test('synthetic history: tokens and cost equal the known truth', async t => {
  const home = tempHome(), rnd = random(20260302), whole = (a: number, b: number) => Math.floor(a + rnd() * (b - a))
  const base = Date.parse('2026-01-05T08:00:00Z'), change = Date.parse('2026-02-01T00:00:00Z')
  // Dollars per million tokens. Sonnet becomes cheaper on February 1st.
  const prices: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number; from?: string }[]> = {
    'claude-sonnet-4-5': [{ input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, from: '2026-02-01T00:00:00Z' }],
    'claude-opus-4-5': [{ input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }],
    'gpt-5.4': [{ input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 2.5 }],
  }
  fs.mkdirSync(path.join(home, '.config/usagebeacon'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config/usagebeacon/config.json'), JSON.stringify({ prices }))

  const truth: (Call & { agent: string })[] = []
  let naive = 0 // What adding up every line of these files would give.
  const session = (agent: 'claude' | 'codex', n: number) => {
    const count = 30, start = base + n * 9 * 36e5
    return Array.from({ length: count }, (_, i): Call => {
      const c = { id: `${agent}-${n}-${i}`, session: `${agent}-${n}`, project: `/work/p${n % 4}`, model: agent === 'codex' ? 'gpt-5.4' : i % 5 ? 'claude-sonnet-4-5' : 'claude-opus-4-5', ts: start + i * 4 * 6e4, input: whole(1, 900), output: whole(20, 4000), cacheRead: whole(0, 90_000), cacheWrite: whole(0, 6000) }
      truth.push({ ...c, agent })
      return c
    })
  }
  const writeClaude = (file: string, list: Call[], over = {}) => lines(file, list.flatMap(c => {
    // A response is logged once per content block, and only the last line has the final output count.
    const rows = [claudeRow({ ...c, output: 1 }, over), claudeRow({ ...c, output: Math.ceil(c.output / 2) }, over), claudeRow(c, over)]
    for (const r of rows) naive += totalOf(c) - c.output + r.message.usage.output_tokens
    return [{ type: 'user', sessionId: c.session, message: { content: 'synthetic' } }, ...rows]
  }))
  const codexRows = (list: Call[]) => codexCounts(list).flatMap((row, i) => {
    // The same counter is logged again whenever the rate limits are refreshed.
    const copies = i % 3 ? 1 : 2
    naive += totalOf(list[i]) * copies
    return Array.from({ length: copies }, () => row)
  })
  for (let n = 0; n < 100; n++) {
    const claude = session('claude', n), codex = session('codex', n)
    if (n % 10 === 3) {
      // Resumed: the new file begins with everything said before.
      const later = claude.splice(12)
      writeClaude(claudeFile(home, claude[0].project, `${claude[0].session}-old`), claude)
      writeClaude(claudeFile(home, claude[0].project, claude[0].session), [...claude, ...later])
    } else if (n % 10 === 6) {
      // The last ten calls were made by a subagent, which has its own file.
      const main = claudeFile(home, claude[0].project, claude[0].session)
      writeClaude(main, claude.slice(0, 20))
      writeClaude(path.join(main.slice(0, -6), 'subagents/agent-1.jsonl'), claude.slice(20), { isSidechain: true, agentId: 'agent-1' })
    } else writeClaude(claudeFile(home, claude[0].project, claude[0].session), claude)

    const file = codexFile(home, codex[0].session, codex[0].ts)
    if (n % 10 === 4) {
      // Forked after 18 calls: the fork repeats the parent's records, then adds its own.
      const fork = codex.slice(18).map(c => ({ ...c, session: `${c.session}-fork` }))
      lines(file, [...codexHead(codex[0]), ...codexRows(codex.slice(0, 18))])
      lines(codexFile(home, fork[0].session, fork[0].ts), [...codexHead(fork[0], { forked_from_id: codex[0].session }), ...codexHead(codex[0]), ...codexRows([...codex.slice(0, 18), ...fork])])
    } else if (n % 10 === 7) {
      const rows = [...codexHead(codex[0]), ...codexRows(codex)].map(r => JSON.stringify(r) + '\n').join('')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(`${file}.zst`, zlib.zstdCompressSync(rows))
    } else lines(file, [...codexHead(codex[0]), ...codexRows(codex)])
  }

  const app = openApp(home)
  await app.update()
  const report = app.report()
  // Priced here from scratch, without any of the application's code.
  const dollars = (c: Call) => { const list = prices[c.model], p = c.ts >= change ? list.at(-1)! : list[0]; return (c.input * p.input + c.output * p.output + c.cacheRead! * p.cacheRead + c.cacheWrite! * p.cacheWrite) / 1e6 }
  const add = (list: Call[], f: (c: Call) => number) => list.reduce((n, c) => n + f(c), 0)
  const check = (what: string, got: { total: number; calls: number; cost: number }, list: Call[]) => {
    const want = { calls: list.length, tokens: add(list, totalOf), cost: add(list, dollars) }
    t.diagnostic(`${what.padEnd(18)} ${want.calls.toLocaleString('en-US').padStart(6)} calls ${want.tokens.toLocaleString('en-US').padStart(12)} tokens $${want.cost.toFixed(2).padStart(7)}   found ${got.calls.toLocaleString('en-US')}, ${got.total.toLocaleString('en-US')}, $${got.cost.toFixed(2)}`)
    assert.deepEqual([got.calls, got.total], [want.calls, want.tokens], what)
    assert.ok(Math.abs(got.cost - want.cost) < 0.005, `${what}: $${got.cost} is not $${want.cost}`)
  }
  check('Everything', report.totals, truth)
  for (const kind of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) assert.equal(report.totals[kind], add(truth, c => c[kind]!), kind)
  for (const agent of ['claude', 'codex']) check(agent === 'claude' ? 'Claude Code' : 'Codex', report.agents.find(a => a.id === agent)!, truth.filter(c => c.agent === agent))
  for (const model of Object.keys(prices)) check(model, report.models.find(m => m.id === model)!, truth.filter(c => c.model === model))
  for (const p of report.projects) check(p.id, p, truth.filter(c => c.project === p.id))
  assert.equal(app.sources({ limit: 1e6 }).tokens, report.totals.total)
  assert.ok(naive > 2 * report.totals.total)
  t.diagnostic(`Adding up every usage line in the same files would give ${naive.toLocaleString('en-US')} tokens, ${(naive / report.totals.total).toFixed(1)} times the truth.`)
  app.close()
})
