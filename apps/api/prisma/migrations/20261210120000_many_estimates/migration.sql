-- A purchase can have several internal estimates (for example at bill rate, +5 %, +10 %).
DROP INDEX IF EXISTS "Estimate_orderId_key";
DROP INDEX IF EXISTS "Estimate_billId_key";
CREATE INDEX "Estimate_orderId_idx" ON "Estimate"("orderId");
CREATE INDEX "Estimate_billId_idx" ON "Estimate"("billId");
