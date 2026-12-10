-- An internal estimate can be made from the purchase (items list) before the order exists.
ALTER TABLE "Estimate" ALTER COLUMN "orderId" DROP NOT NULL;
ALTER TABLE "Estimate" ADD COLUMN "billId" TEXT;
CREATE UNIQUE INDEX "Estimate_billId_key" ON "Estimate"("billId");
-- estimates already made from an order belong to that order's purchase too
UPDATE "Estimate" e SET "billId" = o."billId" FROM "Order" o WHERE e."orderId" = o."id" AND o."billId" IS NOT NULL;
