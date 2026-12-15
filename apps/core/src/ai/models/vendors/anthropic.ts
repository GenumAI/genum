import { AiVendor } from "@/prisma";
import { longContextPricing, model } from "../builder";
import type { BuiltModel, ListedPrices } from "../builder";

const HAIKU_5_5: ListedPrices = {
	prompt: 0.1,
	completion: 0.5,
	cacheRead: 0.01,
	cacheWrite: 0.125,
};

/** Anthropic defaults (all models share these) */
const ANTHROPIC_TEMPERATURE = [0, 1, 0.5] as const; // min, max, default
const ANTHROPIC_MAX_TOKENS = 64_000; // default = max, omitted in builder

/**
 * Effort levels (`output_config.effort`) on Claude Opus 4.8 and the 5.x models. These models
 * answer 400 to any non-default temperature, top_p or top_k, so they declare none; the adapter
 * also turns adaptive thinking on for every model that declares effort.
 */
const CLAUDE_EFFORT = ["low", "medium", "high", "xhigh", "max"] as const;
const CLAUDE_5_MAX_TOKENS = 128_000;

/**
 * Anthropic models. Single source of truth for both:
 * - Seed/DB (pricing, limits, description)
 * - API parameters (temperature, max_tokens, tools)
 */
export const ANTHROPIC_MODELS: BuiltModel[] = [
	model("claude-3-7-sonnet-latest", AiVendor.ANTHROPIC)
		.retired("2026-02-19", "claude-sonnet-4-6")
		.displayName("Claude Sonnet 3.7")
		.description(
			"First hybrid reasoning model on the market. Offers both quick responses and extended, step-by-step reasoning. Enhanced coding and front-end web development capabilities",
		)
		.pricing({ prompt: 3, completion: 15 })
		.limits(200_000, 64_000)
		.temperature(...ANTHROPIC_TEMPERATURE)
		.maxTokens(1, ANTHROPIC_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-sonnet-4-0", AiVendor.ANTHROPIC)
		.retired("2026-06-15", "claude-sonnet-4-6")
		.displayName("Claude Sonnet 4.0")
		.description(
			"Balances performance and efficiency for internal and external use cases, with enhanced steerability for greater control over implementations. While not matching Opus 4 in most domains, it delivers an optimal mix of capability and practicality.",
		)
		.pricing({ prompt: 3, completion: 15, cacheRead: 0.3, cacheWrite: 3.75 })
		.limits(200_000, 64_000)
		.temperature(...ANTHROPIC_TEMPERATURE)
		.maxTokens(1, ANTHROPIC_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-sonnet-4-5", AiVendor.ANTHROPIC)
		.deprecated("2026-11-30", "claude-sonnet-4-6")
		.displayName("Claude Sonnet 4.5")
		.description("Best model for complex agents and coding")
		.pricing({ prompt: 3, completion: 15, cacheRead: 0.3, cacheWrite: 3.75 })
		.limits(200_000, 64_000)
		.temperature(...ANTHROPIC_TEMPERATURE)
		.maxTokens(1, ANTHROPIC_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-haiku-4-5", AiVendor.ANTHROPIC)
		.displayName("Claude Haiku 4.5")
		.description(
			"Claude Haiku is a model for fast, effective reasoning with exceptionally efficient performance in coding and visual tasks.",
		)
		.pricing({ prompt: 1, completion: 5, cacheRead: 0.1, cacheWrite: 1.25 })
		.limits(200_000, 64_000)
		.temperature(...ANTHROPIC_TEMPERATURE)
		.maxTokens(1, ANTHROPIC_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-sonnet-4-6", AiVendor.ANTHROPIC)
		.displayName("Claude Sonnet 4.6")
		.description(
			"The best combination of speed and intelligence with a 1M token context window.",
		)
		.pricing({ prompt: 3, completion: 15, cacheRead: 0.3, cacheWrite: 3.75 })
		.limits(1_000_000, 64_000)
		.temperature(...ANTHROPIC_TEMPERATURE)
		.maxTokens(1, 64_000)
		.tools()
		.build(),

	model("claude-opus-4-7", AiVendor.ANTHROPIC)
		.displayName("Claude Opus 4.7")
		.description(
			"Our most capable generally available model for complex reasoning and agentic coding.",
		)
		.pricing({ prompt: 5, completion: 25, cacheRead: 0.5, cacheWrite: 6.25 })
		.limits(1_000_000, 128_000)
		// No temperature: Claude 4.7 and later answer 400 to any non-default sampling value.
		.maxTokens(1, 128_000)
		.tools()
		.build(),

	model("claude-opus-4-8", AiVendor.ANTHROPIC)
		.displayName("Claude Opus 4.8")
		.description("Previous-generation Opus for complex reasoning and agentic coding.")
		.pricing({ prompt: 5, completion: 25, cacheRead: 0.5, cacheWrite: 6.25 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "high")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-sonnet-5", AiVendor.ANTHROPIC)
		.displayName("Claude Sonnet 5")
		.description("Previous Sonnet: strong intelligence at a low price, with adaptive thinking.")
		.pricing({ prompt: 2, completion: 10, cacheRead: 0.2, cacheWrite: 2.5 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "high")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-opus-5", AiVendor.ANTHROPIC)
		.displayName("Claude Opus 5")
		.description("Previous Opus for complex reasoning and long-running agentic work.")
		.pricing({ prompt: 5, completion: 25, cacheRead: 0.5, cacheWrite: 6.25 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "high")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-fable-5", AiVendor.ANTHROPIC)
		.displayName("Claude Fable 5")
		.description("Previous Fable, Anthropic's most capable tier, with thinking always on.")
		.pricing({ prompt: 10, completion: 50, cacheRead: 1, cacheWrite: 12.5 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "high")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-sonnet-5-5", AiVendor.ANTHROPIC)
		.displayName("Claude Sonnet 5.5")
		.description("Anthropic's latest Sonnet: the best balance of speed, intelligence and cost.")
		.pricing({ prompt: 2, completion: 10, cacheRead: 0.2, cacheWrite: 2.5 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "high")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-opus-5-5", AiVendor.ANTHROPIC)
		.displayName("Claude Opus 5.5")
		.description("Anthropic's latest Opus for complex reasoning and agentic coding.")
		.pricing({ prompt: 4, completion: 20, cacheRead: 0.2, cacheWrite: 5 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "medium")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-haiku-5-5", AiVendor.ANTHROPIC)
		.displayName("Claude Haiku 5.5")
		.description(
			"Anthropic's fastest model, for high-volume, latency-sensitive tasks such as classification, extraction and routing.",
		)
		// Listed prices are for prompts up to 100K tokens; a longer prompt (cache reads and writes
		// counted) bills at 5x on every price ($0.50 / $2.50, cache $0.05 / $0.625), per
		// Anthropic's pricing page.
		.pricing(HAIKU_5_5, longContextPricing(HAIKU_5_5, 100_000, { prompt: 5, completion: 5 }))
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "medium")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),

	model("claude-fable-5-1", AiVendor.ANTHROPIC)
		.displayName("Claude Fable 5.1")
		.description("Anthropic's most capable model, with thinking always on.")
		.pricing({ prompt: 10, completion: 50, cacheRead: 0.25, cacheWrite: 12.5 })
		.limits(1_000_000, CLAUDE_5_MAX_TOKENS)
		.reasoningEffort(CLAUDE_EFFORT, "high")
		.maxTokens(1, CLAUDE_5_MAX_TOKENS)
		.tools()
		.build(),
];
