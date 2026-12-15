/**
 * failure-alerts: every 5 minutes, read the last 10 minutes of run logs, keep one
 * `AlertIncident` per incident key, and tell whoever can fix it -- the operator for
 * Genum's own key, the system organization and a late worker job; an organization's
 * owners and admins for its own API failures.
 *
 * Two phases. Phase A writes what was observed (open or extend). Phase B decides what
 * each open incident is owed and posts it. Notification state is written only after a
 * delivery succeeded, so a failed post is retried on the next run under the same
 * `alertId`; the consumer drops a repeat.
 */

import { db } from "@/database/db";
import type { IncidentKey, IncidentScope } from "@/database/repositories/AlertIncidentsRepository";
import { env } from "@/env";
import type { AlertIncident } from "@/prisma";
import { ErrorKind } from "@/services/logger/types";
import { type AlertKind, type OrgAlertData, webhooks } from "@/services/webhooks/webhooks";
import type { Job } from "../../types";
import { alertIdFor, isExpired, pendingEvent, policyFor } from "./incidents";
import {
	keyId,
	liveRecipients,
	mergeModelGone,
	modelGoneObservations,
	type Observation,
	observe,
} from "./routing";
import { findLateJobs, workerObservation } from "./self-watch";
import {
	type FailureGroup,
	type ModelGoneGroup,
	queryFailureWindow,
	queryModelGoneWindow,
} from "./window";

export const FAILURE_ALERTS = "failure-alerts";

export type FailureAlertsDeps = {
	/** The registered jobs, read at run time so the watcher sees the final list. */
	watched: () => Pick<Job, "name" | "everyMs" | "slotMs">[];
	now?: () => Date;
	queryWindow?: (now: Date, signal: AbortSignal) => Promise<FailureGroup[]>;
	/** Per-model `provider_model_gone` over Genum and org keys, for the operator. */
	queryModelGone?: (now: Date, signal: AbortSignal) => Promise<ModelGoneGroup[]>;
	deliver?: (data: OrgAlertData, opts: { signal: AbortSignal }) => Promise<boolean>;
	/** Seam for the quota-notice PR: true while the org's 100 % notice is < 7 days old. */
	fullQuotaNoticeActive?: (orgId: number, now: Date) => Promise<boolean>;
	log?: (line: string) => void;
};

const keyOf = (i: AlertIncident): IncidentKey => ({
	scope: i.scope as IncidentScope,
	organizationId: i.organizationId,
	vendor: i.vendor,
	kind: i.kind,
});

