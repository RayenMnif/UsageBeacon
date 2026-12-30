import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { exists, projectRoot, replace } from '../util.ts'

const FILE = '.aider.chat.history.md'
/** Aider keeps no central list of projects, so look where other agents have worked. */
const files = (ctx: Context) => [...new Set([
  ...(ctx.env.AIDER_CHAT_HISTORY_FILE ? [ctx.env.AIDER_CHAT_HISTORY_FILE] : []),
  ...[process.cwd(), ctx.home, ...ctx.projects].flatMap(d => [path.join(d, FILE), path.join(projectRoot(d, ctx.home), FILE)]),
])].filter(exists)

const amount = (s: string | undefined) => (s ? Math.round(parseFloat(s) * (s.endsWith('k') ? 1000 : 1)) : 0)

export const aider: Adapter = {
  id: 'aider',
  name: 'Aider',
  capabilities: { tokens: 'partial', cache: 'partial', models: 'exact', timestamps: 'partial', projects: 'exact', cost: 'partial' },
  notes: 'Read from the chat history file in each project. Aider rounds counts to about two digits ("12k sent") and dates only the start of a chat. Histories are found in the current folder, the home folder and any folder another agent has used.',
  detect: ctx => [...files(ctx), path.join(ctx.home, '.aider')].filter(exists),
  sources: ctx => replace(files(ctx)),
  read(r) {
    const project = path.dirname(r.path)
    let start = 0, session = '', model: string | undefined, n = 0
    const lines = r.text().split('\n')
    lines.forEach((line, i) => {
      const chat = /^# aider chat started at (.+)$/.exec(line)
      if (chat) { start = Date.parse(chat[1].trim().replace(' ', 'T')) || 0; session = `${project}@${chat[1].trim()}`; n = 0; return }
      model = /^> (?:Main model|Model): (\S+) with /.exec(line)?.[1] ?? model
      const t = /^> Tokens: ([\d.]+k?) sent(?:, ([\d.]+k?) cache write)?(?:, ([\d.]+k?) cache hit)?, ([\d.]+k?) received/.exec(line)
      if (!t || !start) return
      const cost = /Cost: \$([\d.]+) message/.exec(line + (lines[i + 1] ?? ''))?.[1]
      const cacheWrite = amount(t[2]), cacheRead = amount(t[3])
      r.emit({ key: `${session}:${n}`, ts: start + n++, session, project, model, input: Math.max(0, amount(t[1]) - cacheWrite - cacheRead), output: amount(t[4]), cacheRead, cacheWrite, cost: cost ? parseFloat(cost) : undefined, aggregate: true })
    })
  },
}
