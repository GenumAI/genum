import type { Request, Response } from "express";
import { db } from "@/database/db";
import { OrganizationRole } from "@/prisma";
import {
	numberSchema,
	OrganizationMemberInviteSchema,
	OrganizationMemberUpdateSchema,
	stringSchema,
	ProjectCreateSchema,
	OrganizationApiKeyCreateSchema,
	OrganizationUpdateSchema,
	OrganizationUsageStatsSchema,
	CustomProviderApiKeyCreateSchema,
	TestProviderConnectionSchema,
	UpdateCustomModelSchema,
	ToggleModelSchema,
} from "../services/validate";
import { getOrganizationDailyUsageStats } from "../services/logger/logger";
import {
	OrganizationService,
	ProviderNotConfiguredError,
	ProviderNoBaseUrlError,
	ProviderDeleteNotAllowedError,
} from "@/services/organization.service";
import { PromptService } from "@/services/prompt.service";
import { ProjectService } from "@/services/project.service";
import { listOpenAICompatibleModels, testProviderConnection } from "@/ai/providers/openai/models";
import { canAssignOrgRole, canManageOrgMember } from "@/auth/org-role-policy";
import {
	assertCustomEndpointAllowed,
	CustomEndpointRejectedError,
} from "@/utils/egress/custom-endpoint";

export const KEY_REQUIRED_FOR_NEW_URL = "Enter the API key again when changing the provider URL";

/** Whether two provider base URLs name the same endpoint (case of scheme/host, trailing slash). */
function sameBaseUrl(a: string | null | undefined, b: string): boolean {
	const normalize = (url: string) => {
		try {
			return new URL(url.trim()).href.replace(/\/+$/, "");
		} catch {
			return url.trim().replace(/\/+$/, "");
		}
	};
	return !!a && normalize(a) === normalize(b);
}

/** Answers 400 and returns false when a custom provider URL may not be used on this instance. */
async function customEndpointAllowed(res: Response, baseUrl: string): Promise<boolean> {
	try {
		await assertCustomEndpointAllowed(baseUrl);
		return true;
	} catch (e) {
		if (e instanceof CustomEndpointRejectedError) {
			res.status(400).json({ success: false, error: e.message });
			return false;
		}
		throw e;
	}
}

export class OrganizationController {
	private readonly organizationService: OrganizationService;
	private readonly promptService: PromptService;
	private readonly projectService: ProjectService;

	constructor() {
		this.organizationService = new OrganizationService(db);
		this.promptService = new PromptService(db);
		this.projectService = new ProjectService(db);
	}

	public async getOrganizationDetails(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const organization = await db.organization.getOrganizationById(metadata.orgID);

		res.status(200).json({
			organization,
		});
	}

	public async updateOrganization(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const data = OrganizationUpdateSchema.parse(req.body);

		const updatedOrganization = await db.organization.updateOrganization(metadata.orgID, data);

		res.status(200).json({ organization: updatedOrganization });
	}

	public async getOrganizationMembers(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const members = await db.organization.getOrganizationMembers(metadata.orgID);

		res.status(200).json({
			members,
		});
	}

	public async getOrganizationProjects(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const projects = await db.organization.getOrganizationProjects(metadata.orgID);

		res.status(200).json({
			projects,
		});
	}

	public async createProject(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const data = ProjectCreateSchema.parse(req.body);

		const project = await db.project.createSharedProject(metadata.orgID, data);

		res.status(200).json({
			project,
		});
	}

	public async getMembersNotInProject(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const members = await db.organization.getMembersNotInProject(
			metadata.orgID,
			metadata.projID,
		);

		res.status(200).json({
			members,
		});
	}

	public async updateMemberRole(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const memberId = numberSchema.parse(req.params.memberId);
		const { role: newRole } = OrganizationMemberUpdateSchema.parse(req.body);

		const member = await db.organization.getMemberById(metadata.orgID, memberId);
		if (!member) {
			res.status(404).json({ error: "Member not found" });
			return;
		}

		const actorRole = req.genumMeta.organizationMember.role;
		if (!canManageOrgMember(actorRole, member.role)) {
			res.status(403).json({
				error: "You cannot change the role of a member whose role is higher than yours",
			});
			return;
		}
		if (!canAssignOrgRole(actorRole, newRole)) {
			res.status(403).json({ error: "You cannot assign a role higher than your own" });
			return;
		}

		if (member.role === OrganizationRole.OWNER && newRole !== OrganizationRole.OWNER) {
			const owners = await db.organization.getOrganizationOwners(metadata.orgID);
			if (owners.length <= 1) {
				res.status(400).json({
					error: "Cannot change role of the last organization owner",
				});
				return;
			}
		}

		const updatedMember = await db.organization.updateMemberRole(memberId, newRole);

		await this.organizationService.updateMemberRoleSideEffects(metadata.orgID, member, newRole);

		res.status(200).json({ member: updatedMember });
	}