export function createFailureAlertsJob(deps: FailureAlertsDeps): Job {
	const now = deps.now ?? (() => new Date());
	const queryWindow = deps.queryWindow ?? queryFailureWindow;
	const queryModelGone = deps.queryModelGone ?? queryModelGoneWindow;
	const deliver = deps.deliver ?? ((data, opts) => webhooks.orgAlert(data, opts));
	const fullQuotaNoticeActive = deps.fullQuotaNoticeActive ?? (async () => false);
	const log = deps.log ?? ((line: string) => console.log(line));

	return {
		name: FAILURE_ALERTS,
		everyMs: 300_000,
		timeoutMs: 240_000,
		async run({ signal }) {
			const at = now();
			const systemOrgId = await db.system.getSystemOrganizationId();

			// The self-watch reads only Postgres, so it runs before the ClickHouse query: a
			// ClickHouse outage must not also blind the job to a stalled worker.
			const late = findLateJobs(
				await db.workerJobs.listRuns(),
				deps.watched(),
				at,
				FAILURE_ALERTS,
			);
			const worker = workerObservation(late, at);
			const workerId = keyId(worker.key);

			// If the window query fails, only the worker key is processed and the error is
			// rethrown afterwards, so the run records it and no other incident is resolved on
			// the strength of a window nobody read.
			let groups: FailureGroup[] = [];
			let gone: ModelGoneGroup[] = [];
			let windowError: { error: unknown } | null = null;
			try {
				groups = await queryWindow(at, signal);
				gone = await queryModelGone(at, signal);
			} catch (error) {
				if (signal.aborted) throw error;
				windowError = { error };
				log(`[worker] failure-alerts window query failed, watching the worker only`);
			}
			// A model the vendor removed while the registry still runs it is one operator
			// incident per vendor, folded into the Genum provider_model_gone key: its
			// reminders, resolve and the suppression of the org incidents come with it.
			const observations = windowError
				? []
				: mergeModelGone(observe(groups, systemOrgId), modelGoneObservations(gone));
			observations.push(worker);

			const open = new Map<string, AlertIncident>();
			for (const i of await db.alertIncidents.listOpen()) open.set(keyId(keyOf(i)), i);

			// ---- Phase A: record what this window saw --------------------------------------
			/** Observation per key, with `qualifies` as this run judged it (after suppression). */
			const seen = new Map<string, Observation>();

			const record = async (o: Observation) => {
				const id = keyId(o.key);
				seen.set(id, o);
				if (!o.qualifies) return;
				const lastErrorAt = o.lastErrorAt ?? at;
				const existing = open.get(id);
				if (existing) {
					await db.alertIncidents.extend(existing.id, lastErrorAt, o.errors);
					existing.lastErrorAt = lastErrorAt;
					existing.errorCount = o.errors;
				} else {
					open.set(id, await db.alertIncidents.open(o.key, at, lastErrorAt, o.errors));
				}
			};

			/** Why an org observation must not open or extend its incident, if it must not. */
			const suppression = async (o: Observation): Promise<string | null> => {
				for (const i of open.values()) {
					if (i.scope === "genum" && i.vendor === o.key.vendor && i.kind === o.key.kind) {
						return "genum incident open";
					}
				}
				if (
					o.qualifies &&
					o.key.kind === ErrorKind.noProviderKey &&
					o.key.organizationId !== null &&
					(await fullQuotaNoticeActive(o.key.organizationId, at))
				) {
					return "quota notice active";
				}
				return null;
			};

			// Genum and system first, so an org failure that is really Genum's outage finds
			// the Genum incident already open and is suppressed in the same run.
			for (const o of observations) if (o.key.scope !== "org") await record(o);

			/**
			 * Org keys still failing but suppressed this run. Their incident stays open and is
			 * kept current, never opened, and Phase B owes it nothing: no opened, reminder,
			 * resolved or drop while suppressed. Once the org stops qualifying it leaves this
			 * set and resolves the normal way, 30 quiet minutes after its last error.
			 */
			const suppressed = new Set<string>();

			for (const o of observations) {
				if (o.key.scope !== "org") continue;
				const reason = await suppression(o);
				if (reason && o.qualifies) {
					log(
						`[worker] failure-alerts suppressed org=${o.key.organizationId} vendor=${o.key.vendor} kind=${o.key.kind} (${reason})`,
					);
					const id = keyId(o.key);
					suppressed.add(id);
					seen.set(id, o);
					const existing = open.get(id);
					if (existing) {
						const lastErrorAt = o.lastErrorAt ?? at;
						await db.alertIncidents.extend(existing.id, lastErrorAt, o.errors);
						existing.lastErrorAt = lastErrorAt;
						existing.errorCount = o.errors;
					}
					continue;
				}
				await record(o);
			}

			// ---- Phase B: tell whoever is owed an event ------------------------------------
			let sent = 0;
			let failed = 0;
			let dropped = 0;

			for (const [id, incident] of open) {
				if (windowError && id !== workerId) continue;
				if (suppressed.has(id)) continue;
				const o = seen.get(id);
				const pending = pendingEvent(
					incident,
					at,
					o?.qualifies ?? false,
					policyFor(incident.kind),
				);
				if (!pending) continue;

				if (pending.event === "close") {
					await db.alertIncidents.close(incident.id, at);
					continue;
				}

				const { event } = pending;
				const alertId = alertIdFor(incident);
				const resolve = event === "resolved";

				if (isExpired(pending.dueAt, at)) {
					if (event === "opened") {
						// Nobody heard it opened, so nobody may later hear it resolved: close it
						// silently. A failure that is still going opens a fresh incident.
						await db.alertIncidents.close(incident.id, at);
					} else {
						await db.alertIncidents.recordNotified(
							incident.id,
							incident.notifyCount,
							at,
							resolve,
						);
					}
					dropped++;
					log(
						`[worker] failure-alerts dropped alertId=${alertId} event=${event} undelivered for 24h`,
					);
					continue;
				}

				// Decision 7: a dead webhook costs one timeout per run, not one per event.
				if (failed > 0) continue;

				const scope = incident.scope as IncidentScope;
				let recipients: string[];
				let organization: OrgAlertData["organization"];
				if (scope === "org") {
					if (incident.organizationId === null) continue;
					const audience = await db.organization.getAlertAudience(
						incident.organizationId,
					);
					if (!audience) {
						// Deleted mid-run; the cascade takes the incident with it.
						log(
							`[worker] failure-alerts alertId=${alertId} event=${event} organization ${incident.organizationId} is gone, skipped`,
						);
						continue;
					}
					recipients = liveRecipients(audience.emails);
					organization = { id: audience.id, name: audience.name };
				} else {
					recipients = env.OPS_ALERT_EMAIL ? [env.OPS_ALERT_EMAIL] : [];
				}

				if (recipients.length === 0) {
					// Decision 5: nobody to tell is logged and counts as handled, or it would be
					// retried for 24 h and then dropped with the same outcome.
					log(
						`[worker] failure-alerts alertId=${alertId} event=${event} scope=${scope} vendor=${incident.vendor} kind=${incident.kind} no recipients, recorded`,
					);
					await db.alertIncidents.recordNotified(
						incident.id,
						incident.notifyCount,
						at,
						resolve,
					);
					continue;
				}

				const data: OrgAlertData = {
					alertId,
					event,
					scope,
					...(organization ? { organization } : {}),
					recipients,
					vendor: incident.vendor,
					kind: incident.kind as AlertKind,
					firstSeenAt: incident.firstSeenAt.toISOString(),
					lastErrorAt: incident.lastErrorAt.toISOString(),
					// A retried event reports this run's window. If the key no longer qualifies (a
					// retry, or resolved) the stored count of the last qualifying window stands in;
					// prompts and sample then come from this run and may be empty.
					errorCount: o?.qualifies ? o.errors : incident.errorCount,
					successCount: o?.successes ?? 0,
					prompts: o?.promptIds.length
						? await db.prompts.getPromptsByIds(o.promptIds)
						: [],
					sample: o?.sample ?? "",
					stage: env.NODE_ENV,
				};

				signal.throwIfAborted();
				const ok = await deliver(data, { signal });
				if (ok) {
					sent++;
					await db.alertIncidents.recordNotified(
						incident.id,
						incident.notifyCount,
						at,
						resolve,
					);
				} else {
					failed++;
					log(
						`[worker] failure-alerts alertId=${alertId} event=${event} not delivered, will retry`,
					);
				}
			}

			log(
				`[worker] failure-alerts groups=${groups.length} open=${open.size} sent=${sent} failed=${failed} dropped=${dropped}`,
			);
			if (windowError) throw windowError.error;
		},
	};
}
