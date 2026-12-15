-- AlertIncident: one row per failure incident, written by the failure-alerts worker job.
--
-- It relates to "Organization" and never to "User". Account closure tombstones a User row
-- instead of deleting it, and every relation on User must be classified for erasure
-- (src/erasure/user-relations.test.ts); recipients are read live from the organization's
-- OWNER/ADMIN members at send time, so the incident has no reason to point at a person.
--
-- ON DELETE CASCADE is correct: an incident has no meaning without its organization, and a
-- deleted organization has nobody left to tell. Genum and system incidents have a NULL
-- "organizationId" and are unaffected.

-- CreateTable
CREATE TABLE "AlertIncident" (
    "id" SERIAL NOT NULL,
    "scope" TEXT NOT NULL,
    "organizationId" INTEGER,
    "vendor" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastErrorAt" TIMESTAMP(3) NOT NULL,
    "errorCount" INTEGER NOT NULL,
    "lastNotifiedAt" TIMESTAMP(3),
    "notifyCount" INTEGER NOT NULL DEFAULT 0,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "AlertIncident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AlertIncident_scope_organizationId_vendor_kind_status_idx" ON "AlertIncident"("scope", "organizationId", "vendor", "kind", "status");

-- AddForeignKey
ALTER TABLE "AlertIncident" ADD CONSTRAINT "AlertIncident_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
