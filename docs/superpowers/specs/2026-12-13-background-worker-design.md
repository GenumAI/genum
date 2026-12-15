# Background worker, failure alerts, model shutdowns and log retention — Design

**Status:** design, revision 2, after a builder check, two adversarial reviews and an industry survey. Awaiting approval.
**Date:** 2026-12-14

## Why

On 2026-12-11 OpenAI shut down GPT-5 mini and five other models. OpenAI had announced it on 2026-06-11. Customer prompts on those models failed for two days, rockIT's own mail categorizers among them. Nobody was warned. Nobody noticed until a person did. The registry knew the date and showed it in the model selector, but nothing acted on it.

The fix (v1.13.3) moved 76 drafts and 43 productive commits to replacements. Review then showed the move itself degraded some prompts' settings, which is the risk the product owner raised about migrations in general.

This design closes five gaps:

1. **Core has no background process.** Periodic work runs outside it. Expired invites are deleted by an external cron calling `DELETE /auth/expired-invites`. That is an external dependency in the cloud, and it is simply absent on self-hosted and local instances.
2. **Nobody is told when runs start failing.**
3. **Nobody is told before a model is shut down.** The operator is not reminded to act either.
4. **Moving a prompt to a replacement model can silently change its behaviour,** and nobody sees what changed before it ships.
5. **Run logs keep prompt input and output forever,** including customers' email text.

## Goals

- One mechanism for periodic work, inside core, that behaves the same in cloud, self-hosted and `pnpm dev`, with no external scheduler.
- Organization owners and admins hear when their runs keep failing, at a bounded rate, and hear when it stops.
- Problems only Genum can fix (Genum's own provider keys, Genum's system prompts) go to Genum's operator, once, and not to every affected organization.
- Organizations with prompts on a model hear about its shutdown 30, 14, 7 and 1 days ahead, on the day, and afterwards with the list of what was moved.
- The operator is reminded to ship the model's retirement before and after the date, until no prompt is left on it.
- A prompt is moved to a replacement only by a human-shipped release. Before that release, the operator sees exactly what will change in every prompt's settings and price. The move keeps the author's intent where the new model allows it.
- Organizations whose Genum quota runs low hear at 80% and at 100%, with "connect your own keys".
- An operator can choose to drop run text after N days. Metrics are always kept.

## Non-goals

- **Sending email from core.** Core posts webhook events, as it already does for invites, feedback and account closure (`services/webhooks/webhooks.ts`). An external webhook consumer delivers them. The webhook is also an integration point. SMTP in core may come later.
- **Controlling provider budgets.** A vendor's billing is outside our control. We can only notice its errors.
- **Automatic, date-driven migration.** See Approaches.
- **Per-organization migration choice or staged proposals in the UI** (options D and E below). Possible later. Nothing here blocks them.
- **In-app notifications, per-organization retention, health probes of Genum's keys.**

## Anti-goals

- **Alert spam.** An email per error, or one transient 429 among 10,000 successes opening an incident, gets the whole channel filtered. That is worse than silence, because people would believe they are covered.
- **Duplicate notices after a restart, a deploy, or two replicas.**
- **A worker that slows the API.**
- **Deleting data by accident.** Retention removes text only, never metrics. It is off unless an operator turns it on, and shrinking it is loud.
- **Changing a prompt's behaviour without anyone seeing it first.**

## How the industry does it

These findings were checked against vendor docs in December 2026.

