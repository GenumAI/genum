/**
 * What the logs API says about LOG_CONTENT_RETENTION_DAYS: the current setting, and per row
 * whether its content may have been deleted. Postgres-only on purpose; the ClickHouse logger
 * knows nothing of it.
 *
 * `content_expired` is derived from a row's age and the epoch history, never from its
 * content: an expired String reads back as '', exactly like a run with genuinely empty
 * output, so looking at the text cannot tell the two apart.
 */

import { db } from "@/database/db";
import { contentExpiredBefore } from "./expiry";

export type LogRetentionView = {
	/** The latest epoch's value; null = keep forever. */
	days: number | null;
	/** When the latest epoch took effect. */
	since: Date;
	/** Rows older than this may have lost their content; null if retention was never on. */
	contentExpiredBefore: Date | null;
};

export type WithExpiry<T> = T & { content_expired: boolean };

export async function getLogRetention(
	now: Date = new Date(),
): Promise<{ view: LogRetentionView | null; isExpired(ts: Date | undefined): boolean }> {
	const epochs = await db.logRetention.list();
	const latest = epochs.at(-1);
	if (!latest) return { view: null, isExpired: () => false };

	const before = contentExpiredBefore(epochs, now);
	return {
		view: { days: latest.days, since: latest.effectiveAt, contentExpiredBefore: before },
		isExpired: (ts) => before !== null && ts !== undefined && ts.getTime() < before.getTime(),
	};
}
