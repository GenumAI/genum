import { getModelLifecycle } from "@/ai/models/lifecycle";
import { ModelConfigService } from "@/ai/models/modelConfigService";
import { diffConfig, formatChange, translateConfig } from "@/ai/models/translate-config";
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
 * Settings are translated onto the new model (numbers clamped, effort and verbosity moved to the
 * nearest level it offers), then sanitized, which drops what it does not take. The dry run prints
 * every change, the price change and how many testcases may need new expected outputs. A prompt
 * whose organization disabled the new model is left where it is and counted as skipped.
 */
export async function migrateRetiredModelPrompts(
	database: Database,
	systemUserId: number,
	{ dryRun = false }: { dryRun?: boolean } = {},
): Promise<{ drafts: number; commits: number; skipped: number }> {
	const models = await database.languageModels.getModels();
	const targets = retiredModelTargets(models);
	if (targets.size === 0) return { drafts: 0, commits: 0, skipped: 0 };

	const modelConfigService = new ModelConfigService();
	/** The settings the prompt takes to the target, and what changed on the way. */
	const carryOver = (retired: Model, target: Model, config: unknown) => {
		const original = (config ?? {}) as ModelConfigParameters;
		const translated = translateConfig(
			modelConfigService.getLLMConfig(retired.name, retired.vendor),
			modelConfigService.getLLMConfig(target.name, target.vendor),
			original,
		);
		const final = modelConfigService.validateAndSanitizeConfig(
			target.name,
			target.vendor,
			translated,
			target.parametersConfig as Record<string, unknown> | null,
		);
		return {
			config: final as Prisma.InputJsonValue,
			changes: diffConfig(original, final as ModelConfigParameters),
		};
	};

	const prompts = await database.prompts.getPromptsOnModels([...targets.keys()]);
	let drafts = 0;
	let commits = 0;
	let skipped = 0;

	// The seed runs before core starts, under `set -e`: one prompt that cannot be moved is logged
	// and skipped, never allowed to keep the whole instance down.
	for (const prompt of prompts) {
		try {
			const moved = await movePrompt(prompt);
			drafts += moved.draft ? 1 : 0;
			commits += moved.commit ? 1 : 0;
			skipped += moved.skipped ? 1 : 0;
		} catch (error) {
			console.error(`Could not move prompt ${prompt.id} off a shut-down model:`, error);
		}
	}

	if (drafts + commits + skipped > 0 || dryRun) {
		console.log(
			`${dryRun ? "Would move" : "Moved"} off shut-down models: ` +
				`${drafts} prompt drafts, ${commits} productive commits` +
				(skipped > 0 ? `, ${skipped} not moved (target disabled)` : ""),
		);
	}
	return { drafts, commits, skipped };

	async function movePrompt(prompt: (typeof prompts)[number]) {
		const draftTarget = targets.get(prompt.languageModelId);
		const commit = await database.prompts.getProductiveCommit(prompt.id);
		const commitTarget = commit ? targets.get(commit.languageModelId) : undefined;

		// An organization can switch a model off; moving its prompts onto it would break them
		// as surely as the retired one. Nothing is moved for the prompt, and the log says why.
		const orgId = prompt.project.organizationId;
		const checked = new Set<number>();
		for (const entry of [draftTarget, commitTarget]) {
			if (!entry || checked.has(entry.target.id)) continue;
			checked.add(entry.target.id);
			if (!(await database.languageModels.isModelAvailableForOrg(orgId, entry.target.id))) {
				console.log(
					`  prompt ${prompt.id} "${prompt.name}" (project ${prompt.projectId}): ` +
						`NOT moved — ${entry.target.name} is disabled for organization ${orgId}`,
				);
				return { draft: false, commit: false, skipped: true };
			}
		}

		const draftMove = draftTarget && {
			...draftTarget,
			...carryOver(draftTarget.retired, draftTarget.target, prompt.languageModelConfig),
		};
		const commitMove = commit &&
			commitTarget && {
				...commitTarget,
				...carryOver(commitTarget.retired, commitTarget.target, commit.languageModelConfig),
			};

		// Draft and commit can sit on different retired models; the lock re-reads against the
		// model of what it moves, so each source model is a call of its own.
		const moved = { draft: false, commit: false, skipped: false };
		const sources = new Set([draftMove?.retired.id, commitMove?.retired.id]);
		for (const from of sources) {
			if (from === undefined) continue;
			const draft = draftMove?.retired.id === from ? draftMove : undefined;
			const commitOnFrom = commitMove?.retired.id === from ? commitMove : undefined;
			if (dryRun) {
				moved.draft ||= !!draft;
				moved.commit ||= !!commitOnFrom;
				continue;
			}
			const retired = draft ?? commitOnFrom;
			if (!retired) continue;
			const result = await database.prompts.movePromptOffModel(prompt.id, from, {
				draft: draft && {
					languageModelId: draft.target.id,
					languageModelConfig: draft.config,
					changes: draft.changes.map(formatChange),
				},
				commit: commitOnFrom && {
					model: {
						languageModelId: commitOnFrom.target.id,
						languageModelConfig: commitOnFrom.config,
					},
					message: `Move to ${commitOnFrom.target.name}: ${commitOnFrom.retired.name} was shut down on ${commitOnFrom.retiredOn}`,
					authorId: systemUserId,
					changes: commitOnFrom.changes.map(formatChange),
				},
				// What the organization's model-lifecycle notice announces.
				record: {
					organizationId: orgId,
					vendor: retired.retired.vendor,
					fromModel: retired.retired.name,
					toModel: retired.target.name,
					retiredOn: retired.retiredOn,
				},
			});
			moved.draft ||= result.draft && !!draft;
			moved.commit ||= result.commit && !!commitOnFrom;
		}

		const done: string[] = [];
		const details: string[] = [];
		const items = [
			{ label: "draft", did: moved.draft, move: draftMove },
			{ label: "commit", did: moved.commit, move: commitMove },
		] as const;
		for (const { label, did, move } of items) {
			if (!did || !move) continue;
			done.push(
				`${label === "draft" ? "draft" : "productive commit"} ` +
					`${move.retired.name} -> ${move.target.name}`,
			);
			details.push(
				`    ${label}: ` +
					(move.changes.length > 0
						? move.changes.map(formatChange).join("; ")
						: "settings unchanged"),
			);
		}
		if (done.length === 0) return moved;

		console.log(
			`  prompt ${prompt.id} "${prompt.name}" (project ${prompt.projectId}): ` +
				done.join(", "),
		);
		for (const line of details) console.log(line);
		const priced = new Set<number>();
		for (const move of [draftMove, commitMove]) {
			if (!move || priced.has(move.retired.id)) continue;
			priced.add(move.retired.id);
			console.log(
				`    price per 1M: in ${usd(move.retired.promptPrice)} → ${usd(move.target.promptPrice)}, ` +
					`out ${usd(move.retired.completionPrice)} → ${usd(move.target.completionPrice)}`,
			);
		}
		// Only a hint, and the prompt has already moved: a failure here must not report it unmoved.
		try {
			const testcases = (await database.testcases.countByStatusForPrompt(prompt.id)).reduce(
				(sum, row) => sum + row._count,
				0,
			);
			if (testcases > 0) {
				console.log(`    ${testcases} testcases may need new expected outputs`);
			}
		} catch (error) {
			console.warn(`  could not count testcases of prompt ${prompt.id}:`, error);
		}
		return moved;
	}
}

/** Two decimals, more only where the price needs them ($0.025 stays $0.025). */
function usd(price: number): string {
	const rounded = Number(price.toFixed(4));
	return `$${rounded.toFixed(Math.max(2, (String(rounded).split(".")[1] ?? "").length))}`;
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