- **Vendors announce and then hard-fail; they do not move customers.** OpenAI gives 6 months' notice for GA models and emails active users. After the date, requests fail. Anthropic gives at least 60 days and returns `404` after. AWS Bedrock has an Active → Legacy → EOL cycle with 6 months of Legacy; "migration will not happen automatically".
- **Azure OpenAI is the exception.** It auto-upgrades, but it is the customer who chooses, per deployment: upgrade as soon as a new default exists, upgrade at retirement, or never (fail).
- **Gateways notify, they do not migrate.** LiteLLM emails key owners 30 days and 1 day before a retirement, only if the model had traffic in the last 30 days, and states "LiteLLM does not switch models for you". Vercel AI Gateway offers admin-defined rewrite rules.
- **Alerting.** Alertmanager defaults are `group_wait` 30 s, `group_interval` 5 m, `repeat_interval` 4 h, with resolve notices. Datadog caps re-notifications and changes the message on repeats. Grafana uses a pending period and "keep firing for" to absorb flapping.
- **Retention.** Payloads are kept briefly and metrics long. Datadog LLM Observability keeps spans 15 days and metrics 15 months. LangSmith keeps 14 days, extendable to 400. Langfuse keeps everything by default, with per-project retention configurable down to 3 days.
- **Quota.** Vercel notifies at 50%, 75% and 100%.

The choices below follow the vendors and LiteLLM: notify early, migrate only by a human decision.

## Approaches

### Where periodic work runs

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | In-process scheduler in core, one Postgres row per job claiming each time slot | No new infrastructure or container. Works in `pnpm dev` unchanged. Jobs share the API's event loop, so they must stay light. Every job here is a few queries and a webhook. |
| B | Separate worker process from the same image | Isolates jobs from the API, but every self-hosted operator gains a container, and a developer must remember to start it locally. |
| C | A Postgres queue library (pg-boss, graphile-worker) | Retries and cron for free, but a dependency and its own tables for four periodic jobs. Worth revisiting when heavy background work appears. |

### How prompts leave a shut-down model

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Manual.** The operator ships `.retired(date, replacement)`, and the deploy's seed moves the prompts. This design adds notices, operator reminders, a config-diff dry run and a corrected mapping. | A human sees the change before it ships. The cost is a step someone can forget; the reminders close that gap. Self-hosted instances move only when they upgrade. |
| B | Date-driven: on `retiresOn` the worker moves the prompts itself | Nothing is forgotten. But vendors move dates: we would migrate early for nothing. And nobody reviews the change. |
| C | Runtime alias: a retired model is silently served by its replacement | Stored settings stop matching the model that serves. Cost and logs go to the wrong model. Not auditable. Rejected. |
| D | Per-organization choice, as Azure does per deployment | The customer decides. Two code paths. A good next step. |
| E | From T-30, a per-prompt proposal (target, settings diff, price) that the organization accepts or changes. Whatever is still pending is applied at the operator's release. | Least surprise for customers, but needs UI. A good next step. |

**Why A.** The product owner's concern was that a migration changes settings in ways nobody intended. Review confirmed the concern: see "Moving prompts" below. The danger, though, sits in the mapping, not in who triggers it. B runs the same mapping with nobody looking. A keeps a human in front of it. The mapping is fixed here, and the dry run shows every change.

## Design

### 1. Scheduler

`apps/core/src/worker/`: registry, runner, one file per job.

```ts
type Job = {
  name: string;          // stable id
  everyMs: number;       // how often the runner wakes up for it
  timeoutMs: number;
  run(ctx: { signal: AbortSignal; slot: Date }): Promise<void>;
};
```

**Claiming a slot, not a lease.**
- Time is cut into slots of `everyMs`. A replica runs a job only if it wins the job's current slot:

  ```sql
  UPDATE "WorkerJob"
     SET "slot" = $slot, "lockedBy" = $me, "lockedUntil" = now() + $timeout
   WHERE name = $job
     AND ("slot" IS NULL OR "slot" < $slot)
     AND ("lockedUntil" IS NULL OR "lockedUntil" < now())
  ```

  It runs through `$executeRaw`. The row is created on start with `INSERT … ON CONFLICT DO NOTHING`.
- With N replicas, each slot runs once, not N times. A plain lease would let replica B take the job as soon as A released it, which means N runs per interval.
- A daily job is "wake hourly, slot = the UTC day", so no cron library is needed.

