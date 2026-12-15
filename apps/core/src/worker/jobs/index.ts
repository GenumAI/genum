import { db } from "@/database/db";
import type { Job } from "../types";
import { expiredInvites } from "./expired-invites";
import { createFailureAlertsJob, type FailureAlertsDeps } from "./failure-alerts";
import { logRetention } from "./log-retention";
import { createModelLifecycleJob } from "./model-lifecycle";

/**
 * The registered jobs. `failureAlerts` overrides the failure-alerts deps, for the wiring test.
 * The watcher reads the list through a closure, so it sees the final list, itself included.
 */
export function buildJobs(failureAlerts: Partial<Omit<FailureAlertsDeps, "watched">> = {}): Job[] {
	const list: Job[] = [
		expiredInvites,
		createFailureAlertsJob({
			watched: () => list,
			fullQuotaNoticeActive: (orgId, now) =>
				db.organization.isFullQuotaNoticeActive(orgId, now),
			...failureAlerts,
		}),
		createModelLifecycleJob(),
		logRetention,
	];
	return list;
}

export const jobs: Job[] = buildJobs();
