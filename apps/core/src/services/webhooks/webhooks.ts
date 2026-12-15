import { env } from "@/env";
import axios from "axios";

type WebhookPayload =
	| {
			type: "orgInviteEmail";
			data: { to: string; url: string; organizationName: string };
	  }
	| {
			type: "sendFeedback";
			data: {
				type: string;
				subject: string;
				message: string;
				userID: number;
				userEmail: string;
				stage: string;
			};
	  }
	| {
			type: "accountClosureNotice";
			data: { to: string; stage: string };
	  }
	| {
			type: "postRegister";
			data: {
				id: number;
				email: string;
				name: string;
				created_at: string;
				ip?: string;
				geo?: string;
				stage: string;
			};
	  };

type SendOpts = { signal?: AbortSignal };

const WEBHOOK_TIMEOUT_MS = 10_000;

async function send(payload: WebhookPayload, opts: SendOpts = {}) {
	if (!env.WEBHOOK_URL) return;

	const response = await axios.post(env.WEBHOOK_URL, payload, {
		auth: webhookAuth(),
		timeout: WEBHOOK_TIMEOUT_MS,
		signal: opts.signal,
	});

	return response.data;
}

async function sendEmail(to: string, url: string, organizationName: string, opts?: SendOpts) {
	return send({ type: "orgInviteEmail", data: { to, url, organizationName } }, opts);
}

async function sendFeedback(
	feedback: {
		type: string;
		subject: string;
		message: string;
		userID: number;
		userEmail: string;
		stage: string;
	},
	opts?: SendOpts,
) {
	return send({ type: "sendFeedback", data: feedback }, opts);
}

/**
 * Tell a person their account is being closed, while the address is still theirs.
 *
 * Sent BEFORE anything is written, for two reasons. The tombstone overwrites
 * `User.email` with `erased-<id>@erased.invalid`, so afterwards there is nobody
 * left to write to; and a closure has no grace period, so this notice cannot
 * undo anything — it is how a person finds out an account was destroyed without
 * them, which only works if it goes out.
 *
 * Best-effort, like `postRegister` and unlike `sendEmail`. A closure that aborted
 * because a notification failed would be the worse outcome: the caller reports
 * whether this landed, so a failure is visible without being able to strand a
 * half-closed account.
 */
async function accountClosureNotice(
	notice: { to: string; stage: string },
	opts?: SendOpts,
): Promise<boolean> {
	// `send` returns early on an unset WEBHOOK_URL without throwing, so a bare
	// try/catch would report a delivered notice on a self-hosted instance that has
	// no consumer at all — the exact silent success this feature exists to prevent.
	if (!env.WEBHOOK_URL) return false;
	try {
		await send({ type: "accountClosureNotice", data: notice }, opts);
		return true;
	} catch (error) {
		console.error("accountClosureNotice failed:", error);
		return false;
	}
}

async function postRegister(
	user: {
		id: number;
		email: string;
		name: string;
		created_at: string;
		ip?: string;
		geo?: string;
		stage: string;
	},
	opts?: SendOpts,
) {
	try {
		await send({ type: "postRegister", data: user }, opts);
	} catch (error) {
		console.error(error);
	}
}

function webhookAuth() {
	return {
		username: env.WEBHOOK_USERNAME,
		password: env.WEBHOOK_PASSWORD,
	};
}

export const webhooks = {
	sendEmail,
	sendFeedback,
	postRegister,
	accountClosureNotice,
};
