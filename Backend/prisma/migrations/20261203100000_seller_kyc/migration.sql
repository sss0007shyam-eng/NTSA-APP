-- Seller business details for payouts (Razorpay Route linked account):
-- PAN, business type and registered address. Nullable: older sellers fill
-- them in later; the add/approve forms now require them.
ALTER TABLE "sellers" ADD COLUMN "panNumber" TEXT;
ALTER TABLE "sellers" ADD COLUMN "businessType" TEXT;
ALTER TABLE "sellers" ADD COLUMN "address" TEXT;
ALTER TABLE "sellers" ADD COLUMN "city" TEXT;
ALTER TABLE "sellers" ADD COLUMN "state" TEXT;
ALTER TABLE "sellers" ADD COLUMN "pincode" TEXT;
