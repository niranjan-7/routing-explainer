# CLAUDE.md - conventions for Claude Code

`SPEC.md` is the source of truth. Build milestone by milestone (SPEC section 6) and
**stop for review after each milestone**.

## Engineering rules (SPEC section 7)

- TypeScript **strict mode** everywhere.
- Secrets live only in `serverless/.env` (git-ignored). Keep `serverless/.env.example` current.
  **Never hardcode credentials**, tokens, SIDs of real accounts, or API keys anywhere.
- **No real customer data, ever.** Develop on a personal or dev Flex account only.
- Every Twilio API assumption (operators, Events availability, retention, variables allowed in
  `skip_if`, ...) must be checked against current Twilio docs, with the source URL noted in a
  code comment next to the code that relies on it. Mark anything the docs do not pin down as
  `unverified` so the verify endpoint (M4) can confirm it.
- Small commits, **one milestone per branch** (`m0-scaffold`, `m1-expr`, ...), PR descriptions that
  explain the "why".

## Safety rules for this project

- Never touch any TaskRouter workspace except one created by `scripts/seed-demo.ts`.
  Scripts must refuse to run against a workspace that the seed script did not create.
- If a spec detail turns out to be wrong against real API behaviour or docs: tell the user and
  propose a fix. Do not quietly work around it.
- No API keys in the Flex plugin. All TaskRouter calls happen in Functions.

## Workflow for each milestone

1. Run `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test`.
2. Show the results and summarise what was built.
3. Commit on the milestone branch, then STOP for review.

## Layout and commands

- `packages/expr` - pure TS expression engine (no Twilio dependency), Jest, 95%+ coverage.
- `scripts/` (seed), `serverless/` (Functions), `plugin-routing-explainer/` (Flex plugin; `npm run harness` for a no-Flex preview).
- Node >= 20.12, npm workspaces. Root scripts: `lint`, `format`, `format:check`, `typecheck`, `test`.
- UI (M5+): Flex UI 2.x and Twilio Paste only; no other UI libraries.