```prisma
model WorkerJob {
  name        String    @id
  slot        DateTime?
  lockedBy    String?
  lockedUntil DateTime?
  lastRunAt   DateTime?
  lastStatus  String?   // ok | error | timeout
  lastError   String?
  lastMs      Int?
}
```

**Runner rules:**
- A `setTimeout` chain, never `setInterval`, so runs cannot stack. The first run is delayed by a random 0–30 s.
- A job's `signal` is passed to every outbound call. Webhook posts get an axios `timeout` (10 s) and the signal; today they have no timeout at all. ClickHouse queries get the signal too. A run that exceeds `timeoutMs` is recorded as `timeout`.
- A job that throws is logged and recorded. It never crashes the process.
- On `SIGTERM`/`SIGINT`, no new run starts. The current run gets 10 s, then the process exits. Core has no signal handling today; this adds it for the HTTP server too.
- `WORKER_MODE=inline|off`: `inline` is the default, `off` is for tests and for an operator who wants no jobs. A separate worker process is a later step (Approaches, B).
- **The worker watches itself.** The failure-alert job also checks `WorkerJob.lastRunAt`. If any job is more than 3 intervals late, the operator is told once.

### 2. Job: expired invites

`expired-invites`, hourly, calls `db.organization.deleteExpiredInvites()`.

`DELETE /auth/expired-invites` stays for one release, so the external cron keeps working through the upgrade. It is then removed, together with the cron. The release notes say so.

### 3. Recording failures so they can be routed

The failure alerts read ClickHouse `logs`. Today those rows cannot say what kind of failure it was, or whose key was used, and some failures are not logged at all.

**New columns** (ClickHouse migration):
- `error_kind LowCardinality(String)`, set where the error is caught.
- `key_owner LowCardinality(String)`: `genum`, `org` or `custom`, set from where the key came. That is the system key (`getSystemApiKey`), the organization's own key, or a custom provider's key.

The key's origin is used, not `quotaUsed`: on self-hosted, the fallback to the system key reports `quotaUsed: false` (`AccessService.ts:90`).

| `error_kind` | Meaning |
|---|---|
| `model_retired` | refused: the registry marks the model retired |
| `model_disabled` | refused: the organization disabled the model |
| `no_provider_key` | refused: no key for the vendor (the organization has none, and its Genum quota is spent) |
| `provider_billing` | the vendor says the key's account is out of credit or over budget |
| `provider_auth` | the vendor rejects the key |
| `provider_model_gone` | the vendor says the model does not exist |
| `rate_limited` | vendor 429 |
| `provider_error` | any other vendor error |
| `other` | everything else |

Rows written before the migration read as `other`. Which vendor codes map to which kind is left to the builder (see the end).

**Refusals get logged.** Runs refused before the vendor is called throw before the `try` that logs errors, so ClickHouse never sees them. That covers the retired-model, disabled-model and no-key refusals in `resolvePromptRun`, and `getSystemApiKey` (`AccessService.ts:60`). A failure-alert job reading logs alone would have missed the 2026-12-11 outage entirely. These refusals are now logged with `log_lvl = ERROR` and their kind.

### 4. Job: failure alerts

`failure-alerts`, every 5 minutes.

**Where an alert goes.** By who can fix it, not by whose log row it is:

| Condition | Incident key | Recipient |
|---|---|---|
| `key_owner = genum` and kind is `provider_billing`, `provider_auth` or `provider_model_gone` | `(genum, vendor, kind)`: **one** incident across all organizations | operator |
| run of a Genum system prompt (system organization) | `(system, vendor, kind)` | operator |
| everything else, `source = api` only | `(organization, vendor, kind)` | the organization's OWNER and ADMIN |