	public async deleteProject(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const projectId = numberSchema.parse(req.params.projectId);

		// Scoped to the caller's organization: another organization's project is answered
		// exactly like one that does not exist.
		const project = await db.project.getOrganizationProject(metadata.orgID, projectId);
		if (!project) {
			res.status(404).json({ error: "Project not found" });
			return;
		}
		if (project.initial) {
			res.status(400).json({ error: "Initial project cannot be deleted" });
			return;
		}

		await db.project.deleteProject(projectId, metadata.orgID);
		res.status(200).json({ message: "Project deleted successfully" });
	}

	public async deleteMember(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const memberId = numberSchema.parse(req.params.memberId);

		const member = await db.organization.getMemberById(metadata.orgID, memberId);
		if (!member) {
			res.status(404).json({ error: "Member not found" });
			return;
		}

		if (member.userId === metadata.userID) {
			res.status(400).json({ error: "You cannot delete yourself" });
			return;
		}

		if (!canManageOrgMember(req.genumMeta.organizationMember.role, member.role)) {
			res.status(403).json({
				error: "You cannot remove a member whose role is higher than yours",
			});
			return;
		}

		if (member.role === OrganizationRole.OWNER) {
			const owners = await db.organization.getOrganizationOwners(metadata.orgID);
			if (owners.length <= 1) {
				res.status(400).json({ error: "Cannot delete the last owner" });
				return;
			}
		}

		await this.projectService.removeUserFromAllProjects(metadata.orgID, member.userId);
		await db.organization.deleteMember(memberId);

		res.status(200).json({ message: "Member deleted successfully" });
	}

	public async inviteMember(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const { email, role } = OrganizationMemberInviteSchema.parse(req.body);
		const org = req.genumMeta.organization;

		if (!canAssignOrgRole(req.genumMeta.organizationMember.role, role)) {
			res.status(403).json({
				error: "You cannot invite a member with a role higher than your own",
			});
			return;
		}

		const { invitation, inviteUrl } = await this.organizationService.createMemberInvitation(
			metadata.orgID,
			email,
			role,
			org.name,
		);

		res.status(200).json({
			invitation,
			inviteUrl,
		});
	}

	public async deleteOrganizationInvite(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const token = stringSchema.parse(req.params.token);

		// Check if invite exists and belongs to the organization
		const invite = await db.organization.getInvitationByToken(token);
		if (!invite) {
			res.status(404).json({ error: "Invitation not found" });
			return;
		}

		if (invite.organizationId !== metadata.orgID) {
			res.status(403).json({ error: "Not authorized to delete this invitation" });
			return;
		}

		await db.organization.deleteInvitation(token);
		res.status(200).json({ message: "Invitation deleted successfully" });
	}

	public async getOrganizationInvites(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const invites = await db.organization.getOrganizationInvites(metadata.orgID);

		res.status(200).json({
			invites,
		});
	}

	public async getOrganizationApiKeys(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const keys = await db.providerKeys.getOrganizationApiKeys(metadata.orgID);

		res.status(200).json({
			keys,
		});
	}

	public async addOrganizationApiKey(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const { vendor, key } = OrganizationApiKeyCreateSchema.parse(req.body);

		const apiKey = await db.providerKeys.addOrganizationApiKey(metadata.orgID, vendor, key);

		res.status(200).json({
			id: apiKey.id,
			vendor: apiKey.vendor,
			publicKey: apiKey.publicKey,
			createdAt: apiKey.createdAt,
			updatedAt: apiKey.updatedAt,
		});
	}

	public async deleteOrganizationApiKey(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const id = numberSchema.parse(req.params.id);

		await db.providerKeys.deleteOrganizationApiKey(metadata.orgID, id);

		res.status(200).json({
			message: "API key deleted successfully",
		});
	}

	public async getProjectKeys(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const keys = await db.project.getProjectApiKeysByOrganizationId(metadata.orgID);

		res.status(200).json({
			keys,
		});
	}

