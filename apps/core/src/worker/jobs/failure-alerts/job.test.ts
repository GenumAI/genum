import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AlertIncident } from "@/prisma";

const mockEnv = vi.hoisted(() => ({
	NODE_ENV: "production",
	OPS_ALERT_EMAIL: undefined as string | undefined,
}));
vi.mock("@/env", () => ({ env: mockEnv }));

vi.mock("@/services/logger/client", () => ({
	clickhouseClient: { query: vi.fn() },
	CLICKHOUSE_TABLES: { LOGS: "logs" },
}));

vi.mock("@/database/db", () => ({
	db: {
		system: { getSystemOrganizationId: vi.fn() },
		workerJobs: { listRuns: vi.fn() },
		alertIncidents: {
			listOpen: vi.fn(),
			open: vi.fn(),
			extend: vi.fn(),
			recordNotified: vi.fn(),
			close: vi.fn(),
		},
		organization: {
			getAlertAudience: vi.fn(),
			deleteExpiredInvites: vi.fn(),
			isFullQuotaNoticeActive: vi.fn(),
		},
		prompts: { getPromptsByIds: vi.fn() },
	},
}));

import { db } from "@/database/db";
import type { IncidentKey } from "@/database/repositories/AlertIncidentsRepository";
import type { OrgAlertData } from "@/services/webhooks/webhooks";
import { buildJobs, jobs } from "../index";
import { createFailureAlertsJob, type FailureAlertsDeps } from "./index";
import type { FailureGroup, ModelGoneGroup } from "./window";

