import { Controller, Get, Module } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { districtWhere } from '../common/scope';
import { BillsController } from './bills.controller';
import { ExtractorClient } from './extractor.client';
import { FilesController } from './files.controller';
import { PipelineService } from './pipeline.service';
import { ExtractionQueue } from './queue.service';
import { ExtractionStatsController } from './stats.controller';

@ApiTags('dashboard')
@Controller('dashboard')
export class DashboardController {
  constructor(private prisma: PrismaService) {}

  @Get()
  async get(@CurrentUser() u: AuthUser) {
    const scope = districtWhere(u);
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const [needsReview, extractingBills, extractingFiles, pendingApproval, approvedThisMonth, drafts, recentBills, recentOrders] = await Promise.all([
      this.prisma.bill.count({ where: { ...scope, status: { in: ['NEEDS_REVIEW', 'FAILED'] } } }),
      this.prisma.bill.count({ where: { ...scope, status: 'EXTRACTING' } }),
      this.prisma.sourceFile.count({ where: { ...scope, status: { in: ['UPLOADED', 'EXTRACTING'] } } }),
      this.prisma.order.count({ where: { ...scope, status: 'PENDING_APPROVAL' } }),
      this.prisma.order.count({ where: { ...scope, status: 'APPROVED', approvedAt: { gte: monthStart } } }),
      this.prisma.order.count({ where: { ...scope, status: 'DRAFT', ...(u.role === 'STAFF' ? { createdById: u.id } : {}) } }),
      this.prisma.bill.findMany({
        where: scope,
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, vendorName: true, billNo: true, grandTotal: true, status: true, createdAt: true, siteId: true },
      }),
      this.prisma.order.findMany({
        where: scope,
        orderBy: { updatedAt: 'desc' },
        take: 6,
        select: { id: true, type: true, number: true, seqId: true, status: true, grandTotal: true, createdAt: true, content: true },
      }),
    ]);
    const sites = await this.prisma.site.findMany({ where: { id: { in: recentBills.map((b) => b.siteId) } }, select: { id: true, name: true } });
    const siteName = new Map(sites.map((s) => [s.id, s.name]));
    return {
      counts: { needsReview, extracting: extractingBills + extractingFiles, pendingApproval, approvedThisMonth, drafts },
      recentBills: recentBills.map((b) => ({ ...b, site: siteName.get(b.siteId) ?? '' })),
      recentOrders: recentOrders.map(({ content, seqId, ...o }) => ({ ...o, draftRef: `DRAFT-${String(seqId).padStart(4, '0')}`, vendorName: (content as any)?.vendor?.name ?? null })),
    };
  }
}

@Module({
  controllers: [FilesController, BillsController, DashboardController, ExtractionStatsController],
  providers: [ExtractorClient, PipelineService, ExtractionQueue],
  exports: [PipelineService, ExtractorClient, ExtractionQueue],
})
export class ExtractionModule {}
