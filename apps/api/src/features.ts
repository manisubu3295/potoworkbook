import { DocumentsModule } from './documents/documents.module';
import { ExtractionModule } from './extraction/extraction.module';
import { NotificationsModule } from './notifications/notifications';

/** Feature modules added per delivery phase. */
export const FEATURE_MODULES: any[] = [NotificationsModule, ExtractionModule, DocumentsModule];
