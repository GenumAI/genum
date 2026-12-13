# Background worker, error watchdog and model retirement notices — Design

**Status:** design, awaiting approval
**Date:** 2026-12-13

## Why

On 2026-12-11 OpenAI shut down GPT-5 mini and five other models. Customer prompts on them, including rockIT's own mail categorizers, failed for two days before anyone noticed, and nobody was told in advance that the shutdown was coming. The registry knew the date (it showed it in the model selector); nothing acted on it.

Three gaps made that possible, and this design closes them:

1. **Core has no background process at all.** Anything periodic runs outside it. Expired invites, for example, are deleted by an n8n flow with a cron trigger that calls `DELETE /auth/expired-invites` (the admin router, mounted under `/auth`, `routes.ts`). That is an external dependency in production and simply absent on a self-hosted or local instance, where expired invites pile up forever.
2. **Nobody is told when runs start failing.** An organization whose API prompts fail learns it from its own downstream systems.
3. **Nobody is told before a model is shut down.** The date is only visible to someone who opens the model selector.

A fourth item from the same discussion rides along because it is cheap: **run logs keep full prompt input and output forever**, including the text of customers' emails. If Lab is ever breached, that is the whole history.

## Goals

- One mechanism for periodic work, inside core, that behaves the same in cloud, self-hosted and `pnpm dev`, with no external scheduler.
- Organization owners and admins are told when their unattended runs start failing, are reminded at a falling rate while it continues, and are told when it stops.
- Owners and admins of organizations with prompts on a model are told before the model is shut down, on a fixed schedule, and are told afterwards which prompts were moved.
- The text of run logs is dropped after 90 days. Counts, tokens, cost and latency are kept, so the dashboard keeps its history.

## Non-goals

- **Sending email from core.** Core emits webhook events, as it already does for invites, feedback and account closure. Delivery (n8n today) stays outside, because the webhook is also an integration point. SMTP in core may come later; nothing here should make it harder.
- **Controlling provider budgets.** A vendor's billing limit is outside our control. We can only notice the errors it causes and say so.
- **In-app notifications** for these alerts, and per-organization retention settings. Both are possible follow-ups.
- **A general job queue** (retries of user-facing work, bulk testcase runs). See Approaches.

## Anti-goals

- **Alert spam.** An email per error, or a reminder every day, gets filtered and then ignored. That would be worse than today's silence, because people would believe they are covered. Every notification here is grouped and rate-limited.
- **Duplicate alerts after a restart or a deploy.** Throttling state must survive the process.
- **A worker that slows the API.** Jobs are small I/O. Nothing CPU-heavy runs on the API's event loop.
- **Deleting data the dashboard needs.** Retention removes text, never metrics.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | In-process scheduler in core: a small job registry started with the server, a Postgres lease so that only one replica runs each job, run state in Postgres. | No new infrastructure, no new container, works in `pnpm dev` automatically. Jobs share the API's event loop, so they must stay light. All three jobs here are a query and a webhook. |
| B | A separate worker process from the same image (`node dist/worker.js`), a second compose service. | Isolation from the API, but every self-hosted operator gains a container to run, and a developer must remember to start it locally. That is the "how does this work on localhost" problem again, only smaller. |
| C | A Postgres-backed queue library (pg-boss, graphile-worker). | Retries, cron and durable jobs for free, but a new dependency with its own tables. That is too much for three periodic jobs. It is worth revisiting when heavy background work appears. |

**A is built so that it can become B without a rewrite:** `WORKER_MODE=inline|off|only` (see below). `only` runs the scheduler without the HTTP server, so the same image can be started as a dedicated worker the day it is needed.

## Design

### 1. Scheduler

`apps/core/src/worker/` holds the registry, the runner and one file per job.

```ts
type Job = {
  name: string;                       // stable id, also the lease key
  schedule: { everyMs: number } | { cron: string };  // cron in UTC
  timeoutMs: number;
  run(ctx: { signal: AbortSignal; now: Date }): Promise<void>;
};
```

