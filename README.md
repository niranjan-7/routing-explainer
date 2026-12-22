# Routing Explainer

**Why isn't this task routing?** A Twilio Flex plugin for supervisors that answers in one click.

![Finding out why a task is stuck, trying a fix, and seeing who took a finished task](docs/demo.gif)

| Tab                 | What it tells you                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Explain a task**  | Which filter matched, which step the task is on, and for every worker the exact reason they can or can't take it. Suggests fixes, and lets you try changes without saving them |
| **Stuck tasks**     | Everything that is waiting, grouped by cause                                                                                                                                   |
| **Finished tasks**  | Who a task went to and why, up to about 30 days back, with the rules as they were then                                                                                         |
| **Workflow health** | Mistakes in workflows and queues: rules that never match, steps never reached, likely misspellings                                                                             |

- **It only reads.** Nothing in TaskRouter is ever changed.
- **You can check it.** "Verify" asks TaskRouter the same questions and shows any disagreement.
- **It says when it is guessing.**
- **Reports download** as Markdown, HTML or JSON, without worker names unless you want them.

## Get started

```
npm ci
npm run harness -w plugin-routing-explainer    # sample data, no Twilio account: http://localhost:5177
```

To check a workflow file for mistakes without Flex or a Twilio account, on your computer or in GitHub
Actions, see **[packages/check](packages/check/README.md)**.

To use it in your Flex account, follow **[docs/SETUP.md](docs/SETUP.md)**.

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

| Path                        | What                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `packages/check`            | The workflow check as a command and a GitHub Action                       |
| `packages/expr`             | Pure TS TaskRouter expression engine with traces and failure explanations |
| `scripts/`                  | `seed-demo.ts`: builds a demo workspace with ten stuck-task scenarios     |
| `serverless/`               | Twilio Functions: read TaskRouter and do the reasoning                    |
| `plugin-routing-explainer/` | Flex UI 2.x plugin (Paste) and a no-Flex browser harness                  |

Details: [expression language](packages/expr/README.md), [Functions](serverless/README.md),
[plugin](plugin-routing-explainer/README.md), [demo tasks](scripts/README.md).

## What has been checked

On a development Flex account in December 2026:

- all ten demo tasks get the right answer, and Verify agrees with TaskRouter on every check;
- "What if" predictions match the report after the same change was really made;
- every tab works in hosted Flex UI 2.17.

Not checked: large, busy accounts; access as a `supervisor` (only as `admin`); the button on an
agent's own task. Some expression rules are undocumented and were learned by testing; they are
listed in [the expression README](packages/expr/README.md).

## Known limits

- How busy a worker was in the past is not recorded, so "Finished tasks" can't show it.
- "What if" shows who could take a task, not whom TaskRouter would pick.
- "Stuck tasks" covers the 200 oldest waiting tasks.
- "Verify" can hit TaskRouter's rate limit if used many times in a row.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for security problems.

[MIT licence](LICENSE). Not made or endorsed by Twilio; Twilio and Flex are Twilio's trademarks.
