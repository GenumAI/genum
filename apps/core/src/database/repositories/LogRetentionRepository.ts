import type { LogRetentionEpoch, PrismaClient } from "@/prisma";

/** The append-only history of LOG_CONTENT_RETENTION_DAYS (`days` null = keep forever). */
export class LogRetentionRepository {
	constructor(private readonly prisma: PrismaClient) {}

	/** Every epoch, oldest first. */
	list(): Promise<LogRetentionEpoch[]> {
		return this.prisma.logRetentionEpoch.findMany({
			orderBy: [{ effectiveAt: "asc" }, { id: "asc" }],
		});
	}

	latest(): Promise<LogRetentionEpoch | null> {
		return this.prisma.logRetentionEpoch.findFirst({
			orderBy: [{ effectiveAt: "desc" }, { id: "desc" }],
		});
	}

	/**
	 * `effectiveAt` is set here, not by the column default: CURRENT_TIMESTAMP into a
	 * timestamp without time zone is the session's local time, and the expiry rule compares
	 * it with UTC row timestamps.
	 */
	append(days: number | null): Promise<LogRetentionEpoch> {
		return this.prisma.logRetentionEpoch.create({ data: { days, effectiveAt: new Date() } });
	}
}
