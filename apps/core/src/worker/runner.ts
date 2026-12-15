import os from "node:os";
import { db } from "@/database/db";
import type { WorkerJobsRepository } from "@/database/repositories/WorkerJobsRepository";
import type { Job } from "./types";

const FIRST_WAKE_MAX_MS = 30_000;
/** Each later wake lands this much after its everyMs boundary, so replicas do not all hit at once. */
const WAKE_JITTER_MAX_MS = 30_000;
/** How long stop() waits for finish records after aborting, at most. */
const FINISH_WAIT_MAX_MS = 2_000;

export type WorkerDeps = {
	repo?: Pick<WorkerJobsRepository, "ensure" | "claim" | "finish">;
	now?: () => Date;
	random?: () => number;
	log?: (line: string) => void;
};

/** Epoch-aligned floor (UTC) of `now` to a multiple of `slotMs`. */
export function slotFor(now: Date, slotMs: number): Date {
	return new Date(Math.floor(now.getTime() / slotMs) * slotMs);
}

function messageOf(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function sleep(ms: number): { done: Promise<void>; cancel(): void } {
	let timer: NodeJS.Timeout | undefined;
	const done = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, ms);
	});
	return { done, cancel: () => clearTimeout(timer) };
}

export function startWorker(
	jobs: Job[],
	deps: WorkerDeps = {},
): { stop(graceMs?: number): Promise<void> } {
	const repo = deps.repo ?? db.workerJobs;
	const now = deps.now ?? (() => new Date());
	const random = deps.random ?? Math.random;
	const log = deps.log ?? ((line: string) => console.log(line));
	const me = `${os.hostname()}:${process.pid}`;

	let stopped = false;
	const timers = new Set<NodeJS.Timeout>();
	const inflight = new Set<Promise<void>>();
	/** Ends a running job's race now, recorded as timeout; one per run in progress. */
	const aborters = new Set<(reason: string) => void>();
	/** Each job's latest run, which may outlive its timeout if it ignores its signal. */
	const lastRun = new Map<string, { settled: boolean }>();

	const schedule = (job: Job, delayMs: number) => {
		if (stopped) return;
		const timer = setTimeout(() => {
			timers.delete(timer);
			const tick = wake(job).finally(() => {
				inflight.delete(tick);
				schedule(job, nextWakeDelay(job));
			});
			inflight.add(tick);
		}, delayMs);
		timers.add(timer);
	};

	/**
	 * Delay to the next everyMs boundary from epoch plus jitter. Counting from the boundary
	 * rather than from when the run finished keeps run time from piling up as drift; the
	 * next wake is still only scheduled after this one returns, so runs never overlap.
	 */
	const nextWakeDelay = (job: Job): number => {
		const t = now().getTime();
		const boundary = (Math.floor(t / job.everyMs) + 1) * job.everyMs;
		return boundary - t + Math.floor(random() * WAKE_JITTER_MAX_MS);
	};

	/** Runs the job once; never rejects. */
	const wake = async (job: Job): Promise<void> => {
		const slot = slotFor(now(), job.slotMs ?? job.everyMs);
		try {
			await ensureAndRun(job, slot);
		} catch (e) {
			log(
				`[worker] job=${job.name} slot=${slot.toISOString()} status=error error=${messageOf(e)}`,
			);
		}
	};

	const ensureAndRun = async (job: Job, slot: Date): Promise<void> => {
		if (lastRun.get(job.name)?.settled === false) {
			log(
				`[worker] job=${job.name} slot=${slot.toISOString()} status=skipped reason=previous-run-still-running`,
			);
			return;
		}
		await repo.ensure(job.name);
		if (!(await repo.claim(job.name, slot, me, job.timeoutMs))) return;

		const controller = new AbortController();
		const started = Date.now();
		let status = "ok" as "ok" | "error" | "timeout";
		let error: string | undefined;
		let timer: NodeJS.Timeout | undefined;
		let endRace!: (reason: string) => void;
		const abort = (reason: string) => {
			clearTimeout(timer);
			status = "timeout";
			// end the race before aborting, so a job that rejects on abort cannot win it
			endRace(reason);
			controller.abort();
		};
		aborters.add(abort);
		try {
			const aborted = new Promise<never>((_, reject) => {
				endRace = (reason) => reject(new Error(reason));
			});
			timer = setTimeout(() => abort(`timed out after ${job.timeoutMs}ms`), job.timeoutMs);
			const running = Promise.resolve().then(() =>
				job.run({ signal: controller.signal, slot }),
			);
			const tracked = { settled: false };
			lastRun.set(job.name, tracked);
			// a job that outlives its timeout must not raise an unhandled rejection later
			const settle = () => {
				tracked.settled = true;
			};
			running.then(settle, settle);
			await Promise.race([running, aborted]);
		} catch (e) {
			if ((status as string) !== "timeout") status = "error";
			error = messageOf(e);
		} finally {
			clearTimeout(timer);
			aborters.delete(abort);
		}

		const ms = Date.now() - started;
		const tookOver = !(await repo.finish(job.name, me, { status, ms, error }));
		let line = `[worker] job=${job.name} slot=${slot.toISOString()} status=${status} ms=${ms}`;
		if (status === "error") line += ` error=${error}`;
		log(line);
		if (tookOver) {
			log(
				`[worker] job=${job.name} slot=${slot.toISOString()} finished after its lock was taken over`,
			);
		}
	};

	for (const job of jobs) schedule(job, Math.floor(random() * FIRST_WAKE_MAX_MS));

	/** Waits for every wake in progress, or until `ms` passes; leaves no timer behind. */
	const settleWithin = async (ms: number) => {
		const wait = sleep(ms);
		await Promise.race([Promise.allSettled([...inflight]), wait.done]);
		wait.cancel();
	};

	return {
		/**
		 * Stop waking, give running jobs most of `graceMs`, then abort them (recorded as
		 * timeout) and use the rest, at most 2 s, to let their finish records land.
		 */
		async stop(graceMs = 10_000) {
			stopped = true;
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
			if (inflight.size === 0) return;
			const finishWait = Math.min(FINISH_WAIT_MAX_MS, Math.floor(graceMs / 4));
			await settleWithin(graceMs - finishWait);
			if (inflight.size === 0) return;
			for (const abort of [...aborters]) abort("aborted by shutdown");
			await settleWithin(finishWait);
		},
	};
}
