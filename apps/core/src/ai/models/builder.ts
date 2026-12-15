import type { AiVendor } from "@/prisma";
import type { ModelConfig, ModelParameters, REASONING_EFFORT, RESPONSE_FORMAT } from "./types";

/** Fields used by seed/DB (LanguageModel table) */
export type SeedModelFields = {
	name: string;
	displayName?: string;
	vendor: AiVendor;
	promptPrice: number;
	completionPrice: number;
	contextTokensMax: number;
	completionTokensMax: number;
	description: string;
};

/**
 * Prices as a vendor lists them, in USD per 1M tokens. A cache price is absent where the vendor
 * publishes none for the model; `getEffectivePrices` then bills those tokens as ordinary input.
 */
export type ListedPrices = {
	prompt: number;
	completion: number;
	cacheRead?: number;
	cacheWrite?: number;
};

/** What a price may depend on: when the run is billed, and how long its prompt was. */
export type PriceContext = {
	at: Date;
	/** Every input token of the run, cache reads and writes included. */
	inputTokens: number;
};

/**
 * Returns the prices to bill a run at, given the moment it is billed and its prompt length.
 * Lets a vendor express pricing that the static prices cannot — DeepSeek, for example,
 * halves every price outside its peak hours, and some vendors bill long prompts at a higher rate.
 * Code-side only: never seeded to the database.
 */
export type PriceModifier = (ctx: PriceContext) => ListedPrices;

/**
 * Bills at `base` up to and including `above` input tokens, and every price multiplied by its
 * factor beyond that. A cache price without its own factor follows the prompt factor.
 */
export function longContextPricing(
	base: ListedPrices,
	above: number,
	factor: { prompt: number; completion: number; cacheRead?: number; cacheWrite?: number },
): PriceModifier {
	return ({ inputTokens }) => {
		// A provider that reports no usage must never be billed at the long-context tier.
		if (!Number.isFinite(inputTokens) || inputTokens <= above) {
			return base;
		}

		return {
			prompt: base.prompt * factor.prompt,
			completion: base.completion * factor.completion,
			cacheRead:
				base.cacheRead === undefined
					? undefined
					: base.cacheRead * (factor.cacheRead ?? factor.prompt),
			cacheWrite:
				base.cacheWrite === undefined
					? undefined
					: base.cacheWrite * (factor.cacheWrite ?? factor.prompt),
		};
	};
}

export type BuiltModel = SeedModelFields & {
	/** API parameters schema for validation (ModelConfig.parameters) */
	parameters: ModelParameters;
	/** Resolves the effective prices at call time. Absent for flat-priced models. */
	priceModifier?: PriceModifier;
	/**
	 * USD per 1M input tokens served from the vendor's cache. Code-side only, like
	 * `priceModifier`: `seed:prod` rewrites every registry model's stored prices from this file
	 * on each deploy, so a database copy would only be a mirror. Absent where none is published.
	 */
	cacheReadPrice?: number;
	/** USD per 1M input tokens written to the vendor's cache. Code-side only. */
	cacheWritePrice?: number;
	/** Where the vendor is in withdrawing the model. Absent while it is current. Code-side only. */
	lifecycle?: ModelLifecycle;
};

/**
 * A vendor's withdrawal of a model, as the registry records it.
 *
 * `deprecated` is a warning only: the model keeps working, and `retiresOn` passing changes
 * nothing by itself, because vendors move those dates. A model is blocked only once it is marked
 * `retired`, after the vendor has actually shut it down.
 *
 * `replacement` names another registry model of the same vendor. It is suggested to the user,
 * never switched to on their behalf: a different model changes a prompt's answers and its cost.
 */
export type ModelLifecycle =
	| {
			status: "deprecated";
			retiresOn: string;
			replacement?: string;
			allowDowngrade?: boolean;
	  }
	| { status: "retired"; retiredOn: string; replacement?: string; allowDowngrade?: boolean };

/** `allowDowngrade` records that a replacement below the entry's tier, or a preview, was reviewed. */
export type LifecycleOptions = { allowDowngrade?: boolean };

type ModelBuilderState = {
	name: string;
	vendor: AiVendor;
	displayName?: string;
	description: string;
	promptPrice: number;
	completionPrice: number;
	contextTokensMax: number;
	completionTokensMax: number;
	parameters: ModelParameters;
	priceModifier?: PriceModifier;
	cacheReadPrice?: number;
	cacheWritePrice?: number;
	lifecycle?: ModelLifecycle;
};

