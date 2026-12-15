import type { QuotaCharge } from "@/database/repositories/OrganizationRepository";
import type { QuotaNoticeData } from "@/services/webhooks/webhooks";

/** What the decision needs: a charge result, or the quota row (a superset). */
export type QuotaState = Pick<
	QuotaCharge,
	"organizationId" | "balance" | "grantedAmount" | "grantedAt" | "notifiedLevel"
>;

export const QUOTA_NOTICE_MESSAGE: Record<80 | 100, string> = {
	80: "Your organization has used 80% of its Genum quota. Runs keep using the Genum key until the quota is spent. Connect your own provider key to keep running prompts after that.",
	100: "Your organization's Genum quota is used up. Runs on the Genum key have stopped. Connect your own provider key to keep running prompts.",
};

/**
 * The notice due now, if any: the level reached (100 once the balance is 0, 80 once 80 % of
 * the grant is used) when it is above the level already sent for this grant. Only the highest
 * is due, so a charge past both thresholds sends only the 100 % notice. No grant (0, negative
 * or not a number) means no notices.
 */
export function dueLevel(state: QuotaState): 80 | 100 | null {
	if (!(state.grantedAmount > 0)) return null;
	const reached =
		state.balance <= 0 ? 100 : 1 - state.balance / state.grantedAmount >= 0.8 ? 80 : null;
	return reached !== null && reached > state.notifiedLevel ? reached : null;
}

export function quotaNoticeId(orgId: number, level: 80 | 100, grantedAt: Date): string {
	return `${orgId}-${level}-${grantedAt.toISOString()}`;
}

export function buildQuotaNotice(
	state: QuotaState,
	level: 80 | 100,
	organization: { id: number; name: string },
	recipients: string[],
	stage: string,
): QuotaNoticeData {
	return {
		noticeId: quotaNoticeId(state.organizationId, level, state.grantedAt),
		level,
		organization,
		recipients,
		granted: state.grantedAmount,
		remaining: state.balance,
		message: QUOTA_NOTICE_MESSAGE[level],
		stage,
	};
}
