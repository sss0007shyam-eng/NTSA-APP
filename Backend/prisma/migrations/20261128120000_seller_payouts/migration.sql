-- Seller payouts: editable charges at store / seller / product level, the
-- seller's bank + Razorpay Route account, and a frozen payout per order line.
ALTER TABLE "sellers" ALTER COLUMN "commissionPercent" SET DATA TYPE DOUBLE PRECISION;
ALTER TABLE "sellers" ADD COLUMN "payoutTerms" JSONB,
  ADD COLUMN "bankHolder" TEXT,
  ADD COLUMN "bankAccount" TEXT,
  ADD COLUMN "bankIfsc" TEXT,
  ADD COLUMN "upiId" TEXT,
  ADD COLUMN "razorpayAccountId" TEXT;
ALTER TABLE "settings" ADD COLUMN "payoutTerms" JSONB;
ALTER TABLE "products" ADD COLUMN "payoutTerms" JSONB;
ALTER TABLE "order_items" ADD COLUMN "payout" JSONB,
  ADD COLUMN "sellerPayoutPaise" INTEGER,
  ADD COLUMN "paidOutAt" TIMESTAMP(3),
  ADD COLUMN "paidOutRef" TEXT,
  ADD COLUMN "paidOutVia" TEXT;
