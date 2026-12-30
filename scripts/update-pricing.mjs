// Refreshes the bundled price list, and with --history the dated prices of models that changed.
// node scripts/update-pricing.mjs [--history <folder that keeps downloaded snapshots>]
import fs from 'node:fs'
import path from 'node:path'
import { normalizeLiteLLM, PRICE_URL, samePrice } from '../src/pricing.ts'

const assets = new URL('../assets/', import.meta.url), agent = { headers: { 'user-agent': 'usagebeacon' } }
const get = async (url, type) => { const res = await fetch(url, agent); if (!res.ok) throw new Error(`${res.status} ${url}`); return res[type]() }

const table = normalizeLiteLLM(await get(PRICE_URL, 'json'))
fs.writeFileSync(new URL('prices.json', assets), JSON.stringify(table))
console.log(`${Object.keys(table.models).length} models`)

const at = process.argv.indexOf('--history')
if (at > 0) {
  // LiteLLM lists only current prices, so older ones come from two snapshots a month of its public Git history.
  const dir = process.argv[at + 1], file = path.basename(PRICE_URL), history = {}
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0, date; (date = new Date(Date.UTC(2025, i >> 1, i % 2 ? 15 : 1))) < new Date(); i++) {
    const day = date.toISOString().slice(0, 10), saved = path.join(dir, `${day}.json`)
    if (!fs.existsSync(saved)) {
      const [commit] = await get(`https://api.github.com/repos/BerriAI/litellm/commits?path=${file}&until=${day}T00:00:00Z&per_page=1`, 'json')
      fs.writeFileSync(saved, JSON.stringify({ sha: commit.sha, raw: await get(PRICE_URL.replace('/main/', `/${commit.sha}/`), 'json') }))
    }
    for (const [key, rate] of Object.entries(normalizeLiteLLM(JSON.parse(fs.readFileSync(saved, 'utf8')).raw).models)) {
      const list = history[key] ??= [], last = list.at(-1)
      // A cache price that was missing before is a correction of the list, not a new price.
      if (last && samePrice(last.rate, rate)) last.rate = rate
      else list.push({ since: day, rate })
    }
  }
  const changed = Object.fromEntries(Object.entries(history).filter(([key, list]) => list.length > 1 && table.models[key]))
  fs.writeFileSync(new URL('price-history.json', assets), JSON.stringify(changed))
  console.log(`${Object.keys(changed).length} models with a price change`)
}
