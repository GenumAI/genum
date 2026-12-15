import { describe, expect, it } from "vitest";
import {
	alertIdFor,
	isExpired,
	pendingEvent,
	policyFor,
	type IncidentState,
} from "./incidents";

const T0 = new Date("2026-12-15T10:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(T0.getTime() + ms);
const ALERT = policyFor("provider_auth");

const incident = (over: Partial<IncidentState> = {}): IncidentState => ({
	id: 42,
	kind: "provider_auth",
	firstSeenAt: T0,
	lastErrorAt: T0,
	lastNotifiedAt: null,
	notifyCount: 0,
	...over,
});
const told = (over: Partial<IncidentState> = {}) =>
	incident({ notifyCount: 1, lastNotifiedAt: T0, ...over });

describe("pendingEvent", () => {
	it("a new incident announces opened", () => {
		expect(pendingEvent(incident(), T0, true, ALERT)).toEqual({ event: "opened", dueAt: T0 });
	});

	it("nothing to say within the first day", () => {
		expect(pendingEvent(told({ lastErrorAt: at(24 * HOUR - MIN) }), at(24 * HOUR - MIN), true, ALERT)).toBeNull();
	});

	it("reminds once a day while errors continue", () => {
		expect(pendingEvent(told({ lastErrorAt: at(24 * HOUR) }), at(24 * HOUR), true, ALERT)).toEqual({
			event: "reminder",
			dueAt: at(24 * HOUR),
		});
	});

	it("no reminder when the window does not qualify", () => {
		expect(
			pendingEvent(told({ lastErrorAt: at(25 * HOUR - 5 * MIN) }), at(25 * HOUR), false, ALERT),
		).toBeNull();
	});

	it("stops after 7 reminders", () => {
		const i = told({ notifyCount: 8, lastNotifiedAt: T0, lastErrorAt: at(48 * HOUR) });
		expect(pendingEvent(i, at(48 * HOUR), true, ALERT)).toBeNull();
	});

	it("the seventh reminder is still sent", () => {
		const i = told({ notifyCount: 7, lastNotifiedAt: T0, lastErrorAt: at(24 * HOUR) });
		expect(pendingEvent(i, at(24 * HOUR), true, ALERT)).toMatchObject({ event: "reminder" });
	});

	it("resolves after 30 quiet minutes", () => {
		const i = told({ notifyCount: 3 });
		expect(pendingEvent(i, at(30 * MIN), false, ALERT)).toEqual({
			event: "resolved",
			dueAt: at(30 * MIN),
		});
		expect(pendingEvent(i, at(29 * MIN), false, ALERT)).toBeNull();
	});

	it("a qualifying window prevents resolution", () => {
		const p = pendingEvent(told(), at(2 * HOUR), true, ALERT);
		expect(p).toBeNull();
	});

	it("closes silently when nobody was ever told", () => {
		expect(pendingEvent(incident(), at(31 * MIN), false, ALERT)).toEqual({ event: "close" });
	});

	it("worker_late never reminds and closes silently", () => {
		const late = policyFor("worker_late");
		expect(late).toEqual({ reminders: false, announceResolve: false });
		const i = told({ kind: "worker_late", lastErrorAt: at(24 * HOUR) });
		expect(pendingEvent(i, at(24 * HOUR), true, late)).toBeNull();
		expect(pendingEvent(told({ kind: "worker_late" }), at(30 * MIN), false, late)).toEqual({
			event: "close",
		});
	});
});

describe("policyFor", () => {
	it("every failure kind reminds and announces its resolve", () => {
		expect(policyFor("no_provider_key")).toEqual({ reminders: true, announceResolve: true });
	});
});

describe("isExpired", () => {
	it("keeps retrying for exactly 24 h", () => {
		expect(isExpired(T0, at(24 * HOUR))).toBe(false);
		expect(isExpired(T0, at(24 * HOUR + 1))).toBe(true);
	});
});

describe("alertIdFor", () => {
	it("numbers an event by the notifyCount it will have", () => {
		expect(alertIdFor({ id: 42, notifyCount: 0 })).toBe("42-1");
		expect(alertIdFor({ id: 42, notifyCount: 3 })).toBe("42-4");
	});
});
