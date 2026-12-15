import { ClockCounterClockwise } from "@phosphor-icons/react";

import { formatUserLocalDateTime } from "@/lib/formatUserLocalDateTime";
import type { LogRetention } from "@/types/logs";

const DAY_MS = 86_400_000;

/**
 * Says how far back the list above it goes. The lists only return runs from
 * `contentExpiredBefore` on, which is `now - days` unless a shorter setting once deleted
 * more (shortened, then raised or removed): then the list starts later than `days` implies
 * and the notice names that start instead. A day of slack absorbs clock skew and a cached
 * response, so the ordinary case never reads as the exceptional one.
 */
/** Whether the lists start later than `days` alone implies. */
function startsLate(retention: LogRetention, shownFrom: Date): boolean {
	if (retention.days === null) return true;
	return shownFrom.getTime() > Date.now() - retention.days * DAY_MS + DAY_MS;
}

export function LogRetentionNotice({ retention }: { retention: LogRetention | null }) {
	if (!retention?.contentExpiredBefore) return null;

	const shownFrom = new Date(retention.contentExpiredBefore);

	const text = [
		retention.days !== null ? `Logs are kept for ${retention.days} days.` : null,
		startsLate(retention, shownFrom)
			? `Logs are shown from ${formatUserLocalDateTime(shownFrom)}.`
			: null,
	]
		.filter(Boolean)
		.join(" ");

	return (
		<p className="flex items-center gap-2 text-sm text-muted-foreground">
			<ClockCounterClockwise className="h-4 w-4 shrink-0" />
			{text}
		</p>
	);
}
