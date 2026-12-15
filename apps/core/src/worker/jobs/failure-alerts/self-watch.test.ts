import { describe, expect, it } from "vitest";
import { findLateJobs, workerObservation } from "./self-watch";

const NOW = new Date("2026-12-15T10:00:00Z");
const HOUR = 3_600_000;
const MIN = 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const hourly = { name: "expired-invites", everyMs: HOUR };
const daily = { name: "daily-report", everyMs: HOUR, slotMs: 24 * HOUR };
const self = { name: "failure-alerts", everyMs: 5 * MIN };

describe("findLateJobs", () => {
	it("an hourly job 3h01m late is late; 3h00m is not", () => {
		expect(
			findLateJobs([{ name: hourly.name, lastRunAt: ago(3 * HOUR + MIN) }], [hourly], NOW, self.name),
		).toEqual([{ name: hourly.name, lastRunAt: ago(3 * HOUR + MIN), intervalMs: HOUR }]);
		expect(
			findLateJobs([{ name: hourly.name, lastRunAt: ago(3 * HOUR) }], [hourly], NOW, self.name),
		).toEqual([]);
	});

	it("a daily job (everyMs 1h, slotMs 24h) is judged by its slot", () => {
		expect(
			findLateJobs([{ name: daily.name, lastRunAt: ago(25 * HOUR) }], [daily], NOW, self.name),
		).toEqual([]);
		expect(
			findLateJobs([{ name: daily.name, lastRunAt: ago(73 * HOUR) }], [daily], NOW, self.name),
		).toHaveLength(1);
	});

	it("a job that never ran, an unknown row and the watcher itself are ignored", () => {
		const rows = [
			{ name: hourly.name, lastRunAt: null },
			{ name: "removed-job", lastRunAt: ago(100 * HOUR) },
			{ name: self.name, lastRunAt: ago(100 * HOUR) },
		];
		expect(findLateJobs(rows, [hourly, self], NOW, self.name)).toEqual([]);
	});
});

describe("workerObservation", () => {
	it("the observation names every late job", () => {
		const late = [
			{ name: "expired-invites", lastRunAt: ago(4 * HOUR), intervalMs: HOUR },
			{ name: "daily-report", lastRunAt: ago(80 * HOUR), intervalMs: 24 * HOUR },
		];
		const o = workerObservation(late, NOW);
		expect(o).toMatchObject({
			key: { scope: "system", organizationId: null, vendor: "worker", kind: "worker_late" },
			errors: 2,
			successes: 0,
			promptIds: [],
			lastErrorAt: NOW,
			qualifies: true,
		});
		expect(o.sample).toContain("expired-invites");
		expect(o.sample).toContain("daily-report");
		expect(o.sample).toBe(
			`expired-invites last ran ${ago(4 * HOUR).toISOString()}, every 60 min; daily-report last ran ${ago(80 * HOUR).toISOString()}, every 1440 min`,
		);
	});

	it("truncates the sample to 500 characters", () => {
		const late = Array.from({ length: 20 }, (_, i) => ({
			name: `job-${i}-${"x".repeat(20)}`,
			lastRunAt: ago(4 * HOUR),
			intervalMs: HOUR,
		}));
		expect(workerObservation(late, NOW).sample).toHaveLength(500);
	});

	it("no late job yields a non-qualifying observation", () => {
		expect(workerObservation([], NOW)).toMatchObject({
			errors: 0,
			lastErrorAt: null,
			qualifies: false,
		});
	});
});
