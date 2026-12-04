# @routing-explainer/expr

Pure TypeScript engine for TaskRouter expressions (Workflow filter expressions, target
expressions, `skip_if`, and TaskQueue `target_workers`). No Twilio dependency.

```ts
import { parse, evaluate, explainFailure } from '@routing-explainer/expr';

const ast = parse('(skills HAS "billing") AND (languages HAS "en")');
const { result, trace } = evaluate(ast, {
  bareScope: 'worker',
  worker: { skills: ['sales'], languages: ['en'] },
});
// result === false
explainFailure(trace); // ['skills HAS "billing" (worker.skills = ["sales"])']
```

- `parse(expr)` returns an AST, or throws `ParseError` (with `.position`, a 0-based offset).
- `evaluate(ast, ctx)` returns `{ result, trace }`. Every node in the trace has
  `{ node, value, children }`; identifiers also carry `resolvedPath` and, when unresolvable, a `note`.
  It never throws on missing data.
- `explainFailure(trace)` returns the smallest failing clauses (leaf comparisons) with the actual
  values seen. `AND` is explained by its false operands, `OR` by all of its operands.
- `render(ast, { identifier? })` writes an AST back as expression text, optionally replacing identifiers
  (the verify Function uses it to inline task values before asking TaskRouter's Workers filter).

## Grammar

Keywords are case-insensitive. `AND` binds tighter than `OR`; both are left-associative.

```
expression := or
or         := and ( "OR" and )*
and        := condition ( "AND" condition )*
condition  := "(" or ")" | operand [ operator operand ]
operator   := "==" | "=" | "!=" | "<" | "<=" | ">" | ">="
            | "HAS" | "CONTAINS" | "IN" | "NOT" "IN"
operand    := string | number | "true" | "false" | array | identifier
array      := "[" [ operand ( "," operand )* ] "]"
identifier := name ( "." name | "[" integer "]" )*
string     := '...' | "..."            (no escape sequences)
number     := [-] digits [ "." digits ]
name       := [A-Za-z_][A-Za-z0-9_]*   (hyphens are not supported)
```

A bare operand used as a whole condition (`true`, `vip`) holds only if its value is `true`.

## Context (`bareScope`)

| Expression kind            | `bareScope` | Bare identifier means                                 |
| -------------------------- | ----------- | ----------------------------------------------------- |
| Workflow filter            | `task`      | task attribute                                        |
| TaskQueue `target_workers` | `worker`    | worker attribute                                      |
| Target `expression`        | `strict`    | not allowed: must be `task.x` / `worker.x`            |
| `skip_if`                  | `strict`    | not allowed: use `workers.available`, `workers.WAxx`… |

`task.x`, `worker.x` and `workers.x` always resolve explicitly. The `worker` object should contain
the worker's attributes merged with the built-ins TaskRouter exposes (`sid`, `friendly_name`,
`activity_sid`, `activity_name`).

## Semantics

Documented by Twilio (https://www.twilio.com/docs/taskrouter/expression-syntax):

- Scalar operators (`== != < <= > >= CONTAINS`) applied to arrays are `false`.
- Array operators (`HAS`, `IN`, `NOT IN`) applied to the wrong shapes are `false`.
- A missing key resolves to NULL.
- `skip_if` variables: `workers.available`, `workers.unavailable`, `workers.<WAxx>`
  (https://www.twilio.com/docs/taskrouter/worker-presence).

**Unverified** (not pinned down by the docs; implemented as below and to be confirmed against real
TaskRouter by the verify endpoint in M4):

1. Single `=` is accepted as an alias of `==`.
2. Keywords are case-insensitive.
3. `AND` binds tighter than `OR`.
4. Any comparison involving NULL is `false`, including `!=` and `NOT IN`.
5. String comparison is case-sensitive; ordering of strings is lexicographic.
6. `==` across different types is `false`, `!=` across different types is `true`; ordering is only
   defined number-vs-number and string-vs-string.
7. String literals have no escape sequences.
8. A prefix `NOT` is rejected (`NOT IN` only).
9. `task.x` inside a filter expression is accepted.

`/routing-verify` (see `serverless/README.md`) runs probe expressions for these against real TaskRouter.

## Scripts

```
npm test        # jest with coverage; fails below 95%
npm run typecheck
```
