/**
 * The viewer's IANA time zone, e.g. `Europe/Berlin`.
 *
 * Sent with every request the server buckets by calendar day, so that "today" on a chart is
 * the viewer's today and not the server's UTC one. UTC when the browser does not say.
 */
export function getBrowserTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
}