const NOW = new Date("2026-12-15T10:10:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const incidents = vi.mocked(db.alertIncidents);
const audience = vi.mocked(db.organization.getAlertAudience);
const promptsByIds = vi.mocked(db.prompts.getPromptsByIds);

const group = (over: Partial<FailureGroup> = {}): FailureGroup => ({
	orgId: 4,
	source: "api",
	keyOwner: "org",
	vendor: "OPENAI",
	kind: "provider_auth",
	errors: 6,
	successes: 0,
	promptIds: [3, 9],
	sample: "invalid key",
	lastErrorAt: ago(MIN),
	...over,
});

const incidentRow = (over: Partial<AlertIncident> = {}): AlertIncident => ({
	id: 11,
	scope: "org",
	organizationId: 4,
	vendor: "OPENAI",
	kind: "provider_auth",
	status: "open",
	firstSeenAt: NOW,
	lastErrorAt: NOW,
	errorCount: 6,
	lastNotifiedAt: null,
	notifyCount: 0,
	resolvedAt: null,
	...over,
});

const genumKey = {
	scope: "genum",
	organizationId: null,
	vendor: "OPENAI",
	kind: "provider_billing",
} as const;

let deliver: ReturnType<typeof vi.fn<NonNullable<FailureAlertsDeps["deliver"]>>>;
let log: ReturnType<typeof vi.fn<(line: string) => void>>;
let signal: AbortSignal;

function makeJob(groups: FailureGroup[], over: Partial<FailureAlertsDeps> = {}) {
	return createFailureAlertsJob({
		watched: () => [
			{ name: "expired-invites", everyMs: HOUR },
			{ name: "failure-alerts", everyMs: 5 * MIN },
		],
		now: () => NOW,
		queryWindow: vi.fn().mockResolvedValue(groups),
		queryModelGone: vi.fn().mockResolvedValue([]),
		deliver,
		log,
		...over,
	});
}

const run = (job: ReturnType<typeof makeJob>) => job.run({ signal, slot: NOW });
const delivered = (n = 0) => deliver.mock.calls[n][0] as OrgAlertData;
const logged = () => log.mock.calls.map(([l]) => l);

describe("failure-alerts job", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockEnv.OPS_ALERT_EMAIL = undefined;
		signal = new AbortController().signal;
		deliver = vi.fn<NonNullable<FailureAlertsDeps["deliver"]>>().mockResolvedValue(true);
		log = vi.fn();
		vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(1);
		vi.mocked(db.workerJobs.listRuns).mockResolvedValue([]);
		incidents.listOpen.mockResolvedValue([]);
		incidents.open.mockImplementation(
			async (key: IncidentKey, at: Date, lastErrorAt: Date, errorCount: number) =>
				incidentRow({ ...key, firstSeenAt: at, lastErrorAt, errorCount }),
		);
		incidents.recordNotified.mockResolvedValue(true);
		audience.mockResolvedValue({
			id: 4,
			name: "Acme",
			emails: ["owner@acme.io", "erased-9@erased.invalid", "admin@acme.io"],
		});
		promptsByIds.mockResolvedValue([{ id: 3, name: "Summarize", projectId: 2 }]);
	});

	it("is registered every 5 minutes with a 240 s timeout", () => {
		expect(jobs).toContainEqual(
			expect.objectContaining({ name: "failure-alerts", everyMs: 300_000, timeoutMs: 240_000 }),
		);
		expect(makeJob([])).toMatchObject({
			name: "failure-alerts",
			everyMs: 300_000,
			timeoutMs: 240_000,
		});
	});

	it("passes the signal to the query and to every post", async () => {
		const queryWindow = vi.fn().mockResolvedValue([group()]);
		await run(makeJob([], { queryWindow }));

		expect(queryWindow).toHaveBeenCalledWith(NOW, signal);
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(deliver.mock.calls[0][1]).toEqual({ signal });
	});

	it("opens an org incident and sends opened to live owners and admins", async () => {
		await run(makeJob([group()]));

		expect(incidents.open).toHaveBeenCalledWith(
			{ scope: "org", organizationId: 4, vendor: "OPENAI", kind: "provider_auth" },
			NOW,
			ago(MIN),
			6,
		);
		expect(promptsByIds).toHaveBeenCalledWith([3, 9]);
		expect(delivered()).toEqual({
			alertId: "11-1",
			event: "opened",
			scope: "org",
			organization: { id: 4, name: "Acme" },
			recipients: ["owner@acme.io", "admin@acme.io"],
			vendor: "OPENAI",
			kind: "provider_auth",
			firstSeenAt: NOW.toISOString(),
			lastErrorAt: ago(MIN).toISOString(),
			errorCount: 6,
			successCount: 0,
			prompts: [{ id: 3, name: "Summarize", projectId: 2 }],
			sample: "invalid key",
			stage: "production",
		});
		expect(incidents.recordNotified).toHaveBeenCalledWith(11, 0, NOW, false);
		expect(logged()).toContain(
			"[worker] failure-alerts groups=1 open=1 sent=1 failed=0 dropped=0",
		);
	});

	it("extends an open incident instead of opening a second one", async () => {
		incidents.listOpen.mockResolvedValue([incidentRow({ notifyCount: 1, lastNotifiedAt: NOW })]);
		await run(makeJob([group({ errors: 9 })]));

		expect(incidents.open).not.toHaveBeenCalled();
		expect(incidents.extend).toHaveBeenCalledWith(11, ago(MIN), 9);
		expect(deliver).not.toHaveBeenCalled();
	});

	it("leaves state unwritten when delivery fails", async () => {
		deliver.mockResolvedValue(false);
		await run(makeJob([group()]));

		expect(deliver).toHaveBeenCalledTimes(1);
		expect(incidents.recordNotified).not.toHaveBeenCalled();
		expect(logged()).toContain(
			"[worker] failure-alerts alertId=11-1 event=opened not delivered, will retry",
		);
	});

	it("retries the same alertId", async () => {
		deliver.mockResolvedValue(false);
		await run(makeJob([group()]));
		incidents.listOpen.mockResolvedValue([incidentRow()]);
		await run(makeJob([group()]));

		expect(incidents.open).toHaveBeenCalledTimes(1);
		expect(deliver).toHaveBeenCalledTimes(2);
		expect(delivered(0).alertId).toBe("11-1");
		expect(delivered(1).alertId).toBe("11-1");
		expect(delivered(1).event).toBe("opened");
	});

	it("drops an opened event after 24 h and closes the incident silently", async () => {
		incidents.listOpen.mockResolvedValue([incidentRow({ firstSeenAt: ago(24 * HOUR + 1) })]);
		await run(makeJob([group()]));

		expect(deliver).not.toHaveBeenCalled();
		expect(incidents.close).toHaveBeenCalledWith(11, NOW);
		expect(incidents.recordNotified).not.toHaveBeenCalled();
		expect(logged()).toContain(
			"[worker] failure-alerts dropped alertId=11-1 event=opened undelivered for 24h",
		);
	});

	it("records a dropped reminder without closing the incident", async () => {
		incidents.listOpen.mockResolvedValue([
			incidentRow({ notifyCount: 1, firstSeenAt: ago(50 * HOUR), lastNotifiedAt: ago(49 * HOUR) }),
		]);
		await run(makeJob([group()]));

		expect(deliver).not.toHaveBeenCalled();
		expect(incidents.close).not.toHaveBeenCalled();
		expect(incidents.recordNotified).toHaveBeenCalledWith(11, 1, NOW, false);
	});

	it("stops posting after the first failure in a run", async () => {
		mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
		deliver.mockResolvedValue(false);
		incidents.listOpen.mockResolvedValue([
			incidentRow(),
			incidentRow({ id: 12, ...genumKey }),
		]);
		await run(makeJob([]));

		expect(deliver).toHaveBeenCalledTimes(1);
		expect(logged()).toContain(
			"[worker] failure-alerts groups=0 open=2 sent=0 failed=1 dropped=0",
		);
	});

	it("suppresses org incidents while a Genum incident is open", async () => {
		await run(
			makeJob([
				group({ orgId: 7, keyOwner: "genum", kind: "provider_billing" }),
				group({ orgId: 4, keyOwner: "org", kind: "provider_billing" }),
			]),
		);

		expect(incidents.open).toHaveBeenCalledTimes(1);
		expect(incidents.open).toHaveBeenCalledWith(genumKey, NOW, ago(MIN), 6);
		expect(logged().some((l) => l.includes("suppressed") && l.includes("org=4"))).toBe(true);
	});

	it("suppresses no_provider_key while the quota notice says so", async () => {
		const fullQuotaNoticeActive = vi.fn(async (orgId: number) => orgId === 4);
		await run(makeJob([group({ kind: "no_provider_key" })], { fullQuotaNoticeActive }));

		expect(fullQuotaNoticeActive).toHaveBeenCalledWith(4, NOW);
		expect(incidents.open).not.toHaveBeenCalled();
	});

	it("failure-alerts asks the quota for no_provider_key suppression", async () => {
		const quotaActive = vi.mocked(db.organization.isFullQuotaNoticeActive);
		quotaActive.mockResolvedValue(true);
		const job = buildJobs({
			now: () => NOW,
			queryWindow: vi.fn().mockResolvedValue([group({ kind: "no_provider_key" })]),
			queryModelGone: vi.fn().mockResolvedValue([]),
			deliver,
			log,
		}).find((j) => j.name === "failure-alerts");
		if (!job) throw new Error("failure-alerts is not registered");
		await job.run({ signal, slot: NOW });

		expect(quotaActive).toHaveBeenCalledWith(4, NOW);
		expect(incidents.open).not.toHaveBeenCalled();
	});

	it("the default quota seam never suppresses", async () => {
		await run(makeJob([group({ kind: "no_provider_key" })]));

		expect(incidents.open).toHaveBeenCalledWith(
			{ scope: "org", organizationId: 4, vendor: "OPENAI", kind: "no_provider_key" },
			NOW,
			ago(MIN),
			6,
		);
	});

	it("routes operator events to OPS_ALERT_EMAIL", async () => {
		mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
		await run(makeJob([group({ orgId: 7, keyOwner: "genum", kind: "provider_billing" })]));

		const data = delivered();
		expect(data).toMatchObject({ scope: "genum", recipients: ["ops@genum.ai"] });
		expect(data).not.toHaveProperty("organization");
		expect(audience).not.toHaveBeenCalled();
	});

	it("logs and records an operator event when OPS_ALERT_EMAIL is unset", async () => {
		await run(makeJob([group({ orgId: 7, keyOwner: "genum", kind: "provider_billing" })]));

		expect(deliver).not.toHaveBeenCalled();
		expect(incidents.recordNotified).toHaveBeenCalledWith(11, 0, NOW, false);
		expect(logged().some((l) => l.includes("alertId=11-1") && l.includes("no recipients"))).toBe(
			true,
		);
	});

	it("logs and records an event with no live recipients", async () => {
		audience.mockResolvedValue({ id: 4, name: "Acme", emails: ["erased-9@erased.invalid"] });
		await run(makeJob([group()]));

		expect(deliver).not.toHaveBeenCalled();
		expect(incidents.recordNotified).toHaveBeenCalledWith(11, 0, NOW, false);
		expect(logged().some((l) => l.includes("alertId=11-1") && l.includes("no recipients"))).toBe(
			true,
		);
	});

	it("skips an incident whose organization is gone", async () => {
		audience.mockResolvedValue(null);
		await expect(run(makeJob([group()]))).resolves.toBeUndefined();

		expect(deliver).not.toHaveBeenCalled();
		expect(incidents.recordNotified).not.toHaveBeenCalled();
	});

	it("sends resolved after 30 quiet minutes", async () => {
		incidents.listOpen.mockResolvedValue([
			incidentRow({ notifyCount: 1, lastNotifiedAt: ago(HOUR), lastErrorAt: ago(31 * MIN) }),
		]);
		await run(makeJob([]));

		expect(delivered()).toMatchObject({
			alertId: "11-2",
			event: "resolved",
			errorCount: 6,
			successCount: 0,
			prompts: [],
			sample: "",
		});
		expect(promptsByIds).not.toHaveBeenCalled();
		expect(incidents.recordNotified).toHaveBeenCalledWith(11, 1, NOW, true);
	});

	it("closes silently an incident nobody was told about", async () => {
		incidents.listOpen.mockResolvedValue([incidentRow({ lastErrorAt: ago(31 * MIN) })]);
		await run(makeJob([]));

		expect(incidents.close).toHaveBeenCalledWith(11, NOW);
		expect(deliver).not.toHaveBeenCalled();
	});

	it("tells the operator once about a late job", async () => {
		mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
		vi.mocked(db.workerJobs.listRuns).mockResolvedValue([
			{ name: "expired-invites", lastRunAt: ago(4 * HOUR) },
		]);
		await run(makeJob([]));

		const key = { scope: "system", organizationId: null, vendor: "worker", kind: "worker_late" };
		expect(incidents.open).toHaveBeenCalledWith(key, NOW, NOW, 1);
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(delivered()).toMatchObject({
			event: "opened",
			scope: "system",
			kind: "worker_late",
			recipients: ["ops@genum.ai"],
		});
		expect(delivered().sample).toContain("expired-invites");

		deliver.mockClear();
		incidents.open.mockClear();
		incidents.listOpen.mockResolvedValue([
			incidentRow({ ...key, notifyCount: 1, lastNotifiedAt: NOW }),
		]);
		const later = new Date(NOW.getTime() + 24 * HOUR);
		await run(makeJob([], { now: () => later }));

		expect(incidents.open).not.toHaveBeenCalled();
		expect(deliver).not.toHaveBeenCalled();
	});

	describe("while suppressed", () => {
		const stillFailing = { lastErrorAt: ago(40 * MIN) };
		const genumOpen = incidentRow({
			id: 12,
			...genumKey,
			notifyCount: 1,
			lastNotifiedAt: NOW,
			lastErrorAt: ago(MIN),
		});
		const billing = group({ kind: "provider_billing" });

		it.each([
			[1, "resolved"],
			[0, "opened"],
		])(
			"keeps an org incident (notifyCount %i) open and silent under a Genum incident: no %s",
			async (notifyCount) => {
				incidents.listOpen.mockResolvedValue([
					incidentRow({ kind: "provider_billing", notifyCount, ...stillFailing }),
					genumOpen,
				]);
				await run(makeJob([billing]));

				expect(incidents.extend).toHaveBeenCalledWith(11, ago(MIN), 6);
				expect(incidents.open).not.toHaveBeenCalled();
				expect(incidents.close).not.toHaveBeenCalled();
				expect(deliver).not.toHaveBeenCalled();
				expect(incidents.recordNotified).not.toHaveBeenCalled();
			},
		);

		it.each([
			[1, "resolved"],
			[0, "opened"],
		])(
			"keeps an org incident (notifyCount %i) open and silent under the quota notice: no %s",
			async (notifyCount) => {
				incidents.listOpen.mockResolvedValue([
					incidentRow({ kind: "no_provider_key", notifyCount, ...stillFailing }),
				]);
				const fullQuotaNoticeActive = vi.fn(async () => true);
				await run(makeJob([group({ kind: "no_provider_key" })], { fullQuotaNoticeActive }));

				expect(incidents.extend).toHaveBeenCalledWith(11, ago(MIN), 6);
				expect(incidents.open).not.toHaveBeenCalled();
				expect(incidents.close).not.toHaveBeenCalled();
				expect(deliver).not.toHaveBeenCalled();
				expect(incidents.recordNotified).not.toHaveBeenCalled();
			},
		);

		it("resolves normally once the suppressed org stops qualifying", async () => {
			incidents.listOpen.mockResolvedValue([
				incidentRow({ kind: "provider_billing", notifyCount: 1, ...stillFailing }),
				genumOpen,
			]);
			await run(makeJob([group({ kind: "provider_billing", errors: 1, successes: 20 })]));

			expect(incidents.extend).not.toHaveBeenCalled();
			expect(delivered()).toMatchObject({ alertId: "11-2", event: "resolved" });
		});
	});

	it("reports the stored errorCount when a retried key no longer qualifies", async () => {
		incidents.listOpen.mockResolvedValue([
			incidentRow({ errorCount: 8, lastErrorAt: ago(10 * MIN) }),
		]);
		await run(makeJob([group({ errors: 1, successes: 20 })]));

		expect(delivered()).toMatchObject({ alertId: "11-1", event: "opened", errorCount: 8 });
	});

	it("reports this run's errorCount when the retried key still qualifies", async () => {
		incidents.listOpen.mockResolvedValue([incidentRow({ errorCount: 8 })]);
		await run(makeJob([group({ errors: 4 })]));

		expect(delivered()).toMatchObject({ alertId: "11-1", event: "opened", errorCount: 4 });
	});

	describe("a model the vendor removed early", () => {
		const gone = (over: Partial<ModelGoneGroup> = {}): ModelGoneGroup => ({
			vendor: "OPENAI",
			model: "gpt-6.1-terra", // current in the registry
			errors: 4,
			genumErrors: 0,
			successes: 0,
			orgCount: 2,
			promptIds: [3],
			lastErrorAt: ago(MIN),
			...over,
		});

		it("opens one operator incident for a model the vendor removed early", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			// The same outage seen through the genum key (too few to qualify alone) and an org key.
			const groups = [
				group({ keyOwner: "genum", kind: "provider_model_gone", errors: 1 }),
				group({ orgId: 4, kind: "provider_model_gone", errors: 3 }),
			];
			const queryModelGone = vi.fn().mockResolvedValue([gone()]);
			await run(makeJob(groups, { queryModelGone }));

			expect(incidents.open).toHaveBeenCalledTimes(1);
			expect(incidents.open).toHaveBeenCalledWith(
				{ scope: "genum", organizationId: null, vendor: "OPENAI", kind: "provider_model_gone" },
				NOW,
				ago(MIN),
				4,
			);
			expect(deliver).toHaveBeenCalledTimes(1);
			expect(delivered()).toMatchObject({
				scope: "genum",
				kind: "provider_model_gone",
				recipients: ["ops@genum.ai"],
				errorCount: 4,
			});
			expect(delivered().sample).toContain("gpt-6.1-terra (current): 4 errors in 2 organizations");
		});

		it("does not page the operator for one organization's own key, nor suppress its incident", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			// A key lacking access to the model gets the same 404 as a removed model.
			const groups = [group({ orgId: 4, kind: "provider_model_gone", errors: 3 })];
			const queryModelGone = vi.fn().mockResolvedValue([gone({ errors: 3, orgCount: 1 })]);
			await run(makeJob(groups, { queryModelGone }));

			expect(incidents.open).toHaveBeenCalledTimes(1);
			expect(incidents.open).toHaveBeenCalledWith(
				{ scope: "org", organizationId: 4, vendor: "OPENAI", kind: "provider_model_gone" },
				NOW,
				ago(MIN),
				3,
			);
			expect(logged().some((l) => l.includes("suppressed"))).toBe(false);
			expect(deliver).toHaveBeenCalledTimes(1);
			expect(delivered()).toMatchObject({ scope: "org", organization: { id: 4 } });
		});

		it("pages the operator for one organization once Genum's key failed too", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			const groups = [
				group({ keyOwner: "genum", kind: "provider_model_gone", errors: 1 }),
				group({ orgId: 4, kind: "provider_model_gone", errors: 3 }),
			];
			const queryModelGone = vi
				.fn()
				.mockResolvedValue([gone({ errors: 4, genumErrors: 1, orgCount: 1 })]);
			await run(makeJob(groups, { queryModelGone }));

			expect(incidents.open).toHaveBeenCalledTimes(1);
			expect(incidents.open).toHaveBeenCalledWith(
				expect.objectContaining({ scope: "genum", kind: "provider_model_gone" }),
				NOW,
				ago(MIN),
				4,
			);
			expect(logged().some((l) => l.includes("suppressed org=4"))).toBe(true);
		});

		it("passes the signal to the model-gone query", async () => {
			const queryModelGone = vi.fn().mockResolvedValue([]);
			await run(makeJob([], { queryModelGone }));
			expect(queryModelGone).toHaveBeenCalledWith(NOW, signal);
		});

		it("watches the worker only when the model-gone query fails", async () => {
			const boom = new Error("clickhouse down");
			const queryModelGone = vi.fn().mockRejectedValue(boom);
			await expect(run(makeJob([group()], { queryModelGone }))).rejects.toBe(boom);
			expect(incidents.open).not.toHaveBeenCalledWith(
				expect.objectContaining({ scope: "org" }),
				expect.anything(),
				expect.anything(),
				expect.anything(),
			);
		});
	});

	describe("when the ClickHouse window query fails", () => {
		const boom = new Error("clickhouse down");
		const workerKey = {
			scope: "system",
			organizationId: null,
			vendor: "worker",
			kind: "worker_late",
		};

		it("still opens and sends the worker incident, then rethrows", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			vi.mocked(db.workerJobs.listRuns).mockResolvedValue([
				{ name: "expired-invites", lastRunAt: ago(4 * HOUR) },
			]);
			const queryWindow = vi.fn().mockRejectedValue(boom);
			await expect(run(makeJob([], { queryWindow }))).rejects.toBe(boom);

			expect(incidents.open).toHaveBeenCalledWith(workerKey, NOW, NOW, 1);
			expect(delivered()).toMatchObject({ event: "opened", kind: "worker_late" });
		});

		it("resolves nothing else, though no window saw those keys", async () => {
			mockEnv.OPS_ALERT_EMAIL = "ops@genum.ai";
			incidents.listOpen.mockResolvedValue([
				incidentRow({ notifyCount: 1, lastNotifiedAt: ago(HOUR), lastErrorAt: ago(31 * MIN) }),
				incidentRow({ id: 12, ...genumKey, lastErrorAt: ago(31 * MIN) }),
				incidentRow({ id: 13, ...workerKey, notifyCount: 1, lastErrorAt: ago(31 * MIN) }),
			]);
			const queryWindow = vi.fn().mockRejectedValue(boom);
			await expect(run(makeJob([], { queryWindow }))).rejects.toBe(boom);

			expect(deliver).not.toHaveBeenCalled();
			expect(incidents.recordNotified).not.toHaveBeenCalled();
			expect(incidents.close).toHaveBeenCalledTimes(1);
			expect(incidents.close).toHaveBeenCalledWith(13, NOW);
		});
	});
});
