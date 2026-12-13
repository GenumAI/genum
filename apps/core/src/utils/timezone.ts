import { z } from "zod";

/**
 * Calendar days are the viewer's, not the server's.
 *
 * Runs are stored as UTC instants, which is right. But "today" and "Dec 13" only mean
 * something in a time zone: grouped by UTC day, a run at 00:30 in Berlin lands on the previous
 * day, and the dashboard shows nothing for "today" until 01:00. So every query that buckets by
 * day takes the viewer's IANA zone, which the browser knows and sends.
 */
export const DEFAULT_TIME_ZONE = "UTC";

/**
 * Checked here because ClickHouse refuses an unknown zone with BAD_ARGUMENTS, which would
 * surface as a 500. Node's ICU and ClickHouse's tzdata both follow IANA.
 */
export function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

export const timeZoneSchema = z
	.string()
	.max(64)
	.refine(isValidTimeZone, { message: "Unknown time zone" });

/** The calendar day of an instant in a zone, as `YYYY-MM-DD`. */
export function dayInTimeZone(date: Date, timeZone: string): string {
	// en-CA formats as YYYY-MM-DD.
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(date);
}

/** Every calendar day from `from`'s day to `to`'s day, both included, in a zone. */
export function daysInTimeZone(from: Date, to: Date, timeZone: string): string[] {
	const first = dayInTimeZone(from, timeZone);
	const last = dayInTimeZone(to, timeZone);
	const days: string[] = [];
	// The day strings are plain calendar dates now; stepping them in UTC has no DST to skip.
	const cursor = new Date(`${first}T00:00:00Z`);
	const end = new Date(`${last}T00:00:00Z`);
	while (cursor <= end) {
		days.push(cursor.toISOString().slice(0, 10));
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}
	return days;
}
