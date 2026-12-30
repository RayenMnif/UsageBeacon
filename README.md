# UsageBeacon

**See what your AI coding agents used, and what it would cost at API prices.**

UsageBeacon reads the logs that Claude Code, Codex, OpenCode, Gemini CLI, Copilot CLI and 19 other agents already keep on your computer, and shows them in one dashboard, in your browser or in your terminal. No account, no API key, and nothing about your usage leaves your computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/overview-dark.png">
  <img alt="The Overview page: tokens, estimated cost, sessions, model calls and active agents for the last 30 days, a stacked chart of tokens per day for seven agents, and a list of what stands out" src="docs/overview-light.png">
</picture>

<sub>All screenshots show made-up data.</sub>

[Install](#install) · [The dashboard](#the-dashboard) · [Terminal and scripts](#terminal-and-scripts) · [Supported agents](#supported-agents) · [Costs](#how-costs-are-worked-out) · [Settings](#settings) · [Privacy](#privacy) · [Known limits](#known-limits)

## Install

You need [Node.js](https://nodejs.org) 22.15 or newer. Run it without installing:

```sh
npx usagebeacon
```

Or install it, and then run `usagebeacon` from any folder:

```sh
npm install -g usagebeacon
```

It finds your agents by itself and opens the dashboard at `http://127.0.0.1:4870`, or on the next free port. There is nothing to set up.

To look around with made-up data first, see [Development](#development).

## Why use it

- **You can check the numbers.** Settings, Data sources lists every file behind a total, with the calls counted in it and the duplicates left out. Those files add up to the total exactly.
- **It counts each call once.** Agents repeat usage in their logs when a session is resumed, forked or handed to a subagent. In [the accuracy test](test/accuracy.test.ts), adding up every usage line gives 2.2 times the real number. UsageBeacon has to find all 302,544,856 tokens of its 6,000 calls, and the right cost to the cent.
- **It is careful about money.** Logs contain tokens, not invoices, so every dollar figure is called an estimate. Usage is priced with the price of its own day, and usage without a known price is shown as unpriced, never as $0.
- **It shows what cache misses cost.** When you come back to a session after its prompt cache has run out, the whole context is sent again at full price. UsageBeacon finds those calls and shows what they added.
- **It keeps your history.** Claude Code deletes its logs after 30 days by default. Usage that UsageBeacon has read stays.
- **It is small.** The package is under 200 KB and has no dependencies.

## The dashboard

| Page | What it answers |
| --- | --- |
| **Overview** | How much did I use, is it more than before, and what stands out? |
| **Agents** | Which agent uses the most, and what does each cost per million tokens? |
| **Models** | Which models did the work, and which prices were used for them? |
| **Projects** | Where did the tokens go, and which agent worked where? Git worktrees and subfolders count under their project. |
| **Sessions** | Which sessions were the largest, longest or most expensive? |
| **Insights** | What changed, and why? Spikes, shifts between models, cache use and busy hours. |
| **Settings** | Theme, what you pay for plans, and every log file that was read. |

Every page except Settings can be filtered by agent, model, project and dates. The page updates by itself while your agents work, and follows the light or dark theme of your system.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/agents-dark.png">
  <img alt="The Agents page: a stacked chart of tokens per day, and a table with trend, share, change, estimated cost, sessions, cache use and cache misses for each agent" src="docs/agents-light.png">
</picture>

Insights come from fixed formulas, not from an AI, and each one says how it was worked out:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.png">
  <img alt="The Insights page: an unusual spike, the cost of expired cache, the change from the previous 30 days, and other findings, each with a link that explains how it was worked out" src="docs/insights-light.png">
</picture>

When one agent starts another, for example Claude Code running Codex, both are counted once. The link between them is shown as certain, likely or unclear, with the reason.

## Terminal and scripts

```sh
usagebeacon --tui                       # the dashboard in the terminal
usagebeacon --json --days 7             # the numbers as JSON
usagebeacon --agent claude --all        # one agent, everything on record
usagebeacon --from 2026-01-01 --to 2026-01-31
```

`usagebeacon --help` lists every option. The filters work the same in the browser, in the terminal and with `--json`.

![The terminal view with a bar chart of tokens per day and lists of agents and models](docs/terminal.png)

<details>
<summary>Keys in the terminal view</summary>

| Key | Does |
| --- | --- |
| `1` to `7`, `←` `→` | Change page |
| `↑` `↓`, `Page Up`, `Page Down` | Scroll |
| `[` `]` | Shorter or longer date range |
| `,` `.` | Earlier or later dates |
| `a` | Next agent |
| `b` | Overview: split by agent, model or project |
| `c` | Overview: tokens or cost |
| `i` | Overview: day, week or month |
| `s` | Sessions: change the order |
| `q` | Quit |

It uses plain characters where Unicode is missing and respects `NO_COLOR`.

</details>

### Several computers

There is no server. You move one file yourself:

```sh
usagebeacon export laptop.gz            # on the laptop
usagebeacon import laptop.gz            # on the desktop, after copying the file
usagebeacon forget laptop               # to undo it
```

The file holds token counts, times, model names, session ids and project paths, but no conversations. Import a newer file from the same computer to replace the older one. Sessions that exist on both computers are counted once.

## Supported agents

Claude Code, Codex CLI, OpenCode, GitHub Copilot CLI, Gemini CLI, Cursor, Cline, Roo Code, Continue, Amp, Droid, Codebuff, Goose, Hermes Agent, pi-agent, OpenClaw, Kilo Code, Qwen Code, Antigravity, Grok Build CLI, DeepSeek Harness, ZCode, Kimi CLI and Aider.

Agents differ a lot in what they write down. UsageBeacon shows only what is in the logs, and guesses nothing to fill a gap. **Cursor is the weakest**: its local files miss most of the usage, so import its usage CSV as described in the table.

<details>
<summary><b>What each agent records, and what to know about it</b></summary>

<br>

*Yes* means recorded by the agent, *partly* means some of it is missing or only a total is stored, *estimated* means the agent itself estimates it, and *no* means it is not recorded. *Own cost* is a dollar amount the agent writes down itself. Estimated costs need the token counts and the model.

| Agent | Tokens | Cache | Models | Times | Projects | Own cost | Good to know |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | yes | yes | yes | yes | yes | no | Per-request usage from the session transcripts. Claude Code deletes transcripts after 30 days by default; usage already indexed here is kept. The logs do not say whether a request was billed to a subscription or an API key. |
| Codex CLI | yes | yes | yes | yes | yes | no | Per-response usage from rollout logs, with history copied into forks counted once. Logs written before September 2025 contain no token counts. When a plan type is recorded, usage is marked as subscription usage. |
| OpenCode | yes | yes | yes | yes | yes | partly | Per-message usage from the SQLite store (both schemas) and the older JSON files. Recorded cost is kept only when it is above zero. Turns that OpenCode ran through Claude Code are counted under Claude Code when its transcript exists. |
| GitHub Copilot CLI | yes | yes | yes | partly | partly | no | Current versions log every request. Older versions only wrote totals when a session closed, so that usage appears at the closing time and sessions that crashed are missing. Copilot bills premium requests, not tokens. |
| Cursor | partly | partly | partly | partly | no | partly | Cursor keeps usage on its servers. Local chats carry token counts for only some messages, and recent versions mostly store zeros, so totals are far too low. For exact numbers, export the usage CSV from the Cursor dashboard into ~/.config/usagebeacon/cursor/; it then replaces the local data. |
| Windsurf | no | no | no | no | no | no | Not supported: Cascade conversations are stored in an unreadable format with no known token counts. Cline and Roo Code running inside Windsurf are counted under their own names. |
| Cline | yes | yes | yes | yes | no | partly | Per-request usage from the VS Code-family extension and the Cline CLI. Task files do not name the workspace, so extension usage has no project. |
| Roo Code | yes | yes | no | yes | partly | partly | Per-request tokens and the cost Roo Code calculated. Requests do not name their model, so model charts show them as unknown and no price is estimated. |
| Continue | estimated | no | yes | yes | no | no | Continue counts tokens with its own local tokenizer instead of the provider's numbers. It records no sessions or projects, so each day is shown as one session. |
| Amp | yes | yes | yes | yes | partly | no | Per-message usage from local thread files. Amp charges in credits, which are not converted to dollars. |
| Droid | yes | yes | partly | partly | partly | no | One running total per session, so all its usage is placed on a single day and under the last model used. |
| Codebuff | partly | partly | partly | yes | partly | no | Counted only for messages whose metadata includes usage. The project is a folder name, not a full path. Codebuff charges in credits, which are not converted to dollars. |
| Goose | partly | no | partly | partly | yes | no | One total per session, placed at the session start and under its configured model. A total without an input and output split counts as input. Cached input is not separated, so estimated cost can be too high. |
| Hermes Agent | yes | yes | partly | partly | no | partly | One total per session, placed at the session start and under its main model. |
| pi-agent | yes | yes | yes | yes | yes | yes | Per-message usage with the cost pi calculated. Also reads the oh-my-pi fork. History copied into forked sessions is counted once. |
| OpenClaw | yes | yes | yes | yes | partly | partly | Per-message usage from the session logs or the newer SQLite store. Work OpenClaw hands to another CLI appears under that CLI. |
| Kilo Code | yes | yes | partly | yes | partly | partly | The CLI database is complete. Older VS Code extension tasks record tokens and cost but no model name. |
| Qwen Code | yes | partly | yes | yes | yes | no | Per-message usage from the chat logs. Cache writes are not reported. |
| Antigravity | yes | partly | partly | partly | partly | no | Token counts come from an undocumented binary format decoded by field number, so an app update can break it. Some models are stored only as internal numbers and may appear as placeholders. |
| Grok Build CLI | yes | yes | yes | yes | yes | yes | Per-turn totals for each model, with the cost Grok recorded. |
| DeepSeek Harness | yes | yes | yes | yes | yes | no | Per-request usage, including retries and compaction. Other DeepSeek-based agents are covered by the agent that runs them, such as OpenCode or Cline. |
| ZCode | yes | yes | yes | yes | yes | no | Per-request usage from the CLI database. |
| Gemini CLI | yes | yes | yes | yes | partly | no | Per-message usage from saved chats. Cache writes are not reported. Older chats identify the project only by a hash, which is resolved when another agent used the same folder. |
| Kimi CLI | yes | yes | partly | yes | partly | no | Per-step usage from the wire log. Older versions do not record the model, so the one in the current config is assumed. |
| Aider | partly | partly | yes | partly | yes | partly | Read from the chat history file in each project. Aider rounds counts to about two digits ("12k sent") and dates only the start of a chat. Histories are found in the current folder, the home folder and any folder another agent has used. |

</details>

These formats are mostly undocumented and change without notice. The tests use logs written by hand to match each known format. Only Claude Code, Codex CLI, OpenCode and Antigravity have also been checked against real logs so far. If your numbers look wrong, please [open an issue](https://github.com/RayenMnif/usagebeacon/issues).

## How costs are worked out

Every dollar figure is what the same tokens would cost at public API prices. It is not your bill, and a subscription does not charge you these amounts. If you pay for a plan, enter its price under Settings, Plans to compare the two.

- **Prices** come from [LiteLLM's public price list](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json). A copy is included, and a newer one is fetched at most once a day. `--offline` turns that off.
- **Older usage** is priced from two snapshots a month of that list since January 2025, so the date of a price change can be off by about two weeks. Usage from before the first known price uses that first price. If the list corrects a mistake, it looks like a price change.
- **Input, output, cache reads and cache writes** are priced separately, including the higher price of one-hour cache writes.
- **Without a known price**, a dollar amount the agent wrote down is used. If there is none, the usage is shown as unpriced.
- **Not included:** taxes, discounts, free credits, regional prices, and use outside these agents, such as chatting on the web.

<details>
<summary>What counts as a cache miss</summary>

<br>

A call that follows a pause longer than the cache lifetime (5 minutes, or 1 hour where the session paid for that), reads less than half of what was cached before, and sends a prompt at least 80% as long as the one before. Its cost is the difference between sending those tokens again and reading them from cache.

</details>

## Settings

None are needed. To change prices or say how you pay, create `~/.config/usagebeacon/config.json`:

```json
{
  "prices": {
    "my-model": { "input": 1, "output": 4, "cacheRead": 0.1 },
    "other-model": [
      { "input": 3, "output": 15 },
      { "input": 2, "output": 10, "from": "2026-03-01" }
    ]
  },
  "aliases": { "name-in-the-logs": "claude-sonnet-4-5" },
  "plans": [{ "agent": "claude", "name": "My plan", "price": 100, "from": "2026-01-01" }],
  "billing": { "codex": "subscription" }
}
```

| Setting | What it does |
| --- | --- |
| `prices` | US dollars per million tokens. `cacheWrite`, `cacheWrite1h` and `fast` (a multiplier for fast mode) are optional too. Use a list with `from` dates when a price changed. |
| `aliases` | Prices a name from the logs like another model. |
| `plans` | What you pay per month. Can also be entered under Settings, Plans. |
| `billing` | `subscription` or `api`, for agents whose logs do not say. |

Agents with their own folder setting, such as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, are found there.

## Privacy

- **Your agents' files are only read**, never changed. Prompts, answers and code are never stored.
- **What is stored:** token counts, times, model names, session ids, project paths and log file paths, in `~/.local/share/usagebeacon` (`%LOCALAPPDATA%\usagebeacon` on Windows). Set `USAGEBEACON_HOME` to move it, or delete the folder to start over. Deleting it also loses the usage whose logs are gone.
- **The dashboard listens on `127.0.0.1` only**, so other computers cannot reach it, and other websites cannot read it. Other users of the same computer can open it while it runs.
- **The one request it makes** downloads the price list from `raw.githubusercontent.com`. It carries nothing about you or your usage. There is no telemetry.

## Known limits

- The tests run on Linux, macOS and Windows, but real agent logs have only been read on Linux. If an agent is missing on your computer, please [open an issue](https://github.com/RayenMnif/usagebeacon/issues).
- Usage from before an agent's oldest log cannot be recovered. Run UsageBeacon now and then, so it reads logs before they are deleted.
- A worktree that was removed before it was first read is shown as its own project.
- The link between agents that start each other is worked out from times and folders, because most logs do not record it.
- An agent that only stores one total per session puts all of that usage on one day.

## Development

You need Node.js 22.18 or newer to work on the code.

```sh
git clone https://github.com/RayenMnif/usagebeacon.git
cd usagebeacon
npm install
npm test              # type check, build and all tests
npm run demo          # the dashboard with made-up data; add "-- --tui" for the terminal
npm run accuracy      # only the accuracy test, with its numbers
```

[CONTRIBUTING.md](CONTRIBUTING.md) explains the code and how to add an agent. Bug reports and corrected numbers are welcome too.

Reading speed: 157 MB of logs take about 2 seconds the first time and 0.4 seconds after that, on a 2021 laptop processor (Ryzen 5 5600H).

## Thanks

[ccusage](https://github.com/ryoppippi/ccusage) showed how useful local usage logs are, and is a good choice if you want plain tables in the terminal. Prices come from [LiteLLM](https://github.com/BerriAI/litellm). The typeface is [Instrument Sans](https://github.com/Instrument/instrument-sans). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

UsageBeacon is not affiliated with any of the companies whose agents it reads.

## License

[MIT](LICENSE)
