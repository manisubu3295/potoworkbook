import { Injectable } from '@nestjs/common';
import { DocType, Prisma } from '@prisma/client';
import { formatDocNumber, patternUsesSite, periodKey, ResetPeriod, Separator } from '@pow/core';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

export interface Allocation {
  number: string;
  seq: number;
  periodKey: string;
}

@Injectable()
export class NumberingService {
  constructor(private prisma: PrismaService) {}

  private patternFor(entity: { poPattern: string; woPattern: string; estPattern: string }, docType: DocType) {
    return docType === 'PO' ? entity.poPattern : docType === 'WO' ? entity.woPattern : entity.estPattern;
  }

  /**
   * Allocate the next number. MUST be called inside the caller's transaction so the number
   * is committed together with the approval. The sequence row is locked with SELECT ... FOR UPDATE,
   * so concurrent approvals in the same district/type/period serialise and get consecutive numbers.
   */
  async allocate(
    tx: Prisma.TransactionClient,
    opts: { entityId: string; districtId: string; siteId?: string | null; docType: DocType; date: Date; userId?: string; orderId?: string; estimateId?: string },
  ): Promise<Allocation> {
    const district = await tx.district.findUniqueOrThrow({ where: { id: opts.districtId }, include: { entity: true } });
    if (district.entityId !== opts.entityId) throw fail.bad('District does not belong to this entity.');
    const pk = periodKey(district.resetPeriod as ResetPeriod, opts.date);
    const pattern = this.patternFor(district.entity, opts.docType);
    const { scope, siteCode } = await this.siteScope(tx, pattern, opts.siteId);

    await tx.$executeRaw`
      INSERT INTO "NumberSequence" ("id", "entityId", "districtId", "docType", "periodKey", "scope", "nextValue", "highestIssued", "updatedAt")
      VALUES (${'seq_' + opts.districtId + '_' + opts.docType + '_' + pk + (scope ? '_' + scope : '')}, ${opts.entityId}, ${opts.districtId}, ${opts.docType}::"DocType", ${pk}, ${scope}, 1, 0, now())
      ON CONFLICT ("entityId", "districtId", "docType", "periodKey", "scope") DO NOTHING`;

    const rows = await tx.$queryRaw<{ id: string; nextValue: number; highestIssued: number }[]>`
      SELECT "id", "nextValue", "highestIssued" FROM "NumberSequence"
      WHERE "entityId" = ${opts.entityId} AND "districtId" = ${opts.districtId}
        AND "docType" = ${opts.docType}::"DocType" AND "periodKey" = ${pk} AND "scope" = ${scope}
      FOR UPDATE`;
    const row = rows[0];
    const seq = Math.max(row.nextValue, row.highestIssued + 1);
    const number = formatDocNumber({
      pattern,
      entityCode: district.entity.shortCode,
      districtCode: district.code,
      siteCode,
      docType: opts.docType,
      seq,
      padWidth: district.padWidth,
      date: opts.date,
      separator: district.entity.separator as Separator,
    });
    await tx.numberSequence.update({ where: { id: row.id }, data: { nextValue: seq + 1, highestIssued: seq } });
    await tx.issuedNumber.create({
      data: {
        entityId: opts.entityId,
        districtId: opts.districtId,
        docType: opts.docType,
        periodKey: pk,
        scope,
        seq,
        number,
        orderId: opts.orderId,
        estimateId: opts.estimateId,
        issuedById: opts.userId,
      },
    });
    return { number, seq, periodKey: pk };
  }

  /**
   * Numbers run per site when the pattern carries {SITE}: the series is keyed by the site,
   * and the site must have its code set (in the site's first-time setup).
   */
  private async siteScope(db: Prisma.TransactionClient | PrismaService, pattern: string, siteId?: string | null) {
    if (!patternUsesSite(pattern)) return { scope: '', siteCode: null as string | null };
    if (!siteId) throw fail.bad('This number needs a site.', 'Numbers of this pattern carry the site code; open the order from its site.');
    const site = await db.site.findUnique({ where: { id: siteId }, select: { id: true, code: true, name: true } });
    if (!site?.code)
      throw fail.bad(`Site ${site?.name ?? ''} has no site code yet.`, 'Open the site, tap "Edit site details" and enter its 2- or 3-letter code (e.g. KK).');
    return { scope: site.id, siteCode: site.code };
  }

