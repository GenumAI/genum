# Scheduler and expired-invites job — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Core runs periodic jobs itself, each slot once across all replicas. It shuts down cleanly on SIGTERM, and webhook posts can no longer hang. The first job deletes expired invites hourly, the work the external n8n cron does today.

**Architecture:**
- `apps/core/src/worker/` holds the job registry, a `setTimeout`-chain runner and one file per job.
- One Postgres row per job (`WorkerJob`) is claimed per slot with one conditional `UPDATE`.
- `server.ts` starts the runner after the HTTP server listens, and stops both on SIGTERM/SIGINT.

**Tech Stack:** TypeScript, Express, Prisma 7 (`@prisma/adapter-pg`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-background-worker-design.md`, sections 1 (Scheduler) and 2 (Job: expired invites).

## Global Constraints

- Prisma models live in `apps/core/prisma/models/*.prisma`. Add `WorkerJob` in a new `apps/core/prisma/models/worker.prisma`, with exactly the spec's fields:
  - `name String @id`
  - `slot DateTime?`
  - `lockedBy String?`
  - `lockedUntil DateTime?`
  - `lastRunAt DateTime?`
  - `lastStatus String?` (`ok | error | timeout`)
  - `lastError String?`
  - `lastMs Int?`
- Migration: `apps/core/prisma/migrations/<timestamp>_add_worker_job/migration.sql`, named like the existing ones.
- No new dependency. No cron library.
- `WORKER_MODE` in `apps/core/src/env.ts`: `z.enum(["inline", "off"]).default("inline")`. Tests either run with it `off` or never start the runner.
- A job never crashes the process. Every throw is caught, logged and recorded.
- `DELETE /auth/expired-invites` stays for one more release. Do not touch the router or the controller.
- Tests via `pnpm turbo run test:run --filter=core`; type-check via `pnpm turbo run type-check --filter=core`. Format touched files with Biome. Run ESLint from `apps/core` on touched files.
- Never `user.delete`. No new relation on `model User`.

## Review Focus

1. **Two replicas wake in the same slot.** Exactly one runs it: the claim `UPDATE` returns 1 row for one replica and 0 for the other. Test this against a real Postgres, not only mocks.
2. **A replica dies mid-run.** Its `lockedUntil` expires after `timeoutMs`, and a later slot is claimable. The same slot is not re-run, because `slot < $slot` fails.
3. **A job hangs past `timeoutMs`.** It is aborted through its `signal` and recorded as `timeout`. The next wake still happens.
4. **SIGTERM during a run.** No new run starts. The running job gets 10 s, then the process exits with code 0. The HTTP server stops accepting connections.
5. **The webhook URL never answers.** `send()` fails after 10 s instead of hanging its caller.

---

### Task 1: `WorkerJob` and the slot claim

**Files:**
- Create: `apps/core/prisma/models/worker.prisma`.
- Create: `apps/core/prisma/migrations/<timestamp>_add_worker_job/migration.sql`.
- Create: `apps/core/src/database/repositories/WorkerJobsRepository.ts`. Register it in `apps/core/src/database/db.ts` as `db.workerJobs`, following the other repositories.
- Test: `apps/core/src/database/repositories/WorkerJobsRepository.test.ts`.

**Interfaces (produces):**
```ts
ensure(name: string): Promise<void>                    // INSERT … ON CONFLICT DO NOTHING
claim(name: string, slot: Date, me: string, timeoutMs: number): Promise<boolean>   // true = this replica runs the slot
finish(name: string, me: string, result: { status: "ok" | "error" | "timeout"; ms: number; error?: string }): Promise<void>
// finish sets lastRunAt = now(), lastStatus, lastMs, lastError (null on ok, truncated to 2000 chars),
// and clears lockedBy/lockedUntil only WHERE "lockedBy" = me.
```
`claim` is the spec's `UPDATE`, run through `$executeRaw`. It returns `count === 1`.

- [ ] **Step 1:** Write failing unit tests with mocked Prisma, in the existing repository-test style:
  - `claim` sends the spec's `UPDATE` with name, slot, replica id and timeout;
  - `claim` returns true on 1 and false on 0;
  - `finish` only clears its own lock.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the model and the migration SQL by hand. Run `pnpm --filter core db:generate`. Implement the repository.
- [ ] **Step 4:** Verify against a real Postgres. Start a throwaway `postgres:16` container on a free port and run `prisma migrate deploy` against it. Then run `prisma migrate diff --from-migrations … --to-schema …`; expected: no difference.

  With a scratch script outside the repo:
  - `ensure` twice;
  - two concurrent `claim(name, slot, "a"|"b", 60000)` calls return exactly one true;
  - a second `claim` for the same slot returns false, even after `finish`;
  - a claim for the next slot returns true.

  Stop the container. Paste the output into the report.
- [ ] **Step 5:** Run the full suite and type-check. Expected: PASS. Commit: `feat(worker): add the WorkerJob table and claim each slot once across replicas`.

### Task 2: Runner and registry

**Files:**
- Create: `apps/core/src/worker/types.ts`, `apps/core/src/worker/runner.ts` and `apps/core/src/worker/jobs/index.ts` (the registry, empty for now).
- Modify: `apps/core/src/env.ts` (`WORKER_MODE`).
- Test: `apps/core/src/worker/runner.test.ts`.

**Interfaces (produces):**
```ts
export type Job = {
	name: string;
	everyMs: number;        // how often the runner wakes for it
	slotMs?: number;        // slot length, default everyMs; a daily job is everyMs = 1h, slotMs = 24h
	timeoutMs: number;
	run(ctx: { signal: AbortSignal; slot: Date }): Promise<void>;
};
export function slotFor(now: Date, slotMs: number): Date;   // epoch-aligned floor (UTC)
export function startWorker(jobs: Job[], deps?: { repo; now?; random?; log? }): { stop(graceMs?: number): Promise<void> };
```

Runner rules (spec):
- Each job runs on its own `setTimeout` chain, never `setInterval`. The first wake comes after a random 0–30 s.
- On wake:
  - `ensure`, then `claim(name, slotFor(now, slotMs ?? everyMs), me, timeoutMs)`;
  - if the claim wins, run the job with an `AbortController`;
  - at `timeoutMs`, abort and record `timeout`; a throw records `error`, success records `ok`;
  - always schedule the next wake.
- `me` = `${os.hostname()}:${process.pid}`.
- One log line per run: `[worker] job=<name> slot=<iso> status=<ok|error|timeout> ms=<n>`, plus `error=<message>` on error.
- `stop(graceMs = 10000)` clears pending timers, so no new run starts. It waits up to `graceMs` for running jobs, then aborts them and resolves.

- [ ] **Step 1:** Write failing tests with fake timers and a mocked repo:
  - `slotFor` floors to the hour and to the UTC day;
  - a job runs only when `claim` returns true;
  - a throwing job is recorded as `error` and runs again on the next wake;
  - a hanging job is aborted at `timeoutMs`, recorded as `timeout`, and its `signal.aborted` is true;
  - runs of one job never overlap;
  - `stop()` prevents further runs, and resolves within grace while a job hangs.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the suite and type-check. Expected: PASS. Commit: `feat(worker): run registered jobs on a setTimeout chain with timeouts and a stop`.

### Task 3: Shutdown and webhook timeouts

**Files:**
- Modify: `apps/core/src/server.ts`:
  - keep the `http.Server` that `app.listen` returns;
  - after it listens, start the worker when `env.WORKER_MODE === "inline"`.
- Create: `apps/core/src/worker/shutdown.ts`, holding the signal handling as `installShutdown(server, worker, exit = process.exit)` so it can be tested:
  - on `SIGTERM`/`SIGINT`: `server.close()`, then `await worker.stop(10_000)`, then exit with 0;
  - a second signal exits at once.
- Modify: `apps/core/src/services/webhooks/webhooks.ts`:
  - `send(payload, opts?: { signal?: AbortSignal })` posts with `timeout: 10_000` and the signal;
  - public helpers pass an optional signal through;
  - nothing else in their behaviour changes.
- Test: `apps/core/src/services/webhooks/webhooks.test.ts` and a test of `installShutdown`.

- [ ] **Step 1:** Write failing tests:
  - the webhook post carries `timeout: 10000` and the given `signal`;
  - one SIGTERM closes the server, stops the worker with 10000 and exits with 0;
  - a second signal exits immediately.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the suite and type-check. Expected: PASS. Commit: `feat(core): stop cleanly on SIGTERM and time out webhook posts after 10 s`.

### Task 4: Job `expired-invites`

**Files:**
- Create: `apps/core/src/worker/jobs/expired-invites.ts`:
  - `{ name: "expired-invites", everyMs: 3_600_000, timeoutMs: 60_000 }`;
  - `run` calls `db.organization.deleteExpiredInvites()` and logs the count.
- Modify: `apps/core/src/worker/jobs/index.ts` to register it.
- Test: `apps/core/src/worker/jobs/expired-invites.test.ts`.

- [ ] **Step 1:** Write a failing test: `run` calls `deleteExpiredInvites` once, and the job is registered with the values above.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the suite and type-check. Expected: PASS. Commit: `feat(worker): delete expired invites hourly from core`.

### Task 5: PR

- [ ] Push the branch, named `feat/background-scheduler`.
- [ ] Open a ready-for-review PR (never draft, never merge) with the `creating-pull-requests` skill. The body must:
  - flag the new table under `## Migration`: Docker applies it on start; non-Docker deployments run `prisma migrate deploy`;
  - say that `DELETE /auth/expired-invites` and the n8n flow stay for one release and are then removed;
  - say that `WORKER_MODE=off` disables the jobs.
