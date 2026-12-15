import { type PrismaClient, type User, OrganizationRole, ProjectRole } from "@/prisma";
import type { Prisma } from "@/prisma";
import type { OrganizationUpdateType } from "@/services/validate";
import { NEW_PERSONAL_ORG_QUOTA_USD, NEW_SHARED_ORG_QUOTA_USD } from "@/constants/quota";

/** One charge: the balance before and after, and the grant it was taken from. */
export type QuotaCharge = {
	organizationId: number;
	previousBalance: number;
	balance: number;
	grantedAmount: number;
	grantedAt: Date;
	notifiedLevel: number;
};

/** How long a 100% quota notice silences the organization's `no_provider_key` failure alerts. */
export const FULL_QUOTA_SUPPRESS_MS = 7 * 86_400_000;

export class OrganizationRepository {
	private prisma: PrismaClient;

	constructor(prisma: PrismaClient) {
		this.prisma = prisma;
	}

	public async getOrganizationById(orgId: number) {
		return await this.prisma.organization.findUnique({
			where: {
				id: orgId,
			},
		});
	}

	public async updateOrganization(orgID: number, data: OrganizationUpdateType) {
		return await this.prisma.organization.update({
			where: { id: orgID },
			data,
		});
	}

	public async getQuotaByOrgId(orgId: number) {
		return await this.prisma.organizationQuota.findUniqueOrThrow({
			where: {
				organizationId: orgId,
			},
		});
	}

	/**
	 * Who is told about an organization's failures: its OWNER and ADMIN members, read live
	 * at send time. Closed accounts are still members (their email is a tombstone); the
	 * caller drops them. Null when the organization is gone.
	 */
	public async getAlertAudience(
		orgId: number,
	): Promise<{ id: number; name: string; emails: string[] } | null> {
		const org = await this.prisma.organization.findUnique({
			where: { id: orgId },
			select: {
				id: true,
				name: true,
				members: {
					where: { role: { in: [OrganizationRole.OWNER, OrganizationRole.ADMIN] } },
					select: { user: { select: { email: true } } },
				},
			},
		});
		if (!org) return null;
		return { id: org.id, name: org.name, emails: org.members.map((m) => m.user.email) };
	}

	public async getOrganizationMembers(orgId: number) {
		return await this.prisma.organization.findUnique({
			where: {
				id: orgId,
			},
			include: {
				members: {
					include: {
						user: {
							select: {
								id: true,
								email: true,
								name: true,
								picture: true,
							},
						},
					},
				},
			},
		});
	}

	public async getMembersNotInProject(orgId: number, projId: number) {
		return await this.prisma.organizationMember.findMany({
			where: {
				organizationId: orgId,
				user: {
					projectMemberships: {
						none: {
							projectId: projId,
						},
					},
				},
			},
			include: {
				user: {
					select: {
						id: true,
						email: true,
						name: true,
						picture: true,
					},
				},
			},
		});
	}

	public async getOrganizationProjects(orgId: number) {
		return await this.prisma.project.findMany({
			where: {
				organizationId: orgId,
			},
			include: {
				_count: {
					select: {
						members: true,
						Prompts: true,
					},
				},
			},
		});
	}

	public async createPersonalOrganization(user: User) {
		const newUserOrganization = await this.prisma.organization.create({
			data: {
				name: "Personal organization",
				description: `Personal organization for ${user.email}`,
				personal: true,
				members: {
					create: {
						userId: user.id,
						role: OrganizationRole.OWNER,
					},
				},
				projects: {
					create: {
						name: "Personal Project",
						description: `Personal project for ${user.email}`,
						initial: true,
						members: {
							create: {
								userId: user.id,
								role: ProjectRole.ADMIN,
							},
						},
					},
				},
				quota: {
					create: {
						balance: NEW_PERSONAL_ORG_QUOTA_USD,
						grantedAmount: NEW_PERSONAL_ORG_QUOTA_USD,
					},
				},
			},
			include: {
				projects: true,
			},
		});

		return newUserOrganization;
	}

