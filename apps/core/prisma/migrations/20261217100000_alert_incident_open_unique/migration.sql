-- At most one open AlertIncident per incident key.
--
-- Two overlapping failure-alerts runs can both find no open incident for a key and both
-- open one. This index makes the second insert fail with a unique violation, and
-- AlertIncidentsRepository.open() reads the winner's row back instead.
--
-- Raw SQL on purpose: Prisma's schema language cannot express a partial index or an
-- expression index, so this index is deliberately absent from prisma/models/alert.prisma.
-- COALESCE folds the NULL "organizationId" of genum and system incidents into 0 (never a
-- real organization id, the column is SERIAL from 1), because a plain unique index treats
-- every NULL as distinct and would let two genum incidents for one key coexist.
--
-- Drift: `prisma migrate diff` does not see expression indexes, so it reports no
-- difference between these migrations and the schema; nothing in the schema needs to
-- mirror it. Resolved incidents are outside the predicate and repeat freely.

-- CreateIndex
CREATE UNIQUE INDEX "AlertIncident_open_key_key" ON "AlertIncident"("scope", COALESCE("organizationId", 0), "vendor", "kind") WHERE "status" = 'open';