- **A `setTimeout` chain, not `setInterval`.** The next run is scheduled when the current one ends, so a slow database can never stack runs. The first run is delayed by a random 0–30 s, so restarts do not fire every job at once.
- **Cron expressions** ("daily at 09:00 UTC") are parsed with `croner`, which has no dependencies. Interval jobs need no library.
- **One replica per job.** A Postgres row per job acts as a lease:

  ```prisma
  model WorkerJob {
    name        String    @id
    lockedBy    String?   // hostname + pid
    lockedUntil DateTime?
    lastRunAt   DateTime?
    lastStatus  String?   // "ok" | "error" | "timeout"
    lastError   String?
    lastMs      Int?
  }
  ```

  A run starts only if `UPDATE "WorkerJob" SET lockedBy=$me, lockedUntil=now()+timeout WHERE name=$job AND (lockedUntil IS NULL OR lockedUntil < now())` changes a row. *Builder's call, revised from the discussion:* a lease row and not `pg_advisory_lock`, because a session-level advisory lock is held by one connection, and Prisma's pool gives no guarantee that the lock and unlock run on the same connection. The table also answers "did the job run, and when" without reading logs.
- **Timeout:** each run gets an `AbortSignal` that fires at `timeoutMs`. It is recorded as `timeout`, and the lease simply expires.
- **Shutdown:** on `SIGTERM`/`SIGINT`, no new run starts. The running one gets up to 10 s to finish, then the process exits. Core has no signal handling today, so this adds it for the HTTP server too.
- **A job that throws** is logged and recorded as `error`. It never crashes the process. It runs again on its next tick.
- **`WORKER_MODE`** (new env var in `env.ts`): `inline` (default) runs the scheduler inside the API process. `off` runs no jobs: tests, or an operator who runs a dedicated worker. `only` runs jobs without the HTTP server. Vitest sets `off`.

### 2. Job: expired invites

`expired-invites`, hourly, calls the existing `db.organization.deleteExpiredInvites()`.

`DELETE /auth/expired-invites` stays for one release, so the n8n flow keeps working through the upgrade, and is then removed together with the flow. The release notes say so.

### 3. Job: error watchdog

#### What counts

Failures of **unattended** runs only: `source = api`. A playground or testcase failure is seen by the person who caused it, and alerting their admins about it would be noise. *Proposal, to confirm.*

Two changes in how errors are recorded are needed before the watchdog can see them:

- **Refusals are not logged today.** A run refused before the vendor is called (retired model, model disabled for the organization, no provider key, which is how a spent Genum quota shows up today: "User API key not found for <vendor>") throws in `resolvePromptRun` before the `try` that logs errors, so ClickHouse never sees it. The watchdog built on logs alone would have missed the 2026-12-11 outage entirely. Those refusals get logged as `log_type = pre`, `log_lvl = ERROR`.
- **Errors get a kind at write time.** A new `error_kind LowCardinality(String)` column on `logs` (ClickHouse migration). It is set where the error is caught, from the vendor's status and error code where there is one, so the watchdog groups on a value and not on free text:

  | `error_kind` | Source |
  |---|---|
  | `model_retired` | registry lifecycle refusal |
  | `model_disabled` | organization's model restriction |
  | `no_provider_key` | no key for the vendor: the organization has none and its Genum quota is spent |
  | `provider_billing` | vendor says the key's account is out of credit or over its budget |
  | `provider_auth` | vendor rejects the key |
  | `rate_limited` | vendor 429 |
  | `provider_error` | any other vendor error |
  | `other` | everything else |

  Rows written before the migration have `''` and count as `other`.

#### Incidents

An incident is one open problem for one organization and one `error_kind`.

```prisma
model AlertIncident {
  id             Int       @id @default(autoincrement())
  organizationId Int
  kind           String
  status         String    // "open" | "resolved"
  firstSeenAt    DateTime
  lastErrorAt    DateTime
  errorCount     Int
  lastNotifiedAt DateTime?
  notifyCount    Int       @default(0)
  resolvedAt     DateTime?
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  @@index([organizationId, kind, status])
}

model WorkerCursor {        // how far a reader has got through an append-only source
  name String   @id         // "error-watchdog"
  at   DateTime
}
```

