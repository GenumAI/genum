/**
 * model-lifecycle: once a UTC day, tell each organization about every registry model it uses
 * that is shutting down on a milestone (30/14/7/1/0 days) or whose prompts the deploy just
 * moved, and remind the operator a week before a shutdown and every day after it while
 * prompts remain.
 *
 * State (`ModelNotice` rows, `RetiredModelMove.notifiedAt`) is written only after the webhook
 * delivered, so an undelivered notice is retried by tomorrow's run (milestones get one day of
 * grace, moves 48 h); the consumer drops a repeated `noticeId`.
 *
 * Only organizations active in the last ACTIVE_WINDOW_DAYS are told. An inactive one's
 * milestones are left unwritten, so the next one due goes out if it comes back; its pending
 * moves are marked handled, since a move is news only while it is fresh.
 */

import { getModelLifecycle } from "@/ai/models/lifecycle";
import { findRegistryModel } from "@/ai/models/pricing";
import { db } from "@/database/db";
import type { NoticeKey } from "@/database/repositories/ModelNoticesRepository";
import { env } from "@/env";
import {
	type ModelLifecycleNoticeData,
	type ModelLifecycleReminderData,
	webhooks,
} from "@/services/webhooks/webhooks";
import type { Job } from "../../types";
import { liveRecipients } from "../failure-alerts/routing";
import { daysUntil, dueMilestone, lifecycleDate, MOVE_DROP_MS, utcDay } from "./milestones";
import { ACTIVE_WINDOW_DAYS, queryActiveOrgs } from "./activity";
import { buildOrgNotices, type LifecycleModel } from "./notices";
import { buildOperatorReminder, operatorModels } from "./operator";

export const MODEL_LIFECYCLE = "model-lifecycle";
export { ACTIVE_WINDOW_DAYS };

export type ModelLifecycleDeps = {
	deliverNotice?: (d: ModelLifecycleNoticeData, o: { signal: AbortSignal }) => Promise<boolean>;
	deliverReminder?: (
		d: ModelLifecycleReminderData,
		o: { signal: AbortSignal },
	) => Promise<boolean>;
	/** Of `ids`, the organizations active in the last ACTIVE_WINDOW_DAYS. */
	activeOrgs?: (ids: number[], signal: AbortSignal) => Promise<Set<number>>;
	now?: () => Date;
	log?: (line: string) => void;
};

type ModelRow = Awaited<ReturnType<typeof db.languageModels.getModels>>[number];

/** Registry models with a lifecycle, as of the slot's day. Custom-provider models never have one. */
function lifecycleModels(rows: ModelRow[], slot: Date): LifecycleModel[] {
	const out: LifecycleModel[] = [];
	for (const row of rows) {
		if (row.apiKeyId !== null) continue;
		const lifecycle = getModelLifecycle(row);
		if (!lifecycle) continue;
		const date = lifecycleDate(lifecycle);
		const replacement = lifecycle.replacement
			? {
					name: lifecycle.replacement,
					displayName:
						findRegistryModel(row.vendor, lifecycle.replacement)?.displayName ??
						lifecycle.replacement,
				}
			: undefined;
		out.push({
			id: row.id,
			vendor: row.vendor,
			name: row.name,
			displayName:
				findRegistryModel(row.vendor, row.name)?.displayName ?? row.displayName ?? row.name,
			status: lifecycle.status,
			date,
			daysLeft: daysUntil(date, slot),
			...(replacement ? { replacement } : {}),
		});
	}
	return out;
}

