import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";

vi.mock("@/env", () => ({
	env: { FRONTEND_URL: "https://lab.genum.ai", INSTANCE_TYPE: "local" },
}));

vi.mock("@/database/db", () => ({
	db: {
		organization: {
			getMemberById: vi.fn(),
			getOrganizationOwners: vi.fn(),
			updateMemberRole: vi.fn(),
			deleteMember: vi.fn(),
			getMemberByEmail: vi.fn(),
			inviteMember: vi.fn(),
		},
		project: {
			getOrganizationProject: vi.fn(),
			getProjectByID: vi.fn(),
			deleteProject: vi.fn(),
		},
		providerKeys: {
			getCustomProvider: vi.fn(),
			getCustomProviderPublic: vi.fn(),
			upsertCustomProvider: vi.fn(),
		},
	},
}));

vi.mock("@/ai/providers/openai/models", () => ({
	testProviderConnection: vi.fn(),
	listOpenAICompatibleModels: vi.fn(),
}));

vi.mock("@/utils/egress/custom-endpoint", () => ({
	assertCustomEndpointAllowed: vi.fn(),
	CustomEndpointRejectedError: class extends Error {},
}));

vi.mock("@/services/webhooks/webhooks", () => ({
	webhooks: { sendEmail: vi.fn() },
}));

import { db } from "@/database/db";
import { OrganizationRole } from "@/prisma";
import { OrganizationController } from "./organization.controller";
import { canAssignOrgRole, canManageOrgMember } from "@/auth/org-role-policy";
import { listOpenAICompatibleModels, testProviderConnection } from "@/ai/providers/openai/models";

const ORG = 1;
const ACTOR_USER = 5;
const ACTOR_MEMBER = 50;
const OTHER_USER = 6;
const OTHER_MEMBER = 60;

function makeReq(actorRole: OrganizationRole, overrides: Record<string, unknown> = {}): Request {
	return {
		params: {},
		body: {},
		genumMeta: {
			ids: { userID: ACTOR_USER, orgID: ORG },
			organizationMember: { id: ACTOR_MEMBER, userId: ACTOR_USER, role: actorRole },
			organization: { id: ORG, name: "Acme" },
		},
		...overrides,
	} as unknown as Request;
}

