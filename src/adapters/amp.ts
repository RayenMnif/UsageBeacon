import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { dataHome, exists, num, replace, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'AMP_DATA_DIR', path.join(dataHome(ctx), 'amp'))

export const amp: Adapter = {
  id: 'amp',
  name: 'Amp',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'exact', timestamps: 'exact', projects: 'partial', cost: 'none' },
  notes: 'Per-message usage from local thread files. Amp charges in credits, which are not converted to dollars.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => replace(dirs(ctx).flatMap(d => walk(path.join(d, 'threads'), n => n.endsWith('.json')))),
  read(r) {
    const t = r.json()
    if (!t) return
    const session = str(t.id) ?? path.basename(r.path, '.json')
    const tree = str(t.env?.initial?.trees?.[0]?.uri)
    const project = tree?.startsWith('file://') ? decodeURIComponent(tree.slice(7)) : undefined
    const messages: any[] = Array.isArray(t.messages) ? t.messages : [], ledger: any[] = t.usageLedger?.events ?? []
    const emit = (key: string, ts: number, model: unknown, input: number, output: number, u: any) => {
      const cacheRead = num(u?.cacheReadInputTokens), cacheWrite = num(u?.cacheCreationInputTokens)
      if (ts && input + output + cacheRead + cacheWrite) r.emit({ key: `${session}:${key}`, ts, session, project, model: str(model), provider: 'amp', input, output, cacheRead, cacheWrite })
    }
    // The ledger is the billing record, but only the messages carry the cache counts.
    if (ledger.length) ledger.forEach((e, i) => {
      const m = messages.find(m => m.messageId !== undefined && m.messageId === e.toMessageId)
      emit(str(e.id) ?? `ledger${i}`, time(e.timestamp), e.model, num(e.tokens?.input), num(e.tokens?.output), m?.usage)
    })
    else messages.forEach((m, i) => m.usage && emit(`message${m.messageId ?? i}`, time(m.usage.timestamp ?? m.meta?.sentAt ?? t.created), m.usage.model, num(m.usage.inputTokens), num(m.usage.outputTokens), m.usage))
  },
}