- While a Genum-key incident for a vendor is open, organization incidents of the same vendor and kind are not notified. Otherwise every organization on the Genum quota would be told about Genum's problem.
- **Playground and testcase failures are not alerted.** The person who caused them sees them.
- The mail integration runs through API keys in the customer's organization (`apiv1.controller.ts`), so its failures are `source = api` in that organization. That is correct.
- **Operator address:** new env `OPS_ALERT_EMAIL`. When it is unset, operator incidents are only logged. The system organization's one member is `SYSTEM_USER`, and `ADMIN_EMAIL` defaults to `admin@admin.com`; neither is a mailbox.
- **Organization recipients** are OWNER and ADMIN members, minus closed accounts. Those are tombstoned, not deleted, so they are filtered with `isTombstoneEmail` (`erasure/tombstone.ts`).

**Each run:**
1. Query ClickHouse statelessly over a **10-minute sliding window**, `now − 10 min` to `now`. Group by `(orgId, source, key_owner, vendor, error_kind)`, with error and success counts, the distinct prompt ids (up to 10) and one sample `description`. There is no cursor to persist. Overlapping windows plus incident state make a row counted twice harmless. Writers stamp `timestamp` with their own clock and insert synchronously (`write.ts`), so small clock skew between replicas is absorbed by the window.
2. **A group opens or extends an incident only above a threshold:** at least 5 errors and at least 20% of the group's runs, or at least 3 errors and no success at all. One 429 among thousands of successes is not an incident.
3. Notify:
   - `opened` at once;
   - `reminder` once a day while errors continue, at most 7 times, then nothing until the incident resolves;
   - `resolved` once no qualifying window has been seen for 30 minutes.

   After resolution, the next failure opens a new incident.

```prisma
model AlertIncident {
  id             Int       @id @default(autoincrement())
  scope          String    // "org" | "genum" | "system"
  organizationId Int?      // null for genum/system
  vendor         String
  kind           String
  status         String    // open | resolved
  firstSeenAt    DateTime
  lastErrorAt    DateTime
  errorCount     Int
  lastNotifiedAt DateTime?
  notifyCount    Int       @default(0)
  resolvedAt     DateTime?
  organization   Organization? @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  @@index([scope, organizationId, vendor, kind, status])
}
```

**Delivery:**
- State is written only after the webhook succeeds. An unset `WEBHOOK_URL` counts as not delivered: `webhooks.send` returns silently today, and that must not read as "sent".
- A failed webhook is retried on the next run, for up to 24 hours, then dropped and logged.
- If the process dies between the post and the write, the event is sent again. Every event carries `alertId = "<incidentId>-<notifyCount>"`. **The webhook consumer must drop a repeated `alertId`.** That is required, not optional.

**Load.** `logs` is ordered by `(orgId, project_id, timestamp)`, so a cross-organization time window scans the current month's partition. The builder measures this on a production-sized table. If it is too slow, add a minmax skip index on `timestamp`, or a small `log_errors` table fed by a materialized view.

```ts
| { type: "orgAlert"; data: {
    alertId: string;
    event: "opened" | "reminder" | "resolved";
    scope: "org" | "genum" | "system";
    organization?: { id: number; name: string };
    recipients: string[];
    vendor: string; kind: ErrorKind;
    firstSeenAt: string; lastErrorAt: string;
    errorCount: number; successCount: number;   // in the latest window
    prompts: { id: number; name: string; projectId: number }[];  // ≤ 10
    sample: string;      // one error message, ≤ 500 chars, never prompt input
    stage: string;
  } }
```

### 5. Genum quota notices

No polling: the threshold is crossed at the moment of a charge.

