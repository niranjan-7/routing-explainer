# Contributing

Bug reports, routing rules we get wrong, and pull requests are welcome.

## Reporting a wrong answer

The most useful report is an expression or workflow step where Routing Explainer and TaskRouter
disagree. The **Verify** button shows such cases. Please include the expression, made-up task and
worker attributes that show it, and what TaskRouter did.

**Never post real customer data, worker names, SIDs or tokens.** "Hide worker names" is on by default
when you download a report, but task attributes stay in it: read the file before you share it.

## Working on the code

```
npm ci
npm run harness -w plugin-routing-explainer    # the UI with sample data, no Twilio account
npm run lint && npm run format:check && npm run typecheck && npm test
```

| Folder                      | What is in it                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `packages/expr`             | The expression language. Pure TypeScript, no Twilio                                                                               |
| `packages/check`            | The workflow check for the command line. After changing it or the linter, run `npm run build -w packages/check` and commit `bin/` |
| `serverless/src`            | The reasoning, in pure functions, and the TaskRouter reads                                                                        |
| `plugin-routing-explainer/` | The Flex UI                                                                                                                       |
| `scripts/`                  | Demo tasks and checks against a real development account                                                                          |

- **TaskRouter is right, not the docs.** Where they differ, follow what TaskRouter does and say in a
  comment when and how that was seen. Link the docs page for anything taken from it.
- **Never write to TaskRouter** from the Functions. Only `scripts/` may, and only to what it created.
- **Return only attributes the routing rules read.** Tests check this.
- **Say so when unsure.** A guess is labelled as one.
- Use Twilio Paste for UI, and add tests for what you change.

`CLAUDE.md` holds the same rules for AI coding assistants, and `SPEC.md` the original design.
