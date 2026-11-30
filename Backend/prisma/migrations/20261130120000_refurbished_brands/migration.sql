-- Refurbished brands: company names the admin keeps on a list. A seller
-- product whose name carries one is always saved as REFURBISHED.
CREATE TABLE "refurbished_brands" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refurbished_brands_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "refurbished_brands_name_key" ON "refurbished_brands"("name");

-- The company that makes the product. Older products keep an empty brand;
-- every create or edit now has to give one.
ALTER TABLE "products" ADD COLUMN "brand" TEXT NOT NULL DEFAULT '';
