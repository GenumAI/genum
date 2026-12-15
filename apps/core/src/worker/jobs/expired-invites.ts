import { db } from "@/database/db";
import type { Job } from "../types";

export const expiredInvites: Job = {
	name: "expired-invites",
	everyMs: 3_600_000,
	timeoutMs: 60_000,
	async run() {
		const deleted = await db.organization.deleteExpiredInvites();
		console.log(`[worker] expired-invites deleted=${deleted}`);
	},
};
