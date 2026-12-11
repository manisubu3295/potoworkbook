-- Site code for order numbers ({SITE}) and per-site number series.
ALTER TABLE "Site" ADD COLUMN "code" TEXT;

ALTER TABLE "NumberSequence" ADD COLUMN "scope" TEXT NOT NULL DEFAULT '';
DROP INDEX "NumberSequence_entityId_districtId_docType_periodKey_key";
CREATE UNIQUE INDEX "NumberSequence_entityId_districtId_docType_periodKey_scope_key" ON "NumberSequence"("entityId", "districtId", "docType", "periodKey", "scope");

ALTER TABLE "IssuedNumber" ADD COLUMN "scope" TEXT NOT NULL DEFAULT '';
DROP INDEX "IssuedNumber_entityId_docType_number_key";
DROP INDEX "IssuedNumber_entityId_districtId_docType_periodKey_seq_key";
CREATE UNIQUE INDEX "IssuedNumber_entityId_docType_periodKey_number_key" ON "IssuedNumber"("entityId", "docType", "periodKey", "number");
CREATE UNIQUE INDEX "IssuedNumber_entityId_districtId_docType_periodKey_scope_seq_key" ON "IssuedNumber"("entityId", "districtId", "docType", "periodKey", "scope", "seq");