  /** Preview the next number without allocating it. */
  async preview(districtId: string, docType: DocType, date = new Date(), siteId?: string | null) {
    const district = await this.prisma.district.findUniqueOrThrow({ where: { id: districtId }, include: { entity: true } });
    const pk = periodKey(district.resetPeriod as ResetPeriod, date);
    const pattern = this.patternFor(district.entity, docType);
    const site = patternUsesSite(pattern) && siteId ? await this.prisma.site.findUnique({ where: { id: siteId }, select: { id: true, code: true } }) : null;
    const scope = patternUsesSite(pattern) ? site?.id ?? '' : '';
    const seqRow = await this.prisma.numberSequence.findUnique({
      where: { entityId_districtId_docType_periodKey_scope: { entityId: district.entityId, districtId, docType, periodKey: pk, scope } },
    });
    const seq = seqRow ? Math.max(seqRow.nextValue, seqRow.highestIssued + 1) : 1;
    return {
      periodKey: pk,
      nextValue: seq,
      highestIssued: seqRow?.highestIssued ?? 0,
      preview: formatDocNumber({
        pattern,
        entityCode: district.entity.shortCode,
        districtCode: district.code,
        siteCode: site?.code ?? (patternUsesSite(pattern) ? 'XX' : null),
        docType,
        seq,
        padWidth: district.padWidth,
        date,
        separator: district.entity.separator as Separator,
      }),
    };
  }

  /**
   * Super Admin: set the next number for the current period (migration from paper POs).
   * Refuses a value at or below the highest number already issued.
   */
  async setNext(districtId: string, docType: DocType, nextValue: number, date = new Date(), siteId?: string | null) {
    if (!Number.isInteger(nextValue) || nextValue < 1) throw fail.bad('Next number must be a whole number of 1 or more.');
    const district = await this.prisma.district.findUniqueOrThrow({ where: { id: districtId }, include: { entity: true } });
    const pk = periodKey(district.resetPeriod as ResetPeriod, date);
    const pattern = this.patternFor(district.entity, docType);
    const scope = patternUsesSite(pattern) && siteId ? (await this.siteScope(this.prisma, pattern, siteId)).scope : '';
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "NumberSequence" ("id", "entityId", "districtId", "docType", "periodKey", "scope", "nextValue", "highestIssued", "updatedAt")
        VALUES (${'seq_' + districtId + '_' + docType + '_' + pk + (scope ? '_' + scope : '')}, ${district.entityId}, ${districtId}, ${docType}::"DocType", ${pk}, ${scope}, 1, 0, now())
        ON CONFLICT ("entityId", "districtId", "docType", "periodKey", "scope") DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: string; highestIssued: number }[]>`
        SELECT "id", "highestIssued" FROM "NumberSequence"
        WHERE "entityId" = ${district.entityId} AND "districtId" = ${districtId} AND "docType" = ${docType}::"DocType" AND "periodKey" = ${pk} AND "scope" = ${scope}
        FOR UPDATE`;
      const maxIssued = await tx.issuedNumber.aggregate({
        where: { entityId: district.entityId, districtId, docType, periodKey: pk, scope },
        _max: { seq: true },
      });
      const highest = Math.max(rows[0].highestIssued, maxIssued._max.seq ?? 0);
      if (nextValue <= highest) {
        throw fail.bad(`Next number must be higher than ${highest}, the highest number already issued.`, `Enter ${highest + 1} or more.`);
      }
      const updated = await tx.numberSequence.update({ where: { id: rows[0].id }, data: { nextValue } });
      return { periodKey: pk, nextValue: updated.nextValue, highestIssued: highest };
    });
  }
}
