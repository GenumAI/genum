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

	public async open(key: IncidentKey, at: Date, errorCount: number): Promise<AlertIncident> {
		return this.prisma.alertIncident.create({
			data: {
				scope: key.scope,
				organizationId: key.organizationId,
				vendor: key.vendor,
				kind: key.kind,
				status: "open",
				firstSeenAt: at,
				lastErrorAt: at,
				errorCount,
			},
		});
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