	public async getOrganizationDailyUsageStats(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const { fromDate, toDate, projectId, timeZone } = OrganizationUsageStatsSchema.parse(
			req.query,
		);
		let projectIds: number[];

		if (projectId) {
			projectIds = [Number(projectId)];
		} else {
			const projects = await db.organization.getOrganizationProjects(metadata.orgID);
			projectIds = (projects as Array<{ id: number }>).map((p) => p.id);
		}

		const stats = await getOrganizationDailyUsageStats(
			metadata.orgID,
			projectIds,
			fromDate,
			toDate,
			timeZone,
		);
		res.status(200).json(stats);
	}

	public async getOrganizationQuota(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const quotaFull = await db.organization.getQuotaByOrgId(metadata.orgID);
		if (!quotaFull) {
			res.status(404).json({ error: "Quota not found" });
			return;
		}

		const quota = {
			balance: quotaFull.balance,
		};
		res.status(200).json({
			quota,
		});
	}

	// ==================== Custom Provider Endpoints ====================

	/**
	 * Test connection to a custom OpenAI-compatible provider
	 * POST /api/organization/providers/test
	 */
	public async testCustomProviderConnection(req: Request, res: Response) {
		const { apiKey, baseUrl } = TestProviderConnectionSchema.parse(req.body);
		if (!(await customEndpointAllowed(res, baseUrl))) return;

		const isConnected = await testProviderConnection(apiKey, baseUrl);

		if (!isConnected) {
			res.status(400).json({
				success: false,
				error: "Failed to connect to provider. Check API key and URL.",
			});
			return;
		}

		// Also fetch models to show what's available
		const result = await listOpenAICompatibleModels(apiKey, baseUrl);

		res.status(200).json({
			success: true,
			models: result.models,
		});
	}

	/**
	 * Create or update the custom OpenAI-compatible provider (only one per org)
	 * POST /api/organization/provider
	 */
	public async upsertCustomProvider(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const data = CustomProviderApiKeyCreateSchema.parse(req.body);
		if (!(await customEndpointAllowed(res, data.baseUrl))) return;

		// No key in the request means "keep the stored one" (the client never receives it).
		const existing = data.key ? null : await db.providerKeys.getCustomProvider(metadata.orgID);
		// The stored key is only reused for the URL it was entered for: sending it to a
		// different endpoint needs the key typed again.
		if (existing?.key && !sameBaseUrl(existing.baseUrl, data.baseUrl)) {
			res.status(400).json({ error: KEY_REQUIRED_FOR_NEW_URL });
			return;
		}
		const apiKey = data.key || existing?.key || "";

		// Test connection first
		const isConnected = await testProviderConnection(apiKey, data.baseUrl);
		if (!isConnected) {
			res.status(400).json({
				error: "Failed to connect to provider. Check API key and URL.",
			});
			return;
		}

		const modelsResult = await listOpenAICompatibleModels(apiKey, data.baseUrl);
		if (modelsResult.error) {
			res.status(400).json({
				error: modelsResult.error,
			});
			return;
		}

		const provider = await db.providerKeys.upsertCustomProvider(metadata.orgID, data);

		await this.organizationService.syncProviderModels(
			metadata.orgID,
			provider.id,
			modelsResult.models.map((model) => ({
				name: model.id,
				displayName: model.name,
			})),
		);

		res.status(200).json({
			provider: {
				id: provider.id,
				name: provider.name,
				baseUrl: provider.baseUrl,
				publicKey: provider.publicKey,
				createdAt: provider.createdAt,
				updatedAt: provider.updatedAt,
			},
		});
	}

	/**
	 * Get the custom provider for the organization (if exists)
	 * GET /api/organization/provider
	 */
	public async getCustomProvider(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const provider = await db.providerKeys.getCustomProviderPublic(metadata.orgID);

		res.status(200).json({ provider });
	}

	/**
	 * Delete the custom OpenAI-compatible provider
	 * DELETE /api/organization/provider
	 */
	public async deleteCustomProvider(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		try {
			const deleted = await this.organizationService.deleteCustomProvider(metadata.orgID);
			if (!deleted) {
				res.status(404).json({ error: "Custom provider not configured" });
				return;
			}

			res.status(200).json({ message: "Custom provider deleted successfully" });
		} catch (e) {
			if (e instanceof ProviderDeleteNotAllowedError) {
				res.status(409).json({
					error: e.message,
					promptUsageCount: e.promptUsageCount,
					productiveCommitUsageCount: e.productiveCommitUsageCount,
					promptUsagePrompts: e.promptUsagePrompts,
					productiveCommitUsagePrompts: e.productiveCommitUsagePrompts,
				});
				return;
			}

			throw e;
		}
	}

