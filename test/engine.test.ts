import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { adapters } from '../src/adapters/index.ts'
import { addDays, dateOf, isDate, projectLabels, type Report, type Totals } from '../src/analytics.ts'
import { num, projectRoot, readLines, time } from '../src/util.ts'
import { writeDemo } from './demo.ts'
import { claudeFile, claudeRow, lines, writers, type Call } from './logs.ts'
import { calls, DAY, HOUR, openApp, tempHome, totalOf } from './setup.ts'

const sum = (list: Call[]) => list.reduce((n, c) => n + totalOf(c), 0)
const near = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `${what} ${a} is not ${b}`)
const agentInfo = (r: { meta: Report['meta'] } | Report, id: string) => r.meta.agents.find(a => a.id === id)!
async function opened(home: string, o = {}) { const app = openApp(home, o); await app.update(); return app }

test('nothing installed gives an empty report, not an error', async () => {
  const app = await opened(tempHome()), r = app.report()
  assert.deepEqual([r.totals.total, r.totals.cost, r.totals.sessions, r.insights.length, r.agents.length], [0, 0, 0, 0, 0])
  assert.equal(app.sessions().count, 0)
  assert.equal(app.sources().files, 0)
  assert.ok(r.meta.agents.length === adapters.length && r.meta.agents.every(a => !a.detected))
  app.close()
})

test('every view adds up to the same total', async () => {
  const home = tempHome(), now = Date.parse('2026-06-15T12:00:00'), made = writeDemo(home, now), app = await opened(home)
  for (const f of [{}, { from: '2026-05-01', to: '2026-05-31' }, { agents: ['codex'] }, { from: '2026-04-01', agents: ['claude', 'gemini'] }]) {
    const r = app.report(f, now), t = r.totals, add = (list: Totals[], key: 'total' | 'cost' | 'calls') => list.reduce((n, x) => n + x[key], 0)
    assert.ok(t.total > 0)
    assert.equal(t.input + t.output + t.cacheRead + t.cacheWrite, t.total)
    for (const list of [r.agents, r.models, r.projects, r.series]) for (const key of ['total', 'cost', 'calls'] as const) near(add(list, key), t[key], key)
    for (const point of r.series) for (const split of [point.byAgent, point.byModel, point.byProject]) near(Object.values(split).reduce((n, [tokens]) => n + tokens, 0), point.total)
    near(r.hours.flat().reduce((n, h) => n + h, 0), t.total)
    const all = app.sessions({ ...f, limit: 1e6 })
    assert.equal(all.count, t.sessions)
    near(add(all.sessions, 'total'), t.total); near(add(all.sessions, 'cost'), t.cost)
    const files = app.sources({ ...f, limit: 1e6 })
    assert.deepEqual([files.tokens, files.calls], [t.total, t.calls])
    assert.equal(files.sources.reduce((n, s) => n + s.tokens, 0), t.total)
  }
  // The demo's own list of calls is the truth. Gemini has no field for cache writes, and aider rounds, so only exact agents are compared.
  for (const id of ['claude', 'codex', 'opencode', 'copilot', 'amp']) assert.equal(app.report({ agents: [id] }, now).totals.total, sum(made[id]), id)
  app.close()
})

test('date ranges use local days, and the previous period has the same length', async () => {
  const home = tempHome(), at = (s: string) => new Date(s).getTime()
  const list = ['2026-03-01T23:59:59', '2026-03-02T00:00:00', '2026-03-03T23:59:59', '2026-03-04T00:00:00', '2026-02-27T12:00:00'].map((s, i) => ({ ...calls(1)[0], id: `c${i}`, ts: at(s), input: 10 ** i, output: 0, cacheRead: 0, cacheWrite: 0 }))
  writers.claude(home, list)
  const app = await opened(home), r = app.report({ from: '2026-03-02', to: '2026-03-03' })
  assert.equal(r.totals.total, 110)
  assert.equal(r.previous?.total, 1)
  assert.deepEqual(r.series.map(p => [p.date, p.total]), [['2026-03-02', 10], ['2026-03-03', 100]])
  assert.equal(r.range.days, 2)
  app.close()
  assert.deepEqual(['2026-02-28', '2026-02-30', '2026-2-1', '', null].map(isDate), [true, false, false, false, false])
  assert.equal(addDays('2026-02-28', 1), '2026-03-01')
})

