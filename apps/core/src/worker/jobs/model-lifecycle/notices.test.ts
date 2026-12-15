import { describe, expect, it } from "vitest";
import {
	noticeKeyId,
	type PendingMove,
} from "@/database/repositories/ModelNoticesRepository";
import type { PromptOnModel } from "@/database/repositories/PromptsRepository";
import { buildOrgNotices, type LifecycleModel } from "./notices";

const slot = new Date("2026-12-15T00:00:00Z");

const gptA: LifecycleModel = {
	id: 1,
	vendor: "OPENAI",
	name: "gpt-a",
	displayName: "GPT-A",
	status: "deprecated",
	date: "2026-12-22",
	daysLeft: 7,
	replacement: { name: "gpt-b", displayName: "GPT-B" },
};
const gptC: LifecycleModel = {
	id: 2,
	vendor: "OPENAI",
	name: "gpt-c",
	displayName: "GPT-C",
	status: "deprecated",
	date: "2026-12-15",
	daysLeft: 0,
};

const prompt = (
	id: number,
	organizationId: number,
	modelIds: number[],
	name = `p${id}`,
): PromptOnModel => ({ id, name, projectId: 3, organizationId, modelIds });

const move = (over: Partial<PendingMove>): PendingMove => ({
	id: 1,
	organizationId: 4,
	promptId: 10,
	promptName: "moved",
	projectId: 3,
	target: "draft",
	vendor: "OPENAI",
	fromModel: "gpt-a",
	toModel: "gpt-b",
	retiredOn: "2026-12-15",
	changes: [],
	at: slot,
	...over,
});

const build = (input: {
	models?: LifecycleModel[];
	prompts?: PromptOnModel[];
	sent?: Set<string>;
	moves?: PendingMove[];
}) =>
	buildOrgNotices({
		models: input.models ?? [],
		prompts: input.prompts ?? [],
		sent: input.sent ?? new Set(),
		moves: input.moves ?? [],
		slot,
	});

