import type { PrismaClient } from "@/prisma";

const MAX_ERROR_LENGTH = 2000;

export type WorkerJobResult = {
	status: "ok" | "error" | "timeout";
	ms: number;
	error?: string;
};

/**
 * The columns are TIMESTAMP(3) without a time zone and Prisma reads them as UTC, so every
 * `now()` here is taken `AT TIME ZONE 'UTC'`. A bare `now()` is a timestamptz that Postgres
 * casts through the session time zone, which stores local time on a non-UTC server and
 * shifts `lockedUntil` and `lastRunAt` by the zone offset.
 */
export class WorkerJobsRepository {
	private prisma: PrismaClient;

	constructor(prisma: PrismaClient) {
		this.prisma = prisma;
	}

	/** Create the job's row if it is missing. Safe to call from every replica. */
	public async ensure(name: string): Promise<void> {
		await this.prisma.$executeRaw`
			INSERT INTO "WorkerJob" ("name") VALUES (${name})
			ON CONFLICT ("name") DO NOTHING`;
	}

	/**
	 * Claim a time slot for this replica. One UPDATE decides it: it matches only when the slot
	 * is newer than the last one claimed and no live lock is held, so of N replicas waking in
	 * the same slot exactly one gets a row. A dead replica's lock lapses at `lockedUntil`, but
	 * its slot stays claimed (`slot < $slot` fails), so the same slot is never run twice.
	 */
	public async claim(name: string, slot: Date, me: string, timeoutMs: number): Promise<boolean> {
		const count = await this.prisma.$executeRaw`
			UPDATE "WorkerJob"
			SET "slot" = ${slot},
				"lockedBy" = ${me},
				"lockedUntil" = (now() AT TIME ZONE 'UTC') + (${timeoutMs} * interval '1 millisecond')
			WHERE "name" = ${name}
				AND ("slot" IS NULL OR "slot" < ${slot})
				AND ("lockedUntil" IS NULL OR "lockedUntil" < (now() AT TIME ZONE 'UTC'))`;
		return count === 1;
	}

	/**
	 * Record the run and release the lock, but only if this replica still holds it.
	 * Returns false when the row did not match, i.e. the lock was taken over meanwhile.
	 */
	public async finish(name: string, me: string, result: WorkerJobResult): Promise<boolean> {
		const error =
			result.status === "ok" ? null : (result.error ?? "").slice(0, MAX_ERROR_LENGTH) || null;
		const count = await this.prisma.$executeRaw`
			UPDATE "WorkerJob"
			SET "lastRunAt" = (now() AT TIME ZONE 'UTC'),
				"lastStatus" = ${result.status},
				"lastMs" = ${Math.round(result.ms)},
				"lastError" = ${error},
				"lockedBy" = NULL,
				"lockedUntil" = NULL
			WHERE "name" = ${name} AND "lockedBy" = ${me}`;
		return count === 1;
	}

	/** Every job's last completed run, for the failure-alerts job to tell whether one is late. */
	public async listRuns(): Promise<{ name: string; lastRunAt: Date | null }[]> {
		return this.prisma.workerJob.findMany({ select: { name: true, lastRunAt: true } });
	}
}
