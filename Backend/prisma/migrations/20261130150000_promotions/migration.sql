-- Paid product promotions (sponsored banners): a seller pays per day for a
-- banner of one of their products in the app's home carousel; the admin sets
-- the per-day rates and how long each banner stays on screen.
-- AlterTable
ALTER TABLE "settings" ADD COLUMN     "promotionRates" JSONB;

-- AlterTable
ALTER TABLE "banners" ADD COLUMN     "displaySeconds" INTEGER;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "promotionRates" JSONB;

-- CreateTable
CREATE TABLE "promotions" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "imageUrl" TEXT,
    "videoUrl" TEXT,
    "title" TEXT NOT NULL DEFAULT '',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "days" INTEGER NOT NULL,
    "perDayPaise" INTEGER NOT NULL,
    "totalPaise" INTEGER NOT NULL,
    "displaySeconds" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "razorpayOrderId" TEXT,
    "paymentId" TEXT,
    "paidVia" TEXT,
    "paidRef" TEXT,
    "paidAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "promotions_razorpayOrderId_key" ON "promotions"("razorpayOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_paymentId_key" ON "promotions"("paymentId");

-- CreateIndex
CREATE INDEX "promotions_status_startsAt_endsAt_idx" ON "promotions"("status", "startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "promotions_sellerId_createdAt_idx" ON "promotions"("sellerId", "createdAt");

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "sellers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

