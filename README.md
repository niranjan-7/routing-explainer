# Routing Explainer

A Twilio Flex supervisor plugin that answers "why isn't this task routing?". Pick a waiting task and
see which workflow filter matched, which routing step it is in, and for every worker the exact
reason they can or cannot take it (failed expression clause with actual values, activity, channel
capacity), plus a plain-English verdict, a timeline of TaskRouter events, and a Verify button that
cross-checks our evaluator against TaskRouter's own.

> Status: built and tested offline only. It has **not** been run against a live TaskRouter workspace
> or inside Flex yet; see "Not verified" below. Demo GIF: not recorded yet (needs a live Flex).

## Architecture

```mermaid
flowchart LR
  S[Supervisor in Flex] --> P[Flex plugin<br/>Paste UI]
  P -- "form POST + Flex token" --> F[Twilio Functions]
  F -- validate JWE, supervisor/admin only --> V[twilio-flex-token-validator]
  F -- read only --> TR[(TaskRouter<br/>tasks, queues, workers,<br/>workflow, events)]
  F --- E[packages/expr<br/>expression engine]
  SEED[scripts/seed-demo.ts] -- creates and only touches --> W[(Demo workspace)]
```

| Path                        | What                                                                               |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `packages/expr`             | Pure TS TaskRouter expression engine with traces and failure explanations          |
| `scripts/`                  | `seed-demo.ts`: builds a demo workspace with five stuck-task scenarios             |
| `serverless/`               | Functions: `routing-report`, `routing-verify`, `routing-tasks`, `routing-timeline` |
| `plugin-routing-explainer/` | Flex UI 2.x plugin (Paste) and a no-Flex browser harness                           |

## Try it

```
npm install
npm test                                              # 207 + 36 + 106 + 35 tests, offline
npm run harness -w plugin-routing-explainer           # UI on fake-but-real report data
```

Against a live **dev** Flex account only (never real customer data): set `serverless/.env` from
`.env.example`, run `npx tsx scripts/seed-demo.ts`, then follow `serverless/README.md` to deploy the
Functions and `plugin-routing-explainer/README.md` to build and release the plugin.

## Not verified

- Nothing has run against live TaskRouter or Flex. `/routing-verify` probes are how undocumented
  expression behaviour gets settled on first live run (`packages/expr/README.md`).
- Events (`/routing-timeline`): the docs do not state result order, or the key names inside
  `event_data` for queue and reservation events. We sort ourselves and look names up defensively.
  Events are kept 30 days.
- `flex-plugin build` fails in this npm-workspaces layout (webpack 4 vs 5 hoisting; see plugin README).
- Deployment to a dev Flex account (the M6 "done" criterion) has not happened.
