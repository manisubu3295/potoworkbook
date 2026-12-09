import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { toLocalIso } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { dateRange } from './reports.controller';

interface AuditQuery {
  entityType?: string;
  entityId?: string;
  action?: string;
  user?: string;
  from?: string;
  to?: string;
  page?: string;
}

/**
 * S16 Audit log (read-only; the table itself cannot be updated or deleted at database level).
 * Super Admin, Admin and Viewer see every entry; Staff see the entries of their own actions.
 */
@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private where(u: AuthUser, q: AuditQuery): Prisma.AuditLogWhereInput {
    const at = dateRange({ from: q.from, to: q.to });
    return {
      ...(u.role === 'STAFF' ? { userId: u.id } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.user ? { userEmail: { contains: q.user.trim(), mode: 'insensitive' } } : {}),
      ...(at ? { at } : {}),
    };
  }

  private view(r: { id: bigint; at: Date; userEmail: string | null; action: string; entityType: string; entityId: string | null; ip: string | null; device: string | null; oldValue: unknown; newValue: unknown }) {
    return { ...r, id: r.id.toString() };
  }

  @Get()
  async list(@CurrentUser() u: AuthUser, @Query() q: AuditQuery) {
    const where = this.where(u, q);
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = 50;
    const [rows, count, actions, types] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { at: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, where: u.role === 'STAFF' ? { userId: u.id } : {} }),
      this.prisma.auditLog.findMany({ distinct: ['entityType'], select: { entityType: true }, where: u.role === 'STAFF' ? { userId: u.id } : {} }),
    ]);
    return { rows: rows.map((r) => this.view(r)), count, page, pageSize, actions: actions.map((a) => a.action).sort(), entityTypes: types.map((t) => t.entityType).sort() };
  }

  @Get('export.xlsx')
  async excel(@CurrentUser() u: AuthUser, @Query() q: AuditQuery, @Res() res: Response) {
    const ExcelJS = await import('exceljs');
    const rows = await this.prisma.auditLog.findMany({ where: this.where(u, q), orderBy: { at: 'desc' }, take: 50000 });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Audit log', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'Time (UTC)', key: 'at', width: 22 },
      { header: 'User', key: 'userEmail', width: 28 },
      { header: 'Action', key: 'action', width: 16 },
      { header: 'Record type', key: 'entityType', width: 16 },
      { header: 'Record id', key: 'entityId', width: 28 },
      { header: 'IP', key: 'ip', width: 16 },
      { header: 'Device', key: 'device', width: 30 },
      { header: 'Old value', key: 'old', width: 50 },
      { header: 'New value', key: 'new', width: 50 },
    ];
    for (const r of rows) ws.addRow({ ...r, old: r.oldValue == null ? '' : JSON.stringify(r.oldValue).slice(0, 32000), new: r.newValue == null ? '' : JSON.stringify(r.newValue).slice(0, 32000) });
    ws.getRow(1).font = { bold: true };
    ws.getColumn('at').numFmt = 'yyyy-mm-dd hh:mm:ss';
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    await this.audit.log(u, 'EXPORT', 'AuditLog', null, null, { format: 'xlsx', rows: rows.length, filter: q });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log-${toLocalIso(new Date())}.xlsx"`);
    res.send(buf);
  }
}
