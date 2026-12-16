import type { AiVendor, OrganizationQuota } from "@/prisma";
import { db } from "@/database/db";
import { isCloudInstance } from "@/utils/env";
import { HttpError } from "@/utils/errors";
import { KeyOwner } from "@/services/logger/types";
import { noticeQuotaInBackground } from "@/services/quota/send";

/**
 * No usable provider key exists for a run. Carries whose key was missing so the failure
 * can be routed, and the status `errorHandler` answers with:
 * - `org`: the organization's quota is spent and it has no key of its own. The caller can
 *   fix that by adding one, so it is a 400 and stays out of Sentry.
 * - `genum`: Genum's own system key is not configured. That is an operator fault, so it
 *   stays a 500 and is reported.
 */
export class ProviderKeyMissingError extends Error {
	readonly statusCode: number;

	constructor(
		message: string,
		readonly keyOwner: KeyOwner,
	) {
		super(message);
		this.name = "ProviderKeyMissingError";
		this.statusCode = keyOwner === KeyOwner.org ? 400 : 500;
	}
}

/**
 * Runs on nearly every prompt route, so it reads the scalar row and nothing else: all it
 * needs is `projectId`, and its callers take a plain `Prompt`. The page that renders
 * commit history asks `getPromptByIdWithHistory` for it separately -- routing this guard
 * back through a relation-carrying read would put every commit of every prompt back on
 * the wire for thirty-odd endpoints that never look at them.
 */
export async function checkPromptAccess(promptId: number, projectId: number) {
	const prompt = await db.prompts.getPromptById(promptId);
	if (!prompt) {
		// prompt not found
		throw new HttpError(404, "Prompt is not found");
	} else if (prompt.projectId === projectId) {
		// prompt found and belongs to project
		return prompt;
	} else {
		throw new HttpError(404, "Prompt is not found");
	}
}

export async function checkPlaceholderAccess(placeholderId: number, promptId: number) {
	const placeholder = await db.placeholders.getPlaceholderByIDAndPromptId(
		placeholderId,
		promptId,
	);
	if (!placeholder) {
		throw new HttpError(404, "Placeholder is not found");
	}
	return placeholder;
}

export async function checkTestcaseAccess(testcaseId: number, projectId: number) {
	const testcase = await db.testcases.getTestcaseByID(testcaseId);
	if (!testcase) {
		throw new HttpError(404, "Testcase is not found");
	} else if (testcase.prompt.projectId === projectId) {
		return testcase;
	} else {
		throw new HttpError(404, "Testcase is not found");
	}
}

/**
 * The system organization holds Genum's own provider keys, seeded from the root .env.
 * A row is created per vendor even when its variable is unset, so an empty key means
 * "not configured" just as much as a missing row does.
 */
async function getSystemApiKey(vendor: AiVendor) {
	const systemId = await db.system.getSystemOrganizationId();
	if (!systemId) {
		throw new Error("System organization ID not found in database");
	}
	const systemApiKey = await db.providerKeys.getOrganizationApiKey(systemId, vendor);
	if (!systemApiKey?.key) {
		throw new ProviderKeyMissingError(`System API key not found for ${vendor}`, KeyOwner.genum);
	}

	return systemApiKey;
}

export async function getApiKeyByQuota(quota: OrganizationQuota, orgId: number, vendor: AiVendor) {
	if (isCloudInstance()) {
		// Genum foots the bill while the organization still has quota, so that new users
		// can run prompts before wiring up any keys of their own.
		if (quota.balance > 0) {
			return {
				apiKey: await getSystemApiKey(vendor),
				quotaUsed: true,
				keyOwner: KeyOwner.genum,
			};
		}

		// Quota spent - the organization runs on its own key from here on. No charge follows
		// a 0 balance, so this is where an undelivered 100% notice is retried; before the key
		// lookup, which throws when the organization has no key of its own.
		noticeQuotaInBackground({ ...quota });
		const userApiKey = await db.providerKeys.getOrganizationApiKey(orgId, vendor);
		if (!userApiKey?.key) {
			throw new ProviderKeyMissingError(
				`No ${vendor} API key: this organization's Genum quota is used up and it has no ${vendor} key of its own. Add one in the organization settings.`,
				KeyOwner.org,
			);
		}
		return { apiKey: userApiKey, quotaUsed: false, keyOwner: KeyOwner.org };
	}

	// Self-hosted: there is no quota to spend and nobody to bill, so an organization's
	// own key always wins. The system key is the fallback that keeps the documented
	// .env setup working for organizations that never configured one.
	const ownApiKey = await db.providerKeys.getOrganizationApiKey(orgId, vendor);
	if (ownApiKey?.key) {
		return { apiKey: ownApiKey, quotaUsed: false, keyOwner: KeyOwner.org };
	}

	// Genum's key, but nothing is charged: `keyOwner` is the key's origin, `quotaUsed` is
	// billing, and the two differ exactly here.
	return {
		apiKey: await getSystemApiKey(vendor),
		quotaUsed: false,
		keyOwner: KeyOwner.genum,
	};
}
