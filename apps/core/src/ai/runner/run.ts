import { db } from "@/database/db";
import { logUsage } from "../../services/logger/logger";
import { AiVendor } from "@/prisma";
import { shapeInstruction } from "./instruction";
import { renderPlaceholders } from "@genum/placeholders";
import { toPlaceholderDefinitions } from "../placeholders/definitions";
import {
	calculateCost,
	type ConversationMessage,
	generateDeepSeek,
	generateGemini,
	generateOpenAI,
	type ProviderRequest,
} from "../providers";
import type { ModelConfigParameters } from "../models/types";
import { getEffectivePrices } from "../models/pricing";
import { retiredModelMessage } from "../models/lifecycle";
import { generateAnthropic } from "../providers/anthropic/generate";
import { getApiKeyByQuota, ProviderKeyMissingError } from "@/services/access/AccessService";
import { transcribeOpenAI } from "../providers/openai/speech";
import type { runPromptParams, SystemPrompt } from "./types";
import { getSystemPrompt, SYSTEM_PROMPTS } from "./system";
import {
	ErrorKind,
	KeyOwner,
	type LogDocument,
	LogLevel,
	LogType,
	SourceType,
} from "@/services/logger";
import { toLogPlaceholders } from "@/services/logger/mappers";
import { ZERO_USAGE } from "@/services/logger/usage";
import { classifyProviderError, isProviderApiError } from "../providers/errors";
import { captureSentryException } from "@/services/sentry/init";
import { exposeError, HttpError } from "@/utils/errors";
import { customEndpointFetch, publicProviderError } from "@/utils/egress/custom-endpoint";
import { isLocalInstance } from "@/utils/env";
import { noticeQuotaInBackground } from "@/services/quota/send";

let systemPromptsConfig: SystemPrompt;

/**
 * Writes the analytics row for a run that has already finished, off the critical path.
 *
 * The answer is complete and, on the success path, already billed, so the caller must not
 * wait on ClickHouse to hand it over. `logUsage` reports its own failures; this handler is
 * here so anything it cannot anticipate is still reported rather than surfacing as an
 * unhandled rejection.
 */
function recordUsage(document: LogDocument): void {
	void logUsage(document).catch((error) => {
		console.error("Failed to record run in ClickHouse:", error);
		captureSentryException(error, { error_type: "clickhouse_log_write" });
	});
}

/**
 * Records a run refused before the vendor was called, and returns the error so the call
 * site can `throw refuse(...)` -- the caller still gets the very same error object.
 *
 * Written through `recordUsage`, never `collectUsage`: a refused turn of a collected run
 * (trajectory replay, playground) must still leave its own row, because the exception
 * means the collector never writes anything for it. `pre` rather than `ae`, because the
 * vendor was never called. `description` is `error.message` only -- never the input.
 */
function refusal(
	data: runPromptParams,
	model: { vendor: string; name: string },
	runIds: { runOrgId: number; runProjectId: number; runUserId: number | undefined },
	error: Error,
	kind: ErrorKind,
	keyOwner?: KeyOwner,
): Error {
	recordUsage({
		source: data.source,
		log_type: LogType.PromptRunError,
		log_lvl: LogLevel.error,
		error_kind: kind,
		key_owner: keyOwner,
		orgId: runIds.runOrgId,
		project_id: runIds.runProjectId,
		prompt_id: data.prompt.id,
		vendor: model.vendor,
		model: model.name,
		...ZERO_USAGE,
		in: data.question,
		out: "",
		description: error.message,
		user_id: runIds.runUserId,
		testcase_id: data.testcase_id ? data.testcase_id : undefined,
		api_key_id: data.api_key_id ? data.api_key_id : undefined,
	});
	return error;
}

export async function initSystemPromptsConfig() {
	const systemOrgId = await db.system.getSystemOrganizationId();
	if (systemOrgId === null) {
		throw new Error("System organization not found");
	}

	const org = await db.organization.getOrganizationById(systemOrgId);
	if (org === null) {
		throw new Error("System organization not found");
	}
	console.log(`System organization: ${org.name} (${org.id})`);

	const systemProjectId = await db.system.getSystemProjectId();
	if (systemProjectId === null) {
		throw new Error("System project not found");
	}

	const project = await db.project.getProjectByID(systemProjectId);
	if (project === null) {
		throw new Error("System project not found");
	}
	console.log(`System project: ${project.name} (${project.id})`);

	systemPromptsConfig = {
		org,
		project,
	};

	return systemPromptsConfig;
}

