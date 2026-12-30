import crypto from 'node:crypto'
import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { columns, editorDirs, exists, num, replace, str, time, upsert, walk } from '../util.ts'

const exportsDir = (ctx: Context) => path.join(ctx.env.XDG_CONFIG_HOME || path.join(ctx.home, '.config'), 'usagebeacon/cursor')

/** RFC 4180 rows: quoted cells may hold commas, quotes and line breaks. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]]
  for (const [, quoted, plain, end] of text.replace(/^﻿/, '').matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1)!.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'))
    if (end !== ',') rows.push([])
  }
  const [head, ...body] = rows.filter(r => r.some(Boolean))
  return (body ?? []).map(r => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])))
}
const count = (v: string | undefined) => num((v ?? '').replaceAll(',', ''))

export const cursor: Adapter = {
  id: 'cursor',
  name: 'Cursor',
  capabilities: { tokens: 'partial', cache: 'partial', models: 'partial', timestamps: 'partial', projects: 'none', cost: 'partial' },
  notes: 'Cursor keeps usage on its servers. Local chats carry token counts for only some messages, and recent versions mostly store zeros, so totals are far too low. For exact numbers, export the usage CSV from the Cursor dashboard into ~/.config/usagebeacon/cursor/; it then replaces the local data.',
  detect: ctx => [...editorDirs(ctx, ['Cursor']), exportsDir(ctx)].filter(exists),
  sources(ctx) {
    const csv = walk(exportsDir(ctx), n => n.endsWith('.csv'), 1)
    return csv.length ? replace(csv) : upsert(editorDirs(ctx, ['Cursor']).map(d => path.join(d, 'User/globalStorage/state.vscdb')))
  },
  read(r) {
    if (r.path.endsWith('.csv')) {
      for (const row of parseCsv(r.text())) {
        const ts = time(row.Date), cacheWrite = count(row['Input (w/ Cache Write)']), input = count(row['Input (w/o Cache Write)'])
        const output = count(row['Output Tokens']), cacheRead = count(row['Cache Read'])
        if (!ts || !(input + output + cacheRead + cacheWrite)) continue
        const dollars = /^\$?(\d+(?:\.\d+)?)$/.exec((row.Cost ?? '').trim())?.[1]
        // Overlapping exports repeat rows exactly, so the whole row is the identity. It is hashed because team exports name the user.
        r.emit({ key: crypto.createHash('sha1').update(Object.values(row).join('|')).digest('hex'), ts, session: `cursor-${row.Date.slice(0, 10)}`, model: str(row.Model), provider: 'cursor', input, output, cacheRead, cacheWrite, cost: dollars === undefined ? undefined : Number(dollars), billing: /included/i.test(row.Kind ?? row.Cost ?? '') ? 'subscription' : undefined })
      }
      return
    }
    r.db(db => {
      if (!columns(db, 'cursorDiskKV').has('value')) return
      // Cursor replaces a row when a message changes, which gives it a new rowid.
      const rows = db.prepare(`WITH b AS (SELECT rowid id, key, CASE WHEN json_valid(value) THEN value END v FROM cursorDiskKV WHERE rowid > ? AND key LIKE 'bubbleId:%')
        SELECT id, key, json_extract(v,'$.tokenCount.inputTokens') i, json_extract(v,'$.tokenCount.outputTokens') o, json_extract(v,'$.modelInfo.modelName') model,
          coalesce(json_extract(v,'$.createdAt'), json_extract(v,'$.timingInfo.clientStartTime')) created FROM b ORDER BY id`)
      for (const m of rows.iterate(r.state.rowid ?? 0) as Iterable<any>) {
        r.state.rowid = m.id
        const ts = time(m.created), input = num(m.i), output = num(m.o)
        if (ts && input + output) r.emit({ key: m.key, ts, session: m.key.split(':')[1], model: m.model === 'default' ? undefined : str(m.model), provider: 'cursor', input, output })
      }
    })
  },
}