	/**
	 * Check if the custom provider can be deleted
	 * GET /api/organization/provider/delete-status
	 */
	public async getCustomProviderDeleteStatus(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const status = await this.organizationService.getCustomProviderDeleteStatus(metadata.orgID);
		if (!status) {
			res.status(404).json({ error: "Custom provider not configured" });
			return;
		}

		res.status(200).json({ status });
	}

	/**
	 * Sync models from the custom provider to the database
	 * POST /api/organization/provider/models/sync
	 */
	public async syncProviderModels(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		try {
			const provider = await this.organizationService.getValidatedCustomProvider(
				metadata.orgID,
			);

			if (!(await customEndpointAllowed(res, provider.baseUrl))) return;

			// Fetch models from provider
			const result = await listOpenAICompatibleModels(provider.key, provider.baseUrl);

			if (result.error) {
				res.status(400).json({ error: result.error });
				return;
			}

			// Sync to database
			const syncResult = await this.organizationService.syncProviderModels(
				metadata.orgID,
				provider.id,
				result.models.map((m) => ({ name: m.id, displayName: m.name })),
			);

			res.status(200).json({
				message: "Models synced successfully",
				...syncResult,
			});
		} catch (e) {
			if (e instanceof ProviderNotConfiguredError) {
				res.status(404).json({ error: e.message });
				return;
			}
			if (e instanceof ProviderNoBaseUrlError) {
				res.status(400).json({ error: e.message });
				return;
			}
			throw e;
		}
	}

	/**
	 * Get synced models for the custom provider
	 * GET /api/organization/provider/models
	 */
	public async getProviderModels(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const provider = await db.providerKeys.getCustomProvider(metadata.orgID);
		if (!provider) {
			res.status(404).json({ error: "Custom provider not configured" });
			return;
		}

		const providerWithModels = await db.providerKeys.getApiKeyWithModels(
			metadata.orgID,
			provider.id,
		);

		res.status(200).json({
			provider: {
				id: provider.id,
				name: provider.name,
				baseUrl: provider.baseUrl,
			},
			models: providerWithModels?.languageModels || [],
		});
	}

	/**
	 * Update a custom model's configuration
	 * PATCH /api/organization/models/:id
	 */
	public async updateCustomModel(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const modelId = numberSchema.parse(req.params.id);
		const data = UpdateCustomModelSchema.parse(req.body);

		// Check if model exists and belongs to this organization
		const existingModel = await db.languageModels.getCustomModelById(metadata.orgID, modelId);
		if (!existingModel) {
			res.status(404).json({ error: "Model not found or not a custom model" });
			return;
		}

		const updatedModel = await db.organization.updateCustomModel(modelId, data);

		if (data.parametersConfig !== undefined) {
			await this.promptService.reindexPromptsForCustomModel({
				orgId: metadata.orgID,
				modelId,
				modelName: updatedModel.name,
				vendor: updatedModel.vendor,
				parametersConfig: updatedModel.parametersConfig as Record<string, unknown> | null,
			});
		}

		res.status(200).json({ model: updatedModel });
	}

	// ==================== Organization Models Management ====================

	/**
	 * Get all models with enabled/disabled status for organization
	 * GET /api/organization/models
	 */
	public async getOrganizationModels(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		const models = await this.organizationService.getOrganizationModels(metadata.orgID);

		res.status(200).json({ models });
	}

	/**
	 * Toggle model enabled/disabled status
	 * PATCH /api/organization/models/:id/toggle
	 */
	public async toggleOrganizationModel(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const modelId = numberSchema.parse(req.params.id);
		const { enabled } = ToggleModelSchema.parse(req.body);

		try {
			await this.organizationService.toggleModel(metadata.orgID, modelId, enabled);
			res.status(200).json({ success: true, enabled });
		} catch (error) {
			if (error instanceof Error) {
				res.status(400).json({ error: error.message });
			} else {
				throw error;
			}
		}
	}

	/**
	 * Get model usage information
	 * GET /api/organization/models/:id/usage
	 */
	public async getModelUsage(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const modelId = numberSchema.parse(req.params.id);

		const usage = await this.organizationService.getModelUsage(metadata.orgID, modelId);

		res.status(200).json({ usage });
	}
}
