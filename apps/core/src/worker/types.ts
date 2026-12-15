export type Job = {
	name: string;
	/** How often the runner wakes for this job. */
	everyMs: number;
	/** Slot length, default everyMs; a daily job is everyMs = 1h, slotMs = 24h. */
	slotMs?: number;
	timeoutMs: number;
	run(ctx: { signal: AbortSignal; slot: Date }): Promise<void>;
};
