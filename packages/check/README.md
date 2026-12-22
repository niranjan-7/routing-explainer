# routing-check

Finds mistakes in Twilio TaskRouter workflow files before they go live: rules that can never match,
steps that are never reached, unreadable expressions, a missing default filter, and more. These are
the checks of the "Workflow health" tab. It only reads files, and needs no Twilio account.

```
workflow.json:6  possible error  Filter "Billing"
  This expression can't be read: Unexpected character '‘' (at position 9)
  > topic == ‘billing’
  It contains curly quotes. Retype them as straight quotes (' or ").
```

## On your computer

Node.js 18 or newer. The command is one file with nothing to install:

```
git clone https://github.com/niranjan-7/routing-explainer
node routing-explainer/packages/check/bin/routing-check.js workflow.json
```

`--help` lists the options. The exit code is 0 if there is nothing to fix, 1 if there is, and 2 if a
file can't be used.

## In GitHub Actions

```yaml
- uses: actions/checkout@v4
- uses: niranjan-7/routing-explainer@main
  with:
    files: |
      taskrouter/*.json
```

Problems appear next to the line in the pull request. Other inputs: `queues`, `workers` and `strict`.
`@main` always takes the latest version; use a commit SHA instead of `main` to stay on one.

## Which files

A workflow file holds the configuration itself (`{"task_routing": ...}`), or workflows as Twilio
returns them. With the [Twilio CLI](https://www.twilio.com/docs/twilio-cli):

```
twilio api:taskrouter:v1:workspaces:workflows:list  --workspace-sid WSxxx -o json > workflows.json
twilio api:taskrouter:v1:workspaces:task-queues:list --workspace-sid WSxxx -o json > queues.json
twilio api:taskrouter:v1:workspaces:workers:list    --workspace-sid WSxxx -o json > workers.json
```

| You give        | It also checks                                                               |
| --------------- | ---------------------------------------------------------------------------- |
| Only workflows  | Everything that follows from the rules themselves                            |
| `--queues` too  | That queues exist, that steps don't clash with their queue, and queue rules  |
| `--workers` too | Queues and steps nobody matches, and likely misspelled attributes and values |

**A worker file holds personal data.** Don't commit one with real people in it.

## Limits

- It stays silent when it can't be sure, so a clean result doesn't prove that a workflow is right.
- It can't check activity SIDs in skip rules, or whether your tasks really have the attributes used.
- Line numbers point at the first place the rule appears if the same rule is used twice.
