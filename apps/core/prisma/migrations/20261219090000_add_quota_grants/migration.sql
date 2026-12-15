-- Quota grants: what each organization was last given (grantedAmount, grantedAt) and which
-- quota notice it has been sent for that grant (notifiedLevel 0/80/100, notifiedAt).
--
-- A trigger, not application code, records a new grant: quota is raised by hand today (psql,
-- Prisma Studio), so only the database sees every top-up. Any UPDATE that raises "balance"
-- starts a new grant and re-arms the notices. An INSERT with a positive "balance" and no
-- "grantedAmount" (a row created by hand, or by code that predates the grant columns) starts
-- its grant at that balance; without that it would sit at 0 granted and never be noticed.
--
-- The 5 in the backfill is NEW_PERSONAL_ORG_QUOTA_USD (src/constants/quota.ts). Prisma
-- migrations are static SQL, so it is a literal; src/constants/quota.test.ts pins the two
-- together.
--
-- "grantedAt" is written as (now() AT TIME ZONE 'UTC'): the column has no time zone and Prisma
-- reads it as UTC, so a bare now() in a session set to another zone (SET TIME ZONE
-- 'Europe/Berlin') would store local time.
--
-- An organization already at or below 0 is backfilled as told about 100% ("notifiedLevel" =
-- 100) with no "notifiedAt": it ran out long ago and mostly runs on its own keys, so a
-- "quota used up" mail after the deploy would be noise, and no time means no suppression of
-- its no_provider_key failure alerts.

-- AlterTable
ALTER TABLE "OrganizationQuota"
    ADD COLUMN "grantedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    ADD COLUMN "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "notifiedLevel" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "notifiedAt" TIMESTAMP(3);

-- Backfill (before the trigger exists; it does not change "balance" anyway)
UPDATE "OrganizationQuota" q
SET "grantedAmount" = CASE WHEN o."personal" THEN GREATEST(5, q."balance") ELSE q."balance" END,
    "grantedAt" = q."updatedAt",
    "notifiedLevel" = CASE WHEN q."balance" <= 0 THEN 100 ELSE 0 END
FROM "Organization" o
WHERE o."id" = q."organizationId";

-- Top-up trigger
CREATE OR REPLACE FUNCTION "OrganizationQuota_track_grant"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."grantedAmount" = 0 AND NEW."balance" > 0 THEN
            NEW."grantedAmount" := NEW."balance";
            NEW."grantedAt" := (now() AT TIME ZONE 'UTC');
        END IF;
    ELSIF NEW."balance" > OLD."balance" THEN
        NEW."grantedAmount" := NEW."balance";
        NEW."grantedAt" := (now() AT TIME ZONE 'UTC');
        NEW."notifiedLevel" := 0;
        NEW."notifiedAt" := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "OrganizationQuota_track_grant"
BEFORE INSERT OR UPDATE ON "OrganizationQuota"
FOR EACH ROW EXECUTE FUNCTION "OrganizationQuota_track_grant"();
