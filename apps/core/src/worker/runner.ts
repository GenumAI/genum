import os from "node:os";
import { db } from "@/database/db";
import type { WorkerJobsRepository } from "@/database/repositories/WorkerJobsRepository";
import type { Job } from "./types";

const FIRST_WAKE_MAX_MS = 30_000;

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
	const controllers = new Set<AbortController>();

	const schedule = (job: Job, delayMs: number) => {
		if (stopped) return;
		const timer = setTimeout(() => {
			timers.delete(timer);
			const tick = wake(job).finally(() => {
				inflight.delete(tick);
				schedule(job, job.everyMs);
			});
			inflight.add(tick);
		}, delayMs);
		timers.add(timer);
	};

	/** Runs the job once; never rejects. */
	const wake = async (job: Job): Promise<void> => {
		try {
			await ensureAndRun(job);
		} catch (e) {
			log(`[worker] job=${job.name} error=${messageOf(e)}`);
		}
	};

	const ensureAndRun = async (job: Job): Promise<void> => {
		await repo.ensure(job.name);
		const slot = slotFor(now(), job.slotMs ?? job.everyMs);
		if (!(await repo.claim(job.name, slot, me, job.timeoutMs))) return;

		const controller = new AbortController();
		controllers.add(controller);
		const started = Date.now();
		let status = "ok" as "ok" | "error" | "timeout";
		let error: string | undefined;
		let timer: NodeJS.Timeout | undefined;
		try {
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					status = "timeout";
					controller.abort();
					reject(new Error(`timed out after ${job.timeoutMs}ms`));
				}, job.timeoutMs);
			});
			const running = Promise.resolve().then(() =>
				job.run({ signal: controller.signal, slot }),
			);
			// a job that outlives its timeout must not raise an unhandled rejection later
			running.catch(() => {});
			await Promise.race([running, timeout]);
		} catch (e) {
			if ((status as string) !== "timeout") status = "error";
			error = messageOf(e);
		} finally {
			clearTimeout(timer);
			controllers.delete(controller);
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

	return {
		async stop(graceMs = 10_000) {
			stopped = true;
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
			if (inflight.size === 0) return;
			let graceTimer: NodeJS.Timeout | undefined;
			const grace = new Promise<void>((resolve) => {
				graceTimer = setTimeout(resolve, graceMs);
			});
			await Promise.race([Promise.allSettled([...inflight]), grace]);
			clearTimeout(graceTimer);
			for (const controller of controllers) controller.abort();
		},
	};
}
