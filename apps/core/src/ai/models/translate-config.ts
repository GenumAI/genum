import type { ModelConfig, ModelConfigParameters } from "@/ai/models/types";

export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const VERBOSITY_ORDER = ["low", "medium", "high"] as const;

const ORDERS: Record<string, readonly string[]> = {
	reasoning_effort: EFFORT_ORDER,
	verbosity: VERBOSITY_ORDER,
};

/**
 * The allowed value closest to `value` by index in `order`; a tie goes to the lower one.
 * Exception: "none" turns reasoning off entirely, so it is never picked as a stand-in for a
 * different level while any other allowed level exists ("minimal" lands on "low", not "none").
 */
function nearestAllowed(
	value: string,
	allowed: string[],
	order: readonly string[],
): string | undefined {
	const at = order.indexOf(value);
	if (at === -1) return undefined;
	let best: { value: string; index: number } | undefined;
	const candidates = allowed.filter((c) => order.indexOf(c) !== -1);
	const pool = candidates.some((c) => c !== "none")
		? candidates.filter((c) => c !== "none")
		: candidates;
	for (const candidate of pool) {
		const index = order.indexOf(candidate);
		const distance = Math.abs(index - at);
		if (
			!best ||
			distance < Math.abs(best.index - at) ||
			(distance === Math.abs(best.index - at) && index < best.index)
		) {
			best = { value: candidate, index };
		}
	}
	return best?.value;
}

/**
 * Carries a prompt's settings from one model onto another without resetting them: numbers
 * are clamped into the target's range and effort/verbosity move to the nearest level the
 * target allows. Anything the target does not declare, or an enum value it lacks that has
 * no ordering, is left for `validateAndSanitizeConfig` to handle -- `diffConfig` reports it.
 * Returns a new object.
 */
export function translateConfig(
	source: ModelConfig,
	target: ModelConfig,
	config: ModelConfigParameters | null | undefined,
): ModelConfigParameters {
	const result: Record<string, unknown> = { ...(config ?? {}) };

	for (const [param, value] of Object.entries(result)) {
		const constraints = target.parameters[param];
		if (!constraints) continue;

		if (typeof value === "number") {
			let clamped = value;
			if (constraints.min !== undefined) clamped = Math.max(clamped, constraints.min);
			if (constraints.max !== undefined) clamped = Math.min(clamped, constraints.max);
			result[param] = clamped;
		} else if (typeof value === "string" && constraints.allowed?.length) {
			const order = ORDERS[param];
			if (order && !constraints.allowed.includes(value)) {
				const mapped = nearestAllowed(value, constraints.allowed, order);
				if (mapped !== undefined) result[param] = mapped;
			}
		}
	}

	const targetEffort = target.parameters.reasoning_effort;
	if (!source.parameters.reasoning_effort && targetEffort?.allowed) {
		const lowest = EFFORT_ORDER.find((level) => targetEffort.allowed?.includes(level));
		if (lowest !== undefined) result.reasoning_effort = lowest;
	}

	return result as ModelConfigParameters;
}

export type ConfigChange = { param: string; from: unknown; to: unknown };

/** Parameters that were dropped, added or changed, sorted by name. `undefined` means absent. */
export function diffConfig(
	before: ModelConfigParameters | null | undefined,
	after: ModelConfigParameters,
): ConfigChange[] {
	const from = (before ?? {}) as Record<string, unknown>;
	const to = after as Record<string, unknown>;
	const params = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
	return params
		.filter((param) => JSON.stringify(from[param]) !== JSON.stringify(to[param]))
		.map((param) => ({ param, from: from[param], to: to[param] }));
}

function formatValue(value: unknown): string {
	if (typeof value === "object" && value !== null) return JSON.stringify(value).slice(0, 80);
	return String(value);
}

export function formatChange(c: ConfigChange): string {
	const from = c.from === undefined ? "(none)" : formatValue(c.from);
	const to = c.to === undefined ? "(dropped)" : formatValue(c.to);
	return `${c.param}: ${from} → ${to}`;
}
