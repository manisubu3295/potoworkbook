-- Stock register: items issued at a site (receipts come from WorkbookEntry)
CREATE TABLE "StockIssue" (
    "id" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "item" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "unit" TEXT,
    "qty" DECIMAL(14,3) NOT NULL,
    "issuedTo" TEXT,
    "purpose" TEXT,
    "remarks" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,
    CONSTRAINT "StockIssue_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StockIssue_siteId_itemKey_idx" ON "StockIssue"("siteId", "itemKey");
CREATE INDEX "StockIssue_districtId_date_idx" ON "StockIssue"("districtId", "date");
