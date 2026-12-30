// Runs the built app on made-up logs in a temporary home folder. Your own logs are not read.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeDemo } from '../test/demo.ts'

if (!fs.existsSync('dist/bin.js')) { console.error('Run "npm run build" first.'); process.exit(1) }
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usagebeacon-demo-'))
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }))
process.on('SIGINT', () => {}) // The app receives Ctrl+C too, and closes first.
for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill())
writeDemo(home)
// Variables such as CLAUDE_CONFIG_DIR would lead back to real logs, so only harmless ones are passed on.
const env = Object.fromEntries(['PATH', 'TERM', 'COLORTERM', 'NO_COLOR', 'LANG', 'LC_ALL', 'TZ', 'SystemRoot'].flatMap(k => (process.env[k] ? [[k, process.env[k]]] : [])))
if (!process.argv.includes('--json')) console.log('These numbers are made up. Your own logs are not read.')
// The home folder is a fake one, so a browser started from here would open with an empty profile.
const child = spawn(process.execPath, ['dist/bin.js', '--offline', '--no-browser', ...process.argv.slice(2)], { stdio: 'inherit', cwd: process.cwd(), env: { ...env, HOME: home, USERPROFILE: home } })
child.on('exit', code => process.exit(code ?? 0))