function createModelBuilder(name: string, vendor: AiVendor): ModelBuilder {
	const state: ModelBuilderState = {
		name,
		vendor,
		description: "",
		promptPrice: 0,
		completionPrice: 0,
		contextTokensMax: 0,
		completionTokensMax: 0,
		parameters: {},
	};

	const builder: ModelBuilder = {
		displayName(value: string) {
			state.displayName = value;
			return builder;
		},

		description(value: string) {
			state.description = value;
			return builder;
		},

		pricing(prices: ListedPrices, modifier?: PriceModifier) {
			state.promptPrice = prices.prompt;
			state.completionPrice = prices.completion;
			state.cacheReadPrice = prices.cacheRead;
			state.cacheWritePrice = prices.cacheWrite;
			state.priceModifier = modifier;
			return builder;
		},

		limits(contextTokensMax: number, completionTokensMax: number) {
			state.contextTokensMax = contextTokensMax;
			state.completionTokensMax = completionTokensMax;
			return builder;
		},

		temperature(min: number, max: number, defaultValue: number) {
			state.parameters.temperature = { min, max, default: defaultValue };
			return builder;
		},

		maxTokens(min: number, max: number, defaultValue?: number) {
			const defaultTokens = defaultValue ?? max;
			state.parameters.max_tokens = { min, max, default: defaultTokens };
			return builder;
		},

		responseFormat(allowed: readonly RESPONSE_FORMAT[], defaultValue: RESPONSE_FORMAT) {
			state.parameters.response_format = {
				allowed: [...allowed],
				default: defaultValue,
			};
			return builder;
		},

		tools(defaultValue: unknown[] = []) {
			state.parameters.tools = { default: defaultValue };
			return builder;
		},

		reasoningEffort(allowed: readonly REASONING_EFFORT[], defaultValue: REASONING_EFFORT) {
			state.parameters.reasoning_effort = {
				allowed: [...allowed],
				default: defaultValue,
			};
			return builder;
		},

		verbosity(allowed: readonly string[], defaultValue: string) {
			state.parameters.verbosity = {
				allowed: [...allowed],
				default: defaultValue,
			};
			return builder;
		},

		deprecated(retiresOn: string, replacement?: string, options?: LifecycleOptions) {
			state.lifecycle = {
				status: "deprecated",
				retiresOn,
				replacement,
				...(options?.allowDowngrade !== undefined && {
					allowDowngrade: options.allowDowngrade,
				}),
			};
			return builder;
		},

		retired(retiredOn: string, replacement?: string, options?: LifecycleOptions) {
			state.lifecycle = {
				status: "retired",
				retiredOn,
				replacement,
				...(options?.allowDowngrade !== undefined && {
					allowDowngrade: options.allowDowngrade,
				}),
			};
			return builder;
		},

		build(): BuiltModel {
			return {
				name: state.name,
				displayName: state.displayName,
				vendor: state.vendor,
				promptPrice: state.promptPrice,
				completionPrice: state.completionPrice,
				contextTokensMax: state.contextTokensMax,
				completionTokensMax: state.completionTokensMax,
				description: state.description,
				parameters: { ...state.parameters },
				priceModifier: state.priceModifier,
				cacheReadPrice: state.cacheReadPrice,
				cacheWritePrice: state.cacheWritePrice,
				lifecycle: state.lifecycle,
			};
		},
	};

	return builder;
}

export interface ModelBuilder {
	displayName(value: string): ModelBuilder;
	description(value: string): ModelBuilder;
	pricing(prices: ListedPrices, modifier?: PriceModifier): ModelBuilder;
	limits(contextTokensMax: number, completionTokensMax: number): ModelBuilder;
	temperature(min: number, max: number, defaultValue: number): ModelBuilder;
	maxTokens(min: number, max: number, defaultValue?: number): ModelBuilder;
	responseFormat(
		allowed?: readonly RESPONSE_FORMAT[],
		defaultValue?: RESPONSE_FORMAT,
	): ModelBuilder;
	tools(defaultValue?: unknown[]): ModelBuilder;
	reasoningEffort(
		allowed: readonly REASONING_EFFORT[],
		defaultValue: REASONING_EFFORT,
	): ModelBuilder;
	verbosity(allowed: readonly string[], defaultValue: string): ModelBuilder;
	/** The vendor has announced a shutdown on `retiresOn` (YYYY-MM-DD). A warning only. */
	deprecated(retiresOn: string, replacement?: string, options?: LifecycleOptions): ModelBuilder;
	/** The vendor shut the model down on `retiredOn` (YYYY-MM-DD). Runs on it are refused. */
	retired(retiredOn: string, replacement?: string, options?: LifecycleOptions): ModelBuilder;
	build(): BuiltModel;
}

/**
 * Fluent builder for defining LLM models. Combines:
 * - LanguageModelData (seed/DB: pricing, limits, description)
 * - ModelConfig.parameters (API validation: temperature, max_tokens, etc.)
 */
export function model(name: string, vendor: AiVendor): ModelBuilder {
	return createModelBuilder(name, vendor);
}

/** Extract ModelConfig for ModelConfigService from built model */
export function toModelConfig(m: BuiltModel): ModelConfig {
	return {
		name: m.name,
		vendor: m.vendor,
		parameters: m.parameters,
	};
}

/** Extract seed/DB fields from built model (compatible with LanguageModelData) */
export function toLanguageModelData(m: BuiltModel): SeedModelFields {
	return {
		name: m.name,
		displayName: m.displayName,
		vendor: m.vendor,
		promptPrice: m.promptPrice,
		completionPrice: m.completionPrice,
		contextTokensMax: m.contextTokensMax,
		completionTokensMax: m.completionTokensMax,
		description: m.description,
	};
}
