import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { exists, num, replace, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'CODEBUFF_DATA_DIR', ...['manicode', 'manicode-dev', 'manicode-staging'].map(c => path.join(ctx.home, '.config', c)))
const pick = (u: any, ...keys: string[]) => num(keys.map(k => u?.[k]).find(v => v !== undefined && v !== null))

function usageOf(m: any) {
  const history = m.metadata?.runState?.sessionState?.mainAgentState?.messageHistory
  const inner = Array.isArray(history) ? history.findLast((h: any) => h?.role === 'assistant' && h.providerOptions) : undefined
  const o = inner?.providerOptions
  return [
    { u: m.metadata?.usage, model: m.metadata?.model },
    { u: m.metadata?.codebuff?.usage, model: m.metadata?.codebuff?.model ?? m.metadata?.model },
    { u: o?.usage ?? o?.codebuff?.usage, model: o?.model ?? o?.codebuff?.model },
  ].find(c => c.u && typeof c.u === 'object')
}

export const codebuff: Adapter = {
  id: 'codebuff',
  name: 'Codebuff',
  capabilities: { tokens: 'partial', cache: 'partial', models: 'partial', timestamps: 'exact', projects: 'partial', cost: 'none' },
  notes: 'Counted only for messages whose metadata includes usage. The project is a folder name, not a full path. Codebuff charges in credits, which are not converted to dollars.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => replace(dirs(ctx).flatMap(d => walk(path.join(d, 'projects'), n => n === 'chat-messages.json'))),
  read(r) {
    const doc = r.json(), messages = Array.isArray(doc) ? doc : doc?.messages
    if (!Array.isArray(messages)) return
    const chat = path.dirname(r.path), project = path.basename(path.dirname(path.dirname(chat))), id = path.basename(chat)
    // Chat folders are named by their start time, with dashes in place of colons.
    const started = time(id.replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'))
    messages.forEach((m, i) => {
      if (!['ai', 'agent', 'assistant'].includes(m?.variant ?? m?.role)) return
      const found = usageOf(m), ts = time(m.timestamp) || time(m.createdAt) || started
      if (!found || !ts) return
      const u = found.u, cacheRead = pick(u, 'cacheReadInputTokens', 'cache_read_input_tokens'), cached = pick(u.promptTokensDetails ?? u.prompt_tokens_details, 'cachedTokens', 'cached_tokens')
      const input = pick(u, 'inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens')
      const cacheWrite = pick(u, 'cacheCreationInputTokens', 'cache_creation_input_tokens', 'cacheCreationTokens', 'cache_creation_tokens', 'cachedTokensCreated', 'cached_tokens_created')
      const output = pick(u, 'outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens')
      // The OpenAI shape counts cached tokens inside the prompt; the Anthropic shape does not.
      const t = cacheRead ? { input, cacheRead } : { input: Math.max(0, input - cached), cacheRead: cached }
      if (t.input + t.cacheRead + output + cacheWrite) r.emit({ key: `${project}/${id}:${str(m.id) ?? i}`, ts, session: `${project}/${id}`, project, model: str(found.model), provider: 'codebuff', ...t, output, cacheWrite })
    })
  },
}
