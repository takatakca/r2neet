-- CreateTable
CREATE TABLE "FacebookServiceRequest" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "senderPsid" TEXT,
    "contactName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "message" TEXT NOT NULL,
    "leadFormId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "replyStatus" TEXT NOT NULL DEFAULT 'NONE',
    "repliedAt" TIMESTAMP(3),
    "detailStatus" TEXT NOT NULL DEFAULT 'READ',
    "lastError" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FacebookServiceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FacebookServiceRequest_externalId_key" ON "FacebookServiceRequest"("externalId");

-- CreateIndex
CREATE INDEX "FacebookServiceRequest_status_createdAt_idx" ON "FacebookServiceRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "FacebookServiceRequest_senderPsid_createdAt_idx" ON "FacebookServiceRequest"("senderPsid", "createdAt");

