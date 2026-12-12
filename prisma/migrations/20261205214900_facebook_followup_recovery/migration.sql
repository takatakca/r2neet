-- Additive follow-up recovery; do not modify the already reviewed creation migration.
ALTER TABLE "FacebookServiceRequest"
  ADD COLUMN "detailAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "detailLeaseToken" TEXT,
  ADD COLUMN "detailNextAttemptAt" TIMESTAMP(3);

CREATE INDEX "FacebookServiceRequest_pageId_senderPsid_repliedAt_idx"
  ON "FacebookServiceRequest"("pageId", "senderPsid", "repliedAt");
CREATE INDEX "FacebookServiceRequest_replyStatus_receivedAt_idx"
  ON "FacebookServiceRequest"("replyStatus", "receivedAt");
CREATE INDEX "FacebookServiceRequest_detailStatus_detailNextAttemptAt_idx"
  ON "FacebookServiceRequest"("detailStatus", "detailNextAttemptAt");