Adding a relation to `Organization` is fine. Adding one to `User` would trip the erasure closed world (CLAUDE.md), and this design adds none.

#### Each tick (every minute)

1. Read the cursor. If it is older than 1 hour, use `now − 1 h`: after a long outage of core itself we alert on the present, not on history.
2. Query ClickHouse for `log_lvl = 'ERROR' AND source = 'api' AND timestamp > cursor AND timestamp <= now − 30 s`, grouped by `orgId, error_kind`, with a count, the last timestamp, the distinct prompt ids and one sample `description` per group. The 30 s gap allows for insert lag. Without it, rows inserted late would fall behind the cursor and never be counted.
3. For each group, open a new incident or update the open one (`lastErrorAt`, `errorCount`).
4. For each open incident, notify if it is due:
   - First notification at once.
   - Then, while errors continue, reminders after 30 min, 1 h, 4 h and 24 h, and every 24 h after that. Reminder *n* is due when `now − lastNotifiedAt ≥ step[n]`.
   - A reminder is sent only if new errors arrived since the last notification.
5. An open incident with no errors for **30 minutes** is resolved and a "resolved" event is sent. Resolving at the first quiet minute would make a flapping problem send "broken / fixed / broken" mail. After resolution, the next failure opens a new incident, which notifies at once.
6. Advance the cursor to `now − 30 s`.

State is written **after** the webhook succeeds. `webhooks.send` returns without error when `WEBHOOK_URL` is unset; that case counts as not delivered, so an instance without a webhook never marks anything as sent. If the webhook fails, nothing is marked, and the notification is retried on the next tick. If the process dies between the webhook and the write, the next tick sends it again. Every event therefore carries `alertId = "<incidentId>-<notifyCount>"`, so the receiver can drop a duplicate. Delivery is at least once.

#### The system organization

Failures of Genum's own system prompts (the mail plugins that ran out of budget the same week) belong to Genum's operator, not to an organization's admins. Incidents for the system organization go to `ADMIN_EMAIL`.

#### Webhook events

```ts
| { type: "orgAlert"; data: {
    alertId: string;            // dedupe key
    event: "opened" | "reminder" | "resolved";
    organization: { id: number; name: string };
    recipients: string[];       // OWNER + ADMIN emails; ADMIN_EMAIL for the system org
    kind: ErrorKind;
    firstSeenAt: string; lastErrorAt: string;
    errorCount: number;         // since the incident opened
    prompts: { id: number; name: string; projectId: number }[];  // up to 10
    sample: string;             // one error message, truncated to 500 chars
    stage: string;
  } }
```

`sample` is a vendor's or our own error message. It can contain a fragment of the request, so it is truncated, and it is never the prompt input.

### 4. Job: model retirement notices

`model-lifecycle`, daily at 09:00 UTC.

The registry already holds `deprecated(retiresOn)` and `retired(retiredOn, replacement)`. For each registry model whose `retiresOn` is in **30, 14, 7 or 1 days, or today**, find the organizations with a prompt on it (draft or productive commit), and send each organization **one** event for that day, listing every model due.

- **Milestones:** 30, 14, 7, 1, 0 days. Big providers announce and then send a few reminders that get closer together. Daily mail in the last days is spam. 3 and 2 days were considered and dropped: 7 and 1 already bracket them.
- **Missed milestones are not caught up.** A model announced 10 days out gets the 7-day notice first, not three notices at once. A notice is sent for the most recent milestone that is due and has not yet been sent, and only while the next one is not due yet.
- **Exactly once:**

  ```prisma
  model ModelNotice {
    organizationId Int
    vendor         String
    modelName      String
    date           String    // the retiresOn / retiredOn the notice announced
    milestone      Int       // days before; 0 = shutdown day; -1 = prompts moved
    sentAt         DateTime  @default(now())
    @@id([organizationId, vendor, modelName, date, milestone])
  }
  ```

