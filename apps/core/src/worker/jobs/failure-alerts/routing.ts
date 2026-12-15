/**
 * Who can fix a failure, and whether there is enough of it to say so. Pure.
 */

import type { IncidentKey } from "@/database/repositories/AlertIncidentsRepository";
import { isTombstoneEmail } from "@/erasure/tombstone";
import { ErrorKind, KeyOwner, SourceType } from "@/services/logger/types";
import { PROMPTS_MAX } from "./limits";
import type { FailureGroup } from "./window";

/**
 * Failures of Genum's own key that only the operator can fix. `no_provider_key` belongs
 * here too (decision 2): it was the 2026-12-11 outage, and without it every organization
 * on the quota would be told about a key they do not own.
 */
export const GENUM_KINDS: ReadonlySet<string> = new Set<string>([
	ErrorKind.providerBilling,
	ErrorKind.providerAuth,
	ErrorKind.providerModelGone,
	ErrorKind.noProviderKey,
]);

export type Observation = {
	key: IncidentKey;
	errors: number;
	successes: number;
	promptIds: number[];
	sample: string;
	lastErrorAt: Date | null;
	qualifies: boolean;
};

/** (errors >= 5 and an error rate of at least 20 %) or (errors >= 3 and no success at all). */
export function qualifies(errors: number, successes: number): boolean {
	if (errors >= 5 && errors / (errors + successes) >= 0.2) return true;
	return errors >= 3 && successes === 0;
}

/**
 * First match wins. Genum-key and system-organization failures alert whatever their source
 * (decision 3): the person in the playground cannot fix Genum's key. Only the API reaches
 * an organization; playground and testcase failures are the author's own feedback loop.
 */
export function routeGroup(g: FailureGroup, systemOrgId: number | null): IncidentKey | null {
	if (g.keyOwner === KeyOwner.genum && GENUM_KINDS.has(g.kind)) {
		return { scope: "genum", organizationId: null, vendor: g.vendor, kind: g.kind };
	}
	if (systemOrgId !== null && g.orgId === systemOrgId) {
		return { scope: "system", organizationId: null, vendor: g.vendor, kind: g.kind };
	}
	if (g.source === SourceType.api) {
		return { scope: "org", organizationId: g.orgId, vendor: g.vendor, kind: g.kind };
	}
	return null;
}

export function keyId(
	k: Pick<IncidentKey, "scope" | "organizationId" | "vendor" | "kind">,
): string {
	return `${k.scope}:${k.organizationId ?? "-"}:${k.vendor}:${k.kind}`;
}

/**
 * Route every group, then judge the threshold per incident key on the sums (decision 1): a
 * Genum outage spread thinly over many organizations is one incident, and must qualify as
 * one even when no single organization would.
 */
export function observe(groups: FailureGroup[], systemOrgId: number | null): Observation[] {
	const byKey = new Map<string, Observation>();
	for (const g of groups) {
		const key = routeGroup(g, systemOrgId);
		if (!key) continue;
		const id = keyId(key);
		let o = byKey.get(id);
		if (!o) {
			o = {
				key,
				errors: 0,
				successes: 0,
				promptIds: [],
				sample: "",
				lastErrorAt: null,
				qualifies: false,
			};
			byKey.set(id, o);
		}
		o.errors += g.errors;
		o.successes += g.successes;
		for (const p of g.promptIds) {
			if (o.promptIds.length >= PROMPTS_MAX) break;
			if (!o.promptIds.includes(p)) o.promptIds.push(p);
		}
		if (!o.sample && g.sample) o.sample = g.sample;
		if (!o.lastErrorAt || g.lastErrorAt > o.lastErrorAt) o.lastErrorAt = g.lastErrorAt;
	}
	const out = [...byKey.values()];
	for (const o of out) o.qualifies = qualifies(o.errors, o.successes);
	return out;
}

/** Drop closed accounts (their address is a tombstone nobody reads) and duplicates, in order. */
export function liveRecipients(emails: string[]): string[] {
	return [...new Set(emails.filter((e) => !isTombstoneEmail(e)))];
}
