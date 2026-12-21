import { Injectable } from '@nestjs/common';
import { DocType, Prisma } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { financialYear, formatDocNumber, patternUsesSite, periodKey, ResetPeriod, Separator } from '@pow/core';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

export interface Allocation {
  number: string;
  seq: number;
  periodKey: string;
  /** orders moved up one number to make room for a back-dated one */
  renumbered?: { orderId: string; from: string; to: string }[];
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
    opts: { entityId: string; districtId: string; siteId?: string | null; docType: DocType; date: Date; userId?: string; orderId?: string; estimateId?: string; draftReference?: { date: string } },
  ): Promise<Allocation> {
    const district = await tx.district.findUniqueOrThrow({ where: { id: opts.districtId }, include: { entity: true } });
    if (district.entityId !== opts.entityId) throw fail.bad('District does not belong to this entity.');
    const pk = periodKey(district.resetPeriod as ResetPeriod, opts.date);
    const pattern = this.patternFor(district.entity, opts.docType);
    const { scope, siteCode } = await this.siteScope(tx, pattern, opts.siteId, opts.docType);

    if (opts.draftReference) {
      // Coordinate random estimate references with issued entity quotations.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('random-quotation-number'))::text`;
    }

    await tx.$executeRaw`
      INSERT INTO "NumberSequence" ("id", "entityId", "districtId", "docType", "periodKey", "scope", "nextValue", "highestIssued", "updatedAt")
      VALUES (${'seq_' + opts.districtId + '_' + opts.docType + '_' + pk + (scope ? '_' + scope : '')}, ${opts.entityId}, ${opts.districtId}, ${opts.docType}::"DocType", ${pk}, ${scope}, 1, 0, now())
      ON CONFLICT DO NOTHING`;

    const rows = await tx.$queryRaw<{ id: string; nextValue: number; highestIssued: number }[]>`
      SELECT "id", "nextValue", "highestIssued" FROM "NumberSequence"
      WHERE "entityId" = ${opts.entityId} AND "districtId" = ${opts.districtId}
        AND "docType" = ${opts.docType}::"DocType" AND "periodKey" = ${pk} AND "scope" = ${scope}
      FOR UPDATE`;
    const row = rows[0];
    const issued = opts.draftReference ? await tx.issuedNumber.aggregate({ where: { entityId: opts.entityId, docType: opts.docType }, _max: { seq: true } }) : null;
    let seq = Math.max(row.nextValue, row.highestIssued + 1, (issued?._max.seq ?? 0) + 1);
    const format = (n: number, date: Date) =>
      formatDocNumber({
        pattern,
        entityCode: district.entity.shortCode,
        districtCode: NumberingService.perSite(opts.docType) && siteCode ? siteCode : district.code,
        siteCode,
        docType: opts.docType,
        seq: n,
        padWidth: district.padWidth,
        date,
        separator: district.entity.separator as Separator,
      });

    // A back-dated order takes its place in date order: it gets the number of the first order dated after it,
    // and that order and every later number move up by one (the client's choice, 2026-12-21).
    let renumbered: Allocation['renumbered'];
    if (opts.orderId && NumberingService.perSite(opts.docType)) {
      const series = { entityId: opts.entityId, districtId: opts.districtId, docType: opts.docType, periodKey: pk, scope };
      const firstLater = await tx.$queryRaw<{ seq: number }[]>`
        SELECT MIN(i."seq")::int AS "seq" FROM "IssuedNumber" i JOIN "Order" o ON o."id" = i."orderId"
        WHERE i."entityId" = ${opts.entityId} AND i."districtId" = ${opts.districtId} AND i."docType" = ${opts.docType}::"DocType"
          AND i."periodKey" = ${pk} AND i."scope" = ${scope} AND o."docDate" > ${opts.date}`;
      const at = firstLater[0]?.seq;
      if (at != null && at < seq) {
        renumbered = [];
        // the guard on issued numbers lets this transaction move them (see migration renumber_issued)
        await NumberingService.allowRenumber(tx);
        // highest first, so each new number is already free when it is taken
        const moving = await tx.issuedNumber.findMany({ where: { ...series, seq: { gte: at } }, orderBy: { seq: 'desc' } });
        for (const m of moving) {
          const order = m.orderId ? await tx.order.findUnique({ where: { id: m.orderId }, select: { id: true, docDate: true, number: true } }) : null;
          // a number typed by hand (not the standard form) keeps its text; its place in the count still moves
          const standard = order && order.number === format(m.seq, order.docDate);
          const to = standard ? format(m.seq + 1, order.docDate) : m.number;
          await tx.issuedNumber.update({ where: { id: m.id }, data: { seq: m.seq + 1, number: to } });
          if (order) {
            await tx.order.update({ where: { id: order.id }, data: { numberSeq: m.seq + 1, ...(standard ? { number: to } : {}) } });
            if (standard) {
              await tx.workbookEntry.updateMany({ where: { orderId: order.id }, data: { poNumber: to } });
              renumbered.push({ orderId: order.id, from: m.number, to });
            }
          }
        }
        seq = at;
      }
    }
    const standardNumber = format(seq, opts.date);
    const date = opts.draftReference?.date.replace(/-/g, '') ?? '';
    let number = standardNumber;
    if (opts.draftReference) {
      let found: string | null = null;
      for (let attempt = 0; attempt < 500; attempt++) {
        const style = randomInt(3);
        const digits = String(style === 0 ? randomInt(1000, 10000) : style === 1 ? randomInt(100, 1000) : randomInt(10, 100));
        const candidate = style === 0 ? `QT-${date}-${digits}` : style === 1 ? `QT-${digits}` : `${digits}/Q`;
        const usedInSequence = await tx.issuedNumber.findFirst({ where: { number: candidate }, select: { id: true } });
        const usedInIssuedQuotation = usedInSequence ? null : await tx.quotation.findFirst({ where: { number: candidate }, select: { id: true } });
        if (!usedInSequence && !usedInIssuedQuotation) {
          found = candidate;
          break;
        }
      }
      if (!found) throw fail.bad('A random quotation number could not be allocated. Please try again.');
      number = found;
    }
    if (renumbered) {
      // every later number moved up one: the count goes on after the new highest
      const top = (await tx.issuedNumber.aggregate({ where: { entityId: opts.entityId, districtId: opts.districtId, docType: opts.docType, periodKey: pk, scope }, _max: { seq: true } }))._max.seq ?? seq;
      await tx.numberSequence.update({ where: { id: row.id }, data: { nextValue: Math.max(row.nextValue + 1, top + 1), highestIssued: top } });
    } else await tx.numberSequence.update({ where: { id: row.id }, data: { nextValue: seq + 1, highestIssued: seq } });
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
    return { number, seq, periodKey: pk, renumbered };
  }

  /** Lets the current transaction change issued numbers (the database refuses otherwise). */
  static async allowRenumber(tx: Prisma.TransactionClient) {
    await tx.$queryRaw`SELECT set_config('pow.renumber', 'on', true)::text`;
  }

  /** PO and WO numbers always run per site (each site has its own count) and print the site's code (AVKK/01/26-27), or the district code if the site has none. */
  static perSite(docType: DocType | string) {
    return docType === 'PO' || docType === 'WO';
  }

  /**
   * The series key. PO and WO: always the site. Others: the site only when the pattern carries
   * {SITE}. A site code is needed only when the pattern prints it.
   */
  private async siteScope(db: Prisma.TransactionClient | PrismaService, pattern: string, siteId?: string | null, docType?: DocType) {
    const bySite = patternUsesSite(pattern) || (docType != null && NumberingService.perSite(docType));
    if (!bySite) return { scope: '', siteCode: null as string | null };
    if (!siteId) throw fail.bad('This number needs a site.', 'Each site has its own order numbers; open the order from its site.');
    const site = await db.site.findUnique({ where: { id: siteId }, select: { id: true, code: true, name: true } });
    if (!site) throw fail.notFound('The site');
    if (patternUsesSite(pattern) && !site.code)
      throw fail.bad(`Site ${site.name} has no site code yet.`, 'Open the site, tap "Edit site details" and enter its 2- or 3-letter code (e.g. KK).');
    return { scope: site.id, siteCode: site.code };
  }

  /** The date standing for a financial year label such as "26-27" (or today). */
  static fyDate(fyLabel?: string | null): Date {
    const m = /^(\d{2})-(\d{2})$/.exec(fyLabel ?? '');
    if (!m) return new Date();
    return new Date(2000 + Number(m[1]), 6, 1);
  }

  // ---- indent numbers: AVKK/N/03/2026-27, one count per site and financial year ----

  private indentKey(siteId: string, date: Date) {
    return { docType: `IND:${siteId}`, periodKey: `FY${financialYear(date).label}` };
  }

  private async indentFormat(db: Prisma.TransactionClient | PrismaService, entityId: string, districtId: string, siteId: string, seq: number, date: Date) {
    const [entity, district, site] = await Promise.all([
      db.entity.findUniqueOrThrow({ where: { id: entityId } }),
      db.district.findUniqueOrThrow({ where: { id: districtId } }),
      db.site.findUnique({ where: { id: siteId }, select: { code: true } }),
    ]);
    const fy = financialYear(date);
    return `${entity.shortCode}${site?.code || district.code}/N/${String(seq).padStart(2, '0')}/${fy.start}-${String((fy.start + 1) % 100).padStart(2, '0')}`;
  }

  private async lockIndent(tx: Prisma.TransactionClient, entityId: string, siteId: string, date: Date) {
    const { docType, periodKey: pk } = this.indentKey(siteId, date);
    await tx.$executeRaw`
      INSERT INTO "EntitySequence" ("id", "entityId", "docType", "periodKey", "nextValue", "highestIssued", "updatedAt")
      VALUES (${'es_' + entityId + '_IND_' + siteId + '_' + pk}, ${entityId}, ${docType}, ${pk}, 1, 0, now())
      ON CONFLICT DO NOTHING`;
    const rows = await tx.$queryRaw<{ id: string; nextValue: number; highestIssued: number }[]>`
      SELECT "id", "nextValue", "highestIssued" FROM "EntitySequence"
      WHERE "entityId" = ${entityId} AND "docType" = ${docType} AND "periodKey" = ${pk} FOR UPDATE`;
    return rows[0];
  }

  /** Next indent number for a site; call inside the transaction that creates the order. */
  async allocateIndent(tx: Prisma.TransactionClient, entityId: string, districtId: string, siteId: string, date: Date): Promise<string> {
    const row = await this.lockIndent(tx, entityId, siteId, date);
    const seq = Math.max(row.nextValue, row.highestIssued + 1);
    await tx.entitySequence.update({ where: { id: row.id }, data: { nextValue: seq + 1, highestIssued: seq } });
    return this.indentFormat(tx, entityId, districtId, siteId, seq, date);
  }

  /** What a site will get next: PO, WO and indent, for one financial year. */
  async sitePreview(siteId: string, date: Date) {
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: siteId }, include: { district: true } });
    const entityId = site.district.entityId;
    const [po, wo] = await Promise.all([this.preview(site.districtId, 'PO', date, siteId), this.preview(site.districtId, 'WO', date, siteId)]);
    const k = this.indentKey(siteId, date);
    const row = await this.prisma.entitySequence.findUnique({ where: { entityId_docType_periodKey: { entityId, docType: k.docType, periodKey: k.periodKey } } });
    const indNext = row ? Math.max(row.nextValue, row.highestIssued + 1) : 1;
    const ind = { nextValue: indNext, highestIssued: row?.highestIssued ?? 0, preview: await this.indentFormat(this.prisma, entityId, site.districtId, siteId, indNext, date) };
    const pick = (p: { nextValue: number; highestIssued: number; preview: string }) => ({ nextValue: p.nextValue, highestIssued: p.highestIssued, preview: p.preview });
    return { fy: financialYear(date).label, PO: pick(po), WO: pick(wo), IND: ind };
  }

  /** Set where a site's indent count goes next; refuses a number already given. */
  async setNextIndent(siteId: string, nextValue: number, date: Date) {
    if (!Number.isInteger(nextValue) || nextValue < 1) throw fail.bad('Next number must be a whole number of 1 or more.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: siteId }, include: { district: true } });
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lockIndent(tx, site.district.entityId, siteId, date);
      if (nextValue <= row.highestIssued)
        throw fail.bad(`Next indent number must be higher than ${row.highestIssued}, the highest already given.`, `Enter ${row.highestIssued + 1} or more.`);
      await tx.entitySequence.update({ where: { id: row.id }, data: { nextValue } });
      return { nextValue, highestIssued: row.highestIssued };
    });
  }

  /** Preview the next number without allocating it. */
  async preview(districtId: string, docType: DocType, date = new Date(), siteId?: string | null) {
    const district = await this.prisma.district.findUniqueOrThrow({ where: { id: districtId }, include: { entity: true } });
    const pk = periodKey(district.resetPeriod as ResetPeriod, date);
    const pattern = this.patternFor(district.entity, docType);
    const bySite = patternUsesSite(pattern) || NumberingService.perSite(docType);
    const site = bySite && siteId ? await this.prisma.site.findUnique({ where: { id: siteId }, select: { id: true, code: true } }) : null;
    const scope = bySite ? site?.id ?? '' : '';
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
        districtCode: NumberingService.perSite(docType) && site?.code ? site.code : district.code,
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
    const scope = (patternUsesSite(pattern) || NumberingService.perSite(docType)) && siteId ? (await this.siteScope(this.prisma, pattern, siteId, docType)).scope : '';
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "NumberSequence" ("id", "entityId", "districtId", "docType", "periodKey", "scope", "nextValue", "highestIssued", "updatedAt")
        VALUES (${'seq_' + districtId + '_' + docType + '_' + pk + (scope ? '_' + scope : '')}, ${district.entityId}, ${districtId}, ${docType}::"DocType", ${pk}, ${scope}, 1, 0, now())
        ON CONFLICT DO NOTHING`;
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
