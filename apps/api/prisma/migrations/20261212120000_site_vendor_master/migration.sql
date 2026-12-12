CREATE TABLE "SiteVendor" (
    "siteId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SiteVendor_pkey" PRIMARY KEY ("siteId", "vendorId")
);

CREATE INDEX "SiteVendor_vendorId_idx" ON "SiteVendor"("vendorId");

ALTER TABLE "SiteVendor" ADD CONSTRAINT "SiteVendor_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SiteVendor" ADD CONSTRAINT "SiteVendor_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;