# Contributing

Bug reports, corrected numbers and new agents are all welcome.

## Set up

You need Node.js 22.18 or newer to work on the code (22.15 is enough to use it).

```sh
npm install
npm test
npm run demo
```

`npm run demo` starts the dashboard with made-up data, so you can work on it without your own logs. `npm run pricing` refreshes the bundled prices.

## How it fits together

| Part | Job |
| --- | --- |
| `src/adapters/` | One file per agent. Finds its logs and turns them into usage events. |
| `src/store.ts` | Keeps events in a local SQLite file, reads only what changed, and removes duplicates. |
| `src/pricing.ts` | Finds the price of a model on a given day. |
| `src/analytics.ts` | Turns stored usage into reports and insights. |
| `src/machines.ts` | Export and import between computers. |
| `src/app.ts` | Ties these together. The dashboard, the terminal view and `--json` all use it, so they cannot disagree. |
| `src/server.ts`, `src/web/` | The browser dashboard. |
| `src/tui.ts` | The terminal view. |

There are no runtime dependencies. Please keep it that way.

## Add an agent

1. Copy a small adapter such as `src/adapters/amp.ts`, and add yours to `src/adapters/index.ts`.
2. Give every event a `key` that stays the same when the same call shows up again, for example the provider's message id. Duplicates are removed by it.
3. `input` is uncached input only. Cache reads and writes have their own fields.
4. Fill in `capabilities` and `notes` honestly. If something is not in the logs, say so. **Never estimate or invent a token count.**
5. Add a writer for the format to `test/logs.ts` and a test to `test/adapters.test.ts`.
6. Add the agent's row to the table in `README.md`. A test checks that it matches.

If you change how an existing adapter reads a file, raise `ADAPTER_VERSION` so stored usage is read again.

## Test data

Write fixtures by hand. **Never commit real logs**, not even shortened ones: they contain prompts, code and paths. The same goes for issues. Describe the structure of a log line and replace its contents.

## Security problems

Please report them privately, under Security on the GitHub page of this project, not in a public issue.
