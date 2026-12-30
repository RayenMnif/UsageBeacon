import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fmtCost, fmtTokens } from '../src/analytics.ts'
import { serve } from '../src/server.ts'
import { filtersOf, load, newView, press, render, TABS, type Screen } from '../src/tui.ts'
import { writeDemo } from './demo.ts'
import { claudeFile, claudeRow, lines, writers } from './logs.ts'
import { calls, DAY, openApp, tempHome, totalOf } from './setup.ts'

const windows = process.platform === 'win32'
const root = fileURLToPath(new URL('..', import.meta.url)), bin = path.join(root, 'dist/bin.js')
assert.ok(fs.existsSync(bin), 'Run "npm run build" first: these tests use the built files.')
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
/** Only harmless variables are passed on, so no run can reach the real logs. */
const envOf = (home: string) => ({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, LANG: 'C.UTF-8', ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }) })
const cli = (home: string, ...args: string[]) => spawnSync(process.execPath, [bin, ...args], { env: envOf(home), cwd: home, encoding: 'utf8' })
const recent = (n: number) => calls(n, i => ({ ts: Date.now() - (n - i) * 36e5 }))
/** fetch() does not allow setting the Host header. A new connection each time, because one kept open can expire while a command runs. */
const request = (url: string, o: http.RequestOptions = {}, body?: string) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
  http.request(url, { agent: false, ...o }, res => { let text = ''; res.setEncoding('utf8').on('data', d => { text += d }).on('end', () => resolve({ status: res.statusCode!, body: text, headers: res.headers })) }).on('error', reject).end(body)
})

test('dashboard, terminal view and JSON show the same numbers', async () => {
  const home = tempHome(), now = Date.now()
  writeDemo(home, now)
  const app = openApp(home)
  await app.update()
  const server = await serve(app, 0), get = async (p: string) => JSON.parse((await request(server.url + p)).body)
  for (const agent of [undefined, 'codex']) {
    const query = agent ? `?agent=${agent}` : '', args = ['--all', ...(agent ? ['--agent', agent] : [])], base = agent ? { agents: [agent] } : {}
    const web = await get(`api/report${query}`), run = cli(home, '--offline', '--json', ...args)
    assert.equal(run.status, 0, run.stderr)
    const json = JSON.parse(run.stdout), view = newView(null), data = load(app, view, base)
    assert.ok(web.totals.total > 0)
    assert.deepEqual(json.report.totals, web.totals)
    assert.deepEqual(JSON.parse(JSON.stringify(data.report.totals)), web.totals)
    for (const key of ['agents', 'models', 'projects', 'series', 'launches', 'plans']) assert.deepEqual(json.report[key], web[key], key)
    assert.equal(json.sessions.length, web.totals.sessions)
    assert.equal(json.sources.tokens, web.totals.total)
    const text = render(view, data, base, { cols: 120, rows: 200, color: 0, unicode: true }).join('\n')
    assert.ok(text.includes(fmtTokens(web.totals.total)) && text.includes(fmtCost(web.totals.cost)), text)
  }
  const [session] = (await get('api/sessions?limit=1')).sessions, detail = await get(`api/session?id=${encodeURIComponent(session.id)}`)
  assert.equal(detail.sources.tokens, session.total)
  assert.equal(detail.timeline.reduce((n: number, t: { total: number }) => n + t.total, 0), session.total)
  await server.close()
  app.close()
})

