import { beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/database/db";
import { expiredInvites } from "./expired-invites";
import { jobs } from "./index";

// `jobs` also registers failure-alerts, whose imports read env and open the ClickHouse client.
vi.mock("@/env", () => ({ env: {} }));
vi.mock("@/services/logger/client", () => ({
	clickhouseClient: { query: vi.fn() },
	CLICKHOUSE_TABLES: { LOGS: "logs" },
}));

vi.mock("@/database/db", () => ({
	db: {
		organization: {
			deleteExpiredInvites: vi.fn(),
		},
	},
}));

const deleteExpiredInvites = vi.mocked(db.organization.deleteExpiredInvites);

describe("expired-invites job", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("is registered hourly with a 60 s timeout", () => {
		expect(expiredInvites).toMatchObject({
			name: "expired-invites",
			everyMs: 3_600_000,
			timeoutMs: 60_000,
		});
		expect(jobs).toContain(expiredInvites);
	});

	it("calls deleteExpiredInvites once and logs the count", async () => {
		deleteExpiredInvites.mockResolvedValue(4);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		await expiredInvites.run({ signal: new AbortController().signal, slot: new Date() });

		expect(deleteExpiredInvites).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith("[worker] expired-invites deleted=4");
		log.mockRestore();
	});
});
