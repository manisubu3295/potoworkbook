-- The running number of each issued PO/WO number, so lists can be ordered by it.
ALTER TABLE "Order" ADD COLUMN "numberSeq" INTEGER;
UPDATE "Order" o SET "numberSeq" = i.seq FROM "IssuedNumber" i WHERE i."orderId" = o.id AND i."estimateId" IS NULL;
CREATE INDEX "Order_numberSeq_idx" ON "Order"("numberSeq");