test('nothing is compared with a period the records only partly cover', async () => {
  const home = tempHome(), now = new Date('2026-03-30T12:00:00').getTime(), ago = (days: number, id: string) => ({ ...calls(1)[0], id, session: id, ts: now - days * DAY })
  // Claude Code has deleted everything older than 40 days. Codex still has all of it.
  writers.claude(home, [ago(1, 'a'), ago(2, 'b'), ago(3, 'c'), ago(40, 'd')])
  writers.codex(home, [ago(1, 'e'), ago(40, 'f'), ago(90, 'g')])
  const app = await opened(home), get = (days: number, agents?: string[]) => app.report({ from: addDays('2026-03-30', 1 - days), agents }, now)
  assert.equal(get(30).previous, null)
  assert.ok(!get(30).insights.some(i => i.id === 'change' || i.id === 'model-shift'))
  assert.equal(get(30, ['codex']).previous?.calls, 1)
  assert.equal(get(7).previous?.calls, 0)
  app.close()
})

test('only what is new is read', async () => {
  const home = tempHome(), list = calls(6), file = claudeFile(home, list[0].project, 's1'), app = openApp(home)
  const total = async (changed = true) => { assert.equal(await app.update(), changed); return app.report().totals.total }
  lines(file, list.slice(0, 2).map(c => claudeRow(c)))
  assert.equal(await total(), sum(list.slice(0, 2)))
  assert.equal(await total(false), sum(list.slice(0, 2)))
  // A line still being written is left for the next read.
  const third = JSON.stringify(claudeRow(list[2])) + '\n'
  fs.appendFileSync(file, third.slice(0, 80))
  await app.update()
  assert.equal(app.report().totals.total, sum(list.slice(0, 2)))
  fs.appendFileSync(file, third.slice(80))
  assert.equal(await total(), sum(list.slice(0, 3)))
  // A rewritten file replaces what it held before, also when it is not shorter.
  fs.writeFileSync(file, '')
  lines(file, list.slice(1).map(c => claudeRow(c)))
  assert.equal(await total(), sum(list.slice(1)))
  // Touching a file changes nothing.
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000))
  await app.update()
  assert.equal(app.report().totals.total, sum(list.slice(1)))
  // A new process starts from the database.
  app.close()
  const again = openApp(home)
  await again.update()
  assert.equal(again.report().totals.total, sum(list.slice(1)))
  again.close()
})
test('usage read by another process appears', async () => {
  const home = tempHome(), list = calls(2), one = openApp(home), two = openApp(home)
  await one.update(); await two.update()
  writers.claude(home, list)
  await two.update()
  assert.equal(await one.update(), true)
  assert.equal(one.report().totals.total, sum(list))
  one.close(); two.close()
})
test('history stays after the agent deletes its logs, and the logs are never written to', async () => {
  const home = tempHome(), list = calls(3), file = claudeFile(home, list[0].project, 's1')
  writers.claude(home, list)
  const before = [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs], app = await opened(home)
  assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs], before)
  fs.rmSync(file)
  await app.update()
  assert.equal(app.report().totals.total, sum(list))
  assert.equal(agentInfo(app.report(), 'claude').gone, 1)
  assert.deepEqual(app.sources().sources.map(s => [s.path, s.onDisk]), [[file, false]])
  app.close()
})
test('conversations and prompts are never stored', async () => {
  const home = tempHome(), secret = 'my-private-prompt', [c] = calls(1)
  const row = claudeRow(c)
  row.message.content = [{ type: 'text', text: secret }]
  lines(claudeFile(home, c.project, 's1'), [{ type: 'user', message: { content: secret } }, row, { ...claudeRow({ ...c, id: 'x' }), content: secret }])
  const app = await opened(home)
  app.export(path.join(home, 'out.gz'))
  app.close()
  const data = app.dataDir
  for (const f of fs.readdirSync(data)) assert.ok(!fs.readFileSync(path.join(data, f)).includes(secret), f)
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(data, 'usage.db')).mode & 0o77, 0)
})

