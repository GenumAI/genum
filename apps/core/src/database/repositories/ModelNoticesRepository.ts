import type { PrismaClient } from "@/prisma";

/** The primary key of a `ModelNotice` row. Milestone 0 is the day, -1 is "prompts moved". */
export type NoticeKey = {
	organizationId: number;
	vendor: string;
	modelName: string;
	date: string;
	milestone: number;
};

export function noticeKeyId(k: NoticeKey): string {
	return `${k.organizationId}|${k.vendor}|${k.modelName}|${k.date}|${k.milestone}`;
}

/** A `RetiredModelMove` not yet announced to its organization. */
export type PendingMove = {
	id: number;
	organizationId: number;
	promptId: number;
	promptName: string;
	projectId: number;
	target: "draft" | "commit";
	vendor: string;
	fromModel: string;
	toModel: string;
	retiredOn: string;
	changes: string[];
	at: Date;
};

export class ModelNoticesRepository {
	private prisma: PrismaClient;

	constructor(prisma: PrismaClient) {
		this.prisma = prisma;
	}

	/**
	 * The noticeKeyIds of the given keys that already have a row. One query over coarse `in`
	 * filters, narrowed to the exact keys in memory.
	 */
	public async findSent(keys: NoticeKey[]): Promise<Set<string>> {
		if (keys.length === 0) return new Set();
		const rows = await this.prisma.modelNotice.findMany({
			where: {
				organizationId: { in: unique(keys.map((k) => k.organizationId)) },
				modelName: { in: unique(keys.map((k) => k.modelName)) },
				date: { in: unique(keys.map((k) => k.date)) },
			},
			select: {
				organizationId: true,
				vendor: true,
				modelName: true,
				date: true,
				milestone: true,
			},
		});
		const asked = new Set(keys.map(noticeKeyId));
		return new Set(rows.map(noticeKeyId).filter((id) => asked.has(id)));
	}

	public async listPendingMoves(): Promise<PendingMove[]> {
		const rows = await this.prisma.retiredModelMove.findMany({
			where: { notifiedAt: null },
			include: { prompt: { select: { name: true, projectId: true } } },
			orderBy: { id: "asc" },
		});
		return rows.map((r) => ({
			id: r.id,
			organizationId: r.organizationId,
			promptId: r.promptId,
			promptName: r.prompt.name,
			projectId: r.prompt.projectId,
			target: r.target as PendingMove["target"],
			vendor: r.vendor,
			fromModel: r.fromModel,
			toModel: r.toModel,
			retiredOn: r.retiredOn,
			changes: r.changes,
			at: r.at,
		}));
	}

	/**
	 * A notice was delivered (or had nobody to go to): its milestones and its moves are
	 * recorded together, so a crash cannot leave one announced and the other pending.
	 */
	public async recordDelivered(notices: NoticeKey[], moveIds: number[], at: Date): Promise<void> {
		await this.prisma.$transaction([
			this.prisma.modelNotice.createMany({ data: notices, skipDuplicates: true }),
			...(moveIds.length > 0 ? [this.markMoves(moveIds, at)] : []),
		]);
	}

	/** Moves that could not be delivered for 48 h: marked notified, so they are not retried. */
	public async dropMoves(moveIds: number[], at: Date): Promise<void> {
		await this.markMoves(moveIds, at);
	}

	private markMoves(moveIds: number[], at: Date) {
		return this.prisma.retiredModelMove.updateMany({
			where: { id: { in: moveIds }, notifiedAt: null },
			data: { notifiedAt: at },
		});
	}
}

function unique<T>(values: T[]): T[] {
	return [...new Set(values)];
}
