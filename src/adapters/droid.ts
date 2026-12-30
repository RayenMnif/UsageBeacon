import path from 'node:path'
import fs from 'node:fs'
import type { Adapter, Context } from '../types.ts'
import { exists, mtime, num, replace, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'DROID_SESSIONS_DIR', path.join(ctx.home, '.factory/sessions'))

/** The transcript beside the settings starts with a header that names the working directory. */
function cwdOf(file: string) {
  try {
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(65536)
    try { return str(JSON.parse(buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).split('\n', 1)[0]).cwd) } finally { fs.closeSync(fd) }
  } catch { return undefined }
}

export const droid: Adapter = {
  id: 'droid',
  name: 'Droid',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'partial', timestamps: 'partial', projects: 'partial', cost: 'none' },
  notes: 'One running total per session, so all its usage is placed on a single day and under the last model used.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => replace(dirs(ctx).flatMap(d => walk(d, n => n.endsWith('.settings.json')))),
  read(r) {
    const s = r.json(), u = s?.tokenUsage
    if (!u) return
    const session = path.basename(r.path, '.settings.json')
    // Factory prefixes models that use the customer's own key.
    const model = str(s.model)?.replace(/^custom:/, '').replace(/\[.*?\]/g, '')
    r.emit({ key: session, ts: time(s.providerLockTimestamp) || Math.round(mtime(r.path)), session, project: cwdOf(r.path.replace(/\.settings\.json$/, '.jsonl')), model, provider: str(s.providerLock), input: num(u.inputTokens), output: num(u.outputTokens), cacheRead: num(u.cacheReadTokens), cacheWrite: num(u.cacheCreationTokens), reasoning: num(u.thinkingTokens), aggregate: true })
  },
}