test('copies are counted once, and the count says why', async () => {
  const home = tempHome(), list = calls(3), { project } = list[0]
  writers.claude(home, list)
  // A resumed session starts with a copy of the old one.
  lines(claudeFile(home, project, 's2'), [...list.map(c => claudeRow(c, { sessionId: 's2' })), claudeRow({ ...list[2], id: 'new', session: 's2' })])
  const app = await opened(home), r = app.report()
  assert.equal(r.totals.total, sum(list) + totalOf(list[2]))
  assert.deepEqual(r.meta.duplicates.map(d => [d.agent, d.reason, d.calls, d.tokens]), [['claude', 'copied history', 3, sum(list)]])
  const page = app.sources()
  assert.deepEqual(page.duplicates, [{ reason: 'copied history', calls: 3, tokens: sum(list) }])
  // Without the original, the copy still counts.
  assert.equal(page.tokens, r.totals.total)
  app.close()
})
test('a call logged by two agents is counted once', async () => {
  const home = tempHome(), [a, b] = calls(2), dir = path.join(home, '.local/share/opencode')
  writers.claude(home, [{ ...a, session: 'native' }])
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'opencode.db'))
  db.exec('CREATE TABLE session_v2 (id TEXT, directory TEXT, fork_session_id TEXT); CREATE TABLE session_message (id TEXT, session_id TEXT, seq INTEGER, type TEXT, time_updated INTEGER, data TEXT)')
  // OpenCode drove Claude Code for the first call, so both logged it. The second never reached Claude Code's logs.
  for (const [c, native] of [[a, 'native'], [b, 'lost']] as const) db.prepare('INSERT INTO session_message VALUES (?, ?, 1, ?, ?, ?)').run(c.id, 'oc', 'assistant', c.ts, JSON.stringify({
    model: { id: c.model, providerID: 'claude-agent' }, content: [{ native: { sessionID: native } }], time: { created: c.ts }, tokens: { input: c.input, output: c.output, reasoning: 0, cache: { read: c.cacheRead, write: c.cacheWrite } },
  }))
  db.close()
  const app = await opened(home), r = app.report()
  assert.equal(r.totals.total, totalOf(a) + totalOf(b))
  assert.deepEqual(r.meta.duplicates.map(d => [d.agent, d.reason, d.calls]), [['opencode', 'also logged by Claude Code', 1]])
  app.close()
})

test('a broken file is reported and does not stop the others', async () => {
  const home = tempHome(), list = calls(2)
  writers.codex(home, list)
  const file = claudeFile(home, '/work/alpha', 's1')
  lines(file, [claudeRow(list[0])])
  fs.appendFileSync(file, '{"type":"assistant","message":{"usage":{"input_tokens":5\n')
  lines(file, [claudeRow(list[1])])
  fs.mkdirSync(path.join(home, '.gemini/tmp/x/chats'), { recursive: true })
  fs.writeFileSync(path.join(home, '.gemini/tmp/x/chats/session-1.json'), '{"messages": [')
  const app = await opened(home), r = app.report()
  assert.equal(r.totals.total, 2 * sum(list))
  assert.equal(agentInfo(r, 'claude').quality?.badLines, 1)
  assert.equal(agentInfo(r, 'gemini').errors.length, 1)
  app.close()
})

test('usage without a known price is reported as unpriced, never as free', async () => {
  const home = tempHome(), list = calls(4, i => ({ model: i % 2 ? 'mystery-model-9' : 'claude-sonnet-4-5' }))
  writers.claude(home, list)
  const app = await opened(home), r = app.report()
  const unknown = r.models.find(m => m.id === 'mystery-model-9')!
  assert.deepEqual([unknown.cost, unknown.unpriced, unknown.total], [0, unknown.total, totalOf(list[1]) + totalOf(list[3])])
  assert.equal(r.totals.unpriced, unknown.total)
  assert.ok(r.insights.some(i => i.id === 'unpriced') || r.totals.unpriced > 0)
  assert.equal(r.meta.pricing.matched.find(m => m.model === 'mystery-model-9')?.key, null)
  // A price from the user's own configuration applies to usage that was already read.
  fs.mkdirSync(path.dirname(app.configFile), { recursive: true })
  fs.writeFileSync(app.configFile, JSON.stringify({ prices: { 'mystery-model-9': { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } } }))
  assert.equal(await app.update(), true)
  const now = app.report()
  assert.equal(now.totals.unpriced, 0)
  near(now.models.find(m => m.id === 'mystery-model-9')!.cost, unknown.total / 1e6)
  app.close()
})
test('amounts recorded by an agent stay apart from the estimate', async () => {
  const home = tempHome(), list = calls(3, { cost: 1.5 })
  writers.opencode(home, list)
  const app = await opened(home), t = app.report().totals
  assert.equal(t.recorded, 4.5)
  assert.equal(t.recordedTokens, sum(list))
  assert.ok(t.cost > 0 && t.cost < 0.1)
  app.close()
})