export function createModelLifecycleJob(deps: ModelLifecycleDeps = {}): Job {
	const deliverNotice = deps.deliverNotice ?? ((d, o) => webhooks.modelLifecycleNotice(d, o));
	const deliverReminder =
		deps.deliverReminder ?? ((d, o) => webhooks.modelLifecycleReminder(d, o));
	const activeOrgs = deps.activeOrgs ?? queryActiveOrgs;
	const now = deps.now ?? (() => new Date());
	const log = deps.log ?? ((line: string) => console.log(line));

	return {
		name: MODEL_LIFECYCLE,
		everyMs: 3_600_000,
		slotMs: 86_400_000,
		// Hundreds of organizations, each one post that may wait out the webhook timeout.
		timeoutMs: 45 * 60_000,
		async run({ signal, slot }) {
			const day = utcDay(slot);
			const at = now();

			const models = lifecycleModels(await db.languageModels.getModels(), slot);
			const due = models.filter((m) => dueMilestone(m.daysLeft) !== null);
			const operator = operatorModels(models);
			const ids = [...new Set([...due, ...operator].map((m) => m.id))];
			const prompts = await db.prompts.getPromptsOnModelsByOrg(ids);

			// The operator's reminder goes first: one cheap post, attempted every run, so nothing
			// in the organization loop (a dead webhook, a throw, the timeout) can cost it.
			const reminder = buildOperatorReminder(operator, prompts);
			if (reminder.length > 0) {
				if (!env.OPS_ALERT_EMAIL) {
					for (const m of reminder)
						log(`[worker] model-lifecycle operator: ${m.message}`);
				} else {
					signal.throwIfAborted();
					const ok = await deliverReminder(
						{
							reminderId: `ops-${day}`,
							recipients: [env.OPS_ALERT_EMAIL],
							models: reminder,
							stage: env.NODE_ENV,
						},
						{ signal },
					);
					if (!ok) {
						log(
							`[worker] model-lifecycle reminderId=ops-${day} not delivered: ${reminder.map((m) => m.message).join(" ")}`,
						);
					}
				}
			}

			// Decision 1: a move is retried for 48 h, then dropped once, with a line saying so.
			const pending = await db.modelNotices.listPendingMoves();
			const stale = pending.filter((m) => at.getTime() - m.at.getTime() > MOVE_DROP_MS);
			const moves = pending.filter((m) => at.getTime() - m.at.getTime() <= MOVE_DROP_MS);
			if (stale.length > 0) {
				await db.modelNotices.dropMoves(
					stale.map((m) => m.id),
					at,
				);
				log(`[worker] model-lifecycle dropped ${stale.length} moves undelivered for 48h`);
			}

			const keys: NoticeKey[] = [];
			for (const model of due) {
				const milestone = dueMilestone(model.daysLeft);
				if (milestone === null) continue;
				const orgIds = new Set(
					prompts
						.filter((p) => p.modelIds.includes(model.id))
						.map((p) => p.organizationId),
				);
				for (const organizationId of orgIds) {
					keys.push({
						organizationId,
						vendor: model.vendor,
						modelName: model.name,
						date: model.date,
						milestone,
					});
				}
			}
			const sent = await db.modelNotices.findSent(keys);
			const built = buildOrgNotices({ models, prompts, sent, moves, slot });

			// One read for every candidate. If it fails, nobody is told rather than everybody:
			// the run throws (the operator's reminder is already out) and tomorrow retries
			// within the milestones' day of grace.
			let active = new Set<number>();
			if (built.length > 0) {
				try {
					active = await activeOrgs(
						built.map((n) => n.organizationId),
						signal,
					);
				} catch (error) {
					log("[worker] model-lifecycle activity query failed, no organization notified");
					throw error;
				}
			}
			const notices = built.filter((n) => active.has(n.organizationId));
			const inactive = built.filter((n) => !active.has(n.organizationId));
			const inactiveMoves = inactive.flatMap((n) => n.moveIds);
			if (inactiveMoves.length > 0) await db.modelNotices.dropMoves(inactiveMoves, at);
			log(`[worker] model-lifecycle skipped inactive orgs=${inactive.length}`);

			let delivered = 0;
			let failed = 0;
			/** Index of the organization being notified, for the abort log. */
			let current = 0;
			try {
				for (const [i, notice] of notices.entries()) {
					current = i;
					const noticeId = `${notice.organizationId}-${day}`;
					const audience = await db.organization.getAlertAudience(notice.organizationId);
					if (!audience) {
						// Deleted since the query; the cascade takes its notices and moves with it.
						log(
							`[worker] model-lifecycle noticeId=${noticeId} organization ${notice.organizationId} is gone, skipped`,
						);
						continue;
					}
					const recipients = liveRecipients(audience.emails);
					if (recipients.length === 0) {
						// Nobody to tell is handled, or it would be retried with the same outcome.
						log(
							`[worker] model-lifecycle noticeId=${noticeId} no recipients, recorded`,
						);
						await db.modelNotices.recordDelivered(notice.records, notice.moveIds, at);
						continue;
					}
					// A dead webhook costs one timeout per run, not one per organization.
					if (failed > 0) continue;

					signal.throwIfAborted();
					const ok = await deliverNotice(
						{
							noticeId,
							organization: { id: audience.id, name: audience.name },
							recipients,
							models: notice.models,
							stage: env.NODE_ENV,
						},
						{ signal },
					);
					if (ok) {
						delivered++;
						await db.modelNotices.recordDelivered(notice.records, notice.moveIds, at);
					} else {
						failed++;
						log(
							`[worker] model-lifecycle noticeId=${noticeId} not delivered, will retry tomorrow`,
						);
					}
				}
			} catch (error) {
				if (signal.aborted) {
					log(
						`[worker] model-lifecycle aborted with ${notices.length - current} of ${notices.length} organizations left`,
					);
				}
				throw error;
			}

			log(
				`[worker] model-lifecycle day=${day} models=${models.length} orgs=${notices.length} sent=${delivered} failed=${failed} moves=${moves.length} dropped=${stale.length}`,
			);
		},
	};
}
