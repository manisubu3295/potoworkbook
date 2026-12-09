import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { AuditController } from './audit.controller';
import { ReportsController } from './reports.controller';
import { SearchController } from './search.controller';

/** Phase 4: reports, global search and the audit log view. */
@Module({
  imports: [DocumentsModule],
  controllers: [ReportsController, SearchController, AuditController],
})
export class ReportsModule {}