describe("buildOrgNotices", () => {
	it("one event per organization listing every due model", () => {
		const notices = build({
			models: [gptA, gptC],
			prompts: [prompt(1, 4, [1]), prompt(2, 4, [2]), prompt(3, 5, [2])],
		});
		expect(notices).toHaveLength(2);
		const org4 = notices.find((n) => n.organizationId === 4);
		expect(org4?.models.map((m) => m.name)).toEqual(["gpt-c", "gpt-a"]);
		expect(org4?.records.map((r) => r.milestone).sort()).toEqual([0, 7]);
		expect(org4?.records).toContainEqual({
			organizationId: 4,
			vendor: "OPENAI",
			modelName: "gpt-a",
			date: "2026-12-22",
			milestone: 7,
		});
		expect(org4?.models[1]).toEqual({
			vendor: "OPENAI",
			name: "gpt-a",
			displayName: "GPT-A",
			status: "deprecated",
			date: "2026-12-22",
			daysLeft: 7,
			replacement: { name: "gpt-b", displayName: "GPT-B" },
			promptCount: 1,
			prompts: [{ id: 1, name: "p1", projectId: 3 }],
		});
		expect(org4?.moveIds).toEqual([]);
		expect(notices.find((n) => n.organizationId === 5)?.models).toHaveLength(1);
	});

	it("lists nothing for a model with no milestone due", () => {
		expect(build({ models: [{ ...gptA, daysLeft: 10 }], prompts: [prompt(1, 4, [1])] })).toEqual(
			[],
		);
	});

	it("skips what was already sent", () => {
		const sent = new Set([
			noticeKeyId({
				organizationId: 4,
				vendor: "OPENAI",
				modelName: "gpt-a",
				date: "2026-12-22",
				milestone: 7,
			}),
		]);
		const notices = build({
			models: [gptA, gptC],
			prompts: [prompt(1, 4, [1]), prompt(2, 4, [2])],
			sent,
		});
		expect(notices).toHaveLength(1);
		expect(notices[0].models.map((m) => m.name)).toEqual(["gpt-c"]);
	});

	it("a moved date restarts the milestones", () => {
		const sent = new Set([
			noticeKeyId({
				organizationId: 4,
				vendor: "OPENAI",
				modelName: "gpt-a",
				date: "2027-01-10",
				milestone: 7,
			}),
		]);
		const notices = build({
			models: [{ ...gptA, date: "2027-01-24", daysLeft: 14 }],
			prompts: [prompt(1, 4, [1])],
			sent,
		});
		expect(notices[0].records).toEqual([
			{
				organizationId: 4,
				vendor: "OPENAI",
				modelName: "gpt-a",
				date: "2027-01-24",
				milestone: 14,
			},
		]);
	});

	it("a prompt on two due models appears under each", () => {
		const notices = build({ models: [gptA, gptC], prompts: [prompt(1, 4, [1, 2])] });
		expect(notices[0].models.map((m) => m.prompts.map((p) => p.id))).toEqual([[1], [1]]);
	});

	it("caps prompts at 50 and counts the rest", () => {
		const prompts = Array.from({ length: 120 }, (_, i) =>
			prompt(i + 1, 4, [1], `p${String(120 - i).padStart(3, "0")}`),
		);
		const [entry] = build({ models: [gptA], prompts })[0].models;
		expect(entry.prompts).toHaveLength(50);
		expect(entry.promptCount).toBe(120);
		expect(entry.prompts[0].name).toBe("p001");
		expect(entry.prompts[49].name).toBe("p050");
	});

	it("announces moves with what changed", () => {
		const notices = build({
			moves: [
				move({ id: 1, target: "draft", changes: ["temperature: 0.2 → (dropped)"] }),
				move({ id: 2, target: "commit", changes: ["max_tokens: 100000 → 32768"] }),
			],
		});
		expect(notices).toHaveLength(1);
		const [entry] = notices[0].models;
		expect(entry).toMatchObject({
			name: "gpt-a",
			displayName: "gpt-a",
			status: "retired",
			date: "2026-12-15",
			daysLeft: 0,
			replacement: { name: "gpt-b", displayName: "gpt-b" },
			promptCount: 1,
		});
		expect(entry.prompts).toEqual([
			{
				id: 10,
				name: "moved",
				projectId: 3,
				movedTo: "gpt-b",
				changed: [
					"draft: temperature: 0.2 → (dropped)",
					"productive commit: max_tokens: 100000 → 32768",
				],
			},
		]);
		expect(notices[0].records).toEqual([
			{
				organizationId: 4,
				vendor: "OPENAI",
				modelName: "gpt-a",
				date: "2026-12-15",
				milestone: -1,
			},
		]);
		expect(notices[0].moveIds).toEqual([1, 2]);
	});

	it("names an object or array setting instead of quoting its JSON", () => {
		const out = build({
			moves: [
				move({
					id: 1,
					target: "draft",
					changes: [
						'response_format: {"type":"json_schema","json_schema":{"name":"x","sch → text',
						'tools: [{"type":"function","function":{"name":"lookup"}}] → (dropped)',
						"tools_extra: — → []",
						"temperature: 0.2 → (dropped)",
						"reasoning_effort: — → high",
					],
				}),
			],
		});
		expect(out[0].models[0].prompts[0].changed).toEqual([
			"response_format: (changed)",
			"tools: (dropped)",
			"tools_extra: (changed)",
			"temperature: 0.2 → (dropped)",
			"reasoning_effort: — → high",
		]);
	});

	it("compares two targets on what the notice shows", () => {
		const out = build({
			moves: [
				move({ id: 1, target: "draft", changes: ['tools: — → [{"a":1}]'] }),
				move({ id: 2, target: "commit", changes: ['tools: — → [{"b":2}]'] }),
			],
		});
		expect(out[0].models[0].prompts[0].changed).toEqual(["tools: (changed)"]);
	});

	it("gives equal changes of two targets once, and keeps unchanged as []", () => {
		const same = build({
			moves: [
				move({ id: 1, target: "draft", changes: ["a: 1 → 2"] }),
				move({ id: 2, target: "commit", changes: ["a: 1 → 2"] }),
			],
		});
		expect(same[0].models[0].prompts[0].changed).toEqual(["a: 1 → 2"]);
		const none = build({ moves: [move({ id: 1, target: "commit", changes: [] })] });
		expect(none[0].models[0].prompts[0].changed).toEqual([]);
	});

	it("merges moved and remaining prompts of one model", () => {
		const retired: LifecycleModel = {
			...gptA,
			status: "retired",
			date: "2026-12-15",
			daysLeft: 0,
		};
		const notices = build({
			models: [retired],
			// Its organization disabled the target, so the seed left it on the retired model.
			prompts: [prompt(1, 4, [1], "stuck")],
			moves: [
				move({ id: 5, promptId: 10, promptName: "m1" }),
				move({ id: 6, promptId: 11, promptName: "m2" }),
			],
		});
		expect(notices).toHaveLength(1);
		expect(notices[0].models).toHaveLength(1);
		const [entry] = notices[0].models;
		expect(entry.displayName).toBe("GPT-A");
		expect(entry.replacement).toEqual({ name: "gpt-b", displayName: "GPT-B" });
		expect(entry.promptCount).toBe(3);
		expect(entry.prompts.filter((p) => p.movedTo)).toHaveLength(2);
		expect(notices[0].records.map((r) => r.milestone).sort()).toEqual([-1, 0]);
		expect(notices[0].moveIds).toEqual([5, 6]);
	});
});