- **`chargeQuota` becomes atomic.** Today it reads the balance and then writes the new one (`OrganizationRepository.ts:343`), so concurrent runs lose charges. It becomes one `UPDATE "OrganizationQuota" SET balance = GREATEST(balance - $x, 0) … RETURNING balance` that also returns the old balance.
- **The starting grants become shared constants.** Today they are private fields of `OrganizationRepository` (`PRIVATE_ORG_QUOTA = 5`, `SHARED_ORG_QUOTA = 0`). They move to `src/constants/quota.ts` as `NEW_PERSONAL_ORG_QUOTA_USD = 5` and `NEW_SHARED_ORG_QUOTA_USD = 0`, the amount a new user's personal organization (or a new shared one) is given. Creating an organization sets both `balance` and `grantedAmount` from them.
- **`OrganizationQuota` gains `grantedAmount Float`, `grantedAt DateTime` and `notifiedLevel Int @default(0)`** (0, 80 or 100). `grantedAmount` is what the organization has to spend since its last top-up, and `grantedAt` is when that top-up happened.
- **Top-ups are recognised by a Postgres trigger, not by code.** Quota is raised by hand in the database today, and that must keep working without remembering a second column. A `BEFORE UPDATE` trigger on `OrganizationQuota` does this: when `NEW.balance > OLD.balance`, it sets `grantedAmount = NEW.balance`, `grantedAt = now()` and `notifiedLevel = 0`. It fires for any writer, whether code, `psql` or Prisma Studio. A charge only lowers the balance, so the trigger leaves it alone.
- **Backfill.** We do not know what existing organizations were originally given. The migration sets:
  - personal organizations: `grantedAmount = GREATEST(5, balance)`, so the default grant, or the current balance where it is higher (an organization raised by hand to $50);
  - shared organizations: `grantedAmount = balance`;
  - all: `grantedAt = updatedAt`.

  The `5` is a literal in the SQL, because Prisma migrations are static. A test asserts that it equals `NEW_PERSONAL_ORG_QUOTA_USD`, so the two cannot drift. A personal organization with $0.50 of $5 left is therefore already past 80%, and its next charge sends the notice. That is correct.
- **Used share** = `1 − balance / grantedAmount`. An organization with `grantedAmount = 0` (a shared one never topped up) gets no quota notices, because it never runs on the Genum key.
- After a charge, if the used share crossed 80% or 100% and `notifiedLevel` is below that level, a `quotaNotice` event goes to OWNER and ADMIN, and `notifiedLevel` is set.
- The 100% notice says what happens next ("runs on the Genum key stop; connect your own key"). The `no_provider_key` failures that follow are not alerted separately while the 100% notice is less than 7 days old.

```ts
| { type: "quotaNotice"; data: {
    noticeId: string;              // "<orgId>-<level>-<grantedAt>"
    level: 80 | 100;
    organization: { id: number; name: string };
    recipients: string[];
    granted: number; remaining: number;
    stage: string;
  } }
```

### 6. Model shutdowns

#### 6a. Notices to organizations: job `model-lifecycle`, daily

- For each registry model whose `retiresOn` is 30, 14, 7 or 1 days away, or today, find the organizations with a prompt on it: a draft or a productive commit. Each organization gets **one** event that day, listing every model due.
- **Only the latest milestone that is due is sent.** A model announced 10 days out gets the 7-day notice and no catch-up.
- **A moved date restarts the milestones,** because the date is part of the key.
- **Wording on the day:** "the vendor shuts this down today". A `deprecated` model still runs in Genum until the operator ships `.retired(...)`.

```prisma
model ModelNotice {
  organizationId Int
  vendor         String
  modelName      String
  date           String    // the date this notice announced
  milestone      Int       // days before; 0 = the day; -1 = prompts moved
  sentAt         DateTime  @default(now())
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  @@id([organizationId, vendor, modelName, date, milestone])
}
```

**"Your prompts were moved."** The seed's migration records each move in `RetiredModelMove` (organization, prompt, draft or commit, from, to, settings diff, at). It is unique on (prompt, from, to, target), so concurrent seeds cannot double-record. The next run of this job sends one event per organization with the list and the settings that changed, then marks the moves as notified. **The v1.13.3 moves are not backfilled** (product decision).

