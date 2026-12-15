import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ NODE_ENV: "test", WEBHOOK_URL: "https://hooks.test/genum" }));
vi.mock("@/env", () => ({ env }));
vi.mock("@/database/db", () => ({
	db: { organization: { getAlertAudience: vi.fn(), recordQuotaNotice: vi.fn() } },
}));

import { db } from "@/database/db";
import type { QuotaNoticeData } from "@/services/webhooks/webhooks";
import type { QuotaState } from "./notices";
import { RETRY_COOLDOWN_MS, sendQuotaNoticeIfDue } from "./send";

const grantedAt = new Date("2026-12-19T09:00:00.000Z");
const START = new Date("2026-12-20T10:00:00.000Z").getTime();
const DAY = 24 * 60 * 60 * 1000;
// The retry cooldown is per process and outlives a test; each test starts a day after the
// last so a failure in one never holds back the next.
let NOW = new Date(START);
const audience = vi.mocked(db.organization.getAlertAudience);
const record = vi.mocked(db.organization.recordQuotaNotice);

const state = (over: Partial<QuotaState> = {}): QuotaState => ({
	organizationId: 4,
	balance: 0.5,
	grantedAmount: 5,
	grantedAt,
	notifiedLevel: 0,
	...over,
});

let deliver: ReturnType<typeof vi.fn<(data: QuotaNoticeData) => Promise<boolean>>>;
let log: ReturnType<typeof vi.fn<(line: string) => void>>;
const deps = () => ({ deliver, log, now: () => NOW });
const advance = (ms: number) => {
	NOW = new Date(NOW.getTime() + ms);
};

describe("sendQuotaNoticeIfDue", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		advance(DAY);
		env.WEBHOOK_URL = "https://hooks.test/genum";
		deliver = vi.fn<(data: QuotaNoticeData) => Promise<boolean>>().mockResolvedValue(true);
		log = vi.fn();
		audience.mockResolvedValue({
			id: 4,
			name: "Acme",
			emails: ["o@acme.io", "erased-7@erased.invalid", "o@acme.io"],
		});
		record.mockResolvedValue(true);
	});

	it("does nothing below 80%", async () => {
		expect(await sendQuotaNoticeIfDue(state({ balance: 2 }), deps())).toBe("none");
		expect(audience).not.toHaveBeenCalled();
		expect(deliver).not.toHaveBeenCalled();
	});

	it("sends the 80% notice to live owners and admins and records it", async () => {
		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("sent");

		expect(deliver).toHaveBeenCalledTimes(1);
		expect(deliver.mock.calls[0][0]).toMatchObject({
			noticeId: `4-80-${grantedAt.toISOString()}`,
			level: 80,
			organization: { id: 4, name: "Acme" },
			recipients: ["o@acme.io"],
			granted: 5,
			remaining: 0.5,
			stage: "test",
		});
		expect(record).toHaveBeenCalledWith(4, 80, grantedAt, NOW);
	});

	it("leaves the level unwritten when delivery fails", async () => {
		deliver.mockResolvedValue(false);

		expect(await sendQuotaNoticeIfDue(state({ balance: 0 }), deps())).toBe("failed");
		expect(record).not.toHaveBeenCalled();
		expect(log.mock.calls.some(([l]) => l.includes("not delivered"))).toBe(true);
	});

	it("never rejects", async () => {
		audience.mockRejectedValue(new Error("db down"));
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(sendQuotaNoticeIfDue(state(), deps())).resolves.toBe("failed");
		expect(spy).toHaveBeenCalled();
		spy.mockRestore();
	});

	it("collapses concurrent sends of one notice", async () => {
		let land: (ok: boolean) => void = () => {};
		deliver.mockImplementationOnce(() => new Promise<boolean>((r) => (land = r)));

		const first = sendQuotaNoticeIfDue(state(), deps());
		const second = sendQuotaNoticeIfDue(state(), deps());
		expect(await second).toBe("in-flight");
		await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
		land(false);
		expect(await first).toBe("failed");

		advance(RETRY_COOLDOWN_MS);
		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("sent");
		expect(deliver).toHaveBeenCalledTimes(2);
	});

	it("records a notice nobody can receive", async () => {
		audience.mockResolvedValue({ id: 4, name: "Acme", emails: ["erased-7@erased.invalid"] });

		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("no-recipients");
		expect(deliver).not.toHaveBeenCalled();
		expect(record).toHaveBeenCalledWith(4, 80, grantedAt, NOW);
		expect(log.mock.calls.some(([l]) => l.includes("no live recipients"))).toBe(true);
	});

	it("skips an organization that is gone", async () => {
		audience.mockResolvedValue(null);

		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("gone");
		expect(deliver).not.toHaveBeenCalled();
		expect(record).not.toHaveBeenCalled();
	});

	it("backs off a notice the webhook did not take, then tries again", async () => {
		deliver.mockResolvedValue(false);
		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("failed");
		expect(deliver).toHaveBeenCalledTimes(1);

		advance(RETRY_COOLDOWN_MS - 1);
		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("backing-off");
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(audience).toHaveBeenCalledTimes(1);

		advance(1);
		deliver.mockResolvedValue(true);
		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("sent");
		expect(deliver).toHaveBeenCalledTimes(2);
	});

	it("backs off per notice, not per organization", async () => {
		deliver.mockResolvedValue(false);
		expect(await sendQuotaNoticeIfDue(state(), deps())).toBe("failed");

		deliver.mockResolvedValue(true);
		expect(await sendQuotaNoticeIfDue(state({ balance: 0 }), deps())).toBe("sent");
		expect(deliver.mock.calls[1][0]).toMatchObject({ level: 100 });
	});

	it("does not touch the database without a webhook to post to", async () => {
		env.WEBHOOK_URL = "";

		expect(await sendQuotaNoticeIfDue(state({ balance: 0 }), deps())).toBe("no-webhook");
		expect(audience).not.toHaveBeenCalled();
		expect(record).not.toHaveBeenCalled();
		expect(deliver).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});
});
