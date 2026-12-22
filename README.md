# Routing Explainer

A Twilio Flex supervisor plugin that answers "why isn't this task routing?". Pick a waiting task and
see which workflow filter matched, which routing step it is in, and for every worker the exact
reason they can or cannot take it (failed expression clause with actual values, activity, channel
capacity), plus a plain-English verdict, a timeline of TaskRouter events, and a Verify button that
cross-checks our evaluator against TaskRouter's own. A "Workflow health" tab finds mistakes in the
workflows and queues themselves, before a task gets stuck, and "What if" shows whether a change to a worker or the task would help,
without saving anything. It can also suggest such changes. "Finished tasks" shows who a task went to and why, up to 30 days
back. "Stuck tasks" groups everything that is waiting by cause.

> Status: deployed to a dev Flex account and working there. Demo GIF: not recorded yet.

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

| Path                        | What                                                                                                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/expr`             | Pure TS TaskRouter expression engine with traces and failure explanations                                                                                                                          |
| `scripts/`                  | `seed-demo.ts`: builds a demo workspace with ten stuck-task scenarios                                                                                                                              |
| `serverless/`               | Functions: `routing-report`, `routing-verify`, `routing-tasks`, `routing-timeline`, `routing-lint`, `routing-whatif`, `routing-overview`, `routing-suggest`, `routing-finished`, `routing-history` |
| `plugin-routing-explainer/` | Flex UI 2.x plugin (Paste) and a no-Flex browser harness                                                                                                                                           |

## Try it

```
npm install
npm test                                              # offline
npm run harness -w plugin-routing-explainer           # UI on fake-but-real report data
```

Against a live **dev** Flex account only (never real customer data): set `serverless/.env` from
`.env.example`, seed the demo (`scripts/README.md`; a Flex account
needs `--into-workspace`), then follow `serverless/README.md` to deploy the
Functions and `plugin-routing-explainer/README.md` to build and release the plugin.

## Verified live (2026-12-22, dev Flex account, Flex UI 2.19)

- All ten seeded scenarios show the expected verdict, and the evaluator agrees with TaskRouter on
  every Verify check. The rules learned on the way are in `packages/expr/README.md`.
- The plugin runs inside Flex (`npm start`) with the Functions running locally: task list, report,
  worker table, timeline, Verify, and the button in the Teams view.
- Deployed Functions and the released plugin work in hosted Flex UI 2.17: task list, report, timeline
  and Verify.

## Not verified

- The button on an agent's own task canvas, and access as a `supervisor` (tested as `admin`).
- Undocumented expression rules were observed through the Workers filter; the `looseTypes` scenario
  confirms the main ones in a workflow filter and a routing step, not all of them.
- Verify can hit TaskRouter's rate limit on expression queries if it is run repeatedly.
