import type { AlertIncident, PrismaClient } from "@/prisma";

export type IncidentScope = "org" | "genum" | "system";

/** What makes two failures the same incident. `organizationId` is null for genum and system. */
export type IncidentKey = {
	scope: IncidentScope;
	organizationId: number | null;
	vendor: string;
	kind: string;
};

export class AlertIncidentsRepository {
	private prisma: PrismaClient;

	constructor(prisma: PrismaClient) {
		this.prisma = prisma;
	}

	public async listOpen(): Promise<AlertIncident[]> {
		return this.prisma.alertIncident.findMany({ where: { status: "open" } });
	}

	/**
	 * Opens the incident for `key`, or returns the one already open. Two overlapping runs can
	 * both find no open incident and both try to open one; the partial unique index
	 * `AlertIncident_open_key_key` (migration 20261217100000, raw SQL because Prisma cannot
	 * express it) lets one of them win, and the loser reads the winner's row back.
	 *
	 * `firstSeenAt` is this run; `lastErrorAt` is the window's real last error.
	 */
	public async open(
		key: IncidentKey,
		firstSeenAt: Date,
		lastErrorAt: Date,
		errorCount: number,
	): Promise<AlertIncident> {
		try {
			return await this.prisma.alertIncident.create({
				data: {
					scope: key.scope,
					organizationId: key.organizationId,
					vendor: key.vendor,
					kind: key.kind,
					status: "open",
					firstSeenAt,
					lastErrorAt,
					errorCount,
				},
			});
		} catch (e) {
			if (!isUniqueViolation(e)) throw e;
			const existing = await this.prisma.alertIncident.findFirst({
				where: {
					scope: key.scope,
					organizationId: key.organizationId,
					vendor: key.vendor,
					kind: key.kind,
					status: "open",
				},
			});
			if (!existing) throw e;
			return existing;
		}
	}

	/** `errorCount` is the latest qualifying window's count, not a running total. */
	public async extend(id: number, lastErrorAt: Date, errorCount: number): Promise<void> {
		await this.prisma.alertIncident.update({
			where: { id },
			data: { lastErrorAt, errorCount },
		});
	}

	/**
	 * One event recorded (delivered, or dropped after 24 h). The update matches only while
	 * `notifyCount` is still the one the event was computed from, so two runs racing on the
	 * same incident record it once. Returns false if notifyCount moved meanwhile.
	 */
	public async recordNotified(
		id: number,
		expectedNotifyCount: number,
		at: Date,
		resolve: boolean,
	): Promise<boolean> {
		const { count } = await this.prisma.alertIncident.updateMany({
			where: { id, notifyCount: expectedNotifyCount },
			data: {
				notifyCount: { increment: 1 },
				lastNotifiedAt: at,
				...(resolve ? { status: "resolved", resolvedAt: at } : {}),
			},
		});
		return count === 1;
	}

	/** Resolve without an announcement. The notify fields stay as they were. */
	public async close(id: number, at: Date): Promise<void> {
		await this.prisma.alertIncident.update({
			where: { id },
			data: { status: "resolved", resolvedAt: at },
		});
	}
}

/** Prisma reports a unique violation as P2002; through the pg adapter the cause is 23505. */
function isUniqueViolation(e: unknown): boolean {
	if (typeof e !== "object" || e === null) return false;
	const err = e as {
		code?: unknown;
		meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } } };
	};
	if (err.code === "P2002" || err.code === "23505") return true;
	const cause = err.meta?.driverAdapterError?.cause;
	return cause?.originalCode === "23505" || cause?.kind === "UniqueConstraintViolation";
}
