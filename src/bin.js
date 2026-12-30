#!/usr/bin/env node
// Plain JavaScript that an old Node.js can still parse, so it can say what is wrong.
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 15)) {
  console.error(`UsageBeacon needs Node.js 22.15 or newer. This is ${process.version}.`)
  process.exit(1)
}
// The built-in SQLite module prints an experimental notice that means nothing to the person running this.
const emit = process.emitWarning
process.emitWarning = (warning, ...rest) => { if (!/SQLite/.test(String(warning))) emit.call(process, warning, ...rest) }
import('./cli.js').then(cli => cli.main(process.argv.slice(2)))
