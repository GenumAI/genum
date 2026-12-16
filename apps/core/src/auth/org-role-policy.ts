import { OrganizationRole } from "@/prisma";

/** Organization roles ordered by privilege: READER < ADMIN < OWNER. */
export const ORG_ROLE_RANK: Record<OrganizationRole, number> = {
	[OrganizationRole.READER]: 0,
	[OrganizationRole.ADMIN]: 1,
	[OrganizationRole.OWNER]: 2,
};

/**
 * An actor may grant a role (by role change or invitation) only up to their own rank,
 * so only an OWNER can make someone an OWNER.
 */
export function canAssignOrgRole(actor: OrganizationRole, role: OrganizationRole): boolean {
	return ORG_ROLE_RANK[role] <= ORG_ROLE_RANK[actor];
}

/**
 * An actor may change the role of, or remove, a member only if that member does not
 * outrank them, so an ADMIN cannot touch an OWNER.
 */
export function canManageOrgMember(actor: OrganizationRole, target: OrganizationRole): boolean {
	return ORG_ROLE_RANK[target] <= ORG_ROLE_RANK[actor];
}