```ts
| { type: "modelLifecycleNotice"; data: {
    noticeId: string;            // "<orgId>-<day>"
    organization: { id: number; name: string };
    recipients: string[];
    models: {
      vendor: string; name: string; displayName: string;
      status: "deprecated" | "retired"; date: string; daysLeft: number;
      replacement?: { name: string; displayName: string };
      prompts: { id: number; name: string; projectId: number;
                 movedTo?: string; changed?: string[] }[];   // ≤ 50, then a count
    }[];
    stage: string;
  } }
```

#### 6b. Reminders to the operator, in the same job

To `OPS_ALERT_EMAIL`:
- 7 days before `retiresOn`: "X shuts down in 7 days. N prompts in M organizations are on it. Ship `.retired(...)` with a replacement."
- From the date onwards, **daily while any prompt is still on the model**: "X shut down on D. N prompts still on it."
- **At once, when `provider_model_gone` errors appear for a model the registry still calls current or deprecated.** The vendor has shut it down, maybe earlier than announced. This works whichever way the vendor moves the date.

#### 6c. Moving prompts: the seed migration, corrected

The trigger stays a release with `.retired(date, replacement)`, which the deploy's seed applies (`seed/retired-models.ts`, v1.13.3). Review found these faults in how it changes settings. They are fixed before the next shutdown.

`validateAndSanitizeConfig` was written to repair a config, not to translate one between models. The migration gets its own translation step:

| Today | Fixed |
|---|---|
| A number out of the new range resets to the default. For `max_tokens` that is the maximum, so the author's output cap disappears. | Clamp to the nearest bound. |
| An enum value the new model lacks resets to the default (`gemini-3-flash-preview` defaults to reasoning `high`). | Take the nearest allowed level in the source model's order, e.g. `minimal` becomes `low`. |
| A non-reasoning prompt moved to a reasoning model gets the default effort (`medium` or `high`). | The lowest effort the target offers (`none` if allowed, else `low`). |
| Parameters the target lacks vanish silently. | Still dropped, but recorded in the diff and in the move record. |
| Replacement may be a lower tier: `gpt-5-pro` ($15/$120) and `o3-pro` to `gpt-6.1-sol` ($2/$10). | The registry refuses, at test time, a replacement whose input or output price is below a third of the source's, or a `preview` model, unless the entry is marked `allowDowngrade`. |
| Ignores organization-level disabled models; the prompt moves onto a model its organization blocks. | That prompt is not moved. It is listed in the dry run and in the operator reminder. |
| Draft update and commit are separate writes; two replicas starting together can both commit. | Each prompt's moves happen in one transaction. The migration runs under a Postgres advisory lock (`pg_try_advisory_xact_lock` inside one transaction per prompt), and the existence of a newer commit on the target is re-checked inside it. |
| A replacement that is itself retired strands the prompt. | Follow the chain to the first non-retired model, and refuse a cycle at test time. |

**Out of scope, listed in the dry run:** custom-provider models (never retired by the registry), branches other than master, and testcases whose `expectedOutput` came from the old model.

**Dry run with the diff.** `report:retired-models` already exists. It now prints, per prompt and per draft or commit:
- the target model;
- each setting dropped, clamped or remapped (e.g. `temperature: 0.2 → (dropped)`, `reasoning_effort: — → none`, `max_tokens: 100000 → 32768`);
- the price change per 1M tokens, input and output;
- the prompts that will **not** move, and why.

That printout is what the operator reads before shipping the release. It is where the configuration conflicts become visible.

### 7. Log retention

Off by default.

