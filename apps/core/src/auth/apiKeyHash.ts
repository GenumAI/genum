import { createHash } from "node:crypto";

/**
 * The value stored in `ProjectApiKey.keyHash`: lowercase hex SHA-256 of the token's UTF-8
 * bytes. The one function every writer and every reader of that column goes through, so
 * the hash a key is created with and the hash it is looked up by cannot drift apart.
 *
 * Plain SHA-256, no salt and no slow hash, on purpose: a token is 64 random bytes, so there
 * is nothing to brute-force, and the lookup has to be an equality match on a unique index.
 *
 * It must stay byte-identical to the backfill in the `hash_project_api_keys` migration,
 * `encode(sha256(convert_to("key", 'UTF8')), 'hex')` -- keys created before that migration
 * are found only because the two agree. The plaintext column is gone since
 * `drop_plaintext_project_api_keys`, so a change here strands every existing key for good.
 */
export function hashApiKey(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}
