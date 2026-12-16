-- ProjectApiKey.keyHash: lowercase hex SHA-256 of the token's UTF-8 bytes. Authentication
-- looks keys up by it from this release on.
--
-- The backfill below must stay byte-identical to `hashApiKey` in src/auth/apiKeyHash.ts
-- (`createHash("sha256").update(token, "utf8").digest("hex")`): every key created before
-- this migration authenticates only because the two agree.
--
-- "key" (the plaintext) is kept and still written, so a rollback to the previous release
-- keeps authenticating every key, including ones created after this deploy. It is dropped
-- in the next release, together with the trigger below.
--
-- The trigger is what makes a rollback (and the rolling deploy itself) safe for key
-- CREATION: the previous release's client does not know "keyHash" and inserts without it,
-- which the NOT NULL below would refuse. It fills the hash only when none was given, so it
-- never overrides what this release writes, and a key minted by the previous release still
-- authenticates when this release is deployed again. Prisma does not model triggers, so it
-- causes no schema drift.

-- AlterTable
ALTER TABLE "ProjectApiKey" ADD COLUMN "keyHash" TEXT;

-- Backfill
UPDATE "ProjectApiKey" SET "keyHash" = encode(sha256(convert_to("key", 'UTF8')), 'hex');

-- Refuse to finish with a key that would no longer authenticate.
DO $$
DECLARE
    unfilled BIGINT;
BEGIN
    SELECT count(*) INTO unfilled FROM "ProjectApiKey" WHERE "keyHash" IS NULL;
    IF unfilled > 0 THEN
        RAISE EXCEPTION 'hash_project_api_keys: % ProjectApiKey row(s) have no keyHash after the backfill; aborting so that no existing API key stops authenticating', unfilled;
    END IF;
END $$;

-- AlterTable
ALTER TABLE "ProjectApiKey" ALTER COLUMN "keyHash" SET NOT NULL;

-- CreateFunction
CREATE FUNCTION "ProjectApiKey_fill_keyHash"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."keyHash" IS NULL THEN
        NEW."keyHash" := encode(sha256(convert_to(NEW."key", 'UTF8')), 'hex');
    END IF;
    RETURN NEW;
END $$;

-- CreateTrigger
CREATE TRIGGER "ProjectApiKey_fill_keyHash"
    BEFORE INSERT ON "ProjectApiKey"
    FOR EACH ROW EXECUTE FUNCTION "ProjectApiKey_fill_keyHash"();

-- CreateIndex
CREATE UNIQUE INDEX "ProjectApiKey_keyHash_key" ON "ProjectApiKey"("keyHash");