export async function getSystemOrganization(_vendor: AiVendor, _userOrgId: number) {
	// todo refactor
	if (!systemPromptsConfig) {
		throw new Error(
			"System prompts config not initialized. Call initSystemPromptsConfig() first.",
		);
	}
	const config = systemPromptsConfig;

	// const quota = await db.organization.getQuotaByOrgId(userOrgId);
	// if (quota === null) {
	// 	throw new Error("Quota not found");
	// }
	// const ai_api_key = await getApiKeyByQuota(quota, userOrgId, vendor);

	// todo use userOrgId to get ai_api_key
	// const ai_api_key = await db.providerKeys.getOrganizationApiKey(userOrgId, AiVendor.OPENAI);
	// if (ai_api_key === null) {
	// 	throw new Error("AI API key not found");
	// }

	// todo remove org api keys
	// const ai_api_key = await db.providerKeys.getOrganizationApiKey(config.org.id, vendor);
	// if (ai_api_key === null) {
	// 	throw new Error("AI API key not found");
	// }

	return { org: config.org, project: config.project };
}

async function runPromptWithProvider(provider: AiVendor, request: ProviderRequest) {
	switch (provider) {
		case AiVendor.OPENAI:
		case AiVendor.CUSTOM_OPENAI_COMPATIBLE:
			// Both use the same OpenAI SDK, baseUrl is passed in request for custom providers
			return await generateOpenAI(request);
		case AiVendor.GOOGLE:
			return await generateGemini(request);
		case AiVendor.ANTHROPIC:
			return await generateAnthropic(request);
		case AiVendor.DEEPSEEK:
			return await generateDeepSeek(request);
		default:
			throw new Error(`Provider ${provider} not supported`);
	}
}

/**
 * Everything a run needs before the provider is called: the model, the API key (custom
 * providers included), the quota, and the rendered instruction. Extracted so the agentic
 * replay path resolves a run exactly the way a plain run does -- two copies would drift,
 * and a replay that ran against different placeholder definitions than the prompt does
 * would invalidate every trajectory testcase without failing anything.
 */
async function resolvePromptRun(data: runPromptParams) {
	const prompt = data.prompt;

	let instruction = data.system_instructions ?? prompt.value;

	// org, proj, user ids for logging. if system prompt - use system org and project
	const runOrgId = data.systemPrompt ? systemPromptsConfig.org.id : data.userOrgId;
	const runProjectId = data.systemPrompt ? systemPromptsConfig.project.id : data.userProjectId;
	const runUserId = data.systemPrompt ? undefined : data.user_id; // do not log user id for system prompts

	// get quota
	const quota = await db.organization.getQuotaByOrgId(data.userOrgId);
	if (quota === null) {
		throw new Error("Quota not found");
	}

	// get AI model
	const model = await db.languageModels.getModelById(prompt.languageModelId);
	if (model === null) {
		throw new Error(`Model with id ${prompt.languageModelId} not found`);
	}

	// Before the key and quota are touched: the vendor would refuse it anyway.
	// Bound to this run, so each refusal below is one short line.
	const refuse = (error: Error, kind: ErrorKind, keyOwner?: KeyOwner) =>
		refusal(data, model, { runOrgId, runProjectId, runUserId }, error, kind, keyOwner);

	const retired = retiredModelMessage(model);
	if (retired) {
		throw refuse(new HttpError(400, retired), ErrorKind.modelRetired);
	}

	// Enforce org-level model restrictions for non-system runs
	const isDisabled = await db.languageModels.isModelDisabled(runOrgId, model.id);
	if (isDisabled) {
		throw refuse(
			new HttpError(
				400,
				"This model is disabled for your organization. Please contact your administrator.",
			),
			ErrorKind.modelDisabled,
		);
	}

	// For custom providers, get API key and baseUrl from the model's linked apiKey
	let apiKey: { key: string; baseUrl?: string | null };
	let quotaUsed = false;
	let keyOwner: KeyOwner;
	let baseUrl: string | undefined;

	if (model.apiKeyId) {
		// Custom provider model - get API key directly from the model's linked key
		const customApiKey = await db.providerKeys.getApiKeyById(data.userOrgId, model.apiKeyId);
		if (!customApiKey) {
			throw refuse(
				new HttpError(400, "Custom provider API key not found"),
				ErrorKind.noProviderKey,
				KeyOwner.custom,
			);
		}
		keyOwner = KeyOwner.custom;
		apiKey = { key: customApiKey.key, baseUrl: customApiKey.baseUrl };
		baseUrl = customApiKey.baseUrl || undefined;
	} else {
		// Standard provider - get API key based on quota
		try {
			const result = await getApiKeyByQuota(quota, data.userOrgId, model.vendor);
			apiKey = result.apiKey;
			quotaUsed = result.quotaUsed;
			keyOwner = result.keyOwner;
		} catch (error) {
			if (error instanceof ProviderKeyMissingError) {
				throw refuse(error, ErrorKind.noProviderKey, error.keyOwner);
			}
			throw error;
		}
	}

	// Placeholders. Definitions come from the same object the text came from: for a
	// productive run that is the commit snapshot (see getPromptWithProductiveCommit),
	// otherwise the live tables. Reading them from different places is exactly the
	// drift this feature exists to remove.
	const definitions = data.placeholderDefinitions
		? data.placeholderDefinitions
		: toPlaceholderDefinitions(await db.placeholders.getPlaceholdersByPromptID(prompt.id));

	const render = renderPlaceholders(instruction, definitions, data.placeholders ?? {});
	instruction = render.text;

	return {
		model,
		apiKey,
		baseUrl,
		quotaUsed,
		keyOwner,
		instruction,
		render,
		runOrgId,
		runProjectId,
		runUserId,
	};
}

