import { getModelLifecycle } from "@/ai/models/lifecycle";
import { ModelConfigService } from "@/ai/models/modelConfigService";
import type { ModelConfigParameters } from "@/ai/models/types";
import type { Database } from "@/database/db";
import type { Prisma } from "@/prisma";

type Model = Awaited<ReturnType<Database["languageModels"]["getModels"]>>[number];

/**
 * Moves every prompt off models their vendor has shut down, onto the replacement the registry
 * names for each. Runs at every deploy; a prompt already moved is not touched again.
 *
 * A retired model can never run again, so a prompt left on it is broken for good: a run is
 * refused, and nobody but its author can fix it, often long after its API callers have started
 * failing. Only `retired` models are moved. A `deprecated` one still works, and the date its
 * vendor announced may move, so its prompts are left to their authors.
 *
 * Two places hold a model, and each is moved in its own way:
 * - The draft, which the playground runs, is updated in place. It is not history.
 * - The productive commit, which the API serves, gets a new commit by the system user that
 *   copies it with only the model and its settings changed. It is never rebuilt from the draft:
 *   that would publish edits the author has not committed.
 * With `dryRun`, it reports what it would move and writes nothing.
 * The committed flag is left alone: draft and commit move together, so whatever it said stays true.
 *
 * Settings are sanitized for the new model, which drops what it does not take (GPT-6 has no
 * verbosity). GPT-5's "minimal" reasoning, which no successor offers, becomes "low" rather than
 * the new model's default, which would make the prompt slower and dearer than its author chose.
 */
export async function migrateRetiredModelPrompts(
	database: Database,
	systemUserId: number,
	{ dryRun = false }: { dryRun?: boolean } = {},
): Promise<{ drafts: number; commits: number }> {
	const models = await database.languageModels.getModels();
	const targets = retiredModelTargets(models);
	if (targets.size === 0) return { drafts: 0, commits: 0 };

	const modelConfigService = new ModelConfigService();
	const sanitize = (target: Model, config: unknown) =>
		modelConfigService.validateAndSanitizeConfig(
			target.name,
			target.vendor,
			carryOverConfig(config),
			target.parametersConfig as Record<string, unknown> | null,
		) as Prisma.InputJsonValue;

	const prompts = await database.prompts.getPromptsOnModels([...targets.keys()]);
	let drafts = 0;
	let commits = 0;

	// The seed runs before core starts, under `set -e`: one prompt that cannot be moved is logged
	// and skipped, never allowed to keep the whole instance down.
	for (const prompt of prompts) {
		try {
			const moved = await movePrompt(prompt);
			drafts += moved.draft ? 1 : 0;
			commits += moved.commit ? 1 : 0;
		} catch (error) {
			console.error(`Could not move prompt ${prompt.id} off a shut-down model:`, error);
		}
	}

	if (drafts + commits > 0 || dryRun) {
		console.log(
			`${dryRun ? "Would move" : "Moved"} off shut-down models: ` +
				`${drafts} prompt drafts, ${commits} productive commits`,
		);
	}
	return { drafts, commits };

	async function movePrompt(prompt: (typeof prompts)[number]) {
		const moved = { draft: false, commit: false };
		const changes: string[] = [];
		const draftTarget = targets.get(prompt.languageModelId);
		if (draftTarget) {
			if (!dryRun) {
				await database.prompts.updatePromptLLMConfig(prompt.id, {
					languageModelId: draftTarget.target.id,
					languageModelConfig: sanitize(draftTarget.target, prompt.languageModelConfig),
				});
			}
			changes.push(`draft ${draftTarget.retired.name} -> ${draftTarget.target.name}`);
			moved.draft = true;
		}

		const commit = await database.prompts.getProductiveCommit(prompt.id);
		const commitTarget = commit && targets.get(commit.languageModelId);
		if (commit && commitTarget) {
			const { retired, target, retiredOn } = commitTarget;
			if (!dryRun) {
				await database.prompts.commitVersionWithModel(
					prompt.id,
					commit,
					{
						languageModelId: target.id,
						languageModelConfig: sanitize(target, commit.languageModelConfig),
					},
					`Move to ${target.name}: ${retired.name} was shut down on ${retiredOn}`,
					systemUserId,
				);
			}
			changes.push(`productive commit ${retired.name} -> ${target.name}`);
			moved.commit = true;
		}
		if (changes.length > 0) {
			console.log(
				`  prompt ${prompt.id} "${prompt.name}" (project ${prompt.projectId}): ` +
					changes.join(", "),
			);
		}
		return moved;
	}
}

/**
 * Each registry model that is retired, by id, with the model to move its prompts to. A retired
 * model whose replacement is missing, or itself retired, is skipped with a warning: there is
 * nothing it could be moved to that would run.
 */
function retiredModelTargets(models: Model[]) {
	const registry = models.filter((m) => m.apiKeyId === null);
	const targets = new Map<number, { retired: Model; target: Model; retiredOn: string }>();

	for (const model of registry) {
		const lifecycle = getModelLifecycle(model);
		if (lifecycle?.status !== "retired") continue;

		const target = registry.find(
			(m) => m.vendor === model.vendor && m.name === lifecycle.replacement,
		);
		if (!target || getModelLifecycle(target)?.status === "retired") {
			console.warn(`${model.name} is retired, but names no current model to move prompts to`);
			continue;
		}
		targets.set(model.id, { retired: model, target, retiredOn: lifecycle.retiredOn });
	}
	return targets;
}

function carryOverConfig(config: unknown): ModelConfigParameters {
	const parameters = { ...((config ?? {}) as ModelConfigParameters) };
	if (parameters.reasoning_effort === "minimal") {
		parameters.reasoning_effort = "low";
	}
	return parameters;
}
