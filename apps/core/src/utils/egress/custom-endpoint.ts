import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";
import { isLocalInstance } from "@/utils/env";
import { isPublicAddress } from "./address-policy";

/**
 * Outbound requests to an endpoint a user typed in (the custom OpenAI-compatible provider's
 * baseUrl). A self-hosted instance may talk to anything -- Ollama or LM Studio on localhost
 * or the LAN is the point of the feature. A cloud instance may only reach public addresses.
 *
 * Two layers, both needed:
 *  - `assertCustomEndpointAllowed` runs when a URL is saved or tested and answers with a
 *    message the user can act on;
 *  - `customEndpointFetch` is what the SDK actually connects with. It checks the address
 *    every socket is opened to, so a hostname that resolves differently later (DNS
 *    rebinding) or a redirect to an internal host is refused at connect time.
 */

export class CustomEndpointRejectedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CustomEndpointRejectedError";
	}
}

const NOT_PUBLIC =
	"The provider URL must point to a public internet address; private, loopback and link-local addresses are not allowed.";

type LookupFn = (
	hostname: string,
	options: { all: true },
	callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** Resolves `hostname` and refuses it if ANY of its addresses is not public. */
function resolvePublic(hostname: string, lookupImpl: LookupFn): Promise<LookupAddress[]> {
	return new Promise((resolve, reject) => {
		lookupImpl(hostname, { all: true }, (err, addresses) => {
			if (err) return reject(err);
			if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
				return reject(new CustomEndpointRejectedError(NOT_PUBLIC));
			}
			resolve(addresses);
		});
	});
}

/**
 * Validates a custom provider URL before it is used or stored. No-op on a self-hosted
 * instance. Throws `CustomEndpointRejectedError` with a user-facing message.
 */
export async function assertCustomEndpointAllowed(
	rawUrl: string,
	lookupImpl: LookupFn = dnsLookup as unknown as LookupFn,
): Promise<void> {
	if (isLocalInstance()) return;

	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new CustomEndpointRejectedError("The provider URL is not a valid URL.");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new CustomEndpointRejectedError("The provider URL must use http or https.");
	}
	if (url.username || url.password) {
		throw new CustomEndpointRejectedError(
			"The provider URL must not contain a user name or password; put the key in the API key field.",
		);
	}

	const host = url.hostname.replace(/^\[|\]$/g, "");
	if (isIP(host)) {
		if (!isPublicAddress(host)) throw new CustomEndpointRejectedError(NOT_PUBLIC);
		return;
	}
	try {
		await resolvePublic(host, lookupImpl);
	} catch (e) {
		if (e instanceof CustomEndpointRejectedError) throw e;
		throw new CustomEndpointRejectedError(`The provider host "${host}" could not be resolved.`);
	}
}

/** `dns.lookup`-compatible function that fails for any non-public address. */
function guardedLookup(
	hostname: string,
	options: { all?: boolean; family?: number },
	callback: (
		err: NodeJS.ErrnoException | null,
		address: string | LookupAddress[],
		family?: number,
	) => void,
): void {
	resolvePublic(hostname, dnsLookup as unknown as LookupFn).then(
		(addresses) => {
			if (options?.all) return callback(null, addresses);
			const preferred =
				addresses.find((a) => !options?.family || a.family === options.family) ??
				addresses[0];
			callback(null, preferred.address, preferred.family);
		},
		(err) => callback(err, options?.all ? [] : "", undefined),
	);
}

let guardedAgent: Agent | undefined;

function getGuardedAgent(): Agent {
	if (guardedAgent) return guardedAgent;
	const connector = buildConnector({ lookup: guardedLookup as never });
	guardedAgent = new Agent({
		connect(opts, callback) {
			// net.connect skips `lookup` for an IP literal, so check those here.
			const host = (opts.hostname ?? "").replace(/^\[|\]$/g, "");
			if (isIP(host) && !isPublicAddress(host)) {
				callback(new CustomEndpointRejectedError(NOT_PUBLIC), null);
				return;
			}
			connector(opts, callback);
		},
	});
	return guardedAgent;
}

type SdkFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * The `fetch` to hand the OpenAI SDK for a custom provider: `undefined` (global fetch) on a
 * self-hosted instance, otherwise a fetch whose every connection is address-checked.
 */
export function customEndpointFetch(): SdkFetch | undefined {
	if (isLocalInstance()) return undefined;
	const dispatcher = getGuardedAgent();
	return ((input: string | URL | Request, init?: RequestInit) =>
		undiciFetch(
			input as never,
			{ ...(init as object), dispatcher } as never,
		)) as unknown as SdkFetch;
}

/** Message shown on a cloud instance instead of the upstream response. */
export const PROVIDER_UNREACHABLE = "Could not reach the provider. Check the URL and API key.";

/**
 * Error text that may be returned to the client for a failed custom-provider call. On
 * cloud the upstream body and status text are not echoed (they can be anything the URL
 * points at); the detail stays in the server log.
 */
export function publicProviderError(error: unknown, fallback = PROVIDER_UNREACHABLE): string {
	const rejected = findRejection(error);
	if (rejected) return rejected.message;
	if (isLocalInstance()) return error instanceof Error ? error.message : fallback;
	const status = (error as { status?: unknown } | null)?.status;
	return typeof status === "number" ? `${fallback} (HTTP ${status})` : fallback;
}

/** The SDK and fetch wrap a refused connection; find our error in the cause chain. */
function findRejection(error: unknown): CustomEndpointRejectedError | undefined {
	let current: unknown = error;
	for (let depth = 0; current && depth < 5; depth++) {
		if (current instanceof CustomEndpointRejectedError) return current;
		current = (current as { cause?: unknown }).cause;
	}
	return undefined;
}