	public async createSharedOrganization(name: string, description: string, userId: number) {
		const newSharedOrganization = await this.prisma.organization.create({
			data: {
				name,
				description,
				personal: false,
				members: {
					create: {
						userId: userId,
						role: OrganizationRole.OWNER,
					},
				},
				projects: {
					create: {
						name: "Default Project",
						description: `Default project for ${name} organization`,
						initial: true,
						members: {
							create: {
								userId: userId,
								role: ProjectRole.ADMIN,
							},
						},
					},
				},
				quota: {
					create: {
						balance: NEW_SHARED_ORG_QUOTA_USD,
						grantedAmount: NEW_SHARED_ORG_QUOTA_USD,
					},
				},
			},
			include: {
				projects: true,
			},
		});

		return newSharedOrganization;
	}

	/**
	 * Create system organization with initial project (without members)
	 * Used for creating the system organization during database seeding
	 */
	public async createSystemOrganization(
		name: string,
		description: string,
		projectName: string,
		projectDescription: string,
	) {
		const systemOrganization = await this.prisma.organization.create({
			data: {
				name,
				description,
				personal: false,
				quota: {
					create: {
						balance: NEW_SHARED_ORG_QUOTA_USD,
						grantedAmount: NEW_SHARED_ORG_QUOTA_USD,
					},
				},
				projects: {
					create: {
						name: projectName,
						description: projectDescription,
						initial: true,
					},
				},
			},
			include: {
				projects: true,
			},
		});

		return systemOrganization;
	}

	public async getMemberByUserId(organizationId: number, userId: number) {
		return await this.prisma.organizationMember.findUnique({
			where: {
				userId_organizationId: {
					organizationId,
					userId,
				},
			},
		});
	}

	public async getMemberByEmail(orgId: number, email: string) {
		return await this.prisma.organizationMember.findFirst({
			where: {
				organizationId: orgId,
				user: {
					email,
				},
			},
		});
	}

	public async getMemberById(orgId: number, memberId: number) {
		return await this.prisma.organizationMember.findUnique({
			where: {
				id: memberId,
				organizationId: orgId,
			},
		});
	}

	public async getOrganizationOwners(orgId: number) {
		return await this.prisma.organizationMember.findMany({
			where: {
				organizationId: orgId,
				role: OrganizationRole.OWNER,
			},
		});
	}

	public async updateMemberRole(memberId: number, role: OrganizationRole) {
		return await this.prisma.organizationMember.update({
			where: {
				id: memberId,
			},
			data: {
				role,
			},
		});
	}

	public async deleteMember(memberId: number) {
		return await this.prisma.organizationMember.delete({
			where: {
				id: memberId,
			},
		});
	}

	public async inviteMember(orgId: number, email: string, role: OrganizationRole) {
		// Check if invitation already exists
		const existingInvitation = await this.prisma.organizationInvitation.findUnique({
			where: {
				email_organizationId: {
					email,
					organizationId: orgId,
				},
			},
		});

		if (existingInvitation) {
			throw new Error("Invitation already exists for this email");
		}

		// Create new invitation
		return await this.prisma.organizationInvitation.create({
			data: {
				email,
				organizationId: orgId,
				role,
				expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
			},
		});
	}

	public async addMemberToOrganization(orgId: number, userId: number, role: OrganizationRole) {
		return await this.prisma.organizationMember.create({
			data: {
				organizationId: orgId,
				userId,
				role,
			},
		});
	}

	public async getInvitationByToken(token: string) {
		return await this.prisma.organizationInvitation.findUnique({
			where: { token },
			include: {
				organization: {
					select: {
						id: true,
						name: true,
					},
				},
			},
		});
	}

	public async getOrganizationInvites(orgId: number) {
		return await this.prisma.organizationInvitation.findMany({
			where: {
				organizationId: orgId,
				expiresAt: {
					gt: new Date(),
				},
			},
			orderBy: {
				createdAt: "desc",
			},
		});
	}

	public async deleteInvitation(token: string) {
		return await this.prisma.organizationInvitation.delete({
			where: { token },
		});
	}

