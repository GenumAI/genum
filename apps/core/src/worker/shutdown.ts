import type { Server } from "node:http";

/** One budget for the whole shutdown. Compose files give core 15 s before Docker's SIGKILL. */
export const GRACE_MS = 10_000;

type ClosableServer = Pick<Server, "close"> & Partial<Pick<Server, "closeAllConnections">>;

function closeServer(server: ClosableServer): Promise<void> {
	// the callback also fires with an error when the server was not listening: done either way
	return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * Stop cleanly on SIGTERM/SIGINT: refuse new connections, then wait for in-flight requests
 * (long LLM runs) and a running job together, bounded by GRACE_MS, and exit 0. Connections
 * still open when the budget runs out are cut. A second signal exits 1 at once.
 */
export function installShutdown(
	server: ClosableServer,
	worker: { stop(graceMs?: number): Promise<void> },
	exit: (code: number) => never | void = process.exit,
	proc: Pick<NodeJS.Process, "on"> = process,
): void {
	let shuttingDown = false;

	const onSignal = async (signal: string) => {
		if (shuttingDown) {
			console.log(`${signal} received again, forcing exit`);
			exit(1);
			return;
		}
		shuttingDown = true;
		console.log(`${signal} received, draining for up to ${GRACE_MS} ms`);

		let budgetTimer: NodeJS.Timeout | undefined;
		const budget = new Promise<false>((resolve) => {
			budgetTimer = setTimeout(() => resolve(false), GRACE_MS);
		});
		const stopped = worker
			.stop(GRACE_MS)
			.catch((error) => console.error("worker stop failed:", error));
		const drained = Promise.allSettled([closeServer(server), stopped]).then(
			() => true as const,
		);
		const clean = await Promise.race([drained, budget]);
		clearTimeout(budgetTimer);

		if (clean) {
			console.log("shutdown drained, exiting");
		} else {
			server.closeAllConnections?.();
			console.log(`shutdown forced after ${GRACE_MS} ms, open connections closed, exiting`);
		}
		exit(0);
	};

	proc.on("SIGTERM", () => void onSignal("SIGTERM"));
	proc.on("SIGINT", () => void onSignal("SIGINT"));
}
