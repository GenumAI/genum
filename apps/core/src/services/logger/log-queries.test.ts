import { describe, it, expect, vi } from "vitest";

// `client.ts` pulls in `env.ts`'s Zod validation; this suite runs without an environment.
vi.mock("./client", () => ({ CLICKHOUSE_TABLES: {}, clickhouseClient: {} }));

import { transformRowToLogListEntry } from "./log-queries";
import type { ClickHouseLogListRow } from "./types";

const row = (over: Partial<ClickHouseLogListRow>) =>
	({
		log_id: "1",
		timestamp: "2026-09-07 15:41:25.368",
		source: "api",
		log_lvl: "SUCCESS",
		log_type: "prs",
		description: null,
		error_kind: "other",
		key_owner: "",
		...over,
	}) as unknown as ClickHouseLogListRow;

describe("transformRowToLogListEntry error_kind", () => {
	it("hides the column DEFAULT on a successful row", () => {
		expect(transformRowToLogListEntry(row({})).error_kind).toBeUndefined();
	});

	it("exposes the kind on an error row", () => {
		const entry = transformRowToLogListEntry(
			row({ log_lvl: "ERROR", error_kind: "provider_auth" }),
		);
		expect(entry.error_kind).toBe("provider_auth");
	});

	it("leaves an error row without a kind undefined", () => {
		expect(
			transformRowToLogListEntry(row({ log_lvl: "ERROR", error_kind: "" })).error_kind,
		).toBeUndefined();
	});
});
