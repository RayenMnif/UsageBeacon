import fs from 'node:fs'
import { build } from 'esbuild'

fs.rmSync('dist', { recursive: true, force: true })
await Promise.all([
  build({ entryPoints: ['src/cli.ts'], outfile: 'dist/cli.js', bundle: true, platform: 'node', format: 'esm', target: 'node22.15' }),
  build({ entryPoints: ['src/web/app.ts'], outfile: 'dist/web/app.js', bundle: true, minify: true, format: 'esm', target: 'es2022' }),
])
fs.copyFileSync('src/bin.js', 'dist/bin.js')
fs.chmodSync('dist/bin.js', 0o755)
for (const f of ['index.html', 'theme.js', 'app.css', 'instrument-sans.woff2']) fs.copyFileSync(`src/web/${f}`, `dist/web/${f}`)
