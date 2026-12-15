import { db } from "@/database/db";
import { env } from "@/env";
import { webhooks } from "@/services/webhooks/webhooks";
import { liveRecipients } from "@/worker/jobs/failure-alerts/routing";
import { buildQuotaNotice, dueLevel, quotaNoticeId, type QuotaState } from "./notices";

export type QuotaNoticeDeps = {
	deliver?: typeof webhooks.quotaNotice;
	now?: () => Date;
	log?: (line: string) => void;
};

/**
 * `noticeId`s being sent by this process. Several runs finishing together see the same due
 * level; one posts, the rest return. Across processes a duplicate is possible and harmless:
 * the consumer drops a repeated `noticeId`.
 */
const inFlight = new Set<string>();

/**
 * Send the quota notice the state makes due, if any, to the organization's live OWNER and
 * ADMIN members, and record it only once it was delivered (or had nobody to go to). A failed
 * delivery records nothing, so the next charge (or, at 0, the next run attempt) resends the
 * same `noticeId`. Never rejects. Resolves to what happened, for tests and the log line.
 */
export async function sendQuotaNoticeIfDue(
	state: QuotaState,
	deps: QuotaNoticeDeps = {},
): Promise<"none" | "in-flight" | "gone" | "sent" | "no-recipients" | "failed"> {
	const deliver = deps.deliver ?? ((data) => webhooks.quotaNotice(data));
	const now = deps.now ?? (() => new Date());
	const log = deps.log ?? ((line: string) => console.log(line));

	try {
		// Runs after every charge: no database call unless a notice is due.
		const level = dueLevel(state);
		if (level === null) return "none";

		const id = quotaNoticeId(state.organizationId, level, state.grantedAt);
		if (inFlight.has(id)) return "in-flight";
		inFlight.add(id);
		try {
			const audience = await db.organization.getAlertAudience(state.organizationId);
			if (!audience) return "gone";

			const recipients = liveRecipients(audience.emails);
			const organization = { id: audience.id, name: audience.name };
			if (recipients.length === 0) {
				log(`[quota] notice ${id} has no live recipients`);
				await db.organization.recordQuotaNotice(
					state.organizationId,
					level,
					state.grantedAt,
					now(),
				);
				return "no-recipients";
			}

			const ok = await deliver(
				buildQuotaNotice(state, level, organization, recipients, env.NODE_ENV),
			);
			if (!ok) {
				log(`[quota] notice ${id} not delivered, will retry`);
				return "failed";
			}
			await db.organization.recordQuotaNotice(
				state.organizationId,
				level,
				state.grantedAt,
				now(),
			);
			log(`[quota] notice ${id} sent to ${recipients.length} recipient(s)`);
			return "sent";
		} finally {
			inFlight.delete(id);
		}
	} catch (error) {
		console.error("[quota] notice failed:", error);
		return "failed";
	}
}

/**
 * Fire-and-forget for request paths: the notice must never slow or fail a run. Null (no
 * quota row, or nothing charged) does nothing.
 */
export function noticeQuotaInBackground(state: QuotaState | null): void {
	if (!state) return;
	void sendQuotaNoticeIfDue(state);
}
