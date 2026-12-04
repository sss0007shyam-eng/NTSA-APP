-- Subcategories: one level under each category (Shoes > Men / Women / Kids).
DROP INDEX IF EXISTS "categories_name_key";
ALTER TABLE "categories" ADD COLUMN "parentId" TEXT;
ALTER TABLE "categories" ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "categories_parentId_name_key" ON "categories"("parentId", "name");
CREATE INDEX "categories_parentId_idx" ON "categories"("parentId");
ALTER TABLE "categories" ADD CONSTRAINT "categories_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
