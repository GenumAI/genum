/**
 * The per-organization notices of one daily run: for each organization, every registry model
 * it uses that reaches a milestone today, and every model its prompts were just moved off.
 * Pure: the job reads the state, this decides what to say, and the job records it.
 */

import {
	type NoticeKey,
	noticeKeyId,
	type PendingMove,
} from "@/database/repositories/ModelNoticesRepository";
import type { PromptOnModel } from "@/database/repositories/PromptsRepository";
import type { ModelLifecycleNoticeData } from "@/services/webhooks/webhooks";
import { daysUntil, dueMilestone, MOVED_MILESTONE, PROMPTS_PER_MODEL } from "./milestones";

/** A registry model with a lifecycle, as the job sees it today. */
export type LifecycleModel = {
	id: number;
	vendor: string;
	name: string;
	displayName: string;
	status: "deprecated" | "retired";
	date: string;
	daysLeft: number;
	replacement?: { name: string; displayName: string };
};

type ModelEntry = ModelLifecycleNoticeData["models"][number];
type PromptEntry = ModelEntry["prompts"][number];

export type OrgNotice = {
	organizationId: number;
	models: ModelEntry[];
	/** The `ModelNotice` rows to write once this notice is delivered. */
	records: NoticeKey[];
	/** The `RetiredModelMove` ids to mark notified with it. */
	moveIds: number[];
};

/** One model entry while it is built: its prompts uncapped and keyed by id. */
type Draft = {
	entry: Omit<ModelEntry, "prompts" | "promptCount">;
	prompts: Map<number, PromptEntry>;
};

type OrgDraft = { models: Map<string, Draft>; records: NoticeKey[]; moveIds: number[] };

export function buildOrgNotices(input: {
	models: LifecycleModel[];
	prompts: PromptOnModel[];
	sent: Set<string>;
	moves: PendingMove[];
	slot: Date;
}): OrgNotice[] {
	const orgs = new Map<number, OrgDraft>();
	const orgOf = (id: number) => {
		let o = orgs.get(id);
		if (!o) {
			o = { models: new Map(), records: [], moveIds: [] };
			orgs.set(id, o);
		}
		return o;
	};
	const entryKey = (vendor: string, name: string, date: string) => `${vendor}|${name}|${date}`;
	const draftOf = (org: OrgDraft, entry: Draft["entry"]) => {
		const k = entryKey(entry.vendor, entry.name, entry.date);
		let d = org.models.get(k);
		if (!d) {
			d = { entry, prompts: new Map() };
			org.models.set(k, d);
		}
		return d;
	};
	const toEntry = (m: LifecycleModel): Draft["entry"] => ({
		vendor: m.vendor,
		name: m.name,
		displayName: m.displayName,
		status: m.status,
		date: m.date,
		daysLeft: m.daysLeft,
		...(m.replacement ? { replacement: m.replacement } : {}),
	});

	// ---- Milestones: prompts still on a model that reaches one today ---------------------
	for (const model of input.models) {
		const milestone = dueMilestone(model.daysLeft);
		if (milestone === null) continue;
		for (const p of input.prompts) {
			if (!p.modelIds.includes(model.id)) continue;
			const record: NoticeKey = {
				organizationId: p.organizationId,
				vendor: model.vendor,
				modelName: model.name,
				date: model.date,
				milestone,
			};
			if (input.sent.has(noticeKeyId(record))) continue;
			const org = orgOf(p.organizationId);
			const draft = draftOf(org, toEntry(model));
			if (!hasRecord(org, record)) org.records.push(record);
			if (!draft.prompts.has(p.id)) {
				draft.prompts.set(p.id, { id: p.id, name: p.name, projectId: p.projectId });
			}
		}
	}

	// ---- Moves: prompts the deploy moved off a retired model ------------------------------
	const groups = new Map<string, PendingMove[]>();
	for (const m of input.moves) {
		const k = `${m.organizationId}|${m.vendor}|${m.fromModel}|${m.retiredOn}`;
		const list = groups.get(k) ?? [];
		list.push(m);
		groups.set(k, list);
	}
	for (const group of groups.values()) {
		const first = group[0];
		const org = orgOf(first.organizationId);
		const known = input.models.find(
			(m) => m.vendor === first.vendor && m.name === first.fromModel,
		);
		const replacement =
			known?.replacement?.name === first.toModel
				? known.replacement
				: { name: first.toModel, displayName: first.toModel };
		const draft = draftOf(org, {
			vendor: first.vendor,
			name: first.fromModel,
			displayName: known?.displayName ?? first.fromModel,
			status: "retired",
			date: first.retiredOn,
			daysLeft: daysUntil(first.retiredOn, input.slot),
			replacement,
		});
		// A milestone entry of the same model and date is the same entry: it is retired now.
		draft.entry.status = "retired";
		draft.entry.replacement = replacement;
		org.records.push({
			organizationId: first.organizationId,
			vendor: first.vendor,
			modelName: first.fromModel,
			date: first.retiredOn,
			milestone: MOVED_MILESTONE,
		});

		const byPrompt = new Map<number, PendingMove[]>();
		for (const m of group) {
			org.moveIds.push(m.id);
			const list = byPrompt.get(m.promptId) ?? [];
			list.push(m);
			byPrompt.set(m.promptId, list);
		}
		for (const [promptId, moves] of byPrompt) {
			draft.prompts.set(promptId, {
				id: promptId,
				name: moves[0].promptName,
				projectId: moves[0].projectId,
				movedTo: moves[0].toModel,
				changed: changedOf(moves),
			});
		}
	}

	// ---- Order, cap, and drop organizations with nothing to say --------------------------
	const out: OrgNotice[] = [];
	for (const [organizationId, org] of orgs) {
		const models: ModelEntry[] = [...org.models.values()]
			.map(({ entry, prompts }) => {
				const sorted = [...prompts.values()].sort(
					(a, b) => a.name.localeCompare(b.name) || a.id - b.id,
				);
				return {
					...entry,
					promptCount: sorted.length,
					prompts: sorted.slice(0, PROMPTS_PER_MODEL),
				};
			})
			.filter((m) => m.promptCount > 0)
			.sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));
		if (models.length === 0) continue;
		out.push({ organizationId, models, records: org.records, moveIds: org.moveIds });
	}
	return out.sort((a, b) => a.organizationId - b.organizationId);
}

