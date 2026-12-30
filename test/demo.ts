import fs from 'node:fs'
import path from 'node:path'
import { writers, type Call } from './logs.ts'

/** A seeded generator, so the demo looks the same on every run. */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}
const DAY = 864e5

/** Half a year of made-up work: seven agents, five projects, model changes, long pauses and launched sessions. */
export function demoCalls(home: string, now: number): Record<string, Call[]> {
  const rnd = random(7), between = (a: number, b: number) => a + rnd() * (b - a), pick = <T>(list: [T, number][]): T => {
    let x = rnd() * list.reduce((n, [, w]) => n + w, 0)
    return list.find(([, w]) => (x -= w) < 0)?.[0] ?? list[0][0]
  }
  const out: Record<string, Call[]> = {}, dir = (name: string) => path.join(home, 'code', name)
  const models: Record<string, (age: number) => [string, number][]> = {
    claude: age => (age > 80 ? [['claude-opus-4-8', 3], ['claude-sonnet-5', 5]] : [['claude-opus-5-5', 4], ['claude-sonnet-5-5', 4], ['claude-haiku-5-5', 1]]),
    codex: age => (age > 100 ? [['gpt-5.4', 1]] : [['gpt-5.6', 3], ['gpt-5.4', 1]]),
    opencode: () => [['claude-sonnet-5-5', 2], ['deepseek-chat', 2], ['our-local-model', 1]],
    gemini: age => [[age > 60 ? 'gemini-3.1-pro-preview' : 'gemini-3.8-flash', 1]],
    copilot: () => [['gpt-5.4', 2], ['claude-sonnet-4-6', 1]],
    amp: () => [['claude-opus-5-5', 1]],
    aider: () => [['deepseek/deepseek-chat', 1]],
  }
  let n = 0
  const session = (agent: string, project: string, start: number, calls: number, exec = false) => {
    const age = (now - start) / DAY, model = pick(models[agent](age)), id = `${(++n).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
    let ts = start, context = between(14e3, 30e3), cached = 0
    for (let i = 0; i < calls && ts < now; i++) {
      const pause = i && rnd() < 0.05 ? between(6, 50) * 6e4 : between(8, 90) * 1e3
      ts += i ? pause : 0
      // Prompts stay cached for five minutes; after a longer pause the whole context is written again.
      const fresh = between(200, 4500), hit = cached && pause < 3e5 ? cached : 0
      context += fresh
      const add = Math.round(context - hit), caches = agent === 'claude' || agent === 'amp' || (agent === 'opencode' && model.startsWith('claude'))
      const output = Math.round(between(80, 1900)), cacheRead = Math.round(hit)
      const call: Call = { id: `${id.slice(0, 8)}-${i}`, session: id, project, model, ts: Math.round(ts), input: caches ? Math.round(between(2, 40)) : add, output, cacheRead, cacheWrite: caches ? add : 0, reasoning: caches ? 0 : Math.round(output * between(0.1, 0.5)), exec, cost: agent === 'aider' || (agent === 'opencode' && model === 'deepseek-chat') ? add * 0.28e-6 + output * 0.42e-6 + cacheRead * 0.028e-6 : undefined }
      if (call.ts < now) (out[agent] ??= []).push(call)
      cached = context
      context += output
      if (context > 165e3) { context = between(20e3, 35e3); cached = 0 }
    }
    return ts
  }
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0)
  for (let age = 181; age >= 0; age--) {
    const day = new Date(midnight); day.setDate(day.getDate() - age)
    const weekend = day.getDay() % 6 === 0, holiday = age > 118 && age < 129
    if (holiday || (weekend && rnd() < 0.6)) continue
    const busy = (weekend ? 1.2 : 3.2) * (1.35 - age / 260) * (rnd() < 0.04 ? 3.2 : 1)
    for (let s = Math.max(1, Math.round(between(0.5, 1.5) * busy)); s > 0; s--) {
      const agent = pick<string>([['claude', 52], ['codex', age < 120 ? 24 : 8], ['opencode', age < 75 ? 11 : 0], ['gemini', age > 60 ? 14 : 5], ['copilot', 7], ['amp', age < 40 ? 4 : 0], ['aider', age > 90 ? 4 : 1]])
      const project = dir(pick([['atlas-api', 38], ['storefront', age < 90 ? 34 : 14], ['atlas-api-fix', age < 30 ? 9 : 0], ['design-tokens', 9], ['infra', 13], ['field-notes', weekend ? 30 : 5]]))
      const hour = pick([[9, 5], [10, 8], [11, 7], [13, 4], [14, 8], [15, 9], [16, 7], [17, 4], [20, 3], [21, 4], [22, 2]])
      const start = +day + (hour + rnd()) * 36e5
      if (start > now) continue
      const end = session(agent, project, start, Math.round(between(8, 75)))
      // Now and then Claude Code runs Codex for a review.
      if (agent === 'claude' && age < 70 && rnd() < 0.16) session('codex', project, start + (end - start) * 0.6, Math.round(between(4, 14)), true)
    }
  }
  return out
}

/** Writes the demo logs and settings into an empty folder that stands in for a home folder. */
export function writeDemo(home: string, now = Date.now()) {
  for (const p of ['atlas-api', 'storefront', 'design-tokens', 'infra', 'field-notes']) fs.mkdirSync(path.join(home, 'code', p, '.git'), { recursive: true })
  const worktree = path.join(home, 'code/atlas-api-fix')
  fs.mkdirSync(worktree, { recursive: true })
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(home, 'code/atlas-api/.git/worktrees/atlas-api-fix')}\n`)
  const calls = demoCalls(home, now)
  for (const [agent, list] of Object.entries(calls)) writers[agent](home, list)
  fs.mkdirSync(path.join(home, '.config/usagebeacon'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config/usagebeacon/config.json'), JSON.stringify({ plans: [{ agent: 'claude', name: 'Example plan', price: 100 }, { agent: 'codex', name: 'Example plan', price: 20 }] }, null, 2) + '\n')
  return calls
}
