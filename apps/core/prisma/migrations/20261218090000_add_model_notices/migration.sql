-- ModelNotice and RetiredModelMove: what the model-lifecycle worker job told each organization
-- about registry models shutting down, and which prompts the seed moved off a retired model.
--
-- Both tables hang off "Organization" (and "RetiredModelMove" off "Prompt") and never off
-- "User". Account closure tombstones a User row instead of deleting it, and every relation on
-- User must be classified for erasure (src/erasure/user-relations.test.ts); recipients are read
-- live from the organization's OWNER/ADMIN members at send time, so neither row needs a person.
--
-- ON DELETE CASCADE is correct: a notice has no meaning without its organization, and a move
-- has none without its organization or its prompt.
--
-- The moves made by v1.13.3 are deliberately not backfilled: nothing here inserts rows, so they
-- are never announced. Only moves the seed records from now on are.

-- CreateTable
CREATE TABLE "ModelNotice" (
    "organizationId" INTEGER NOT NULL,
    "vendor" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "milestone" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelNotice_pkey" PRIMARY KEY ("organizationId","vendor","modelName","date","milestone")
);

-- CreateTable
CREATE TABLE "RetiredModelMove" (
    "id" SERIAL NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "promptId" INTEGER NOT NULL,
    "target" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "fromModel" TEXT NOT NULL,
    "toModel" TEXT NOT NULL,
    "retiredOn" TEXT NOT NULL,
    "changes" TEXT[],
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),

    CONSTRAINT "RetiredModelMove_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetiredModelMove_notifiedAt_idx" ON "RetiredModelMove"("notifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RetiredModelMove_promptId_fromModel_toModel_target_key" ON "RetiredModelMove"("promptId", "fromModel", "toModel", "target");

-- AddForeignKey
ALTER TABLE "ModelNotice" ADD CONSTRAINT "ModelNotice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetiredModelMove" ADD CONSTRAINT "RetiredModelMove_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetiredModelMove" ADD CONSTRAINT "RetiredModelMove_promptId_fkey" FOREIGN KEY ("promptId") REFERENCES "Prompt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
