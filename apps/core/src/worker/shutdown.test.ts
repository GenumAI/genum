import { describe, it, expect, vi } from "vitest";
import { installShutdown } from "./shutdown";

function setup() {
	const handlers = new Map<string, () => void>();
	const proc = {
		on: vi.fn((sig: string, fn: () => void) => handlers.set(sig, fn)),
		once: vi.fn((sig: string, fn: () => void) => handlers.set(sig, fn)),
	};
	const server = { close: vi.fn() };
	const worker = { stop: vi.fn().mockResolvedValue(undefined) };
	const exit = vi.fn();
	installShutdown(server as any, worker, exit as any, proc as any);
	return { handlers, server, worker, exit };
}

describe("installShutdown", () => {
	it("on SIGTERM closes the server, stops the worker with 10000 and exits 0", async () => {
		const { handlers, server, worker, exit } = setup();
		handlers.get("SIGTERM")?.();
		await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
		expect(server.close).toHaveBeenCalledTimes(1);
		expect(worker.stop).toHaveBeenCalledWith(10_000);
	});

	it("a second signal exits at once", async () => {
		const { handlers, worker, exit } = setup();
		worker.stop.mockReturnValue(new Promise(() => {}));
		handlers.get("SIGINT")?.();
		expect(exit).not.toHaveBeenCalled();
		handlers.get("SIGTERM")?.();
		expect(exit).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(0);
	});
});