test('cache misses after a pause are found and priced', async () => {
  const home = tempHome(), base = Date.parse('2026-03-02T10:00:00Z')
  const call = (id: string, min: number, over: Partial<Call>) => ({ ...calls(1)[0], id, ts: base + min * 6e4, input: 10, output: 100, ...over })
  writers.claude(home, [
    call('a', 0, { cacheRead: 0, cacheWrite: 100_000 }), call('b', 2, { cacheRead: 100_000, cacheWrite: 1000 }),
    call('c', 40, { cacheRead: 0, cacheWrite: 101_000 }), // 38 minutes later: everything was stored again
    call('d', 41, { cacheRead: 101_000, cacheWrite: 1000 }),
    call('e', 90, { cacheRead: 0, cacheWrite: 3000 }), // a much shorter prompt: the conversation was compacted, nothing expired
  ])
  const app = await opened(home), t = app.report().totals, price = app.meta.pricing.matched[0].prices.at(-1)!
  assert.deepEqual([t.expired, t.expiredTokens], [1, 101_000])
  near(t.expiredCost, 101_000 * (price.input * 1.25 - price.cacheRead) / 1e6)
  assert.ok(app.report().insights.some(i => i.id === 'expired') || t.expiredCost < 1)
  app.close()
})

test('plan value compares days, not the whole month', async () => {
  const home = tempHome(), now = new Date(2026, 5, 30, 12).getTime()
  writers.codex(home, calls(30, i => ({ session: `s${i}`, model: 'gpt-5', ts: now - i * DAY, input: 1e6, cacheRead: 0, cacheWrite: 0, output: 1000 })))
  const app = await opened(home)
  await app.setPlans([{ agent: 'codex', name: 'Plus', price: 20, from: '2026-06-11' }])
  const [p] = app.report({ from: '2026-06-01', to: '2026-06-30' }, now).plans
  assert.deepEqual([p.agent, p.name, p.from, p.to, p.days], ['codex', 'Plus', '2026-06-11', '2026-06-30', 20])
  near(p.share, 20 * 20 / 30.4375)
  near(p.total, 20 * 1_001_000)
  assert.ok(p.cost > p.share)
  await assert.rejects(app.setPlans([{ agent: 'codex', price: -1 }]), /monthly/).catch(async () => { throw new Error('a negative price was accepted') })
  app.close()
})

test('agents that launch each other: certain, likely and unclear', async () => {
  const home = tempHome(), t0 = Date.parse('2026-03-02T10:00:00Z')
  const uuid = '11111111-2222-3333-4444-555555555555'
  const run = (session: string, project: string, min: number, n: number, exec = false) => calls(n, i => ({ id: `${session}-${i}`, session, project, exec, ts: t0 + (min + i) * 6e4 }))
  // Certain: Codex worked inside the scratch folder of one Claude Code session.
  writers.claude(home, [...run(uuid, '/work/alpha', 0, 5), ...run('beta-1', '/work/beta', 0, 30), ...run('gamma-1', '/work/gamma', 0, 30), ...run('gamma-2', '/work/gamma', 5, 30)])
  writers.codex(home, [
    ...run('in-scratch', `/tmp/claude-1000/-work-alpha/${uuid}/scratchpad`, 2, 2, true),
    ...run('in-beta', '/work/beta', 10, 2, true), ...run('in-gamma', '/work/gamma', 10, 2, true),
    ...run('by-hand', '/work/beta', 12, 2), ...run('elsewhere', '/work/delta', 10, 2, true),
  ])
  const app = await opened(home), found = Object.fromEntries(app.sessions({ agents: ['codex'], limit: 100 }).sessions.map(s => [s.id, s.launchedBy]))
  assert.equal(found['codex:in-scratch']?.confidence, 'certain')
  assert.equal(found['codex:in-beta']?.confidence, 'likely')
  assert.equal(found['codex:in-gamma']?.confidence, 'unclear')
  assert.equal(found['codex:in-gamma']?.candidates.length, 2)
  assert.ok(!found['codex:by-hand'] && !found['codex:elsewhere'])
  assert.deepEqual(app.startedBy(`claude:${uuid}`), [{ id: 'codex:in-scratch', confidence: 'certain' }])
  const r = app.report()
  assert.deepEqual(r.launches.map(l => l.confidence).sort(), ['certain', 'likely', 'unclear'])
  // Linking never adds or removes usage.
  assert.equal(r.totals.calls, 95 + 10)
  app.close()
})

