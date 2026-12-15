import { describe, expect, it } from "vitest";
import {
	buildQuotaNotice,
	dueLevel,
	QUOTA_NOTICE_MESSAGE,
	quotaNoticeId,
	type QuotaState,
} from "./notices";

const grantedAt = new Date("2026-12-19T09:00:00.000Z");
const state = (over: Partial<QuotaState> = {}): QuotaState => ({
	organizationId: 4,
	balance: 5,
	grantedAmount: 5,
	grantedAt,
	notifiedLevel: 0,
	...over,
});

describe("dueLevel", () => {
	it.each([
		[{ balance: 1.01 }, null],
		[{ balance: 1.0 }, 80],
		[{ balance: 0.5 }, 80],
		[{ balance: 0 }, 100],
		[{ balance: 0.5, notifiedLevel: 80 }, null],
		[{ balance: 0, notifiedLevel: 80 }, 100],
		[{ balance: 0, notifiedLevel: 100 }, null],
		[{ grantedAmount: 50, balance: 9.99 }, 80],
		[{ grantedAmount: 50, balance: 10.01 }, null],
	] as [Partial<QuotaState>, 80 | 100 | null][])("%o -> %s", (over, expected) => {
		expect(dueLevel(state(over))).toBe(expected);
	});

	it("one charge past both thresholds is only the 100% notice", () => {
		// The charge took the balance from 4 to 0: the state after it is all that is judged.
		expect(dueLevel(state({ balance: 0, notifiedLevel: 0 }))).toBe(100);
	});

	it("no notice without a grant", () => {
		expect(dueLevel(state({ grantedAmount: 0, balance: 0 }))).toBeNull();
		expect(dueLevel(state({ grantedAmount: Number.NaN, balance: 0 }))).toBeNull();
		expect(dueLevel(state({ grantedAmount: -1, balance: -1 }))).toBeNull();
	});
});

describe("quota notice", () => {
	it("noticeId is org, level and grant time", () => {
		expect(quotaNoticeId(4, 100, new Date("2026-12-19T09:00:00.000Z"))).toBe(
			"4-100-2026-12-19T09:00:00.000Z",
		);
	});

	it("the 100% notice tells them to connect a key", () => {
		const notice = buildQuotaNotice(
			state({ balance: 0 }),
			100,
			{ id: 4, name: "Acme" },
			["o@acme.io"],
			"production",
		);

		expect(notice.message).toBe(QUOTA_NOTICE_MESSAGE[100]);
		expect(notice.message).toContain("Runs on the Genum key have stopped");
		expect(notice.message).toContain("Connect your own provider key");
		expect(notice).toEqual({
			noticeId: "4-100-2026-12-19T09:00:00.000Z",
			level: 100,
			organization: { id: 4, name: "Acme" },
			recipients: ["o@acme.io"],
			granted: 5,
			remaining: 0,
			message: QUOTA_NOTICE_MESSAGE[100],
			stage: "production",
		});
	});

	it("the 80% copy is verbatim", () => {
		expect(QUOTA_NOTICE_MESSAGE[80]).toBe(
			"Your organization has used 80% of its Genum quota. Runs keep using the Genum key until the quota is spent. Connect your own provider key to keep running prompts after that.",
		);
		expect(QUOTA_NOTICE_MESSAGE[100]).toBe(
			"Your organization's Genum quota is used up. Runs on the Genum key have stopped. Connect your own provider key to keep running prompts.",
		);
	});
});