export async function runPrompt(data: runPromptParams) {
	const prompt = data.prompt;

	const {
		model,
		apiKey,
		baseUrl,
		quotaUsed,
		keyOwner,
		instruction,
		render,
		runOrgId,
		runProjectId,
		runUserId,
	} = await resolvePromptRun(data);

	// Whether a failure came from the provider call itself: only that error's message is
	// meant for the caller (their key, their request); later failures are internal.
	let failedAtProvider = true;
	try {
		// run prompt
		const completion = await runPromptWithProvider(model.vendor, {
			apikey: apiKey.key,
			// One place, shared with the render endpoint -- see `./instruction.ts`. Inline
			// here, this transform was invisible to a caller running its own agent loop,
			// which sent the raw text while a replay of the same session sent the shaped
			// one.
			instruction: shapeInstruction(instruction, prompt.instructionFormat ?? "XML", {
				systemPrompt: data.systemPrompt,
			}),
			question: data.question,
			model: model.name,
			parameters: prompt.languageModelConfig as ModelConfigParameters,
			files: data.files,
			baseUrl, // Pass baseUrl for custom providers
			fetch: keyOwner === KeyOwner.custom ? customEndpointFetch() : undefined,
			// Absent for every caller that existed before agentic replay, which is what
			// keeps a single-shot run byte-identical to what it sent before.
			messages: data.messages,
		});
		failedAtProvider = false;

		const cost = calculateCost(
			completion.tokens,
			// Most models bill at the price stored on the model; some vary it by billing time
			// (DeepSeek) or by prompt length (long-context tiers), so resolve the effective
			// price for this run's prompt at the moment it is billed.
			getEffectivePrices(model, {
				at: new Date(),
				inputTokens: completion.tokens.prompt,
			}),
		);

		if (quotaUsed) {
			const charge = await db.organization.chargeQuota(data.userOrgId, cost.total);
			// Not awaited: the quota notice must never slow or fail a run. The spent branch of
			// getApiKeyByQuota calls it too, because no charge follows a 0 balance, so a 100%
			// notice that failed here is retried by the next run attempt instead.
			noticeQuotaInBackground(charge);
		}

		const usage: LogDocument = {
			source: data.source,
			log_type: LogType.PromptRunSuccess,
			log_lvl: LogLevel.success,
			orgId: runOrgId,
			project_id: runProjectId,
			prompt_id: prompt.id,
			user_id: runUserId,
			vendor: model.vendor,
			model: model.name,
			tokens_in: completion.tokens.prompt,
			tokens_out: completion.tokens.completion,
			tokens_sum: completion.tokens.total,
			cost: cost.total,
			response_ms: completion.response_time_ms,
			tokens_in_cache_read: completion.tokens.cacheRead,
			tokens_in_cache_write: completion.tokens.cacheWrite,
			tokens_out_reasoning: completion.tokens.reasoning,
			cost_in_cache_read: cost.cacheRead,
			cost_in_cache_write: cost.cacheWrite,
			cost_out_reasoning: cost.reasoning,
			in: data.question,
			out: completion.answer,
			placeholders: toLogPlaceholders(render.resolved),
			testcase_id: data.testcase_id ? data.testcase_id : undefined,
			api_key_id: data.api_key_id ? data.api_key_id : undefined,
			key_owner: keyOwner,
		};

		// One turn of an agentic replay is not a run of the prompt: N turns logged as N
		// rows would count one testcase run N times in every COUNT()/avg(cost) aggregate,
		// and the intermediate turns -- an empty answer plus a tool request -- would read
		// as ordinary completed runs. A caller that collects instead of logging is
		// responsible for writing ONE root row summed across the turns (see
		// TestcasesController.runTestcase). Quota is charged above either way: every turn
		// is a real provider call with real tokens.
		if (data.collectUsage) {
			data.collectUsage(usage);
		} else {
			recordUsage(usage);
		}

		return {
			...completion,
			cost,
			placeholders: {
				resolved: render.resolved,
				ignored: render.ignored,
				undefinedKeys: render.undefinedKeys,
			},
		};
	} catch (error) {
		console.error(error);

		const hideUpstream = keyOwner === KeyOwner.custom && !isLocalInstance();
		let errorKind = classifyProviderError(error);
		// A 404 from a custom endpoint is far more likely a wrong baseUrl than a removed model.
		if (keyOwner === KeyOwner.custom && errorKind === ErrorKind.providerModelGone) {
			errorKind = ErrorKind.providerError;
		}

		recordUsage({
			source: data.source,
			log_type: LogType.AIError,
			log_lvl: LogLevel.error,
			error_kind: errorKind,
			key_owner: keyOwner,
			orgId: runOrgId,
			project_id: runProjectId,
			prompt_id: prompt.id,
			vendor: model.vendor,
			model: model.name,
			...ZERO_USAGE,
			in: data.question,
			out: "",
			placeholders: toLogPlaceholders(render.resolved),
			description: hideUpstream
				? publicProviderError(error)
				: error instanceof Error
					? error.message
					: "Error occurred",
			user_id: runUserId,
			testcase_id: data.testcase_id ? data.testcase_id : undefined,
			api_key_id: data.api_key_id ? data.api_key_id : undefined,
		});

		// A custom provider's URL is user-chosen; on cloud its response is not passed back.
		// The full error was logged above.
		if (hideUpstream) throw exposeError(new Error(publicProviderError(error)));
		// The provider's own message ("401 Incorrect API key provided") stays visible to the
		// caller in production; the status code is unchanged.
		throw failedAtProvider ? exposeError(error) : error;
	}
}

