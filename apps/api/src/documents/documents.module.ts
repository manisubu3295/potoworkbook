import { Module } from '@nestjs/common';
import { OrdersController } from '../orders/orders.controller';
import { QuotationsController } from '../quotations/quotations.controller';
import { TemplatesController } from '../templates/templates.controller';
import { WorkspaceController } from '../workspace/workspace.controller';
import { DocumentsService } from './documents.service';
import { PdfService } from './pdf.service';

/** Phase 2: workspace (year, site), quotation step, PO/WO, templates, PDFs. */
@Module({
  controllers: [WorkspaceController, QuotationsController, OrdersController, TemplatesController],
  providers: [DocumentsService, PdfService],
  exports: [DocumentsService, PdfService],
})
export class DocumentsModule {}
