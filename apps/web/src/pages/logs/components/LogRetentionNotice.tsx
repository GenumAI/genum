import { ClockCounterClockwise } from "@phosphor-icons/react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import type { LogRetention } from "@/types/logs";

/**
 * Says that older runs show metrics only. Search runs over `in`/`out`, so it cannot match
 * deleted content either, and the notice says that too.
 */
export function LogRetentionNotice({ retention }: { retention: LogRetention | null }) {
	if (!retention) return null;
	if (retention.days === null && retention.contentExpiredBefore === null) return null;

	const text =
		retention.days !== null
			? `Log content is kept for ${retention.days} days. Older runs show metrics only, and search does not match their input or output.`
			: `Log content of runs before ${new Date(retention.contentExpiredBefore as string).toLocaleDateString()} was deleted under an earlier retention setting. Search does not match it.`;

	return (
		<Alert className="bg-muted/40 text-muted-foreground [&>svg]:text-muted-foreground">
			<ClockCounterClockwise className="h-4 w-4" />
			<AlertDescription>{text}</AlertDescription>
		</Alert>
	);
}