/**
 * One model turn of a trajectory replay: the same prompt, the same committed
 * placeholders, plus the conversation so far.
 *
 * It delegates to `runPrompt` rather than resolving a run of its own. A replayed turn is
 * a real call to the provider -- it costs money and belongs in the usage log -- so it
 * must charge quota and log exactly like any other run, and the resolution it shares
 * (`resolvePromptRun`) is the same one `runPrompt` uses. The result is the full run
 * result, a superset of the `{ answer, toolCalls }` the replay loop needs, so the caller
 * can also keep the last turn's cost and resolved placeholders for its response.
 */
export async function callPromptModel(data: runPromptParams, messages: ConversationMessage[]) {
	return await runPrompt({ ...data, messages });
}

export async function transcribe(
	audio: string | Buffer,
	user_id: number,
	userOrgId: number,
	_userProjectId: number,
	user_email: string,
): Promise<string> {
	const { prompt: speech_to_text, system_org } = await getSystemPrompt(
		SYSTEM_PROMPTS.SPEECH_TO_TEXT,
		userOrgId,
	);

	const quota = await db.organization.getQuotaByOrgId(userOrgId);
	if (quota === null) {
		throw new Error("Quota not found");
	}

	const { apiKey, keyOwner } = await getApiKeyByQuota(quota, userOrgId, AiVendor.OPENAI); // OpenAI is hardcoded for now. whisper-1 stt model is used

	let transcription: string;
	try {
		transcription = await transcribeOpenAI(apiKey.key, audio); // todo: refactor
	} catch (error) {
		// The vendor's own message about the audio or the key is meant for the caller.
		throw isProviderApiError(error) ? exposeError(error) : error;
	}

	recordUsage({
		source: SourceType.api,
		log_type: LogType.PromptRunSuccess,
		log_lvl: LogLevel.success,
		orgId: system_org.org.id,
		project_id: system_org.project.id,
		prompt_id: speech_to_text.id,
		user_id: undefined, // do not log user id for speech to text
		vendor: "OPENAI",
		model: "whisper-1",
		...ZERO_USAGE,
		key_owner: keyOwner,
		in: `**binary audio** from user ${user_email}(${user_id})`,
		out: transcription,
	});

	return transcription;
}