test('worktrees and subfolders belong to their repository', async () => {
  const home = tempHome(), repo = path.join(home, 'code/app'), tree = path.join(home, 'elsewhere/app-fix')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'ignore' })
  fs.mkdirSync(path.join(repo, 'packages/ui'), { recursive: true })
  git(repo, 'init'); git(repo, 'commit', '--allow-empty', '-m', 'x'); git(repo, 'worktree', 'add', tree)
  fs.mkdirSync(path.join(tree, 'src'))
  assert.deepEqual([repo, path.join(repo, 'packages/ui'), tree, path.join(tree, 'src')].map(d => projectRoot(d, home)), [repo, repo, repo, repo])
  assert.equal(projectRoot('/gone/for/good', home), '/gone/for/good')
  const relative = path.join(home, 'elsewhere/app-two')
  fs.mkdirSync(relative)
  fs.writeFileSync(path.join(relative, '.git'), 'gitdir: ../../code/app/.git/worktrees/app-two\n')
  assert.equal(projectRoot(relative, home), repo)
  writers.claude(home, [repo, tree].flatMap((project, i) => calls(2, n => ({ id: `${i}${n}`, project, session: `s${i}` }))))
  const app = await opened(home)
  assert.deepEqual(app.report().projects.map(p => [p.id, p.sessions]), [[repo, 2]])
  // The link is remembered when the worktree is removed.
  fs.rmSync(tree, { recursive: true })
  await app.update()
  assert.equal(app.report().projects.length, 1)
  app.close()
  assert.deepEqual([...projectLabels(['/a/app', '/b/app', '/c/web']).values()].sort(), ['a/app', 'b/app', 'web'])
})

test('machines merge through an exported file', async () => {
  const laptop = tempHome(), desktop = tempHome(), file = path.join(laptop, 'laptop.gz')
  const shared = calls(2, { project: path.join(laptop, 'code/app') }), mine = calls(3, i => ({ id: `d${i}`, session: 's9', project: path.join(desktop, 'code/app') }))
  writers.claude(laptop, shared)
  writers.goose(laptop, [{ ...shared[0], session: '1', model: 'gpt-5' }])
  // The same Claude session was also synced to the desktop, and Goose numbers its sessions from 1 on every machine.
  writers.claude(desktop, [...mine, { ...shared[0], project: path.join(desktop, 'code/app') }])
  writers.goose(desktop, [{ ...mine[0], session: '1', model: 'gpt-5', input: 7 }])
  const a = await opened(laptop), b = await opened(desktop), before = b.report().totals.total, first = totalOf(shared[0])
  assert.equal(a.export(file, 'laptop'), 3)
  assert.deepEqual(b.import(file), { machine: 'laptop', calls: 3 })
  assert.equal(await b.update(), true)
  const goose = shared[0].input + shared[0].output, after = b.report()
  assert.equal(after.totals.total, before + totalOf(shared[1]) + goose)
  assert.deepEqual(after.meta.machines.map(m => [m.name, m.calls, m.duplicates]), [['laptop', 2, 1]])
  assert.deepEqual(after.projects.map(p => p.id), [path.join(desktop, 'code/app')])
  assert.equal(b.sources({ limit: 1000 }).tokens, after.totals.total)
  // Importing a newer file of the same machine replaces the older one.
  b.import(file); await b.update()
  assert.equal(b.report().totals.total, after.totals.total)
  // An export never passes on what was imported.
  assert.equal(b.export(path.join(desktop, 'out.gz'), 'desktop'), 5)
  assert.throws(() => a.import(file), /this computer/)
  assert.throws(() => a.export(file, 'a/b'), /machine name/)
  assert.throws(() => a.export(file, 'a\u001b[2J'), /machine name/)
  assert.equal(b.forgetMachine('laptop'), true)
  assert.equal(b.forgetMachine('laptop'), false)
  await b.update()
  assert.equal(b.report().totals.total, before)
  assert.ok(first > 0)
  a.close(); b.close()
})
test('a file that is not an export is refused', async () => {
  const home = tempHome(), app = await opened(home), file = path.join(home, 'x')
  const bodies = ['', 'hello', '{}', '{"usagebeacon":99,"machine":"a","id":"b"}\n', '{"usagebeacon":1,"machine":"../a","id":"b"}\n', '{"usagebeacon":1,"machine":"a","id":"b"}\n{"agent":"claude","key":"k","ts":1,"session":"s","input":"many","output":1}\n', ...['1e18', '0', '1.5'].map(ts => `{"usagebeacon":1,"machine":"a","id":"b"}\n{"agent":"claude","key":"k","ts":${ts},"session":"s","input":1,"output":1}\n`)]
  for (const body of bodies) {
    fs.writeFileSync(file, body)
    assert.throws(() => app.import(file), Error, body)
    assert.equal(app.report().meta.machines.length, 0)
  }
  app.close()
})

