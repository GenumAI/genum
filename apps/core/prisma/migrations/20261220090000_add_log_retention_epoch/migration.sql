-- LogRetentionEpoch: the history of LOG_CONTENT_RETENTION_DAYS, one row per change, written
-- by the log-retention worker job once ClickHouse holds the new column TTLs.
--
-- Append-only. The logs API derives "content expired" from a row's age and this whole
-- history, never from the content, so a period that once wiped rows keeps them marked after
-- the value grows again or is removed. "days" NULL records "retention removed".
--
-- No foreign keys: the setting belongs to the instance, not to a user or an organization.

-- CreateTable
CREATE TABLE "LogRetentionEpoch" (
    "id" SERIAL NOT NULL,
    "days" INTEGER,
    "effectiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LogRetentionEpoch_pkey" PRIMARY KEY ("id")
);
