import fs from 'node:fs'
import http from 'node:http'
import { isDate, type Filters, type Interval, type SessionSort } from './analytics.ts'
import type { App } from './app.ts'
import { planError } from './pricing.ts'

const WEB = new URL('../dist/web/', import.meta.url)
const STATIC: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/instrument-sans.woff2': ['instrument-sans.woff2', 'font/woff2'],
}
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin',
}
const POLL = 5000

class BadRequest extends Error {}

export function readFilters(q: URLSearchParams): Filters {
  const date = (k: string) => { const v = q.get(k); if (v !== null && !isDate(v)) throw new BadRequest(`"${k}" must be a date like 2026-01-31`); return v ?? undefined }
  const interval = q.get('interval')
  if (interval && !['day', 'week', 'month'].includes(interval)) throw new BadRequest('"interval" must be day, week or month')
  return { from: date('from'), to: date('to'), agents: q.getAll('agent'), models: q.getAll('model'), projects: q.getAll('project'), interval: (interval as Interval) ?? undefined }
}
const readNumber = (q: URLSearchParams, k: string, max: number) => {
  const v = q.get(k)
  if (v === null) return
  if (!/^\d+$/.test(v)) throw new BadRequest(`"${k}" must be a whole number`)
  return Math.min(Number(v), max)
}

/** Serves the dashboard to this computer only. */
export async function serve(app: App, port = 4870, exact = false): Promise<{ url: string; notify(): void; close(): Promise<void> }> {
  const clients = new Set<http.ServerResponse>()
  let timer: NodeJS.Timeout | undefined, problem: string | undefined
  const notify = () => { for (const c of clients) c.write(`data: ${JSON.stringify({ at: app.meta.generatedAt, problem })}\n\n`) }
  // Logs are only checked while a page is open.
  const poll = async () => {
    timer = undefined
    const old = problem
    let changed = false
    try { changed = await app.update(); problem = undefined } catch (e) { problem = (e as Error).message }
    if (changed || problem !== old) notify()
    app.updatePrices().then(c => { if (c) notify() }, () => {})
    if (clients.size) timer ??= setTimeout(poll, POLL)
  }

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body)) }
    // Refusing other host names stops a web page from reaching this server through DNS rebinding.
    const { port } = server.address() as { port: number }, host = req.headers.host ?? ''
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) return send(403, { error: 'Unknown host' })
    const url = new URL(req.url ?? '/', `http://${host}`), q = url.searchParams

    if (req.method === 'PUT' && url.pathname === '/api/plans') {
      if (req.headers.origin !== `http://${host}` || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) return send(403, { error: 'Only the dashboard may change settings' })
      let body = ''
      for await (const chunk of req.setEncoding('utf8')) if ((body += chunk).length > 65_536) return send(413, { error: 'Too large' })
      let plans
      try { plans = JSON.parse(body) } catch { throw new BadRequest('Not valid JSON') }
      const wrong = planError(plans)
      if (wrong) throw new BadRequest(wrong)
      await app.setPlans(plans)
      return send(200, { ok: true })
    }
    if (req.method !== 'GET') return send(405, { error: 'Not allowed' })

    if (Object.hasOwn(STATIC, url.pathname)) {
      const [file, type] = STATIC[url.pathname]
      return void res.writeHead(200, { ...HEADERS, 'content-type': type }).end(fs.readFileSync(new URL(file, WEB)))
    }
    switch (url.pathname) {
      case '/api/report': return send(200, app.report(readFilters(q)))
      case '/api/sessions': {
        const sort = q.get('sort')
        if (sort && !['last', 'total', 'cost', 'duration', 'calls'].includes(sort)) throw new BadRequest('"sort" must be last, total, cost, duration or calls')
        return send(200, app.sessions({ ...readFilters(q), sort: (sort as SessionSort) ?? undefined, asc: q.has('asc'), offset: readNumber(q, 'offset', 1e9), limit: readNumber(q, 'limit', 500) }))
      }
      case '/api/session': {
        const id = q.get('id') ?? '', [session] = app.sessions({ id }).sessions
        return session ? send(200, { session, timeline: app.timeline(id), sources: app.sources({ session: id }), started: app.startedBy(id) }) : send(404, { error: 'No such session' })
      }
      case '/api/sources': return send(200, app.sources({ ...readFilters(q), limit: readNumber(q, 'limit', 2000) }))
      case '/api/events': {
        res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' })
        clients.add(res)
        req.on('close', () => clients.delete(res))
        notify()
        timer ??= setTimeout(poll, 0)
        return
      }
      default: return send(404, { error: 'Not found' })
    }
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch(e => {
      if (res.headersSent) return res.destroy()
      res.writeHead(e instanceof BadRequest ? 400 : 500, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: (e as Error).message }))
    })
  })
  const listen = (p: number) => new Promise<void>((resolve, reject) => { server.once('error', reject).listen(p, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
  for (let p = port; ; p++) {
    try { await listen(p); break } catch (e) {
      server.removeAllListeners('error')
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || exact || p >= port + 20) throw e
    }
  }
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, notify,
    close: () => { clearTimeout(timer); for (const c of clients) c.end(); clients.clear(); server.closeAllConnections(); return new Promise(r => server.close(() => r())) },
  }
}
