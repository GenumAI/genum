/**
 * The worker watching itself: a job whose last run is more than three of its intervals old
 * has stopped running, and only the operator can find out why. Pure.
 */

import type { Job } from "../../types";
import { SAMPLE_MAX_CHARS } from "./limits";
import type { Observation } from "./routing";

export const LATE_FACTOR = 3;
export const WORKER_VENDOR = "worker";
export const WORKER_LATE_KIND = "worker_late";

export type LateJob = { name: string; lastRunAt: Date; intervalMs: number };

/**
 * Judged by the slot, not the wake-up interval: a daily job wakes hourly but runs once a
 * day. A job that never ran has no baseline yet; a row for a job no longer registered is
 * history; and `self` cannot report its own silence, since it would have to be running.
 */
export function findLateJobs(
	rows: { name: string; lastRunAt: Date | null }[],
	schedule: Pick<Job, "name" | "everyMs" | "slotMs">[],
	now: Date,
	self: string,
): LateJob[] {
	const byName = new Map(schedule.map((j) => [j.name, j]));
	const late: LateJob[] = [];
	for (const row of rows) {
		const job = byName.get(row.name);
		if (!job || row.name === self || row.lastRunAt === null) continue;
		const intervalMs = job.slotMs ?? job.everyMs;
		if (now.getTime() - row.lastRunAt.getTime() > LATE_FACTOR * intervalMs) {
			late.push({ name: row.name, lastRunAt: row.lastRunAt, intervalMs });
		}
	}
	return late;
}

/** One incident for all late jobs (decision 4); the sample lists them. */
export function workerObservation(late: LateJob[], now: Date): Observation {
	const sample = late
		.map(
			(j) =>
				`${j.name} last ran ${j.lastRunAt.toISOString()}, every ${Math.round(j.intervalMs / 60_000)} min`,
		)
		.join("; ")
		.slice(0, SAMPLE_MAX_CHARS);
	return {
		key: {
			scope: "system",
			organizationId: null,
			vendor: WORKER_VENDOR,
			kind: WORKER_LATE_KIND,
		},
		errors: late.length,
		successes: 0,
		promptIds: [],
		sample,
		lastErrorAt: late.length ? now : null,
		qualifies: late.length > 0,
	};
}
