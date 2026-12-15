-- CreateTable
CREATE TABLE "WorkerJob" (
    "name" TEXT NOT NULL,
    "slot" TIMESTAMP(3),
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "lastError" TEXT,
    "lastMs" INTEGER,

    CONSTRAINT "WorkerJob_pkey" PRIMARY KEY ("name")
);