	/**
	 * Take `amount` USD off an organization's quota (down to 0) in one statement, and return
	 * the balance before and after with the grant it was charged against. The CTE locks the
	 * row, so concurrent charges queue on it and none is lost; `prev` is the row as locked,
	 * which is the old balance on Postgres 17 (no `RETURNING OLD`). `updatedAt` is set here
	 * because `@updatedAt` is applied by the Prisma client, which raw SQL bypasses.
	 *
	 * Null when there is no quota row, or when `amount` is not a finite positive number (a
	 * non-finite one is also warned about, as a pricing bug; 0 and below are free runs): no
	 * query then, since `'NaN' > x` is true in Postgres and the top-up trigger would take a
	 * NaN balance for a new grant.
	 */
	public async chargeQuota(orgId: number, amount: number): Promise<QuotaCharge | null> {
		if (!Number.isFinite(amount)) {
			// A cost that is not a number is a pricing bug, not a free run: say so.
			console.warn(`[quota] not charging org ${orgId}: amount ${amount} is not finite`);
			return null;
		}
		if (amount <= 0) return null;

		const rows = await this.prisma.$queryRaw<QuotaCharge[]>`
			WITH prev AS (
				SELECT "id", "balance" FROM "OrganizationQuota"
				WHERE "organizationId" = ${orgId}
				FOR UPDATE
			)
			UPDATE "OrganizationQuota" q
			SET "balance" = GREATEST(prev."balance" - ${amount}, 0),
				"updatedAt" = (now() AT TIME ZONE 'UTC')
			FROM prev
			WHERE q."id" = prev."id"
			RETURNING q."organizationId", prev."balance" AS "previousBalance", q."balance",
				q."grantedAmount", q."grantedAt", q."notifiedLevel"`;

		const charge = rows[0] ?? null;
		if (charge) {
			console.log(
				`Charging ${amount} to org ${orgId}. Balance: ${charge.previousBalance} -> ${charge.balance}`,
			);
		}
		return charge;
	}

	/**
	 * Record that the `level` quota notice for the grant made at `grantedAt` was sent. Matches
	 * only while the level is lower and the grant is still that one, so it never lowers the
	 * level and never stamps a grant made after the charge. True iff a row was updated.
	 */
	public async recordQuotaNotice(
		orgId: number,
		level: 80 | 100,
		grantedAt: Date,
		at: Date,
	): Promise<boolean> {
		const { count } = await this.prisma.organizationQuota.updateMany({
			where: { organizationId: orgId, notifiedLevel: { lt: level }, grantedAt },
			data: { notifiedLevel: level, notifiedAt: at },
		});
		return count === 1;
	}

	/** True while the organization's 100% quota notice is less than 7 days old. */
	public async isFullQuotaNoticeActive(orgId: number, now: Date): Promise<boolean> {
		const quota = await this.prisma.organizationQuota.findUnique({
			where: { organizationId: orgId },
			select: { notifiedLevel: true, notifiedAt: true },
		});
		return (
			quota?.notifiedLevel === 100 &&
			quota.notifiedAt !== null &&
			now.getTime() - quota.notifiedAt.getTime() < FULL_QUOTA_SUPPRESS_MS
		);
	}

	public async deleteExpiredInvites() {
		const deleted = await this.prisma.organizationInvitation.deleteMany({
			where: {
				expiresAt: {
					lt: new Date(),
				},
			},
		});

		return deleted.count;
	}

	public resetPromptsToDefaultModel(
		modelIds: number[],
		defaultModelId: number,
		defaultModelConfig: Record<string, unknown>,
	) {
		return this.prisma.prompt.updateMany({
			where: { languageModelId: { in: modelIds } },
			data: {
				languageModelId: defaultModelId,
				languageModelConfig: defaultModelConfig as Prisma.InputJsonValue,
			},
		});
	}

	public resetPromptVersionsToDefaultModel(
		modelIds: number[],
		defaultModelId: number,
		defaultModelConfig: Record<string, unknown>,
	) {
		return this.prisma.promptVersion.updateMany({
			where: { languageModelId: { in: modelIds } },
			data: {
				languageModelId: defaultModelId,
				languageModelConfig: defaultModelConfig as Prisma.InputJsonValue,
			},
		});
	}

	public async runTransaction(operations: Prisma.PrismaPromise<unknown>[]) {
		return await this.prisma.$transaction(operations);
	}

	/**
	 * Update a custom model's configuration
	 */
	public async updateCustomModel(
		modelId: number,
		data: {
			displayName?: string;
			promptPrice?: number;
			completionPrice?: number;
			contextTokensMax?: number;
			completionTokensMax?: number;
			description?: string;
			parametersConfig?: Record<string, unknown>;
		},
	) {
		const { parametersConfig, ...rest } = data;
		return await this.prisma.languageModel.update({
			where: { id: modelId },
			data: {
				...rest,
				parametersConfig: parametersConfig
					? (parametersConfig as Prisma.InputJsonValue)
					: undefined,
				updatedAt: new Date(),
			},
		});
	}
}
