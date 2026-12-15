/**
 * When a model's shutdown is worth telling an organization about. Pure, and in UTC days
 * counted from the job's slot (its UTC midnight), never from the wall clock: the runner
 * starts a little after midnight, and local time would move the day.
 */

import type { ModelLifecycle } from "@/ai/models/builder";

/** Days before the shutdown date; 0 is the day itself. */
export const MILESTONES = [30, 14, 7, 1, 0] as const;
/** The milestone a "your prompts were moved" notice is recorded under. */
export const MOVED_MILESTONE = -1;
/** A milestone missed by a run that did not happen is still sent this many days late. */
export const GRACE_DAYS = 1;
export const PROMPTS_PER_MODEL = 50;
/** An undelivered move is retried for 48 h, then dropped. */
export const MOVE_DROP_MS = 172_800_000;

const DAY_MS = 86_400_000;

export function utcDay(slot: Date): string {
	return slot.toISOString().slice(0, 10);
}

/** Whole UTC days from the slot's day to `date` (YYYY-MM-DD); negative once it has passed. */
export function daysUntil(date: string, slot: Date): number {
	return Math.round(
		(Date.parse(`${date}T00:00:00Z`) - Date.parse(`${utcDay(slot)}T00:00:00Z`)) / DAY_MS,
	);
}

export function lifecycleDate(l: ModelLifecycle): string {
	return l.status === "deprecated" ? l.retiresOn : l.retiredOn;
}

/**
 * The smallest milestone at or after `daysLeft`, if it is at most GRACE_DAYS late; else null.
 * Only the latest due milestone is ever sent: a model announced 10 days out gets nothing until
 * day 7, and a job that was down for two days does not catch up on what it missed.
 */
export function dueMilestone(daysLeft: number): number | null {
	let due: number | null = null;
	for (const m of MILESTONES) if (m >= daysLeft) due = m;
	if (due === null) return null;
	return due - daysLeft <= GRACE_DAYS ? due : null;
}
