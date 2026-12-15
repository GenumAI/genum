import { env } from "@/env";
import axios from "axios";
import type { ErrorKind } from "@/services/logger";

/** An `ErrorKind`, or `worker_late` for the worker watching its own jobs. */
export type AlertKind = ErrorKind | "worker_late";

/**
 * One failure-alert event. `alertId` is `<incidentId>-<n>` and is resent unchanged after a
 * failed delivery or a crash between post and write, so the consumer must drop a repeat.
 */
export type OrgAlertData = {
	alertId: string;
	event: "opened" | "reminder" | "resolved";
	scope: "org" | "genum" | "system";
	organization?: { id: number; name: string };
	recipients: string[];
	vendor: string;
	kind: AlertKind;
	firstSeenAt: string;
	lastErrorAt: string;
	errorCount: number;
	successCount: number;
	prompts: { id: number; name: string; projectId: number }[];
	sample: string;
	stage: string;
};

export type LifecycleStatus = "deprecated" | "retired";

/**
 * One organization's daily model-lifecycle notice: every registry model it uses that is
 * shutting down on a milestone today, or whose prompts the deploy just moved. `noticeId` is
 * `<orgId>-<YYYY-MM-DD>`; the consumer must drop a repeat. `prompts` holds at most 50,
 * `promptCount` the total. A prompt with `movedTo` was moved, `changed` lists the settings
 * that changed on the way (empty: unchanged).
 */
export type ModelLifecycleNoticeData = {
	noticeId: string;
	organization: { id: number; name: string };
	recipients: string[];
	models: {
		vendor: string;
		name: string;
		displayName: string;
		status: LifecycleStatus;
		date: string;
		daysLeft: number;
		replacement?: { name: string; displayName: string };
		promptCount: number;
		prompts: {
			id: number;
			name: string;
			projectId: number;
			movedTo?: string;
			changed?: string[];
		}[];
	}[];
	stage: string;
};

/**
 * The operator's daily reminder, to OPS_ALERT_EMAIL: a model 7 days before its shutdown, and
 * every day after it while prompts are still on it. `reminderId` is `ops-<YYYY-MM-DD>`.
 */
export type ModelLifecycleReminderData = {
	reminderId: string;
	recipients: string[];
	models: {
		vendor: string;
		name: string;
		displayName: string;
		status: LifecycleStatus;
		date: string;
		daysLeft: number;
		event: "retiring" | "shut_down";
		message: string;
		promptCount: number;
		organizationCount: number;
		replacement?: { name: string; displayName: string };
		prompts: { id: number; name: string; projectId: number; organizationId: number }[];
	}[];
	stage: string;
};

/**
 * One organization's Genum quota notice, at 80 % used and at 100 %. `noticeId` is
 * `<orgId>-<level>-<grantedAt ISO>`: one per level per grant. It is resent unchanged after a
 * failed delivery (and may be posted twice when two processes race), so the consumer must
 * drop a repeat. `granted` is the USD granted, `remaining` the USD left.
 */
export type QuotaNoticeData = {
	noticeId: string;
	level: 80 | 100;
	organization: { id: number; name: string };
	recipients: string[];
	granted: number;
	remaining: number;
	message: string;
	stage: string;
};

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
	| { type: "orgAlert"; data: OrgAlertData }
	| { type: "modelLifecycleNotice"; data: ModelLifecycleNoticeData }
	| { type: "modelLifecycleReminder"; data: ModelLifecycleReminderData }
	| { type: "quotaNotice"; data: QuotaNoticeData }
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

export type SendOpts = { signal?: AbortSignal };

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

/**
 * Post an event whose sender writes state only when it landed, and report whether it did.
 * An unset WEBHOOK_URL is never "sent": `send` returns silently there, and reporting that as
 * delivered would mark every event of a self-hosted instance as handled while nobody was told.
 */
async function delivered(payload: WebhookPayload, opts?: SendOpts): Promise<boolean> {
	if (!env.WEBHOOK_URL) return false;
	try {
		await send(payload, opts);
		return true;
	} catch (error) {
		console.error(`${payload.type} failed:`, error);
		return false;
	}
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
	return delivered({ type: "accountClosureNotice", data: notice }, opts);
}

/**
 * Post one failure-alert event and report whether it was delivered. The job writes incident
 * state only on `true`, so a `false` is retried on its next run under the same `alertId`.
 */
async function orgAlert(data: OrgAlertData, opts?: SendOpts): Promise<boolean> {
	return delivered({ type: "orgAlert", data }, opts);
}

/** One organization's daily notice. The job records its milestones and moves only on `true`. */
async function modelLifecycleNotice(
	data: ModelLifecycleNoticeData,
	opts?: SendOpts,
): Promise<boolean> {
	return delivered({ type: "modelLifecycleNotice", data }, opts);
}

/** The operator's daily reminder. Stateless: the daily slot makes it once a day. */
async function modelLifecycleReminder(
	data: ModelLifecycleReminderData,
	opts?: SendOpts,
): Promise<boolean> {
	return delivered({ type: "modelLifecycleReminder", data }, opts);
}

/**
 * One quota notice. The sender records the level only on `true`, so a `false` is retried
 * under the same `noticeId`; the consumer must drop a `noticeId` it has already handled.
 */
async function quotaNotice(data: QuotaNoticeData, opts?: SendOpts): Promise<boolean> {
	return delivered({ type: "quotaNotice", data }, opts);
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
	orgAlert,
	modelLifecycleNotice,
	modelLifecycleReminder,
	quotaNotice,
};
