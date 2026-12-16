import { beforeEach, describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
	NODE_ENV: "production",
	OPS_ALERT_EMAIL: undefined as string | undefined,
}));
vi.mock("@/env", () => ({ env: mockEnv }));

// `jobs` also registers failure-alerts, whose window module opens the ClickHouse client.
vi.mock("@/services/logger/client", () => ({
	clickhouseClient: { query: vi.fn() },
	CLICKHOUSE_TABLES: { LOGS: "logs" },
}));

// Fixed lifecycles, so the test does not move when the registry does.
const LIFECYCLES = vi.hoisted(
	(): Record<string, unknown> => ({
		"gpt-a": { status: "deprecated", retiresOn: "2026-12-22", replacement: "gpt-b" },
		"gpt-c": { status: "deprecated", retiresOn: "2026-12-15" },
	}),
);
vi.mock("@/ai/models/lifecycle", () => ({
	getModelLifecycle: (m: { name: string }) => LIFECYCLES[m.name] ?? null,
}));
vi.mock("@/ai/models/pricing", () => ({
	findRegistryModel: (_vendor: string, name: string) =>
		({ "gpt-a": { displayName: "GPT-A" }, "gpt-b": { displayName: "GPT-B" } })[name],
}));

vi.mock("@/database/db", () => ({
	db: {
		languageModels: { getModels: vi.fn() },
		prompts: { getPromptsOnModelsByOrg: vi.fn() },
		modelNotices: {
			findSent: vi.fn(),
			listPendingMoves: vi.fn(),
			recordDelivered: vi.fn(),
			dropMoves: vi.fn(),
		},
		organization: { getAlertAudience: vi.fn(), deleteExpiredInvites: vi.fn() },
	},
}));

import { db } from "@/database/db";
import type { PendingMove } from "@/database/repositories/ModelNoticesRepository";
import type { PromptOnModel } from "@/database/repositories/PromptsRepository";
import { jobs } from "../index";
import { createModelLifecycleJob, type ModelLifecycleDeps } from "./index";

const SLOT = new Date("2026-12-15T00:00:00.000Z");
const NOW = new Date("2026-12-15T00:00:20.000Z");
const TOMBSTONE = "erased-12@erased.invalid";

const models = vi.mocked(db.languageModels.getModels);
const onModels = vi.mocked(db.prompts.getPromptsOnModelsByOrg);
const notices = vi.mocked(db.modelNotices);
const audience = vi.mocked(db.organization.getAlertAudience);

const row = (id: number, name: string, apiKeyId: number | null = null) =>
	({ id, name, vendor: "OPENAI", apiKeyId, displayName: null }) as unknown as Awaited<
		ReturnType<typeof db.languageModels.getModels>
	>[number];

const prompt = (id: number, organizationId: number, modelIds: number[]): PromptOnModel => ({
	id,
	name: `p${id}`,
	projectId: 3,
	organizationId,
	modelIds,
});

const move = (over: Partial<PendingMove> = {}): PendingMove => ({
	id: 50,
	organizationId: 4,
	promptId: 20,
	promptName: "moved",
	projectId: 3,
	target: "draft",
	vendor: "OPENAI",
	fromModel: "gpt-z",
	toModel: "gpt-b",
	retiredOn: "2026-12-14",
	changes: [],
	at: NOW,
	...over,
});

function setup(over: Partial<ModelLifecycleDeps> = {}) {
	const log = vi.fn<(line: string) => void>();
	const deliverNotice = vi.fn<NonNullable<ModelLifecycleDeps["deliverNotice"]>>(
		async () => true,
	);
	const deliverReminder = vi.fn<NonNullable<ModelLifecycleDeps["deliverReminder"]>>(
		async () => true,
	);
	const activeOrgs = vi.fn<NonNullable<ModelLifecycleDeps["activeOrgs"]>>(
		async (ids) => new Set(ids),
	);
	const job = createModelLifecycleJob({
		deliverNotice,
		deliverReminder,
		activeOrgs,
		now: () => NOW,
		log,
		...over,
	});
	const controller = new AbortController();
	const run = () => job.run({ signal: controller.signal, slot: SLOT });
	return {
		job,
		run,
		log,
		deliverNotice,
		deliverReminder,
		activeOrgs: (over.activeOrgs ?? activeOrgs) as typeof activeOrgs,
		controller,
		signal: controller.signal,
	};
}