- **`LOG_CONTENT_RETENTION_DAYS`**, integer 7–3650, unset meaning keep forever. Core refuses to start with a value outside that range.
- **Applied by a worker job (`log-retention`, daily), not at startup.** ClickHouse migrations are static SQL, so the env value cannot live in one. And `MODIFY COLUMN … TTL` starts a background rewrite of every part (`materialize_ttl_after_modify=1`), which must not be queued again on every boot by every replica.
- The job reads each content column's current TTL from `system.columns` and alters only on a difference. It sets the TTL with `MODIFY COLUMN <name> TTL …`, without restating the type, because the types differ between tables.
- **Columns:** `logs.in`, `out`, `description`, `memory_key`, the placeholder values; and `trace_spans.input`, `output`, `tool_args`, `tool_result`, `tool_error`. The builder confirms the list against the current schema.
- **Shrinking is loud and final.** Lowering the value deletes text that is not coming back; `REMOVE TTL` restores nothing. The job logs a warning naming the old and new values and how many rows are affected, and the release notes and `.env.example` say so.
- Metrics columns (`tokens_*`, `cost_*`, `response_ms`, `model`, `vendor`, ids, `timestamp`) are never touched. The dashboard keeps its full history.
- **"Content expired" in the UI** is derived from the row's age and a stored retention epoch (the value and when it took effect). An expired column reads back as `''`, which is indistinguishable from a genuinely empty output.
- **Content search** (`where.builder.ts`) cannot match expired rows. The logs page says so when retention is on.

## Delivery order

Independent pull requests:

1. **Migration mapping fix and diff in the dry run** (section 6c). It needs no worker, protects the next shutdown, and should land first.
2. **Scheduler and expired-invites job:** section 1, `WorkerJob`, signal handling, webhook timeouts.
3. **Failure recording:** `error_kind`, `key_owner`, logging of refusals.
4. **Failure alerts:** section 4, and `OPS_ALERT_EMAIL`.
5. **Model notices and operator reminders:** section 6a/6b, `ModelNotice`, `RetiredModelMove`.
6. **Quota:** atomic charge, `grantedAmount`, notices.
7. **Log retention:** section 7.

**Outside this repository:** webhook consumers that turn `orgAlert`, `quotaNotice` and `modelLifecycleNotice` into email and drop repeated ids.

## Follow-ups from the v1.13.3 move, not part of this design

- Some prompts were moved with degraded settings. Check them by hand:
  - productive commits 146 and 846 (`gpt-4.1-nano`): temperature and `max_tokens` dropped, reasoning on;
  - drafts 785 (`gpt-4.1-nano`) and 1132 (`gpt-5-pro`, tier drop);
  - Gemini drafts 172, 270 and 492: reasoning now `high`.
- OpenAI named `gpt-6.2-sol` and `gpt-6.1-terra` as successors for the 2026-12-11 models. Neither is in the registry. Add them if they are available, and revisit the flagship replacements.

## Decided in discussion

- Emails go out as webhooks, delivered by an external webhook consumer.
- Prompts are moved by a human-shipped release (A). D and E are possible later.
- Alerts are routed by key owner. Problems on Genum's key go to the operator once.
- Quota notices at 80% and 100%, measured against `grantedAmount`. A Postgres trigger keeps that column in step with manual top-ups. It is backfilled as `GREATEST(5, balance)` for personal organizations and `balance` for shared ones, and the starting grant is a shared constant.
- Retention is set by an env value, 7–3650, off by default.
- No notice is sent after the fact for the v1.13.3 moves.

## Calls made in this design (check while reading)

- Only `source = api` failures alert organizations.
- Alert threshold: ≥ 5 errors and ≥ 20% in 10 minutes, or ≥ 3 errors with no success. Daily reminders, at most 7. Resolved after 30 minutes quiet.
- Operator address `OPS_ALERT_EMAIL`. When it is unset, operator alerts are only logged.
- Tier guard: a replacement priced below a third of the source, or a preview model, needs `allowDowngrade`.
- `DELETE /auth/expired-invites` is kept for one release.

## Left to the builder

- The vendor error codes behind each `error_kind`, per provider.
- The exact list of content columns for retention.
- Whether the failure-alert query needs an index or a materialized view, measured on a production-sized table.
- The log format for job runs.
