-- Second half of hash_project_api_keys (20261221090000): drop the plaintext token.
--
-- From this release on a project API key exists in the database only as "keyHash"
-- (lowercase hex SHA-256 of the token's UTF-8 bytes, `hashApiKey` in
-- src/auth/apiKeyHash.ts). The full token is shown to its creator once, from memory, in the
-- create response, and is unrecoverable afterwards.
--
-- The previous release still names "key" in some queries, so it must not serve traffic
-- once this has run (deploy by replacing, not by rolling, and do not roll back past it).
-- Measured against that release's client: authentication and the key list still work,
-- but creating a key and every /api/v1 prompt run (the lastUsed update returns the whole
-- row) fail with "column does not exist". Releases older than hash_project_api_keys
-- cannot authenticate any key at all without "key".

-- The guard runs first, so a refused migration leaves the table exactly as it found it.
-- "key" is the only copy of a token whose hash is missing or wrong. Refuse to drop it while
-- any such row exists: the key would stop authenticating and could never be repaired. The
-- expression must stay byte-identical to `hashApiKey` and to the backfill in
-- hash_project_api_keys.
DO $$
DECLARE
    missing BIGINT;
    mismatched BIGINT;
BEGIN
    SELECT count(*) FILTER (WHERE "keyHash" IS NULL),
           count(*) FILTER (WHERE "keyHash" IS NOT NULL
                              AND "keyHash" <> encode(sha256(convert_to("key", 'UTF8')), 'hex'))
      INTO missing, mismatched
      FROM "ProjectApiKey";
    IF missing > 0 OR mismatched > 0 THEN
        RAISE EXCEPTION 'drop_plaintext_project_api_keys: % ProjectApiKey row(s) without keyHash and % with a keyHash that does not match the key; aborting so that no existing API key stops authenticating', missing, mismatched;
    END IF;
END $$;

-- The trigger filled "keyHash" from "key" for inserts by releases that did not know the
-- hash. Every release from here on writes the hash itself, and the trigger reads "key".
-- A row inserted between the guard and this point went through the trigger or carried
-- the hash its writer computed with `hashApiKey`; either way it is correct.
DROP TRIGGER IF EXISTS "ProjectApiKey_fill_keyHash" ON "ProjectApiKey";
DROP FUNCTION IF EXISTS "ProjectApiKey_fill_keyHash"();

-- AlterTable (drops the unique index "ProjectApiKey_key_key" with the column)
ALTER TABLE "ProjectApiKey" DROP COLUMN "key";
