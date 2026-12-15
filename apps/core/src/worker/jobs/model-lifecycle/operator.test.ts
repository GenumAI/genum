import { describe, expect, it } from "vitest";
import type { PromptOnModel } from "@/database/repositories/PromptsRepository";
import type { LifecycleModel } from "./notices";
import { buildOperatorReminder, operatorModels } from "./operator";

const gptA = (over: Partial<LifecycleModel> = {}): LifecycleModel => ({
	id: 1,
	vendor: "OPENAI",
	name: "gpt-a",
	displayName: "GPT-A",
	status: "deprecated",
	date: "2026-12-22",
	daysLeft: 7,
	replacement: { name: "gpt-b", displayName: "GPT-B" },
	...over,
});

const prompt = (id: number, organizationId: number, name = `p${id}`): PromptOnModel => ({
	id,
	name,
	projectId: 3,
	organizationId,
	modelIds: [1],
});

describe("operator reminder", () => {
	it("reminds 7 days before, with counts", () => {
		const [entry, ...rest] = buildOperatorReminder(
			[gptA()],
			[prompt(1, 4), prompt(2, 4), prompt(3, 5)],
		);
		expect(rest).toEqual([]);
		expect(entry).toMatchObject({
			vendor: "OPENAI",
			name: "gpt-a",
			displayName: "GPT-A",
			status: "deprecated",
			date: "2026-12-22",
			daysLeft: 7,
			event: "retiring",
			promptCount: 3,
			organizationCount: 2,
			replacement: { name: "gpt-b", displayName: "GPT-B" },
		});
		expect(entry.message).toBe(
			"GPT-A shuts down in 7 days. 3 prompts in 2 organizations are on it. Ship .retired(...) with a replacement.",
		);
	});

	it("reminds 7 days before even with no prompts: .retired(...) still has to ship", () => {
		const [entry] = buildOperatorReminder([gptA()], []);
		expect(entry).toMatchObject({ event: "retiring", promptCount: 0, organizationCount: 0 });
	});

	it("reminds at 7 days, and at 6 as grace for a missed day; not at 8 or 5", () => {
		expect(operatorModels([gptA({ daysLeft: 8 }), gptA({ daysLeft: 5 })])).toEqual([]);
		expect(operatorModels([gptA({ daysLeft: 7 })])).toHaveLength(1);
		expect(operatorModels([gptA({ daysLeft: 6 })])).toHaveLength(1);
		const [entry] = buildOperatorReminder([gptA({ daysLeft: 6 })], [prompt(1, 4)]);
		expect(entry).toMatchObject({ event: "retiring", daysLeft: 6 });
		expect(entry.message).toBe(
			"GPT-A shuts down in 6 days. 1 prompts in 1 organizations are on it. Ship .retired(...) with a replacement.",
		);
		expect(buildOperatorReminder([gptA({ daysLeft: 5 })], [prompt(1, 4)])).toEqual([]);
	});

	it("daily after the date while prompts remain", () => {
		const shutDown = gptA({ status: "retired", date: "2026-12-12", daysLeft: -3 });
		expect(operatorModels([shutDown])).toHaveLength(1);
		const [entry] = buildOperatorReminder([shutDown], [prompt(1, 4)]);
		expect(entry).toMatchObject({ event: "shut_down", promptCount: 1, organizationCount: 1 });
		expect(entry.message).toBe("GPT-A shut down on 2026-12-12. 1 prompts still on it.");
		expect(buildOperatorReminder([shutDown], [])).toEqual([]);
	});

	it("a deprecated model past its date still reminds", () => {
		const today = gptA({ date: "2026-12-15", daysLeft: 0 });
		expect(operatorModels([today])).toHaveLength(1);
		const [entry] = buildOperatorReminder([today], [prompt(1, 4)]);
		expect(entry).toMatchObject({ status: "deprecated", event: "shut_down", promptCount: 1 });
	});

	it("only counts prompts on the model", () => {
		const other = { ...prompt(9, 6), modelIds: [2] };
		const [entry] = buildOperatorReminder([gptA()], [prompt(1, 4), other]);
		expect(entry.promptCount).toBe(1);
	});

	it("caps prompts at 50, by organization then name", () => {
		const prompts = Array.from({ length: 60 }, (_, i) =>
			prompt(i + 1, i % 2 === 0 ? 5 : 4, `p${String(i).padStart(2, "0")}`),
		);
		const [entry] = buildOperatorReminder([gptA()], prompts);
		expect(entry.prompts).toHaveLength(50);
		expect(entry.promptCount).toBe(60);
		expect(entry.prompts[0]).toEqual({ id: 2, name: "p01", projectId: 3, organizationId: 4 });
		expect(entry.prompts[29].organizationId).toBe(4);
		expect(entry.prompts[30].organizationId).toBe(5);
	});
});
