import type { Job } from "../types";
import { expiredInvites } from "./expired-invites";
import { createFailureAlertsJob } from "./failure-alerts";

// A closure over `jobs`, so the watcher sees the final list, itself included.
const failureAlerts = createFailureAlertsJob({ watched: () => jobs });

export const jobs: Job[] = [expiredInvites, failureAlerts];
