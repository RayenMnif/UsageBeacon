import type { Adapter } from '../types.ts'
import { aider } from './aider.ts'
import { amp } from './amp.ts'
import { antigravity } from './antigravity.ts'
import { claude } from './claude.ts'
import { cline, roo } from './cline.ts'
import { codebuff } from './codebuff.ts'
import { codex } from './codex.ts'
import { continueDev } from './continue.ts'
import { copilot } from './copilot.ts'
import { cursor } from './cursor.ts'
import { droid } from './droid.ts'
import { dsh } from './dsh.ts'
import { gemini } from './gemini.ts'
import { goose } from './goose.ts'
import { grok } from './grok.ts'
import { hermes } from './hermes.ts'
import { kilo } from './kilo.ts'
import { kimi } from './kimi.ts'
import { opencode } from './opencode.ts'
import { openclaw, pi } from './pi.ts'
import { qwen } from './qwen.ts'
import { windsurf } from './windsurf.ts'
import { zcode } from './zcode.ts'

/**
 * Raise this when an adapter reads the same file differently: logs that still exist are read again.
 */
export const ADAPTER_VERSION = 1

/** Aider, Gemini CLI and Kimi look up project folders seen by the agents listed before them. */
export const adapters: Adapter[] = [
  claude, codex, opencode, copilot, cursor, windsurf, cline, roo, continueDev, amp, droid, codebuff,
  goose, hermes, pi, openclaw, kilo, qwen, antigravity, grok, dsh, zcode, gemini, kimi, aider,
]
