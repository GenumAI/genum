import { describe, expect, it, vi } from "vitest";

// Runs before the import below: DOCKER_BUILD skips parsing process.env, so only the schema
// is under test.
vi.hoisted(() => {
	process.env.DOCKER_BUILD = "1";
});

import { EnvSchema } from "./env";

const s = EnvSchema.shape.LOG_CONTENT_RETENTION_DAYS;

describe("LOG_CONTENT_RETENTION_DAYS", () => {
	it("accepts 7, 3650 and unset", () => {
		expect(s.parse("7")).toBe(7);
		expect(s.parse("3650")).toBe(3650);
		expect(s.parse(undefined)).toBeUndefined();
	});

	it("refuses 6, 3651, 30.5 and abc", () => {
		for (const x of ["6", "3651", "30.5", "abc"]) {
			expect(s.safeParse(x).success).toBe(false);
		}
	});
});
