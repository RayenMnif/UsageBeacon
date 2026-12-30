import fs from 'node:fs'
import path from 'node:path'
import type { Adapter, Capabilities, Context, Reader } from '../types.ts'
import { EDITORS, editorDirs, exists, num, replace, roots, str, time, usd, walk } from '../util.ts'

const parse = (text: unknown): any => { try { return JSON.parse(String(text)) } catch { return undefined } }
const storage = (ctx: Context, extension: string) => editorDirs(ctx, EDITORS).map(d => path.join(d, 'User/globalStorage', extension))

/**
 * Cline and its forks keep one ui_messages.json per task, where each finished request is an
 * "api_req_started" row whose text is itself JSON.
 */
function readTask(r: Reader, inputHasCache: boolean) {
  const rows = r.json()
  if (!Array.isArray(rows)) return
  const dir = path.dirname(r.path), task = path.basename(dir)
  let project: string | undefined
  // Roo Code keeps a summary with the workspace path beside the messages.
  try { project = str(JSON.parse(fs.readFileSync(path.join(dir, 'history_item.json'), 'utf8')).workspace) } catch {}
  rows.forEach((row, i) => {
    if (row?.type !== 'say' || row.say !== 'api_req_started' || row.partial === true) return
    const u = parse(row.text), ts = time(row.ts)
    if (!ts || typeof u?.tokensIn !== 'number' || typeof u.tokensOut !== 'number') return
    const cacheRead = num(u.cacheReads), cacheWrite = num(u.cacheWrites), all = num(u.tokensIn)
    // Older Roo Code versions reported Anthropic input without the cache; then the cache can exceed it.
    const input = inputHasCache && all >= cacheRead + cacheWrite ? all - cacheRead - cacheWrite : all
    if (!(input + num(u.tokensOut) + cacheRead + cacheWrite)) return
    const model = str(row.modelInfo?.modelId)
    r.emit({ key: `${task}:${row.ts}:${i}`, ts, session: task, project, model: model?.toLowerCase() === 'unknown' ? undefined : model, provider: str(row.modelInfo?.providerId), input, output: num(u.tokensOut), cacheRead, cacheWrite, cost: usd(u.cost) })
  })
}

function readCliSession(r: Reader) {
  const doc = r.json(), session = str(doc?.sessionId) ?? path.basename(r.path, '.messages.json')
  if (!Array.isArray(doc?.messages)) return
  doc.messages.forEach((m: any, i: number) => {
    const u = m?.metrics, ts = time(m?.ts ?? m?.timestamp)
    if (m?.role !== 'assistant' || !u || !ts) return
    const all = num(u.inputTokens), cacheRead = Math.min(all, num(u.cacheReadTokens)), cacheWrite = Math.min(all - cacheRead, num(u.cacheWriteTokens))
    if (!(all + num(u.outputTokens))) return
    r.emit({ key: `${session}:${str(m.id) ?? i}`, ts, session, project: str(doc.cwd), model: str(m.modelInfo?.id), provider: str(m.modelInfo?.provider), input: all - cacheRead - cacheWrite, output: num(u.outputTokens), cacheRead, cacheWrite, cost: usd(u.cost) })
  })
}

const CAPS: Capabilities = { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'none', cost: 'partial' }

export const cline: Adapter = {
  id: 'cline',
  name: 'Cline',
  capabilities: CAPS,
  notes: 'Per-request usage from the VS Code-family extension and the Cline CLI. Task files do not name the workspace, so extension usage has no project.',
  detect: ctx => roots(ctx, 'CLINE_DATA_DIR', path.join(ctx.home, '.cline'), ...storage(ctx, 'saoudrizwan.claude-dev')).filter(exists),
  sources: ctx => replace(cline.detect(ctx).flatMap(d => walk(d, n => n === 'ui_messages.json' || n.endsWith('.messages.json'), 5))),
  read: r => (r.path.endsWith('ui_messages.json') ? readTask(r, false) : readCliSession(r)),
}

export const roo: Adapter = {
  id: 'roo',
  name: 'Roo Code',
  capabilities: { ...CAPS, models: 'none', projects: 'partial' },
  notes: 'Per-request tokens and the cost Roo Code calculated. Requests do not name their model, so model charts show them as unknown and no price is estimated.',
  detect: ctx => roots(ctx, 'ROO_DATA_DIR', ...storage(ctx, 'rooveterinaryinc.roo-cline')).filter(exists),
  sources: ctx => replace(roo.detect(ctx).flatMap(d => walk(d, n => n === 'ui_messages.json', 5))),
  read: r => readTask(r, true),
}

export const kiloExtension = {
  dirs: (ctx: Context) => storage(ctx, 'kilocode.kilo-code').filter(exists),
  files: (ctx: Context) => replace(kiloExtension.dirs(ctx).flatMap(d => walk(d, n => n === 'ui_messages.json', 5))),
  read: (r: Reader) => readTask(r, true),
}
