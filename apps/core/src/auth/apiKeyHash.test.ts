import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashApiKey } from "./apiKeyHash";

describe("hashApiKey", () => {
	it("is SHA-256 in lowercase hex (FIPS 180-2 vector for 'abc')", () => {
		expect(hashApiKey("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("hashes the empty string to the published vector", () => {
		expect(hashApiKey("")).toBe(
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		);
	});

	it("hashes the UTF-8 bytes, as the migration's convert_to(key, 'UTF8') does", () => {
		const token = "jörg-ключ";
		expect(hashApiKey(token)).toBe(
			createHash("sha256").update(Buffer.from(token, "utf8")).digest("hex"),
		);
	});

	it("gives a 64-char lowercase hex digest for a real-shaped token", () => {
		const token = "a".repeat(128);
		expect(hashApiKey(token)).toMatch(/^[0-9a-f]{64}$/);
		expect(hashApiKey(token)).not.toBe(hashApiKey("b".repeat(128)));
	});
});
