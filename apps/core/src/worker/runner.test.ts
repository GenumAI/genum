import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { slotFor, startWorker } from "./runner";
import type { Job } from "./types";

function makeRepo(claim = true) {
	return {
		ensure: vi.fn().mockResolvedValue(undefined),
		claim: vi.fn().mockResolvedValue(claim),
		finish: vi.fn().mockResolvedValue(true),
	};
}

const HOUR = 3_600_000;

function setup(job: Partial<Job> & Pick<Job, "run">, repo = makeRepo()) {
	const log = vi.fn();
	const full: Job = { name: "j", everyMs: 1000, timeoutMs: 500, ...job };
	const worker = startWorker([full], { repo, random: () => 0, log });
	return { repo, log, worker };
}

describe("slotFor", () => {
	it("floors to the hour", () => {
		expect(slotFor(new Date("2026-12-16T10:42:13.500Z"), HOUR).toISOString()).toBe(
			"2026-12-16T10:00:00.000Z",
		);
	});
	it("floors to the UTC day", () => {
		expect(slotFor(new Date("2026-12-16T23:59:59.999Z"), 24 * HOUR).toISOString()).toBe(
			"2026-12-16T00:00:00.000Z",
		);
	});
});

describe("startWorker", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-16T10:00:00.000Z"));
	});
	afterEach(() => vi.useRealTimers());

	it("runs a job only when claim returns true", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const lost = setup({ run }, makeRepo(false));
		await vi.advanceTimersByTimeAsync(10);
		expect(lost.repo.ensure).toHaveBeenCalledWith("j");
		expect(run).not.toHaveBeenCalled();
		expect(lost.repo.finish).not.toHaveBeenCalled();
		await lost.worker.stop();

		const won = setup({ run });
		await vi.advanceTimersByTimeAsync(10);
		expect(run).toHaveBeenCalledTimes(1);
		expect(won.repo.claim).toHaveBeenCalledWith(
			"j",
			new Date("2026-12-16T10:00:00.000Z"),
			expect.stringMatching(/:\d+$/),
			500,
		);
		expect(won.repo.finish).toHaveBeenCalledWith(
			"j",
			expect.any(String),
			expect.objectContaining({ status: "ok" }),
		);
		expect(won.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/^\[worker\] job=j slot=2026-12-16T10:00:00.000Z status=ok ms=\d+$/,
			),
		);
		await won.worker.stop();
	});

	it("uses the first wake delay of random 0-30s", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const repo = makeRepo();
		const worker = startWorker([{ name: "j", everyMs: 1000, timeoutMs: 500, run }], {
			repo,
			random: () => 0.5,
			log: vi.fn(),
		});
		await vi.advanceTimersByTimeAsync(14_999);
		expect(run).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2);
		expect(run).toHaveBeenCalledTimes(1);
		await worker.stop();
	});

	it("records an error and runs again on the next wake", async () => {
		const run = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(undefined);
		const { repo, log, worker } = setup({ run });
		await vi.advanceTimersByTimeAsync(10);
		expect(repo.finish).toHaveBeenCalledWith(
			"j",
			expect.any(String),
			expect.objectContaining({ status: "error", error: "boom" }),
		);
		expect(log).toHaveBeenCalledWith(expect.stringContaining("status=error"));
		expect(log).toHaveBeenCalledWith(expect.stringContaining("error=boom"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(run).toHaveBeenCalledTimes(2);
		await worker.stop();
	});

	it("aborts a hanging job at timeoutMs and records timeout", async () => {
		let signal!: AbortSignal;
		const run = vi.fn((ctx: { signal: AbortSignal }) => {
			signal = ctx.signal;
			return new Promise<void>(() => {});
		});
		const { repo, worker } = setup({ run });
		await vi.advanceTimersByTimeAsync(499);
		expect(signal.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(2);
		expect(signal.aborted).toBe(true);
		expect(repo.finish).toHaveBeenCalledWith(
			"j",
			expect.any(String),
			expect.objectContaining({ status: "timeout" }),
		);
		// next wake is scheduled after recording
		await vi.advanceTimersByTimeAsync(1000);
		expect(run).toHaveBeenCalledTimes(2);
		const stopping = worker.stop(100);
		await vi.advanceTimersByTimeAsync(100);
		await stopping;
	});

	it("warns when finish reports the lock was taken over", async () => {
		const repo = makeRepo();
		repo.finish.mockResolvedValue(false);
		const { log, worker } = setup({ run: vi.fn().mockResolvedValue(undefined) }, repo);
		await vi.advanceTimersByTimeAsync(10);
		expect(log).toHaveBeenCalledWith(
			"[worker] job=j slot=2026-12-16T10:00:00.000Z finished after its lock was taken over",
		);
		await worker.stop();
	});

	it("never overlaps runs of one job", async () => {
		let active = 0;
		let max = 0;
		const run = vi.fn(async () => {
			active++;
			max = Math.max(max, active);
			await new Promise((r) => setTimeout(r, 3000));
			active--;
		});
		const { worker } = setup({ run, timeoutMs: 10_000 });
		await vi.advanceTimersByTimeAsync(20_000);
		expect(run.mock.calls.length).toBeGreaterThan(1);
		expect(max).toBe(1);
		const stopping = worker.stop(100);
		await vi.advanceTimersByTimeAsync(100);
		await stopping;
	});

	it("survives a repo failure and keeps waking", async () => {
		const repo = makeRepo();
		repo.claim.mockRejectedValueOnce(new Error("db down")).mockResolvedValue(true);
		const run = vi.fn().mockResolvedValue(undefined);
		const { log, worker } = setup({ run }, repo);
		await vi.advanceTimersByTimeAsync(10);
		expect(log).toHaveBeenCalledWith(expect.stringContaining("db down"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(run).toHaveBeenCalledTimes(1);
		await worker.stop();
	});

	it("stop() prevents further runs", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const { worker } = setup({ run });
		await vi.advanceTimersByTimeAsync(10);
		await worker.stop();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("stop() resolves within grace while a job hangs, aborting it", async () => {
		let signal!: AbortSignal;
		const run = vi.fn((ctx: { signal: AbortSignal }) => {
			signal = ctx.signal;
			return new Promise<void>(() => {});
		});
		const { worker } = setup({ run, timeoutMs: 60_000 });
		await vi.advanceTimersByTimeAsync(10);
		let done = false;
		const p = worker.stop(2000).then(() => {
			done = true;
		});
		await vi.advanceTimersByTimeAsync(1999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(2);
		await p;
		expect(done).toBe(true);
		expect(signal.aborted).toBe(true);
	});
});