function hasRecord(org: OrgDraft, record: NoticeKey): boolean {
	const id = noticeKeyId(record);
	return org.records.some((r) => noticeKeyId(r) === id);
}

/**
 * What changed for one prompt: one target alone gives its changes; two that agree give them
 * once; two that differ are labelled. `[]` means the settings were carried over unchanged.
 */
function changedOf(moves: PendingMove[]): string[] {
	const draft = moves.find((m) => m.target === "draft");
	const commit = moves.find((m) => m.target === "commit");
	if (!draft || !commit) return ((draft ?? commit)?.changes ?? []).map(noticeLine);
	const draftLines = draft.changes.map(noticeLine);
	const commitLines = commit.changes.map(noticeLine);
	if (sameLines(draftLines, commitLines)) return draftLines;
	return [
		...draftLines.map((c) => `draft: ${c}`),
		...commitLines.map((c) => `productive commit: ${c}`),
	];
}

const ARROW = " → ";

/**
 * One stored change line (`formatChange`: `<key>: <from> → <to>`) as an organization reads
 * it. A setting whose value is an object or array (a JSON schema, a tool list) is stored as
 * JSON cut at 80 characters, a fragment nobody can act on, so the notice says only
 * `<key>: (changed)` or `<key>: (dropped)`. Scalar lines are kept as they are; the seed's
 * own log keeps the full form.
 */
export function noticeLine(line: string): string {
	const colon = line.indexOf(": ");
	if (colon < 0) return line;
	const key = line.slice(0, colon);
	const rest = line.slice(colon + 2);
	const arrow = rest.indexOf(ARROW);
	if (arrow < 0) return line;
	const from = rest.slice(0, arrow);
	const to = rest.slice(arrow + ARROW.length);
	const structured = (v: string) => v.startsWith("{") || v.startsWith("[");
	if (!structured(from) && !structured(to)) return line;
	return rest.endsWith(`${ARROW}(dropped)`) ? `${key}: (dropped)` : `${key}: (changed)`;
}

function sameLines(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((line, i) => line === b[i]);
}
