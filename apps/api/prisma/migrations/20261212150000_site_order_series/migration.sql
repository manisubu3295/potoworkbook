-- PO and WO numbers run per site; two sites may print the same number (scope tells them apart).
DROP INDEX "IssuedNumber_entityId_docType_periodKey_number_key";
CREATE UNIQUE INDEX "IssuedNumber_entityId_docType_periodKey_scope_number_key" ON "IssuedNumber"("entityId", "docType", "periodKey", "scope", "number");
