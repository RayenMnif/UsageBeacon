import { spawn } from 'node:child_process'
import os from 'node:os'
import { parseArgs } from 'node:util'
import { addDays, dateOf, isDate, type Filters } from './analytics.ts'
import { App, packageVersion } from './app.ts'
import { serve } from './server.ts'
import { runTui } from './tui.ts'

const HELP = `UsageBeacon shows what your AI coding agents used, from the logs on this computer.

Usage
  usagebeacon                      Open the dashboard in your browser
  usagebeacon --tui                Show the dashboard in this terminal
  usagebeacon --json               Print the numbers as JSON
  usagebeacon export [file]        Save this computer's usage to a file
  usagebeacon import <file...>     Add usage exported on another computer
  usagebeacon forget <machine>     Remove usage that was imported

Range and filters (30 days when not given)
  --days <n>                       The last n days
  --from <date> --to <date>        Dates like 2026-01-31, both included
  --all                            Everything on record
  --agent, --model, --project      Only these; repeat to add more

Options
  --no-browser                     Do not open a browser, only print the address
  --port <n>                       Port of the dashboard (4870, or the next free one)
  --offline                        Do not look for newer model prices
  --name <machine>                 Machine name written by "export"
  -h, --help                       Show this help
  -v, --version                    Show the version

Costs are estimates at public API prices. They are not what a subscription charges you.
`
class Usage extends Error {}

function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, allowNegative: false,
    options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, json: { type: 'boolean' }, tui: { type: 'boolean' },
      'no-browser': { type: 'boolean' }, offline: { type: 'boolean' }, port: { type: 'string' }, name: { type: 'string' },
      days: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, all: { type: 'boolean' },
      agent: { type: 'string', multiple: true }, model: { type: 'string', multiple: true }, project: { type: 'string', multiple: true },
    },
  })
  const whole = (k: 'days' | 'port', max: number) => {
    const v = values[k]
    if (v === undefined) return
    if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > max) throw new Usage(`--${k} must be a whole number from 1 to ${max}`)
    return Number(v)
  }
  for (const k of ['from', 'to'] as const) if (values[k] !== undefined && !isDate(values[k])) throw new Usage(`--${k} must be a date like 2026-01-31`)
  if (values.from && values.to && values.from > values.to) throw new Usage('--from must not be after --to')
  if (values.days && (values.from || values.to || values.all)) throw new Usage('Use either --days, --from and --to, or --all')
  const today = dateOf(Date.now()), days = whole('days', 36500)
  const filters: Filters = { agents: values.agent, models: values.model, projects: values.project }
  if (values.from || values.to) Object.assign(filters, { from: values.from, to: values.to })
  else if (!values.all) Object.assign(filters, { from: addDays(today, 1 - (days ?? 30)), to: today })
  return { values, positionals, filters, port: whole('port', 65535), days: values.from || values.to || values.all ? undefined : days ?? 30 }
}

function openBrowser(url: string) {
  // Over SSH, or without a display, a browser would open where nobody sees it.
  if (process.env.SSH_CONNECTION || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)) return
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replaceAll('&', '^&')]] : ['xdg-open', [url]]
  spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).on('error', () => {}).unref()
}

export async function main(argv: string[]): Promise<void> {
  process.stdout.on('error', e => { if ((e as NodeJS.ErrnoException).code === 'EPIPE') process.exit(0); throw e })
  try { await run(argv) } catch (e) {
    const usage = e instanceof Usage || String((e as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS')
    console.error(`usagebeacon: ${(e as Error).message}${usage ? '\nRun "usagebeacon --help" for the options.' : ''}`)
    process.exitCode = usage ? 2 : 1
  }
}

async function run(argv: string[]) {
  const { values, positionals: [command, ...files], filters, port, days } = parse(argv)
  if (values.help) return void process.stdout.write(HELP)
  if (values.version) return console.log(packageVersion())
  if (command && !['export', 'import', 'forget'].includes(command)) throw new Usage(`Unknown command "${command}"`)
  if (command === 'import' && !files.length) throw new Usage('Name the file to import')
  if (command === 'forget' && files.length !== 1) throw new Usage('Name one machine to forget')
  if (command === 'export' && files.length > 1) throw new Usage('Name one file to export to')

  const app = new App({ offline: values.offline })
  let shown = false
  const progress = process.stderr.isTTY ? (p: { agent: string; done: number; files: number }) => { shown = true; process.stderr.write(`\r\x1b[KReading ${p.agent}, ${p.done + 1} of ${p.files} files`) } : undefined
  try { await app.update(progress) } finally { if (shown) process.stderr.write('\r\x1b[K') }

  if (command === 'export') {
    const name = values.name ?? os.hostname(), file = files[0] ?? `usagebeacon-${name.replace(/[^\w.-]+/g, '-')}.json.gz`
    console.log(`Saved ${app.export(file, name).toLocaleString('en-US')} calls to ${file}. It holds token counts, model names, project paths and session ids, but no conversations.`)
    return app.close()
  }
  if (command === 'import') {
    for (const file of files) { const r = app.import(file); console.log(`Added ${r.calls.toLocaleString('en-US')} calls from ${r.machine}.`) }
    await app.update()
    return app.close()
  }
  if (command === 'forget') {
    if (!app.forgetMachine(files[0])) throw new Error(`No usage was imported from "${files[0]}". Imported machines: ${app.meta.machines.map(m => m.name).join(', ') || 'none'}`)
    console.log(`Removed the usage imported from ${files[0]}.`)
    return app.close()
  }

  if (values.json) {
    await Promise.race([app.updatePrices(), new Promise(r => setTimeout(r, 4000))])
    process.stdout.write(JSON.stringify({ version: packageVersion(), report: app.report(filters), sessions: app.sessions({ ...filters, limit: Infinity }).sessions, sources: app.sources({ ...filters, limit: Infinity }) }, null, 2) + '\n', () => process.exit(0))
    return
  }
  if (values.tui) return runTui(app, filters, days)

  const server = await serve(app, port, port !== undefined)
  const hash = new URLSearchParams(days ? days === 30 ? [] : [['days', String(days)]] : values.all ? [['days', 'all']] : [['from', filters.from ?? ''], ['to', filters.to ?? '']].filter(([, v]) => v))
  for (const [k, list] of [['agent', filters.agents], ['model', filters.models], ['project', filters.projects]] as const) for (const v of list ?? []) hash.append(k, v)
  const url = `${server.url}${hash.size ? `#/overview?${hash}` : ''}`
  const found = app.meta.agents.filter(a => a.quality)
  console.log(found.length ? `Found usage from ${found.map(a => a.name).join(', ')}.` : 'No usage found yet. The dashboard lists where UsageBeacon looked.')
  console.log(`Dashboard: ${url}\nIt only answers this computer. Press Ctrl+C to stop.`)
  if (!values['no-browser']) openBrowser(url)
  app.updatePrices().then(changed => { if (changed) server.notify() }, () => {})
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { server.close().then(() => { app.close(); process.exit(0) }) })
}
