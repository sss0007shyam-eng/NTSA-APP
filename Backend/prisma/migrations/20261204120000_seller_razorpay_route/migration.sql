-- Seller linked account set up from the admin panel (Razorpay Route).
ALTER TABLE "sellers" ADD COLUMN "razorpayStakeholderId" TEXT;
ALTER TABLE "sellers" ADD COLUMN "razorpayProductId" TEXT;
ALTER TABLE "sellers" ADD COLUMN "razorpayStatus" TEXT;
