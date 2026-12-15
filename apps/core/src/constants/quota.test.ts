import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NEW_PERSONAL_ORG_QUOTA_USD, NEW_SHARED_ORG_QUOTA_USD } from "./quota";

const migration = () =>
	readFileSync(
		resolve(__dirname, "../../prisma/migrations/20261219090000_add_quota_grants/migration.sql"),
		"utf8",
	);

describe("quota constants", () => {
	it("the backfill's literal is the personal grant", () => {
		const m = migration().match(/GREATEST\((\d+(?:\.\d+)?), q\."balance"\)/);
		expect(m).not.toBeNull();
		expect(Number(m?.[1])).toBe(NEW_PERSONAL_ORG_QUOTA_USD);
	});

	it("the backfill marks an already spent quota as told, without a suppression time", () => {
		const sql = migration();
		expect(sql).toMatch(
			/"notifiedLevel" = CASE WHEN q\."balance" <= 0 THEN 100 ELSE 0 END/,
		);
		const backfill = sql.slice(sql.indexOf('UPDATE "OrganizationQuota" q'));
		expect(backfill.slice(0, backfill.indexOf(";"))).not.toMatch(/"notifiedAt"/);
	});

	it("the top-up trigger also starts the grant of an inserted row", () => {
		const sql = migration();
		expect(sql).toContain('BEFORE INSERT OR UPDATE ON "OrganizationQuota"');
		expect(sql).toMatch(/IF NEW\."grantedAmount" = 0 AND NEW\."balance" > 0 THEN/);
	});

	it("a new shared organization is given nothing", () => {
		expect(NEW_SHARED_ORG_QUOTA_USD).toBe(0);
	});
});
