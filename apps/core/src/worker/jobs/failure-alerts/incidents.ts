/**
 * The incident state machine: given an open incident and what the current window saw,
 * which event (if any) is owed. Pure; the job does the writing.
 */

import type { AlertIncident } from "@/prisma";

/** Resolve after this long without a qualifying window. */
export const QUIET_MS = 1_800_000;
export const REMINDER_EVERY_MS = 86_400_000;
export const MAX_REMINDERS = 7;
/** A failed delivery is retried this long after the event fell due, then dropped. */
export const RETRY_FOR_MS = 86_400_000;

export type AlertEvent = "opened" | "reminder" | "resolved";

export type IncidentState = Pick<
	AlertIncident,
	"id" | "kind" | "firstSeenAt" | "lastErrorAt" | "lastNotifiedAt" | "notifyCount"
>;

export type Policy = { reminders: boolean; announceResolve: boolean };

export type Pending = { event: AlertEvent; dueAt: Date } | { event: "close" } | null;

/** Worker lateness is told once (decision 4): no reminders, and it closes silently. */
export function policyFor(kind: string): Policy {
	return kind === "worker_late"
		? { reminders: false, announceResolve: false }
		: { reminders: true, announceResolve: true };
}

/**
 * `dueAt` is when the event fell due, not now, so a retry keeps its original deadline and
 * `isExpired` drops it 24 h after that whatever happened in between.
 */
export function pendingEvent(
	i: IncidentState,
	now: Date,
	qualifiesNow: boolean,
	policy: Policy,
): Pending {
	const t = now.getTime();
	const quiet = !qualifiesNow && t - i.lastErrorAt.getTime() >= QUIET_MS;

	if (quiet) {
		// Nobody was told it opened (decision 5), or this kind is never announced as over:
		// a "resolved" would be news about something the reader never heard of. An opened
		// event dropped after 24 h never reaches here: the job closes that incident on drop.
		if (i.notifyCount === 0 || !policy.announceResolve) return { event: "close" };
		return { event: "resolved", dueAt: new Date(i.lastErrorAt.getTime() + QUIET_MS) };
	}

	if (i.notifyCount === 0) return { event: "opened", dueAt: i.firstSeenAt };

	// notifyCount counts the opened event too, so reminders sent so far are notifyCount - 1.
	const lastNotified = (i.lastNotifiedAt ?? i.firstSeenAt).getTime();
	if (
		policy.reminders &&
		qualifiesNow &&
		i.notifyCount - 1 < MAX_REMINDERS &&
		t - lastNotified >= REMINDER_EVERY_MS
	) {
		return { event: "reminder", dueAt: new Date(lastNotified + REMINDER_EVERY_MS) };
	}

	return null;
}

export function isExpired(dueAt: Date, now: Date): boolean {
	return now.getTime() - dueAt.getTime() > RETRY_FOR_MS;
}

/** `<id>-<n>`, n being the notifyCount once this event is recorded. A retry reuses it. */
export function alertIdFor(i: Pick<AlertIncident, "id" | "notifyCount">): string {
	return `${i.id}-${i.notifyCount + 1}`;
}