test('insights carry their formula', async () => {
  const home = tempHome(), now = Date.parse('2026-06-15T12:00:00')
  writeDemo(home, now)
  const app = await opened(home), { insights } = app.report({ from: '2026-05-17', to: '2026-06-15' }, now)
  assert.ok(insights.length >= 3)
  for (const i of insights) assert.ok(i.title && i.detail && i.how.length > 20, i.id)
  assert.equal(new Set(insights.map(i => i.id + i.title)).size, insights.length)
  app.close()
})

test('a long history: 120,000 calls, read in pieces', async () => {
  const home = tempHome(), n = 120_000, base = Date.parse('2026-01-01T00:00:00Z'), all = calls(n, i => ({ session: `s${i % 60}`, ts: base + i * 6e4, model: i % 3 ? 'claude-sonnet-4-5' : 'claude-opus-4-5' }))
  for (const [s, list] of Object.entries(Object.groupBy(all, c => c.session))) lines(claudeFile(home, '/work/alpha', s), list!.map(c => claudeRow(c)))
  const app = await opened(home), r = app.report()
  assert.deepEqual([r.totals.calls, r.totals.total], [n, sum(all)])
  const start = performance.now()
  assert.equal(await app.update(), false)
  assert.ok(performance.now() - start < 1000, 'looking for changes must be quick')
  app.close()
})
test('very long and multi-byte lines survive the block reader', async () => {
  const file = path.join(tempHome(), 'x.jsonl'), rows = [{ a: 'é'.repeat(700_000) }, { a: ' 漢字' }, { a: 'end' }]
  lines(file, rows)
  const got: unknown[] = []
  assert.equal(await readLines(file, 0, () => true, r => got.push(r)), fs.statSync(file).size)
  assert.deepEqual(got, rows)
})
test('times are read in any unit, and impossible values count as missing', () => {
  const at = Date.parse('2026-03-02T10:00:00Z')
  for (const v of ['2026-03-02T10:00:00Z', '2026-03-02 10:00:00', at / 1000, at, at * 1e3, at * 1e6, String(at)]) assert.equal(time(v), at, String(v))
  for (const v of [0, -5, NaN, Infinity, 1e300, 5e12, '', 'soon', '9999-01-01T00:00:00Z', null, {}]) assert.equal(time(v), 0, String(v))
  assert.deepEqual([num(12.4), num('7'), num(-1), num(NaN), num(2 ** 63), num('x')], [12, 7, 0, 0, 0, 0])
})

test('days across a clock change', () => {
  assert.equal(dateOf(new Date(2026, 2, 29, 23, 30).getTime()), '2026-03-29')
  let d = '2026-01-01'
  for (let i = 0; i < 365; i++) d = addDays(d, 1)
  assert.equal(d, '2027-01-01')
  assert.ok(HOUR)
})