test('the server only answers its own page', async () => {
  const home = tempHome()
  writers.claude(home, recent(3))
  const app = openApp(home)
  await app.update()
  const server = await serve(app, 0), { url } = server, origin = url.slice(0, -1), host = origin.slice(7)
  const plans = (o: http.RequestOptions, body: string) => request(`${url}api/plans`, { method: 'PUT', ...o }, body)
  const own = { origin, 'content-type': 'application/json' }, plan = JSON.stringify([{ agent: 'claude', price: 100 }])
  assert.equal((await request(url)).status, 200)
  assert.match(String((await request(url)).headers['content-security-policy']), /default-src 'none'/)
  assert.equal((await request(url)).headers['access-control-allow-origin'], undefined)
  for (const file of ['app.js', 'theme.js', 'app.css', 'instrument-sans.woff2']) assert.equal((await request(url + file)).status, 200)
  assert.equal((await request(url, { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await request(url, { headers: { host: `evil.example:${host.split(':')[1]}` } })).status, 403)
  for (const p of ['nope', '../package.json', '%2e%2e/package.json', 'constructor']) assert.equal((await request(url + p)).status, 404, p)
  assert.equal((await request(`${url}api/report`, { method: 'POST' })).status, 405)
  for (const q of ['report?from=yesterday', 'report?interval=hour', 'sessions?limit=-1', 'sessions?sort=name']) assert.equal((await request(`${url}api/${q}`)).status, 400, q)
  assert.equal((await request(`${url}api/session?id=nope`)).status, 404)

  assert.equal((await plans({ headers: { ...own, origin: 'http://evil.example' } }, plan)).status, 403)
  assert.equal((await plans({ headers: { 'content-type': 'application/json' } }, plan)).status, 403)
  assert.equal((await plans({ headers: { ...own, 'content-type': 'text/plain' } }, plan)).status, 403)
  assert.equal((await plans({ headers: own }, '{')).status, 400)
  assert.equal((await plans({ headers: own }, '[{"agent":"claude","price":"free"}]')).status, 400)
  assert.equal((await plans({ headers: own }, JSON.stringify('x'.repeat(70_000)))).status, 413)
  assert.equal(fs.existsSync(app.configFile), false)
  assert.equal((await plans({ headers: own }, plan)).status, 200)
  assert.equal(JSON.parse(fs.readFileSync(app.configFile, 'utf8')).plans[0].price, 100)
  await server.close()
  app.close()
})

test('an open page hears about new usage', async () => {
  const home = tempHome(), list = recent(2)
  lines(claudeFile(home, list[0].project, 's1'), [claudeRow(list[0])])
  const app = openApp(home)
  await app.update()
  const server = await serve(app, 0)
  const res = await fetch(`${server.url}api/events`), reader = res.body!.getReader()
  await reader.read()
  lines(claudeFile(home, list[0].project, 's1'), [claudeRow(list[1])])
  await reader.read()
  const { totals } = await (await fetch(`${server.url}api/report`)).json() as { totals: { total: number } }
  assert.equal(totals.total, totalOf(list[0]) + totalOf(list[1]))
  await server.close()
  app.close()
})

test('a used port is skipped, unless it was asked for', async () => {
  const app = openApp(tempHome())
  await app.update()
  const a = await serve(app, 0), port = Number(new URL(a.url).port), b = await serve(app, port)
  assert.notEqual(new URL(b.url).port, String(port))
  await assert.rejects(serve(app, port, true), /EADDRINUSE/)
  await a.close(); await b.close()
  app.close()
})

test('terminal view: every page, size and key', async () => {
  const home = tempHome(), now = Date.now()
  writeDemo(home, now)
  const app = openApp(home)
  await app.update()
  const width = (s: string) => [...s.replace(/\x1b\[[\d;]*m/g, '')].length
  for (const screen of [{ cols: 120, rows: 40, color: 256, unicode: true }, { cols: 80, rows: 24, color: 16, unicode: true }, { cols: 44, rows: 20, color: 0, unicode: false }, { cols: 20, rows: 8, color: 0, unicode: false }] as Screen[]) {
    for (let tab = 0; tab < TABS.length; tab++) {
      const view = { ...newView(30), tab }, out = render(view, load(app, view, {}), {}, screen)
      assert.ok(out.every(l => width(l) <= screen.cols), `${TABS[tab]} at ${screen.cols} columns: ${out.find(l => width(l) > screen.cols)}`)
      if (!screen.color) assert.ok(!out.join('').includes('\x1b['))
      if (!screen.unicode) assert.match(out.join(''), /^[\x20-\x7e]*$/, TABS[tab])
    }
  }
  const view = newView(30), agents = app.report().options.agents.map(([id]) => id)
  assert.equal(press('3', view, agents, 24), true)
  assert.equal(TABS[view.tab], 'Models')
  press('a', view, agents, 24)
  assert.deepEqual(filtersOf(view, {}).agents, [agents[0]])
  press(',', view, agents, 24)
  const earlier = filtersOf(view, {}, now)
  assert.equal(Math.round((+new Date(earlier.to!) - +new Date(earlier.from!)) / DAY), 29)
  assert.ok(earlier.to! < filtersOf(newView(30), {}, now).from!)
  assert.equal(press('q', view, agents, 24), false)
  app.close()
})

test('command line: help, version and mistakes', () => {
  const home = tempHome()
  assert.match(cli(home, '--help').stdout, /--no-browser[\s\S]*--json|--json[\s\S]*--no-browser/)
  assert.equal(cli(home, '--version').stdout.trim(), version)
  for (const args of [['--nope'], ['hello'], ['--days', 'x'], ['--from', '2026-13-01'], ['--port', '99999'], ['import'], ['forget']]) {
    const run = cli(home, '--offline', ...args)
    assert.equal(run.status, 2, args.join(' '))
    assert.match(run.stderr, /^usagebeacon: .+/)
    assert.ok(!run.stderr.includes('    at '), 'no stack trace')
  }
  assert.equal(cli(home, '--offline', 'import', 'missing.gz').status, 1)
  fs.mkdirSync(path.join(home, '.config/usagebeacon'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config/usagebeacon/config.json'), '{')
  const run = cli(home, '--offline', '--json')
  assert.equal(run.status, 1)
  assert.match(run.stderr, /not valid JSON/)
})

test('command line: export, import and forget', () => {
  const laptop = tempHome(), desktop = tempHome(), list = recent(3), file = path.join(desktop, 'laptop.gz')
  writers.claude(laptop, list)
  const totals = () => JSON.parse(cli(desktop, '--offline', '--json', '--all').stdout).report.totals.total
  assert.match(cli(laptop, '--offline', 'export', file, '--name', 'laptop').stdout, /Saved 3 calls/)
  assert.match(cli(desktop, '--offline', 'import', file).stdout, /Added 3 calls from laptop/)
  assert.equal(totals(), list.reduce((n, c) => n + totalOf(c), 0))
  assert.equal(cli(desktop, '--offline', 'forget', 'phone').status, 1)
  assert.equal(cli(desktop, '--offline', 'forget', 'laptop').status, 0)
  assert.equal(totals(), 0)
})

test('command line: the dashboard starts, answers and stops', async () => {
  const home = tempHome()
  writers.codex(home, recent(2))
  const child = spawn(process.execPath, [bin, '--offline', '--no-browser'], { env: envOf(home), cwd: home })
  let out = ''
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', d => { out += d; const m = /Dashboard: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out); if (m) resolve(m[1]) })
    child.on('exit', code => reject(new Error(`stopped with ${code}: ${out}`)))
  })
  assert.match(out, /Found usage from Codex/)
  assert.match(await (await fetch(url)).text(), /<title>UsageBeacon/)
  const stopped = new Promise(r => child.removeAllListeners('exit').on('exit', r))
  child.kill('SIGTERM')
  const code = await stopped
  // Windows ends a process without telling it.
  if (!windows) assert.equal(code, 0)
})

test('the packed npm package installs and runs on its own', () => {
  const dir = tempHome(), home = tempHome(), list = recent(2)
  const npm = (...args: string[]) => execFileSync('npm', args, { cwd: root, shell: windows, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  // npm 12 returns an object keyed by package name, older versions a list.
  const [pack] = Object.values<any>(JSON.parse(npm('pack', '--json', '--ignore-scripts', '--pack-destination', dir)))
  const names: string[] = pack.files.map((f: { path: string }) => f.path)
  assert.deepEqual(names.filter(f => !/^(dist\/|package\.json$|README\.md$|LICENSE$|THIRD_PARTY_NOTICES\.md$)/.test(f)), [])
  for (const f of ['dist/bin.js', 'dist/web/index.html', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(names.includes(f), f)
  assert.ok(pack.unpackedSize < 2e6, `${pack.unpackedSize} bytes`)
  npm('install', path.join(dir, pack.filename), '--prefix', dir, '--offline', '--no-audit', '--no-fund', '--cache', path.join(dir, 'cache'))
  assert.deepEqual(fs.readdirSync(path.join(dir, 'node_modules')).filter(f => !f.startsWith('.')), ['usagebeacon'], 'no dependencies')
  writers.claude(home, list)
  const installed = path.join(dir, `node_modules/.bin/usagebeacon${windows ? '.cmd' : ''}`), run = (...args: string[]) => spawnSync(installed, args, { env: envOf(home), cwd: home, shell: windows, encoding: 'utf8' })
  assert.equal(run('--version').stdout.trim(), version)
  const json = run('--offline', '--json')
  assert.equal(json.stderr, '')
  assert.equal(JSON.parse(json.stdout).report.totals.total, list.reduce((n, c) => n + totalOf(c), 0))
})
