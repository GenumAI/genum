/**
 * The operator's daily reminder: a deprecated model a week before its vendor shuts it down,
 * so `.retired(...)` with a replacement ships in time, and every day after the date for as
 * long as prompts are still on it (an organization that disabled the target, say). Pure.
 */

import type { PromptOnModel } from "@/database/repositories/PromptsRepository";
import type { ModelLifecycleReminderData } from "@/services/webhooks/webhooks";
import { PROMPTS_PER_MODEL } from "./milestones";
import type { LifecycleModel } from "./notices";

export const OPERATOR_LEAD_DAYS = 7;

/**
 * A week out, or the day after: the reminder is one stateless post a day, so a day-7 run that
 * failed or never ran is caught up on day 6 at the cost of, at most, a second post.
 */
function isLeadDay(m: LifecycleModel): boolean {
	return (
		m.status === "deprecated" &&
		(m.daysLeft === OPERATOR_LEAD_DAYS || m.daysLeft === OPERATOR_LEAD_DAYS - 1)
	);
}

/** The models the operator may be owed a reminder about today, before counting prompts. */
export function operatorModels(models: LifecycleModel[]): LifecycleModel[] {
	return models.filter((m) => isLeadDay(m) || m.daysLeft <= 0);
}

export function buildOperatorReminder(
	models: LifecycleModel[],
	prompts: PromptOnModel[],
): ModelLifecycleReminderData["models"] {
	const out: ModelLifecycleReminderData["models"] = [];
	for (const model of models) {
		const on = prompts
			.filter((p) => p.modelIds.includes(model.id))
			.sort((a, b) => a.organizationId - b.organizationId || a.name.localeCompare(b.name));
		const promptCount = on.length;
		const organizationCount = new Set(on.map((p) => p.organizationId)).size;

		let event: "retiring" | "shut_down";
		let message: string;
		if (model.daysLeft <= 0) {
			// After the date only prompts still on it are worth a reminder.
			if (promptCount === 0) continue;
			event = "shut_down";
			message = `${model.displayName} shut down on ${model.date}. ${promptCount} prompts still on it.`;
		} else if (isLeadDay(model)) {
			// Even with no prompts: the registry still lists it, and .retired(...) has to ship.
			event = "retiring";
			message =
				`${model.displayName} shuts down in ${model.daysLeft} days. ` +
				`${promptCount} prompts in ${organizationCount} organizations are on it. ` +
				"Ship .retired(...) with a replacement.";
		} else {
			continue;
		}

		out.push({
			vendor: model.vendor,
			name: model.name,
			displayName: model.displayName,
			status: model.status,
			date: model.date,
			daysLeft: model.daysLeft,
			event,
			message,
			promptCount,
			organizationCount,
			...(model.replacement ? { replacement: model.replacement } : {}),
			prompts: on.slice(0, PROMPTS_PER_MODEL).map((p) => ({
				id: p.id,
				name: p.name,
				projectId: p.projectId,
				organizationId: p.organizationId,
			})),
		});
	}
	return out;
}
