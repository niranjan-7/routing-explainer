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
            | "HAS" | ">-" | "CONTAINS" | "IN" | "NOT" "IN"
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

Checked against **live TaskRouter on 2026-12-21** (Workers filter, `TargetWorkersExpression`). The
docs (https://www.twilio.com/docs/taskrouter/expression-syntax) leave most of this open.

| Behaviour                                                                                   | Docs                    |
| ------------------------------------------------------------------------------------------- | ----------------------- |
| Missing equals only missing: `gone != "x"` is **true**; ordering, `HAS`, `NOT IN` are false | only "resolves to NULL" |
| Number vs numeric text converts: `level == "4"` matches 4. `HAS`/`IN` do not convert        | silent                  |
| Any other type mix is false for every scalar operator, **including `!=`**                   | "discouraged"           |
| Scalar operators on arrays are false (but `array != missing` is true)                       | agrees                  |
| `HAS`/`IN`/`NOT IN` on a scalar treat it as a one-element list: `level HAS 4` can be true   | **says false**          |
| `CONTAINS` ignores case and reads numbers as text; `==` and ordering are case-sensitive     | silent                  |
| `>-` means `HAS`                                                                            | **says contains**       |
| `=` means `==`; keywords are case-insensitive; `AND` binds tighter than `OR`                | silent                  |
| Prefix `NOT` is a syntax error                                                              | silent                  |

`skip_if` variables: `workers.available`, `workers.unavailable`, `workers.<WAxx>`
(https://www.twilio.com/docs/taskrouter/worker-presence).

**Still open:**

1. String literals have no escape sequences.
2. `task.x` inside a filter expression is accepted.
3. `<-` is documented as "in list" but behaved like `<`; we reject it rather than guess.
4. We accept a bare operand (`vip`) as a condition; TaskRouter rejected a bare numeric attribute.
5. `CONTAINS` with a number on the right, and `HAS` on boolean values.

`/routing-verify` (see `serverless/README.md`) runs probe expressions for these against real TaskRouter.

## Scripts

```
npm test        # jest with coverage; fails below 95%
npm run typecheck
```
