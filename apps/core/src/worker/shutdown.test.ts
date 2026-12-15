import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GRACE_MS, installShutdown } from "./shutdown";

function setup() {
	const handlers = new Map<string, () => void>();
	const proc = {
		on: vi.fn((sig: string, fn: () => void) => handlers.set(sig, fn)),
	};
	let finishClose!: () => void;
	const server = {
		close: vi.fn((cb: () => void) => {
			finishClose = cb;
		}),
		closeAllConnections: vi.fn(),
	};
	const worker = { stop: vi.fn().mockResolvedValue(undefined) };
	const exit = vi.fn();
	installShutdown(server as any, worker, exit as any, proc as any);
	return { handlers, server, worker, exit, finishClose: () => finishClose() };
}

describe("installShutdown", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("keeps GRACE_MS at 10 s", () => {
		expect(GRACE_MS).toBe(10_000);
	});

	it("exits 0 only after both the server has closed and the worker has stopped", async () => {
		const { handlers, server, worker, exit, finishClose } = setup();
		let stopWorker!: () => void;
		worker.stop.mockReturnValue(new Promise<void>((r) => (stopWorker = r)));
		handlers.get("SIGTERM")?.();
		expect(server.close).toHaveBeenCalledTimes(1);
		expect(worker.stop).toHaveBeenCalledWith(10_000);

		stopWorker();
		await vi.advanceTimersByTimeAsync(100);
		expect(exit).not.toHaveBeenCalled(); // an in-flight request still holds the server open

		finishClose();
		await vi.advanceTimersByTimeAsync(0);
		expect(exit).toHaveBeenCalledWith(0);
		expect(exit).toHaveBeenCalledTimes(1);
		expect(server.closeAllConnections).not.toHaveBeenCalled();
		expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining("drained"));
	});

	it("exits 0 by GRACE_MS and cuts open connections when the server never closes", async () => {
		const { handlers, server, exit } = setup();
		handlers.get("SIGTERM")?.();
		await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(server.closeAllConnections).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(0);
		expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining("forced"));
	});

	it("still exits 0 when worker.stop rejects", async () => {
		const { handlers, worker, exit, finishClose } = setup();
		worker.stop.mockRejectedValue(new Error("db down"));
		handlers.get("SIGINT")?.();
		finishClose();
		await vi.advanceTimersByTimeAsync(0);
		expect(console.error).toHaveBeenCalledWith("worker stop failed:", expect.any(Error));
		expect(exit).toHaveBeenCalledWith(0);
	});

	it("a second signal exits 1 at once", () => {
		const { handlers, worker, exit } = setup();
		worker.stop.mockReturnValue(new Promise(() => {}));
		handlers.get("SIGINT")?.();
		expect(exit).not.toHaveBeenCalled();
		handlers.get("SIGTERM")?.();
		expect(exit).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(1);
	});
});
