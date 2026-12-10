import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { ExtractionModule } from '../extraction/extraction.module';
import { EstimateController } from './estimate.controller';
import { PurchaseExcelController } from './purchase-excel.controller';
import { PurchaseFileController } from './purchase-file.controller';
import { PurchaseFileService } from './purchase-file.service';
import { WorkbookController } from './workbook.controller';

/** Phase 3: Internal Estimate, Workbook (item register) and the single purchase-file PDF. */
@Module({
  imports: [DocumentsModule, ExtractionModule],
  controllers: [EstimateController, WorkbookController, PurchaseFileController, PurchaseExcelController],
  providers: [PurchaseFileService],
})
export class PurchaseFileModule {}