- **A moved date restarts the schedule.** Vendors move deprecation dates (`builder.ts` says so). The date is part of the key, so when `retiresOn` changes, the milestones of the new date are sent again, and a notice to an organization that already heard the old date says that the date changed (`previousDate` in the event). *Builder's call.*
- **After the move.** The seed's `migrateRetiredModelPrompts` (v1.13.3) moves prompts off a retired model on deploy. It now also records each move it makes (`RetiredModelMove`: organization, prompt, from, to, at). The next run of this job sends one "your prompts were moved" event per organization (milestone `-1`), listing each prompt and its new model, and marks those moves notified. This is the notice that matters most: the prompts now answer differently and cost differently.

```ts
| { type: "modelLifecycleNotice"; data: {
    noticeId: string;           // "<orgId>-<date>"
    organization: { id: number; name: string };
    recipients: string[];       // OWNER + ADMIN
    models: {
      vendor: string; name: string; displayName: string;
      status: "deprecated" | "retired";
      date: string; previousDate?: string; daysLeft: number;
      replacement?: { name: string; displayName: string };
      prompts: { id: number; name: string; projectId: number; movedTo?: string }[];
    }[];
    stage: string;
  } }
```

### 5. Log retention (no worker)

The text and the metrics of a run are columns of the same row in ClickHouse `logs`. A **column TTL** clears text after 90 days and leaves the row:

```sql
ALTER TABLE {{DB_NAME}}.logs
    MODIFY COLUMN in String TTL toDateTime(timestamp) + INTERVAL 90 DAY,
    MODIFY COLUMN out String TTL toDateTime(timestamp) + INTERVAL 90 DAY,
    MODIFY COLUMN description Nullable(String) TTL toDateTime(timestamp) + INTERVAL 90 DAY,
    ...;
```

The same applies to the text columns of `trace_spans` (`input`, `output`, `tool_args`, `tool_result`, `tool_error`) and to any other column that holds prompt or customer content (placeholder values, `memory_key`). The builder lists them from the current schema. The existing data is cleared by `MATERIALIZE TTL`, which rewrites old partitions once and can take a while on a large table. ClickHouse applies TTL during merges, so the work is spread out and needs no job.

`tokens_*`, `cost`, `response_ms`, `model`, `vendor`, ids and timestamps are untouched, so every dashboard query keeps working over the full history. The logs list shows a row older than 90 days with "content expired" instead of empty input and output.

90 days is a constant in the migration. A per-organization setting is a non-goal: a TTL is per table, and making it per organization would mean a worker that rewrites rows, which this design avoids.

## Delivery order

Independent pull requests, each shippable on its own:

1. **Log retention:** ClickHouse migration and the "content expired" label. Needs no worker, so it can go first.
2. **Scheduler and expired-invites job,** with `WORKER_MODE`, the lease table and signal handling.
3. **Error kinds:** the `error_kind` column, classification in the providers, logging of pre-flight refusals.
4. **Error watchdog,** with incidents, cursor and `orgAlert` webhook.
5. **Model retirement notices,** with `ModelNotice`, move records and `modelLifecycleNotice` webhook.

An n8n flow that turns `orgAlert` and `modelLifecycleNotice` into email is needed for 4 and 5 to reach anyone. It is outside this repository.

## Decisions to confirm

- **Only `source = api` failures alert.** Playground and testcase failures are seen by their author.
- **System organization incidents go to `ADMIN_EMAIL`.**
- **Retention is 90 days, for every organization.**
- **The admin endpoint stays one release** after the job replaces it.

## Left to the builder

- The exact vendor error codes behind each `error_kind`, per provider.
- The list of content columns for the TTL.
- Where `WORKER_MODE=only` starts in `server.ts` versus a separate `worker.ts` entry point.
- Log format of job runs.
