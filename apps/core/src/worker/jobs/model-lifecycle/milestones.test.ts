import { describe, expect, it } from "vitest";
import { daysUntil, dueMilestone, lifecycleDate, utcDay } from "./milestones";

const slot = new Date("2026-12-15T00:00:00Z");

describe("days", () => {
	it("today is the slot's UTC day", () => {
		expect(utcDay(slot)).toBe("2026-12-15");
	});

	it("counts whole days from the slot", () => {
		expect(daysUntil("2026-12-22", slot)).toBe(7);
		expect(daysUntil("2026-12-12", slot)).toBe(-3);
	});

	it("uses the slot, not now, so the runner's jitter does not matter", () => {
		expect(daysUntil("2026-12-15", new Date("2026-12-15T00:00:30Z"))).toBe(0);
	});

	it("reads the date of either status", () => {
		expect(lifecycleDate({ status: "deprecated", retiresOn: "2027-01-10" })).toBe("2027-01-10");
		expect(lifecycleDate({ status: "retired", retiredOn: "2026-12-11" })).toBe("2026-12-11");
	});
});

describe("dueMilestone", () => {
	it.each([
		[30, 30],
		[29, 30],
		[28, null],
		[14, 14],
		[10, null], // no catch-up for a late announcement
		[7, 7],
		[6, 7], // sends a missed milestone one day late
		[5, null], // drops a milestone two days late
		[1, 1],
		[0, 0],
		[-1, 0],
		[-2, null],
		[45, null],
	])("daysLeft %i -> %s", (daysLeft, expected) => {
		expect(dueMilestone(daysLeft)).toBe(expected);
	});
});
