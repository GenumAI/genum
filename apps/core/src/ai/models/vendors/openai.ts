import { AiVendor } from "@/prisma";
import { longContextPricing, model } from "../builder";
import type { BuiltModel, ListedPrices } from "../builder";

const OPENAI_RESPONSE_FORMAT = ["text", "json_object", "json_schema"] as const;
const DEFAULT_RESPONSE_FORMAT = "text" as const;

const LONG_CONTEXT_ABOVE = 272_000;
const LONG_CONTEXT = { prompt: 2, completion: 1.5 };
const GPT_6_ASTRA: ListedPrices = { prompt: 10, completion: 50, cacheRead: 1, cacheWrite: 12.5 };
/** GPT-6.1 Sol and GPT-6.2 Sol list the same prices. */
const GPT_6_SOL: ListedPrices = { prompt: 2, completion: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const GPT_5_4: ListedPrices = { prompt: 2.5, completion: 15, cacheRead: 0.25 };
const GPT_5_5: ListedPrices = { prompt: 5, completion: 30, cacheRead: 0.5 };
const GPT_5_5_PRO: ListedPrices = { prompt: 30, completion: 180 };
const GPT_5_6_TERRA: ListedPrices = { prompt: 2, completion: 12, cacheRead: 0.2, cacheWrite: 2.5 };
const GPT_5_6_LUNA: ListedPrices = {
	prompt: 0.2,
	completion: 1.2,
	cacheRead: 0.02,
	cacheWrite: 0.25,
};
const GPT_5_6_SOL: ListedPrices = { prompt: 5, completion: 30, cacheRead: 0.5, cacheWrite: 6.25 };
/** GPT-6.2 Astra and GPT-6.3 Astra list the same prices. */
const GPT_6_2_AND_6_3_ASTRA: ListedPrices = {
	prompt: 8,
	completion: 40,
	cacheRead: 0.4,
	cacheWrite: 10,
};
const GPT_6_1_TERRA: ListedPrices = { prompt: 1, completion: 5, cacheRead: 0.05, cacheWrite: 1.25 };
/** The original GPT-6 Sol caches at 10% of input, twice what GPT-6.1 Sol charges. */
const GPT_6_SOL_ORIGINAL: ListedPrices = {
	prompt: 2,
	completion: 10,
	cacheRead: 0.2,
	cacheWrite: 2.5,
};
const GPT_6_LUNA: ListedPrices = {
	prompt: 0.1,
	completion: 0.5,
	cacheRead: 0.01,
	cacheWrite: 0.125,
};

/** The GPT-5.6 family is the first OpenAI line to offer "max". */
const GPT_5_6_REASONING_EFFORT = ["none", "low", "medium", "high", "xhigh", "max"] as const;

// OpenAI's deprecations page (notice of 2026-10-14) names gpt-6-luna as the successor of all four
// models shutting down on 2027-01-14. The full-size gpt-4o and gpt-4.1 point at GPT-6.1 Terra
// instead, a product decision: Luna is a tier below them. The minis follow OpenAI to Luna.
export const OPENAI_MODELS: BuiltModel[] = [
	model("gpt-4o", AiVendor.OPENAI)
		.deprecated("2027-01-14", "gpt-6.1-terra")
		.displayName("GPT-4o")
		.description(
			'GPT-4o ("o" for "omni") is our versatile, high-intelligence flagship model. It accepts both text and image inputs, and produces text outputs (including Structured Outputs). It is the best model for most tasks, and is our most capable model outside of our o-series models.',
		)
		.pricing({ prompt: 2.5, completion: 10, cacheRead: 1.25 })
		.limits(128_000, 16_384)
		.temperature(0, 2, 1)
		.maxTokens(1, 16_384)
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-4o-mini", AiVendor.OPENAI)
		.deprecated("2027-01-14", "gpt-6-luna")
		.displayName("GPT-4o mini")
		.description(
			"OpenAI's most cost-efficient small model that's smarter and cheaper than GPT-3.5 Turbo",
		)
		.pricing({ prompt: 0.15, completion: 0.6, cacheRead: 0.075 })
		.limits(128_000, 16_384)
		.temperature(0, 2, 1)
		.maxTokens(1, 16_384)
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-4.1", AiVendor.OPENAI)
		.deprecated("2027-01-14", "gpt-6.1-terra")
		.displayName("GPT-4.1")
		.description(
			"GPT-4.1 is our flagship model for complex tasks. It is well suited for problem solving across domains.",
		)
		.pricing({ prompt: 2, completion: 8, cacheRead: 0.5 })
		.limits(1_047_576, 32_768)
		.temperature(0, 2, 1)
		.maxTokens(1, 32_768)
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-4.1-nano", AiVendor.OPENAI)
		.retired("2026-10-23", "gpt-5.6-luna")
		.displayName("GPT-4.1 nano")
		.description("GPT-4.1 nano is the fastest, most cost-effective GPT-4.1 model.")
		.pricing({ prompt: 0.1, completion: 0.4, cacheRead: 0.025 })
		.limits(1_047_576, 32_768)
		.temperature(0, 2, 1)
		.maxTokens(1, 32_768)
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-4.1-mini", AiVendor.OPENAI)
		// GPT-6 Luna is the successor OpenAI names; it lists $0.10 input against GPT-4.1 mini's $0.40.
		.deprecated("2027-01-14", "gpt-6-luna", { allowDowngrade: true })
		.displayName("GPT-4.1 mini")
		.description(
			"GPT-4.1 mini provides a balance between intelligence, speed, and cost that makes it an attractive model for many use cases.",
		)
		.pricing({ prompt: 0.4, completion: 1.6, cacheRead: 0.1 })
		.limits(1_047_576, 32_768)
		.temperature(0, 2, 1)
		.maxTokens(1, 32_768)
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("o3", AiVendor.OPENAI)
		.retired("2026-12-11", "gpt-6.2-sol")
		.displayName("o3")
		.description(
			"o3 is a well-rounded and powerful model across domains. It sets a new standard for math, science, coding, and visual reasoning tasks. It also excels at technical writing and instruction-following.",
		)
		.pricing({ prompt: 2, completion: 8, cacheRead: 0.5 })
		.limits(200_000, 100_000)
		.reasoningEffort(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("o3-pro", AiVendor.OPENAI)
		// Priced above GPT-6.2 Sol ($20/$80 against $2/$10); that is the successor OpenAI names.
		// OpenAI names it in `reasoning.mode: pro`, which Genum does not expose.
		.retired("2026-12-11", "gpt-6.2-sol", { allowDowngrade: true })
		.displayName("o3 pro")
		.description(
			"o3 pro is a more powerful version of o3. It is optimized for complex tasks and problem solving.",
		)
		.pricing({ prompt: 20, completion: 80 })
		.limits(200_000, 100_000)
		.reasoningEffort(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("o3-mini", AiVendor.OPENAI)
		.retired("2026-10-23", "gpt-5.6-sol")
		.displayName("o3 mini")
		.description(
			"o3 mini is a smaller version of o3. It is optimized for fast, effective reasoning with exceptionally efficient performance in coding and visual tasks.",
		)
		.pricing({ prompt: 1.1, completion: 4.4, cacheRead: 0.55 })
		.limits(200_000, 100_000)
		.reasoningEffort(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("o4-mini", AiVendor.OPENAI)
		.retired("2026-10-23", "gpt-5.6-terra")
		.displayName("o4 mini")
		.description(
			"o4 mini is a smaller version of o4. It is optimized for fast, effective reasoning with exceptionally efficient performance in coding and visual tasks.",
		)
		.pricing({ prompt: 1.1, completion: 4.4, cacheRead: 0.275 })
		.limits(200_000, 100_000)
		.reasoningEffort(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5", AiVendor.OPENAI)
		.retired("2026-12-11", "gpt-6.2-sol")
		.displayName("GPT-5")
		.description(
			"GPT-5 is a powerful model for coding and agentic tasks with configurable reasoning and non-reasoning effort.",
		)
		.pricing({ prompt: 1.25, completion: 10, cacheRead: 0.125 })
		.limits(400_000, 128_000)
		.reasoningEffort(["minimal", "low", "medium", "high"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5-mini", AiVendor.OPENAI)
		.retired("2026-12-11", "gpt-6.1-terra")
		.displayName("GPT-5 mini")
		.description(
			"GPT-5 mini is a smaller version of GPT-5. It is optimized for fast, effective reasoning with exceptionally efficient performance in coding and visual tasks.",
		)
		.pricing({ prompt: 0.25, completion: 2, cacheRead: 0.025 })
		.limits(400_000, 128_000)
		.reasoningEffort(["minimal", "low", "medium", "high"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5-nano", AiVendor.OPENAI)
		.retired("2026-12-11", "gpt-6-luna")
		.displayName("GPT-5 nano")
		.description(
			"GPT-5 nano is a smaller version of GPT-5. It is optimized for fast, effective reasoning with exceptionally efficient performance in coding and visual tasks.",
		)
		.pricing({ prompt: 0.05, completion: 0.4, cacheRead: 0.005 })
		.limits(400_000, 128_000)
		.reasoningEffort(["minimal", "low", "medium", "high"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5-pro", AiVendor.OPENAI)
		// Priced above GPT-6.2 Sol ($15/$120 against $2/$10); that is the successor OpenAI names.
		// OpenAI names it in `reasoning.mode: pro`, which Genum does not expose.
		.retired("2026-12-11", "gpt-6.2-sol", { allowDowngrade: true })
		.displayName("GPT-5 pro")
		.description(
			"GPT-5 pro is a more powerful version of GPT-5. It is optimized for complex tasks and problem solving.",
		)
		.pricing({ prompt: 15, completion: 120 })
		.limits(400_000, 272_000)
		// GPT-5 pro reasons at high effort only; without this a move would start it at "low".
		.reasoningEffort(["high"], "high")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.1", AiVendor.OPENAI)
		.deprecated("2027-04-01")
		.displayName("GPT-5.1")
		.description(
			"GPT-5.1 is our flagship model for coding and agentic tasks with configurable reasoning and non-reasoning effort.",
		)
		.pricing({ prompt: 1.25, completion: 10, cacheRead: 0.125 })
		.limits(400_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.2", AiVendor.OPENAI)
		.displayName("GPT-5.2")
		.description("GPT-5.2 is flagship model for coding and agentic tasks across industries.")
		.pricing({ prompt: 1.75, completion: 14, cacheRead: 0.175 })
		.limits(400_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high", "xhigh"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.2-pro", AiVendor.OPENAI)
		.displayName("GPT-5.2 pro")
		.description(
			"Previous pro model for professional work that produces smarter and more precise responses.",
		)
		.pricing({ prompt: 21, completion: 168 })
		.limits(400_000, 128_000)
		.reasoningEffort(["medium", "high", "xhigh"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.4", AiVendor.OPENAI)
		.displayName("GPT-5.4")
		.description("A more affordable model for coding and professional work.")
		.pricing(GPT_5_4, longContextPricing(GPT_5_4, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high", "xhigh"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.4-mini", AiVendor.OPENAI)
		.displayName("GPT-5.4 mini")
		.description("Our strongest mini model yet for coding, computer use, and subagents.")
		.pricing({ prompt: 0.75, completion: 4.5, cacheRead: 0.075 })
		.limits(400_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high", "xhigh"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.4-nano", AiVendor.OPENAI)
		.deprecated("2027-04-01")
		.displayName("GPT-5.4 nano")
		.description("Our cheapest GPT-5.4-class model for simple high-volume tasks.")
		.pricing({ prompt: 0.2, completion: 1.25, cacheRead: 0.02 })
		.limits(400_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high", "xhigh"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.4-pro", AiVendor.OPENAI)
		.displayName("GPT-5.4 pro")
		.description("Version of GPT-5.4 that produces smarter and more precise responses.")
		.pricing(
			{ prompt: 30, completion: 180 },
			// Above 272K input tokens: 2x input and 1.5x output for the full request.
			longContextPricing({ prompt: 30, completion: 180 }, LONG_CONTEXT_ABOVE, LONG_CONTEXT),
		)
		.limits(1_050_000, 128_000)
		.reasoningEffort(["medium", "high", "xhigh"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.5", AiVendor.OPENAI)
		.displayName("GPT-5.5")
		.description("A new class of intelligence for coding and professional work.")
		.pricing(GPT_5_5, longContextPricing(GPT_5_5, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high", "xhigh"], "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.5-pro", AiVendor.OPENAI)
		.displayName("GPT-5.5 pro")
		.description(
			"GPT-5.5 pro uses more compute to think harder and provide consistently better answers.",
		)
		.pricing(GPT_5_5_PRO, longContextPricing(GPT_5_5_PRO, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(["none", "low", "medium", "high", "xhigh"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.6-sol", AiVendor.OPENAI)
		.displayName("GPT-5.6 Sol")
		.description("OpenAI's frontier model for complex professional work.")
		// Above 272K input tokens: 2x input and cache, 1.5x output (pricing page: 10/45/1.00/12.50).
		.pricing(GPT_5_6_SOL, longContextPricing(GPT_5_6_SOL, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(GPT_5_6_REASONING_EFFORT, "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.6-terra", AiVendor.OPENAI)
		.displayName("GPT-5.6 Terra")
		.description("Balances GPT-5.6 intelligence against cost for everyday production work.")
		.pricing(GPT_5_6_TERRA, longContextPricing(GPT_5_6_TERRA, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(GPT_5_6_REASONING_EFFORT, "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-5.6-luna", AiVendor.OPENAI)
		.displayName("GPT-5.6 Luna")
		.description("The cheapest GPT-5.6-class model, for cost-sensitive high-volume workloads.")
		.pricing(GPT_5_6_LUNA, longContextPricing(GPT_5_6_LUNA, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(GPT_5_6_REASONING_EFFORT, "medium")
		.verbosity(["low", "medium", "high"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	// GPT-6: prompts over 272K input tokens bill at 2x input and cache rates and 1.5x output for
	// the full request (OpenAI's model pages); the listed prices are the short-context ones and
	// `longContextPricing` applies the multipliers. Verbosity is not documented for GPT-6, so
	// none is declared.
	model("gpt-6-astra", AiVendor.OPENAI)
		.displayName("GPT-6 Astra")
		.description("OpenAI's flagship model and its recommended starting point.")
		.pricing(GPT_6_ASTRA, longContextPricing(GPT_6_ASTRA, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		// The model page lists these levels and no default; medium is OpenAI's usual one.
		.reasoningEffort(["low", "medium", "high", "xhigh", "max"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6.1-sol", AiVendor.OPENAI)
		.displayName("GPT-6.1 Sol")
		.description("Balances GPT-6 intelligence against cost.")
		.pricing(GPT_6_SOL, longContextPricing(GPT_6_SOL, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(["low", "medium", "high", "xhigh", "max"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6-luna", AiVendor.OPENAI)
		.displayName("GPT-6 Luna")
		.description("The cheapest GPT-6 model, for cost-sensitive high-volume workloads.")
		.pricing(GPT_6_LUNA, longContextPricing(GPT_6_LUNA, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		.reasoningEffort(GPT_5_6_REASONING_EFFORT, "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6-sol", AiVendor.OPENAI)
		.displayName("GPT-6 Sol")
		.description("Built to power complex coding and agentic workflows.")
		.pricing(
			GPT_6_SOL_ORIGINAL,
			longContextPricing(GPT_6_SOL_ORIGINAL, LONG_CONTEXT_ABOVE, LONG_CONTEXT),
		)
		.limits(1_050_000, 128_000)
		// The model page lists these levels and `medium` as the default.
		.reasoningEffort(GPT_5_6_REASONING_EFFORT, "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6.1-terra", AiVendor.OPENAI)
		.displayName("GPT-6.1 Terra")
		.description(
			"A fast, efficient model for visual reasoning, precise computer use, and clear, natural writing.",
		)
		.pricing(GPT_6_1_TERRA, longContextPricing(GPT_6_1_TERRA, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		// The model page lists these levels and `medium` as the default.
		.reasoningEffort(GPT_5_6_REASONING_EFFORT, "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6.2-astra", AiVendor.OPENAI)
		.displayName("GPT-6.2 Astra")
		.description("A reasoning model for coding, computer use, and document editing.")
		.pricing(
			GPT_6_2_AND_6_3_ASTRA,
			longContextPricing(GPT_6_2_AND_6_3_ASTRA, LONG_CONTEXT_ABOVE, LONG_CONTEXT),
		)
		.limits(1_050_000, 128_000)
		// The model page lists no levels and says only that `none` is rejected; these are the levels
		// GPT-6.3 Astra lists, and medium is OpenAI's usual default.
		.reasoningEffort(["low", "medium", "high", "xhigh", "max"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6.2-sol", AiVendor.OPENAI)
		.displayName("GPT-6.2 Sol")
		.description("Our go-to model for everyday work, from coding to powering agents at scale.")
		.pricing(GPT_6_SOL, longContextPricing(GPT_6_SOL, LONG_CONTEXT_ABOVE, LONG_CONTEXT))
		.limits(1_050_000, 128_000)
		// The model page lists no levels and says only that `none` is rejected; these are the levels
		// GPT-6.3 Astra lists, and medium is OpenAI's usual default.
		.reasoningEffort(["low", "medium", "high", "xhigh", "max"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),

	model("gpt-6.3-astra", AiVendor.OPENAI)
		.displayName("GPT-6.3 Astra")
		.description("Our flagship model for your hardest projects.")
		.pricing(
			GPT_6_2_AND_6_3_ASTRA,
			longContextPricing(GPT_6_2_AND_6_3_ASTRA, LONG_CONTEXT_ABOVE, LONG_CONTEXT),
		)
		.limits(1_050_000, 128_000)
		// The model page lists these levels and no default; medium is OpenAI's usual one.
		.reasoningEffort(["low", "medium", "high", "xhigh", "max"], "medium")
		.responseFormat(OPENAI_RESPONSE_FORMAT, DEFAULT_RESPONSE_FORMAT)
		.tools()
		.build(),
];
