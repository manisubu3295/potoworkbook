import { DocumentsModule } from './documents/documents.module';
import { ExtractionModule } from './extraction/extraction.module';
import { NotificationsModule } from './notifications/notifications';
import { PurchaseFileModule } from './purchase-file/purchase-file.module';
import { ReportsModule } from './reports/reports.module';
import { StockModule } from './stock/stock.controller';

/** Feature modules added per delivery phase. */
export const FEATURE_MODULES: any[] = [NotificationsModule, ExtractionModule, DocumentsModule, PurchaseFileModule, ReportsModule, StockModule];
