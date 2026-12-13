import { describe, it, expect } from "vitest";
import { dayInTimeZone, daysInTimeZone, timeZoneSchema } from "./timezone";

describe("dayInTimeZone", () => {
	// The run that showed "0 today": 00:30 in Berlin is still the 13th in UTC.
	it("puts an instant on the viewer's calendar day, not the UTC one", () => {
		const run = new Date("2026-12-13T23:30:09.336Z");
		expect(dayInTimeZone(run, "UTC")).toBe("2026-12-13");
		expect(dayInTimeZone(run, "Europe/Berlin")).toBe("2026-12-14");
		expect(dayInTimeZone(new Date("2026-12-14T03:00:00Z"), "America/Los_Angeles")).toBe(
			"2026-12-13",
		);
	});
});

describe("daysInTimeZone", () => {
	it("lists every day of the window in the zone, both ends included", () => {
		expect(
			daysInTimeZone(
				new Date("2026-12-11T23:00:00Z"), // Dec 12, 00:00 in Berlin
				new Date("2026-12-14T22:59:59Z"), // Dec 14, 23:59 in Berlin
				"Europe/Berlin",
			),
		).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
	});

	// Berlin leaves summer time on 2026-10-25, a 25-hour day. Stepping instants by 24h would
	// land on the same day twice or skip one.
	it("neither repeats nor skips a day across a DST change", () => {
		expect(
			daysInTimeZone(
				new Date("2026-10-23T22:00:00Z"),
				new Date("2026-10-27T10:00:00Z"),
				"Europe/Berlin",
			),
		).toEqual(["2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27"]);
	});
});

describe("timeZoneSchema", () => {
	it("accepts an IANA zone and refuses an unknown one before ClickHouse does", () => {
		expect(timeZoneSchema.safeParse("Europe/Berlin").success).toBe(true);
		expect(timeZoneSchema.safeParse("UTC").success).toBe(true);
		expect(timeZoneSchema.safeParse("Not/AZone").success).toBe(false);
	});
});