function makeRes() {
	const captured: { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
	const res = {
		status(code: number) {
			captured.statusCode = code;
			return this;
		},
		json(payload: unknown) {
			captured.body = payload;
			return this;
		},
	};
	return { res: res as unknown as Response, captured };
}

function member(id: number, userId: number, role: OrganizationRole) {
	return { id, userId, organizationId: ORG, role };
}

describe("org role policy", () => {
	const { READER, ADMIN, OWNER } = OrganizationRole;
	it.each([
		[READER, READER, true],
		[READER, ADMIN, false],
		[ADMIN, READER, true],
		[ADMIN, ADMIN, true],
		[ADMIN, OWNER, false],
		[OWNER, OWNER, true],
	])("actor %s assigning %s -> %s", (actor, role, ok) => {
		expect(canAssignOrgRole(actor, role)).toBe(ok);
		expect(canManageOrgMember(actor, role)).toBe(ok);
	});
});

describe("OrganizationController member management", () => {
	let controller: OrganizationController;

	beforeEach(() => {
		vi.clearAllMocks();
		controller = new OrganizationController();
		vi.mocked(db.organization.updateMemberRole).mockImplementation(
			async (id: number, role: OrganizationRole) => ({ id, role }) as never,
		);
		vi.mocked(db.organization.getOrganizationOwners).mockResolvedValue([{}, {}] as never);
		// side effects touch other repositories; they are not under test here
		vi.spyOn(
			(controller as unknown as { organizationService: { updateMemberRoleSideEffects: () => unknown } })
				.organizationService,
			"updateMemberRoleSideEffects",
		).mockResolvedValue(undefined);
		vi.spyOn(
			(controller as unknown as { projectService: { removeUserFromAllProjects: () => unknown } })
				.projectService,
			"removeUserFromAllProjects",
		).mockResolvedValue(undefined);
	});

	async function changeRole(actor: OrganizationRole, target: ReturnType<typeof member>, role: string) {
		vi.mocked(db.organization.getMemberById).mockResolvedValue(target as never);
		const { res, captured } = makeRes();
		await controller.updateMemberRole(
			makeReq(actor, { params: { memberId: String(target.id) }, body: { role } }),
			res,
		);
		return captured;
	}

	async function remove(actor: OrganizationRole, target: ReturnType<typeof member>) {
		vi.mocked(db.organization.getMemberById).mockResolvedValue(target as never);
		const { res, captured } = makeRes();
		await controller.deleteMember(makeReq(actor, { params: { memberId: String(target.id) } }), res);
		return captured;
	}

	async function invite(actor: OrganizationRole, role: string) {
		vi.mocked(db.organization.getMemberByEmail).mockResolvedValue(null as never);
		vi.mocked(db.organization.inviteMember).mockResolvedValue({ token: "t" } as never);
		const { res, captured } = makeRes();
		await controller.inviteMember(makeReq(actor, { body: { email: "new@example.com", role } }), res);
		return captured;
	}

	it("refuses an ADMIN making themself OWNER", async () => {
		const self = member(ACTOR_MEMBER, ACTOR_USER, OrganizationRole.ADMIN);
		const r = await changeRole(OrganizationRole.ADMIN, self, "OWNER");
		expect(r.statusCode).toBe(403);
		expect(db.organization.updateMemberRole).not.toHaveBeenCalled();
	});

	it("refuses an ADMIN promoting another member to OWNER", async () => {
		const other = member(OTHER_MEMBER, OTHER_USER, OrganizationRole.READER);
		const r = await changeRole(OrganizationRole.ADMIN, other, "OWNER");
		expect(r.statusCode).toBe(403);
		expect(db.organization.updateMemberRole).not.toHaveBeenCalled();
	});

	it("refuses an ADMIN demoting an OWNER", async () => {
		const owner = member(OTHER_MEMBER, OTHER_USER, OrganizationRole.OWNER);
		const r = await changeRole(OrganizationRole.ADMIN, owner, "READER");
		expect(r.statusCode).toBe(403);
		expect(db.organization.updateMemberRole).not.toHaveBeenCalled();
	});

	it("refuses an ADMIN removing an OWNER", async () => {
		const owner = member(OTHER_MEMBER, OTHER_USER, OrganizationRole.OWNER);
		const r = await remove(OrganizationRole.ADMIN, owner);
		expect(r.statusCode).toBe(403);
		expect(db.organization.deleteMember).not.toHaveBeenCalled();
	});

	it("refuses an ADMIN inviting an OWNER", async () => {
		const r = await invite(OrganizationRole.ADMIN, "OWNER");
		expect(r.statusCode).toBe(403);
		expect(db.organization.inviteMember).not.toHaveBeenCalled();
	});

	it("lets an ADMIN manage a READER", async () => {
		const reader = member(OTHER_MEMBER, OTHER_USER, OrganizationRole.READER);
		expect((await changeRole(OrganizationRole.ADMIN, reader, "ADMIN")).statusCode).toBe(200);
		expect(db.organization.updateMemberRole).toHaveBeenCalledWith(OTHER_MEMBER, "ADMIN");
		expect((await remove(OrganizationRole.ADMIN, reader)).statusCode).toBe(200);
		expect(db.organization.deleteMember).toHaveBeenCalledWith(OTHER_MEMBER);
		expect((await invite(OrganizationRole.ADMIN, "ADMIN")).statusCode).toBe(200);
	});

	it("lets an OWNER grant OWNER, demote and remove an OWNER, and invite an OWNER", async () => {
		const admin = member(OTHER_MEMBER, OTHER_USER, OrganizationRole.ADMIN);
		expect((await changeRole(OrganizationRole.OWNER, admin, "OWNER")).statusCode).toBe(200);
		const owner = member(OTHER_MEMBER, OTHER_USER, OrganizationRole.OWNER);
		expect((await changeRole(OrganizationRole.OWNER, owner, "READER")).statusCode).toBe(200);
		expect((await remove(OrganizationRole.OWNER, owner)).statusCode).toBe(200);
		expect((await invite(OrganizationRole.OWNER, "OWNER")).statusCode).toBe(200);
	});

	it("keeps the last-owner rule for an OWNER", async () => {
		vi.mocked(db.organization.getOrganizationOwners).mockResolvedValue([{}] as never);
		const self = member(ACTOR_MEMBER, ACTOR_USER, OrganizationRole.OWNER);
		const r = await changeRole(OrganizationRole.OWNER, self, "ADMIN");
		expect(r.statusCode).toBe(400);
		expect(db.organization.updateMemberRole).not.toHaveBeenCalled();
	});
});

describe("OrganizationController custom provider", () => {
	let controller: OrganizationController;
	const stored = {
		id: 9,
		organizationId: ORG,
		vendor: "CUSTOM_OPENAI_COMPATIBLE",
		key: "sk-stored-secret-9999",
		publicKey: "sk-...9999",
		name: "Mine",
		baseUrl: "https://llm.example.com/v1",
		createdAt: new Date(),
		updatedAt: new Date(),
	};

	beforeEach(() => {
		vi.clearAllMocks();
		controller = new OrganizationController();
		vi.mocked(testProviderConnection).mockResolvedValue(true as never);
		vi.mocked(listOpenAICompatibleModels).mockResolvedValue({ models: [] } as never);
		vi.mocked(db.providerKeys.upsertCustomProvider).mockResolvedValue(stored as never);
		vi.spyOn(
			(controller as unknown as { organizationService: { syncProviderModels: () => unknown } })
				.organizationService,
			"syncProviderModels",
		).mockResolvedValue(undefined);
	});

	it("GET returns the masked key, never the stored one", async () => {
		const publicView: Record<string, unknown> = { ...stored };
		delete publicView.key;
		vi.mocked(db.providerKeys.getCustomProviderPublic).mockResolvedValue(publicView as never);
		const { res, captured } = makeRes();

		await controller.getCustomProvider(makeReq(OrganizationRole.ADMIN), res);

		expect(captured.statusCode).toBe(200);
		expect(db.providerKeys.getCustomProvider).not.toHaveBeenCalled();
		expect(JSON.stringify(captured.body)).not.toContain(stored.key);
		expect((captured.body as { provider: { publicKey: string } }).provider.publicKey).toBe(
			"sk-...9999",
		);
	});

	async function update(body: Record<string, unknown>) {
		const { res, captured } = makeRes();
		await controller.upsertCustomProvider(
			makeReq(OrganizationRole.ADMIN, {
				body: { vendor: "CUSTOM_OPENAI_COMPATIBLE", ...body },
			}),
			res,
		);
		return captured;
	}

	it("refuses a new URL without the key being entered again", async () => {
		vi.mocked(db.providerKeys.getCustomProvider).mockResolvedValue(stored as never);

		const captured = await update({ baseUrl: "https://elsewhere.example.com/v1" });

		expect(captured).toEqual({
			statusCode: 400,
			body: { error: "Enter the API key again when changing the provider URL" },
		});
		expect(testProviderConnection).not.toHaveBeenCalled();
		expect(db.providerKeys.upsertCustomProvider).not.toHaveBeenCalled();
	});

	it("lets a keyless provider change its URL freely", async () => {
		vi.mocked(db.providerKeys.getCustomProvider).mockResolvedValue({
			...stored,
			key: "",
		} as never);

		const captured = await update({ baseUrl: "https://elsewhere.example.com/v1" });

		expect(captured.statusCode).toBe(200);
		expect(testProviderConnection).toHaveBeenCalledWith("", "https://elsewhere.example.com/v1");
	});

	it("treats a trailing slash or host case as the same URL", async () => {
		vi.mocked(db.providerKeys.getCustomProvider).mockResolvedValue(stored as never);

		const captured = await update({ baseUrl: "https://LLM.example.com/v1/", name: "New name" });

		expect(captured.statusCode).toBe(200);
		expect(testProviderConnection).toHaveBeenCalledWith(stored.key, "https://LLM.example.com/v1/");
	});

	it("an update without a key tests the connection with the stored key", async () => {
		vi.mocked(db.providerKeys.getCustomProvider).mockResolvedValue(stored as never);
		const { res, captured } = makeRes();

		await controller.upsertCustomProvider(
			makeReq(OrganizationRole.ADMIN, {
				body: { vendor: "CUSTOM_OPENAI_COMPATIBLE", baseUrl: stored.baseUrl, name: "Renamed" },
			}),
			res,
		);

		expect(captured.statusCode).toBe(200);
		expect(testProviderConnection).toHaveBeenCalledWith(stored.key, stored.baseUrl);
		expect(vi.mocked(db.providerKeys.upsertCustomProvider).mock.calls[0][1].key).toBe("");
		expect(JSON.stringify(captured.body)).not.toContain(stored.key);
	});

	it("an update with a new key uses and stores the new key", async () => {
		const { res, captured } = makeRes();

		await controller.upsertCustomProvider(
			makeReq(OrganizationRole.ADMIN, {
				body: {
					vendor: "CUSTOM_OPENAI_COMPATIBLE",
					key: "sk-new-secret-1234",
					baseUrl: stored.baseUrl,
				},
			}),
			res,
		);

		expect(captured.statusCode).toBe(200);
		expect(db.providerKeys.getCustomProvider).not.toHaveBeenCalled();
		expect(testProviderConnection).toHaveBeenCalledWith("sk-new-secret-1234", stored.baseUrl);
		expect(vi.mocked(db.providerKeys.upsertCustomProvider).mock.calls[0][1].key).toBe(
			"sk-new-secret-1234",
		);
	});
});

describe("OrganizationController.deleteProject", () => {
	let controller: OrganizationController;

	beforeEach(() => {
		vi.clearAllMocks();
		controller = new OrganizationController();
	});

	async function del(projectId: number) {
		const { res, captured } = makeRes();
		await controller.deleteProject(
			makeReq(OrganizationRole.ADMIN, { params: { projectId: String(projectId) } }),
			res,
		);
		return captured;
	}

	it("answers another organization's project exactly like a missing one", async () => {
		// The scoped lookup returns null for both; an initial project elsewhere must not
		// surface as "Initial project cannot be deleted".
		vi.mocked(db.project.getOrganizationProject).mockResolvedValue(null as never);
		vi.mocked(db.project.getProjectByID).mockResolvedValue({ id: 77, initial: true } as never);

		const foreign = await del(77);
		const missing = await del(78);

		expect(db.project.getOrganizationProject).toHaveBeenCalledWith(ORG, 77);
		expect(db.project.getProjectByID).not.toHaveBeenCalled();
		expect(foreign).toEqual({ statusCode: 404, body: { error: "Project not found" } });
		expect(missing).toEqual(foreign);
		expect(db.project.deleteProject).not.toHaveBeenCalled();
	});

	it("refuses the organization's initial project", async () => {
		vi.mocked(db.project.getOrganizationProject).mockResolvedValue({ id: 3, initial: true } as never);

		expect((await del(3)).statusCode).toBe(400);
		expect(db.project.deleteProject).not.toHaveBeenCalled();
	});

	it("deletes the organization's own project", async () => {
		vi.mocked(db.project.getOrganizationProject).mockResolvedValue({ id: 4, initial: false } as never);

		expect((await del(4)).statusCode).toBe(200);
		expect(db.project.deleteProject).toHaveBeenCalledWith(4, ORG);
	});
});
