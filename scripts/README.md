# Demo seed script (M2)

Creates a **separate** TaskRouter workspace (`routing_explainer_demo_<timestamp>`) with five tasks,
each stuck for a different reason. It never touches an existing workspace.

```
cp serverless/.env.example serverless/.env   # fill in a PERSONAL/DEV account account SID and auth token
npm run seed:dry-run -w scripts              # print the plan; no credentials, no API calls
npm run seed -w scripts                      # create the workspace and tasks
npm run teardown -w scripts                  # delete everything this script created
```

## Safety

- The workspace is created by the script; every later call uses that SID.
- The SID and name are saved to `scripts/.seed-state.json` (git-ignored). `--teardown` only acts on
  that recorded workspace, and refuses unless the live workspace has the same SID, the same name, and
  the `routing_explainer_demo_` prefix.
- A partial seed saves its state too, so `--teardown` can clean it up.

## The five tasks

| Scenario           | Task channel | Why it is stuck                                                                                              |
| ------------------ | ------------ | ------------------------------------------------------------------------------------------------------------ |
| `noSkillMatch`     | chat         | Billing filter; nobody has the `billing` skill, in either step                                               |
| `allOffline`       | chat         | Language filter; French step skipped by `skip_if workers.available == 0`; the only French speaker is Offline |
| `chatCapacityFull` | chat         | Default filter to General; ann and ben are Available but each hold 1/1 chat tasks; eli and fay are Offline   |
| `wrongChannel`     | sms          | Default filter to General; ann's sms channel is unavailable, ben's sms capacity is 0                         |
| `backlog`          | chat         | VIP filter; dev is eligible but at 1/1 chat capacity, and 3 older gold tasks queue ahead (position 4)        |

Filler tasks (`demo_role: filler`) are created first and accepted to occupy capacity; `backlog_*`
tasks are queued ahead of the `backlog` scenario. `backlog` therefore also has full capacity: what
sets it apart is queue position.

## The complex workflow

The seed also creates a second workflow, `Complex routing` (`lib/complex-plan.ts`), with its own queues
and workers (gus, hal, ivy, jon):

| Scenario            | What it exercises                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `escalation`        | Nested attributes and AND/OR filter; two 60 s steps time out, then step 3 finds only hal, who is Offline |
| `stickyAgent`       | `worker.friendly_name == task.preferred_agent`; the preferred agent, gus, is Unavailable                 |
| `regional`          | Array literal `IN`; step 1 always skipped (`1 == 1`); nobody speaks the language in step 2               |
| `missedReservation` | ivy is reserved, does not answer within 30 s, and TaskRouter moves her out of the available pool         |

`npm run check:live -w scripts` runs the real report, verify and timeline code against the seeded
workspace and compares every scenario with what it was built to show. Wait about 3 minutes after
seeding so the timed steps have passed.

## Unverified until the first live run

- Accepting a reservation via `reservationStatus: accepted` (the Reservations docs page was
  unreachable while writing this).
- Default task channels and default worker-channel capacity (not documented), so both are set
  explicitly.
- Whether deleting a workspace cascades (not documented), so teardown deletes tasks, workflows,
  queues and workers first.
