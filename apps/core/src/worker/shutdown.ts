import type { Server } from "node:http";

const GRACE_MS = 10_000;

/**
 * Stop cleanly on SIGTERM/SIGINT: refuse new connections, give a running job
 * up to 10 s, then exit 0. A second signal exits at once.
 */
export function installShutdown(
	server: Pick<Server, "close">,
	worker: { stop(graceMs?: number): Promise<void> },
	exit: (code: number) => never | void = process.exit,
	proc: Pick<NodeJS.Process, "on"> = process,
): void {
	let shuttingDown = false;

	const onSignal = (signal: string) => {
		if (shuttingDown) {
			exit(0);
			return;
		}
		shuttingDown = true;
		console.log(`${signal} received, shutting down`);
		server.close();
		worker
			.stop(GRACE_MS)
			.catch((error) => console.error("worker stop failed:", error))
			.finally(() => exit(0));
	};

	proc.on("SIGTERM", () => onSignal("SIGTERM"));
	proc.on("SIGINT", () => onSignal("SIGINT"));
}
