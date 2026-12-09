-- CreateEnum
CREATE TYPE "QuotationStatus" AS ENUM ('DRAFT', 'ISSUED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Bill" ADD COLUMN     "forBillId" TEXT,
ADD COLUMN     "noQuotationReason" TEXT,
ADD COLUMN     "orderType" "DocType";

-- AlterTable
ALTER TABLE "Entity" ADD COLUMN     "qtPattern" TEXT NOT NULL DEFAULT '{ENTITY}/QT/{FY}/{SEQ}';

-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "billAddress" TEXT,
ADD COLUMN     "billingAddress" TEXT,
ADD COLUMN     "billingGstin" TEXT,
ADD COLUMN     "billingName" TEXT,
ADD COLUMN     "setupAt" TIMESTAMP(3),
ADD COLUMN     "setupById" TEXT;

-- AlterTable
ALTER TABLE "SourceFile" ADD COLUMN     "forBillId" TEXT,
ADD COLUMN     "orderType" "DocType";

-- CreateTable
CREATE TABLE "Quotation" (
    "id" TEXT NOT NULL,
    "seqId" SERIAL NOT NULL,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "number" TEXT,
    "issuerEntityId" TEXT NOT NULL,
    "toEntityId" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "billId" TEXT,
    "orderId" TEXT,
    "templateVersionId" TEXT,
    "docDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "content" JSONB NOT NULL,
    "taxable" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalTax" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "issuedById" TEXT,
    "issuedAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationRequest" (
    "id" TEXT NOT NULL,
    "billId" TEXT,
    "siteId" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "channel" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EntitySequence" (
    "id" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "nextValue" INTEGER NOT NULL DEFAULT 1,
    "highestIssued" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EntitySequence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_seqId_key" ON "Quotation"("seqId");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_billId_key" ON "Quotation"("billId");

-- CreateIndex
CREATE INDEX "Quotation_siteId_idx" ON "Quotation"("siteId");

-- CreateIndex
CREATE INDEX "QuotationRequest_billId_idx" ON "QuotationRequest"("billId");

-- CreateIndex
CREATE UNIQUE INDEX "EntitySequence_entityId_docType_periodKey_key" ON "EntitySequence"("entityId", "docType", "periodKey");

-- CreateIndex
CREATE INDEX "Bill_siteId_billDate_idx" ON "Bill"("siteId", "billDate");

-- CreateIndex
CREATE INDEX "Bill_forBillId_idx" ON "Bill"("forBillId");
