CREATE TABLE "BookingTask" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "label" VARCHAR(200) NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BookingTask_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BookingTask_bookingId_fkey" FOREIGN KEY ("bookingId")
        REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "BookingTask_bookingId_createdAt_idx" ON "BookingTask"("bookingId", "createdAt");
