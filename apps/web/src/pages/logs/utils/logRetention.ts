import type { LogRetention } from "@/types/logs";

/** Shown on the add-testcase button of an expired run, reached by a direct link. */
export const CONTENT_EXPIRED_TOOLTIP =
	"Input and output of this run may have been deleted under the log retention setting. Metrics are kept.";

/** What replaces an editor whose content the retention setting deleted. */
export function contentExpiredText(retention: LogRetention | null): string {
	return retention?.days != null
		? `Content expired: deleted after ${retention.days} days by the log retention setting.`
		: "Content expired: deleted by the log retention setting.";
}
