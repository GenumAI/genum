/**
 * When content expires. A property of a row's age and the retention history, never of the
 * row's content: an expired String reads back as '', exactly like a run with empty output.
 */

const DAY_MS = 86_400_000;

type Epoch = { days: number | null; effectiveAt: Date };

/**
 * The instant before which a row's content may have been deleted, or null if no epoch ever
 * had retention on. Each epoch with `days` set covers [effectiveAt, end), where end is the
 * next epoch's effectiveAt or `now`; at its end it had wiped everything older than
 * `end - days`. The answer is the latest such mark, so a shorter earlier period keeps its
 * mark after the value grows again (90 -> 30 -> 90) or is removed.
 *
 * `epochs` must be in ascending order (LogRetentionRepository.list).
 */
export function contentExpiredBefore(epochs: Epoch[], now: Date): Date | null {
	let best: number | null = null;
	for (let i = 0; i < epochs.length; i++) {
		const days = epochs[i].days;
		if (days === null) continue;
		const end = i + 1 < epochs.length ? epochs[i + 1].effectiveAt : now;
		const mark = end.getTime() - days * DAY_MS;
		if (best === null || mark > best) best = mark;
	}
	return best === null ? null : new Date(best);
}