describe("model-lifecycle job", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockEnv.OPS_ALERT_EMAIL = undefined;
		models.mockResolvedValue([
			row(1, "gpt-a"), // 7 days left
			row(2, "gpt-c"), // the day
			row(3, "gpt-b"), // current
			row(6, "gpt-a", 99), // a custom provider's model that only shares the name
		]);
		onModels.mockResolvedValue([prompt(1, 4, [1])]);
		notices.findSent.mockResolvedValue(new Set());
		notices.listPendingMoves.mockResolvedValue([]);
		audience.mockImplementation(async (id) => ({
			id,
			name: `Org ${id}`,
			emails: ["owner@acme.io", TOMBSTONE],
		}));
	});

	it("is registered daily (hourly wake, 24 h slot, 45 min to run)", () => {
		expect(jobs).toContainEqual(
			expect.objectContaining({
				name: "model-lifecycle",
				everyMs: 3_600_000,
				slotMs: 86_400_000,
				timeoutMs: 45 * 60_000,
			}),
		);
	});

	it("asks only for prompts on due and operator models, never a custom one", async () => {
		const { run } = setup();
		await run();
		expect(onModels).toHaveBeenCalledWith([1, 2]);
	});

	it("sends one notice per organization and records it after delivery", async () => {
		const { run, deliverNotice } = setup();
		await run();

		expect(deliverNotice).toHaveBeenCalledTimes(1);
		const [data] = deliverNotice.mock.calls[0];
		expect(data).toMatchObject({
			noticeId: "4-2026-12-15",
			organization: { id: 4, name: "Org 4" },
			recipients: ["owner@acme.io"],
			stage: "production",
		});
		expect(data.models).toEqual([
			{
				vendor: "OPENAI",
				name: "gpt-a",
				displayName: "GPT-A",
				status: "deprecated",
				date: "2026-12-22",
				daysLeft: 7,
				replacement: { name: "gpt-b", displayName: "GPT-B" },
				promptCount: 1,
				prompts: [{ id: 1, name: "p1", projectId: 3 }],
			},
		]);
		const records = [
			{
				organizationId: 4,
				vendor: "OPENAI",
				modelName: "gpt-a",
				date: "2026-12-22",
				milestone: 7,
			},
		];
		expect(notices.findSent).toHaveBeenCalledWith(records);
		expect(notices.recordDelivered).toHaveBeenCalledWith(records, [], NOW);
	});

	it("leaves state unwritten when delivery fails", async () => {
		const { run, log } = setup({ deliverNotice: vi.fn(async () => false) });
		await run();
		expect(notices.recordDelivered).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(
			"[worker] model-lifecycle noticeId=4-2026-12-15 not delivered, will retry tomorrow",
		);
	});

	it("stops posting after the first failure; still reminds the operator", async () => {
		mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
		onModels.mockResolvedValue([prompt(1, 4, [1]), prompt(2, 5, [1])]);
		const deliverNotice = vi.fn(async () => false);
		const { run, deliverReminder } = setup({ deliverNotice });
		await run();
		expect(deliverNotice).toHaveBeenCalledTimes(1);
		expect(deliverReminder).toHaveBeenCalledTimes(1);
		expect(notices.recordDelivered).not.toHaveBeenCalled();
	});

	it("reminds the operator before any organization, even if the organization loop throws", async () => {
		mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
		const order: string[] = [];
		const boom = new Error("audience query failed");
		audience.mockImplementation(async () => {
			order.push("audience");
			throw boom;
		});
		const deliverReminder = vi.fn(async () => {
			order.push("reminder");
			return true;
		});
		const { run } = setup({ deliverReminder });
		await expect(run()).rejects.toBe(boom);
		expect(deliverReminder).toHaveBeenCalledTimes(1);
		expect(order).toEqual(["reminder", "audience"]);
	});

	it("logs how many organizations remained when the run is aborted", async () => {
		onModels.mockResolvedValue([prompt(1, 4, [1]), prompt(2, 5, [1]), prompt(3, 6, [1])]);
		const box: { controller?: AbortController } = {};
		const deliverNotice = vi.fn(async (d: { noticeId: string }) => {
			// The timeout fires while the second organization's post is in flight.
			if (d.noticeId.startsWith("5-")) {
				box.controller?.abort(new Error("timed out"));
				throw new Error("aborted");
			}
			return true;
		});
		const s = setup({ deliverNotice });
		box.controller = s.controller;
		await expect(s.run()).rejects.toThrow("aborted");
		expect(notices.recordDelivered).toHaveBeenCalledTimes(1);
		expect(s.log).toHaveBeenCalledWith(
			"[worker] model-lifecycle aborted with 2 of 3 organizations left",
		);
	});

	it("does not log an abort for an ordinary failure", async () => {
		audience.mockRejectedValue(new Error("db down"));
		const { run, log } = setup();
		await expect(run()).rejects.toThrow("db down");
		expect(log.mock.calls.some(([l]) => l.includes("aborted"))).toBe(false);
	});

	it("drops moves 48 h old", async () => {
		const old = move({ id: 51, at: new Date(NOW.getTime() - 172_800_000 - 1) });
		const fresh = move({ id: 52, promptId: 21 });
		notices.listPendingMoves.mockResolvedValue([old, fresh]);
		const { run, log, deliverNotice } = setup();
		await run();

		expect(notices.dropMoves).toHaveBeenCalledWith([51], NOW);
		expect(log).toHaveBeenCalledWith(
			"[worker] model-lifecycle dropped 1 moves undelivered for 48h",
		);
		const listed = deliverNotice.mock.calls[0][0].models.flatMap((m) =>
			m.prompts.map((p) => p.id),
		);
		expect(listed).toContain(21);
		expect(listed).not.toContain(20);
		expect(notices.recordDelivered).toHaveBeenCalledWith(expect.any(Array), [52], NOW);
	});

	it("records an organization with no live recipients without posting", async () => {
		audience.mockResolvedValue({ id: 4, name: "Org 4", emails: [TOMBSTONE] });
		const { run, log, deliverNotice } = setup();
		await run();
		expect(deliverNotice).not.toHaveBeenCalled();
		expect(notices.recordDelivered).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith(
			"[worker] model-lifecycle noticeId=4-2026-12-15 no recipients, recorded",
		);
	});

	it("skips an organization that is gone", async () => {
		audience.mockResolvedValue(null);
		const { run, deliverNotice } = setup();
		await expect(run()).resolves.toBeUndefined();
		expect(deliverNotice).not.toHaveBeenCalled();
		expect(notices.recordDelivered).not.toHaveBeenCalled();
	});

	describe("inactive organizations", () => {
		const onlyActive = (...ids: number[]) =>
			vi.fn<NonNullable<ModelLifecycleDeps["activeOrgs"]>>(async () => new Set(ids));

		it("asks once per run, with every candidate and the run's signal", async () => {
			onModels.mockResolvedValue([prompt(1, 4, [1]), prompt(2, 5, [1])]);
			notices.listPendingMoves.mockResolvedValue([move({ organizationId: 7 })]);
			const { run, activeOrgs, signal } = setup();
			await run();
			expect(activeOrgs).toHaveBeenCalledTimes(1);
			expect(activeOrgs).toHaveBeenCalledWith([4, 5, 7], signal);
		});

		it("does not post to or record an inactive organization; an active one is unchanged", async () => {
			onModels.mockResolvedValue([prompt(1, 4, [1]), prompt(2, 5, [1])]);
			const { run, log, deliverNotice } = setup({ activeOrgs: onlyActive(5) });
			await run();
			expect(deliverNotice).toHaveBeenCalledTimes(1);
			expect(deliverNotice.mock.calls[0][0].noticeId).toBe("5-2026-12-15");
			expect(audience).not.toHaveBeenCalledWith(4);
			expect(notices.recordDelivered).toHaveBeenCalledTimes(1);
			expect(notices.recordDelivered.mock.calls[0][0]).toEqual([
				expect.objectContaining({ organizationId: 5 }),
			]);
			expect(notices.dropMoves).not.toHaveBeenCalled();
			expect(log).toHaveBeenCalledWith("[worker] model-lifecycle skipped inactive orgs=1");
			expect(log).toHaveBeenLastCalledWith(
				"[worker] model-lifecycle day=2026-12-15 models=2 orgs=1 sent=1 failed=0 moves=0 dropped=0",
			);
		});

		it("marks an inactive organization's pending moves handled in one call", async () => {
			notices.listPendingMoves.mockResolvedValue([
				move({ id: 60, organizationId: 7, promptId: 30 }),
				move({ id: 61, organizationId: 7, promptId: 31 }),
			]);
			const { run, deliverNotice } = setup({ activeOrgs: onlyActive(4) });
			await run();
			expect(notices.dropMoves).toHaveBeenCalledTimes(1);
			expect(notices.dropMoves).toHaveBeenCalledWith([60, 61], NOW);
			expect(deliverNotice).toHaveBeenCalledTimes(1);
			expect(deliverNotice.mock.calls[0][0].organization.id).toBe(4);
		});

		it("sends no organization notice when the query fails, still reminds the operator, and throws", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			const boom = new Error("clickhouse down");
			const { run, log, deliverNotice, deliverReminder } = setup({
				activeOrgs: vi.fn(async () => {
					throw boom;
				}),
			});
			await expect(run()).rejects.toBe(boom);
			expect(deliverReminder).toHaveBeenCalledTimes(1);
			expect(deliverNotice).not.toHaveBeenCalled();
			expect(notices.recordDelivered).not.toHaveBeenCalled();
			expect(notices.dropMoves).not.toHaveBeenCalled();
			expect(log).toHaveBeenCalledWith(
				"[worker] model-lifecycle activity query failed, no organization notified",
			);
		});
	});

	describe("operator", () => {
		it("reminds the operator at OPS_ALERT_EMAIL", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			const { run, deliverReminder } = setup();
			await run();
			expect(deliverReminder).toHaveBeenCalledTimes(1);
			const [data] = deliverReminder.mock.calls[0];
			expect(data).toMatchObject({
				reminderId: "ops-2026-12-15",
				recipients: ["ops@genum.ai"],
				stage: "production",
			});
			// gpt-a is 7 days out; gpt-c is shut down today but nothing is on it.
			expect(data.models.map((m) => [m.name, m.event])).toEqual([["gpt-a", "retiring"]]);
		});

		it("only logs the message when OPS_ALERT_EMAIL is unset", async () => {
			const { run, log, deliverReminder } = setup();
			await run();
			expect(deliverReminder).not.toHaveBeenCalled();
			expect(log).toHaveBeenCalledWith(
				"[worker] model-lifecycle operator: GPT-A shuts down in 7 days. 1 prompts in 1 organizations are on it. Ship .retired(...) with a replacement.",
			);
		});
	});

	it("passes the signal to every post", async () => {
		mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
		onModels.mockResolvedValue([prompt(1, 4, [1]), prompt(2, 5, [1])]);
		const { run, signal, deliverNotice, deliverReminder } = setup();
		await run();
		expect(deliverNotice).toHaveBeenCalledTimes(2);
		for (const call of deliverNotice.mock.calls) expect(call[1].signal).toBe(signal);
		expect(deliverReminder.mock.calls[0][1].signal).toBe(signal);
	});

	it("logs a summary line", async () => {
		const { run, log } = setup();
		await run();
		expect(log).toHaveBeenLastCalledWith(
			"[worker] model-lifecycle day=2026-12-15 models=2 orgs=1 sent=1 failed=0 moves=0 dropped=0",
		);
	});
});
