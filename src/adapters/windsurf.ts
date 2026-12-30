import path from 'node:path'
import type { Adapter } from '../types.ts'
import { exists } from '../util.ts'

export const windsurf: Adapter = {
  id: 'windsurf',
  name: 'Windsurf',
  capabilities: { tokens: 'none', cache: 'none', models: 'none', timestamps: 'none', projects: 'none', cost: 'none' },
  notes: 'Not supported: Cascade conversations are stored in an unreadable format with no known token counts. Cline and Roo Code running inside Windsurf are counted under their own names.',
  detect: ctx => [path.join(ctx.home, '.codeium/windsurf')].filter(exists),
  sources: () => [],
  read() {},
}
