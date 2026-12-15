import { describe, it, expect, vi, beforeEach } from "vitest";

const mockEnv = vi.hoisted(() => ({
	WEBHOOK_URL: "https://hooks.example.com/genum" as string,
	WEBHOOK_USERNAME: "hook-user",
	WEBHOOK_PASSWORD: "hook-secret",
}));
vi.mock("@/env", () => ({ env: mockEnv }));

const axiosMock = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("axios", () => ({ default: axiosMock }));

import { webhooks, type OrgAlertData } from "./webhooks";
import { ErrorKind } from "@/services/logger/types";

describe("accountClosureNotice", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockEnv.WEBHOOK_URL = "https://hooks.example.com/genum";
		axiosMock.post.mockResolvedValue({ data: {} });
	});

	// It rides the same wrapper and the same discriminated `type` as the org
	// invite, so the receiving side routes it the way it routes every other mail.
	it("posts the closure type through the shared sender", async () => {
		const sent = await webhooks.accountClosureNotice({
			to: "a.person@example.com",
			stage: "production",
		});

		expect(sent).toBe(true);
		const [url, payload, options] = axiosMock.post.mock.calls[0];
		expect(url).toBe("https://hooks.example.com/genum");
		expect(payload).toEqual({
			type: "accountClosureNotice",
			data: { to: "a.person@example.com", stage: "production" },
		});
		expect(options.auth).toEqual({ username: "hook-user", password: "hook-secret" });
	});

	// THE test of this file. The orchestrator mocks this module out entirely, so
	// nothing there can observe the swallow — and the whole "best-effort" claim
	// rests on it. A throw here would propagate into a closure that has already
	// passed both guards and strand a half-closed account.
	it("returns false instead of throwing when the webhook is down", async () => {
		axiosMock.post.mockRejectedValue(new Error("connect ECONNREFUSED"));

		await expect(
			webhooks.accountClosureNotice({ to: "a.person@example.com", stage: "production" }),
		).resolves.toBe(false);
	});

	// A self-hosted instance has no webhook consumer. Reporting "sent" there would
	// be a lie in the closure's own outcome.
	it("reports not-sent when no webhook is configured", async () => {
		mockEnv.WEBHOOK_URL = "";

		const sent = await webhooks.accountClosureNotice({
			to: "a.person@example.com",
			stage: "production",
		});

		expect(sent).toBe(false);
		expect(axiosMock.post).not.toHaveBeenCalled();
	});
});

describe("send timeout and signal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockEnv.WEBHOOK_URL = "https://hooks.example.com/genum";
		axiosMock.post.mockResolvedValue({ data: {} });
	});

	it("posts with a 10 s timeout and the caller's signal", async () => {
		const { signal } = new AbortController();
		await webhooks.sendEmail("a@example.com", "https://x", "Org", { signal });

		const options = axiosMock.post.mock.calls[0][2];
		expect(options.timeout).toBe(10_000);
		expect(options.signal).toBe(signal);
	});

	it("still times out when no signal is given", async () => {
		await webhooks.sendEmail("a@example.com", "https://x", "Org");

		const options = axiosMock.post.mock.calls[0][2];
		expect(options.timeout).toBe(10_000);
		expect(options.signal).toBeUndefined();
	});
});

describe("orgAlert", () => {
	const data: OrgAlertData = {
		alertId: "11-1",
		event: "opened",
		scope: "org",
		organization: { id: 4, name: "Acme" },
		recipients: ["owner@acme.io"],
		vendor: "OPENAI",
		kind: ErrorKind.providerAuth,
		firstSeenAt: "2026-12-15T10:00:00.000Z",
		lastErrorAt: "2026-12-15T10:04:00.000Z",
		errorCount: 6,
		successCount: 0,
		prompts: [{ id: 3, name: "Summarize", projectId: 2 }],
		sample: "invalid api key",
		stage: "production",
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockEnv.WEBHOOK_URL = "https://hooks.example.com/genum";
		axiosMock.post.mockResolvedValue({ data: {} });
	});

	it("posts the orgAlert type through the shared sender", async () => {
		const sent = await webhooks.orgAlert(data);

		expect(sent).toBe(true);
		const [, payload, options] = axiosMock.post.mock.calls[0];
		expect(payload).toEqual({ type: "orgAlert", data });
		expect(options.timeout).toBe(10_000);
	});

	it("passes the job's signal", async () => {
		const { signal } = new AbortController();
		await webhooks.orgAlert(data, { signal });

		expect(axiosMock.post.mock.calls[0][2].signal).toBe(signal);
	});

	it("returns false instead of throwing when the webhook is down", async () => {
		axiosMock.post.mockRejectedValue(new Error("connect ECONNREFUSED"));
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(webhooks.orgAlert(data)).resolves.toBe(false);
		spy.mockRestore();
	});

	it("reports not-delivered when no webhook is configured", async () => {
		mockEnv.WEBHOOK_URL = "";

		await expect(webhooks.orgAlert(data)).resolves.toBe(false);
		expect(axiosMock.post).not.toHaveBeenCalled();
	});
});
