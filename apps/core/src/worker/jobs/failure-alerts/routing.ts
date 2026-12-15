/**
 * Who can fix a failure, and whether there is enough of it to say so. Pure.
 */

import { getModelLifecycle } from "@/ai/models/lifecycle";
import { findRegistryModel } from "@/ai/models/pricing";
import type { IncidentKey } from "@/database/repositories/AlertIncidentsRepository";
import { isTombstoneEmail } from "@/erasure/tombstone";
import { AiVendor } from "@/prisma";
import { ErrorKind, KeyOwner, SourceType } from "@/services/logger/types";
import { PROMPTS_MAX, SAMPLE_MAX_CHARS } from "./limits";
import type { FailureGroup, ModelGoneGroup } from "./window";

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

export type RegistryStatus = "current" | "deprecated" | "retired" | "unknown";

/** What the registry says of a model a log row names. Unknown: a custom provider's, or none. */
export function registryStatus(
	vendor: string,
	model: string,
): { status: RegistryStatus; retiresOn?: string } {
	if (!(Object.values(AiVendor) as string[]).includes(vendor)) return { status: "unknown" };
	const named = { vendor: vendor as AiVendor, name: model };
	if (!findRegistryModel(named.vendor, named.name)) return { status: "unknown" };
	const lifecycle = getModelLifecycle(named);
	if (!lifecycle) return { status: "current" };
	if (lifecycle.status === "retired") return { status: "retired" };
	return { status: "deprecated", retiresOn: lifecycle.retiresOn };
}

/**
 * The threshold, and evidence that it is the vendor's doing: Genum's own key failed too, or
 * more than one organization did. OpenAI answers a key that lacks access to a model with the
 * same 404 `model_not_found` as a removed one, so a single organization's own key proves
 * nothing about the model, and must not page the operator nor (through the Genum incident it
 * would open) suppress that organization's own incident.
 */
export function modelGoneQualifies(g: ModelGoneGroup): boolean {
	if (!qualifies(g.errors, g.successes)) return false;
	return g.genumErrors > 0 || g.orgCount >= 2;
}

/**
 * One Genum `provider_model_gone` observation per vendor, from models the registry still runs
 * (current or deprecated). A retired model is excluded: its runs are refused before the
 * vendor is called, so a vendor 404 on it means nothing new. Each model is judged on its own
 * (a model still succeeding elsewhere is not gone, see `modelGoneQualifies`); the observation
 * qualifies if any does.
 */
export function modelGoneObservations(groups: ModelGoneGroup[]): Observation[] {
	const byVendor = new Map<string, { o: Observation; lines: string[] }>();
	for (const g of groups) {
		const { status, retiresOn } = registryStatus(g.vendor, g.model);
		if (status !== "current" && status !== "deprecated") continue;
		let v = byVendor.get(g.vendor);
		if (!v) {
			v = {
				o: {
					key: {
						scope: "genum",
						organizationId: null,
						vendor: g.vendor,
						kind: ErrorKind.providerModelGone,
					},
					errors: 0,
					successes: 0,
					promptIds: [],
					sample: "",
					lastErrorAt: null,
					qualifies: false,
				},
				lines: [],
			};
			byVendor.set(g.vendor, v);
		}
		const { o } = v;
		o.errors += g.errors;
		o.successes += g.successes;
		if (modelGoneQualifies(g)) o.qualifies = true;
		for (const p of g.promptIds) {
			if (o.promptIds.length >= PROMPTS_MAX) break;
			if (!o.promptIds.includes(p)) o.promptIds.push(p);
		}
		if (!o.lastErrorAt || g.lastErrorAt > o.lastErrorAt) o.lastErrorAt = g.lastErrorAt;
		v.lines.push(
			`${g.model} (${status}${retiresOn ? `, retires ${retiresOn}` : ""}): ` +
				`${g.errors} errors in ${g.orgCount} organizations. ` +
				"Ship .retired(...) with a replacement.",
		);
	}
	return [...byVendor.values()].map(({ o, lines }) => ({
		...o,
		sample: Array.from(lines.join("; ")).slice(0, SAMPLE_MAX_CHARS).join(""),
	}));
}

/**
 * Fold the model-gone observations into the window's. One that qualifies replaces the
 * window's Genum-key observation of the same key (it already counts those rows, and more);
 * one that does not is added only where the window had nothing, so it cannot hide a Genum
 * key that qualifies on its own.
 */
export function mergeModelGone(observations: Observation[], extra: Observation[]): Observation[] {
	const out = [...observations];
	for (const e of extra) {
		const id = keyId(e.key);
		const at = out.findIndex((o) => keyId(o.key) === id);
		if (e.qualifies) {
			if (at >= 0) out[at] = e;
			else out.push(e);
		} else if (at < 0) {
			out.push(e);
		}
	}
	return out;
}
