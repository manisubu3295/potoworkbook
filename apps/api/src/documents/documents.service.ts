import { Injectable } from '@nestjs/common';
import { Entity, Prisma } from '@prisma/client';
import { computeTotals, draftRef, EntityQuotationContent, OrderContent, Override, pdfFields, PdfFields, toLocalIso } from '@pow/core';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { StorageService } from '../storage/storage.service';
import { DEFAULT_TEMPLATE_CONFIG, TemplateConfig } from '../templates/default-template';
import { PdfService } from './pdf.service';
import { Letterhead, renderDocumentHtml, RenderDoc } from './render';
import { renderPoClassicHtml } from './render-po';

type Content = Pick<OrderContent, 'lines' | 'charges' | 'supplyType' | 'overrides' | 'amountInWords' | 'roundToRupee'>;

/** Totals of an order or quotation. Line overrides live on the line; the calculator wants them by index. */
export function contentTotals(c: Content) {
  const overrides: Record<string, Override> = {};
  for (const [k, v] of Object.entries(c.overrides ?? {})) if (v && !k.startsWith('lines.') && v.value != null) overrides[k] = v;
  (c.lines ?? []).forEach((l, i) => l.amountOverride && l.amountOverride.value != null && (overrides[`lines.${i}.amount`] = l.amountOverride));
  return computeTotals({ lines: c.lines ?? [], charges: c.charges ?? [], supplyType: c.supplyType, overrides, amountInWords: c.amountInWords, roundToRupee: c.roundToRupee });
}

export const dec = (n: number) => new Prisma.Decimal(Math.round(n * 100) / 100);

@Injectable()
export class DocumentsService {
  constructor(private prisma: PrismaService, private storage: StorageService, private pdf: PdfService) {}

  /** Latest version of a template (or the entity's default). Creates a default template for an entity that has none. */
  async templateFor(entityId: string, templateId?: string | null): Promise<{ versionId: string; templateId: string; config: TemplateConfig }> {
    let tpl = templateId
      ? await this.prisma.headerTemplate.findFirst({ where: { id: templateId, entityId, active: true } })
      : await this.prisma.headerTemplate.findFirst({ where: { entityId, active: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] });
    if (templateId && !tpl) throw fail.bad('That header template is not available for this organisation.', 'Pick another template.');
    if (!tpl) {
      const entity = await this.prisma.entity.findUniqueOrThrow({ where: { id: entityId } });
      tpl = await this.prisma.headerTemplate.create({
        data: {
          entityId,
          name: `${entity.name} standard`,
          isDefault: true,
          versions: { create: { version: 1, config: { ...DEFAULT_TEMPLATE_CONFIG, orgName: entity.name, trustLine: entity.trustLine ?? '', gstin: entity.gstin ?? '' } as any } },
        },
      });
    }
    const v = await this.prisma.templateVersion.findFirstOrThrow({ where: { templateId: tpl.id }, orderBy: { version: 'desc' } });
    return { versionId: v.id, templateId: tpl.id, config: { ...DEFAULT_TEMPLATE_CONFIG, ...(v.config as object) } as TemplateConfig };
  }

  async versionConfig(versionId: string | null | undefined, entityId: string) {
    if (versionId) {
      const v = await this.prisma.templateVersion.findUnique({ where: { id: versionId } });
      if (v) return { ...DEFAULT_TEMPLATE_CONFIG, ...(v.config as object) } as TemplateConfig;
    }
    return (await this.templateFor(entityId)).config;
  }

  /** Letterhead: template values, then the district's header override (address, phone, email), then the entity. */
  async letterhead(entity: Entity, cfg: TemplateConfig, district?: { headerAddress: string | null; headerPhone: string | null; headerEmail: string | null } | null): Promise<Letterhead> {
    const tplAddress = [cfg.locality, cfg.taluk, cfg.district, cfg.state, cfg.pin].filter(Boolean).join(', ');
    const logoKey = cfg.logoKey || entity.logoKey;
    let logoDataUrl: string | null = null;
    if (logoKey) {
      try {
        const buf = await this.storage.get(logoKey);
        const mime = logoKey.endsWith('.svg') ? 'image/svg+xml' : logoKey.endsWith('.jpg') || logoKey.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
        logoDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      } catch {
        logoDataUrl = null;
      }
    }
    return {
      orgName: cfg.orgName || entity.name,
      trustLine: cfg.trustLine ?? entity.trustLine,
      address: district?.headerAddress || tplAddress || entity.address,
      phones: district?.headerPhone || cfg.phones || null,
      email: district?.headerEmail || cfg.email || null,
      gstin: cfg.gstin || entity.gstin,
      logoDataUrl,
    };
  }

  /** HTML of a PO/WO as it will print. */
  async orderHtml(orderId: string): Promise<{ html: string; fileName: string; footer: string; paper: string }> {
    const o = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!o) throw fail.notFound('The order');
    const [entity, district, site] = await Promise.all([
      this.prisma.entity.findUniqueOrThrow({ where: { id: o.entityId } }),
      this.prisma.district.findUniqueOrThrow({ where: { id: o.districtId } }),
      this.prisma.site.findUniqueOrThrow({ where: { id: o.siteId } }),
    ]);
    const cfg = await this.versionConfig(o.templateVersionId, o.entityId);
    const c = o.content as unknown as OrderContent;
    const totals = contentTotals(c);
    const lh = await this.letterhead(entity, cfg, district);
    // the content may override the letterhead text (every field is editable)
    const header = { ...lh, ...Object.fromEntries(Object.entries(c.header ?? {}).filter(([, v]) => v != null && v !== '')) } as Letterhead;
    const ref = draftRef(o.seqId);
    const billDate = o.billDate ? toLocalIso(o.billDate) : null;
    const doc: RenderDoc = {
      kind: o.type === 'WO' ? 'WO' : 'PO',
      title: c.title || (o.type === 'WO' ? 'WORK ORDER' : 'PURCHASE ORDER'),
      status: o.status,
      number: o.number,
      draftRef: ref,
      revision: o.revision,
      docDate: o.docDate,
      letterhead: header,
      refs: [
        ['Site', c.siteName || site.name],
        ['District', district.name],
        ...(c.indentNo ? ([['Indent no.', c.indentNo]] as [string, string][]) : []),
        ...(c.indentDate ? ([['Indent date', c.indentDate.split('-').reverse().join('-')]] as [string, string][]) : []),
        ...(c.bill?.no ? ([['Vendor bill no.', c.bill.no]] as [string, string][]) : []),
        ...(billDate ? ([['Bill date', billDate.split('-').reverse().join('-')]] as [string, string][]) : []),
      ],
      party: { label: o.type === 'WO' ? 'To (contractor)' : 'To (vendor)', name: c.vendor?.name ?? '', address: c.vendor?.address, gstin: c.vendor?.gstin, phone: c.vendor?.phone },
      // copied onto the order at creation; older orders fall back to the site as it is now
      billTo: c.billTo ?? { name: site.billingName || entity.name, address: site.billingAddress || entity.address, gstin: site.billingGstin || entity.gstin, sendBillsTo: site.billAddress },
      deliverTo: c.deliverTo !== undefined ? c.deliverTo : site.address ? `${site.name}\n${site.address}` : site.name,
      referenceText: c.referenceText,
      referenceDate: c.referenceDate,
      subject: c.subject,
      lines: c.lines ?? [],
      charges: c.charges ?? [],
      totals,
      amountInWords: c.amountInWords || totals.amountInWords,
      terms: c.terms?.length ? c.terms : cfg.terms?.length ? cfg.terms : DEFAULT_TEMPLATE_CONFIG.terms,
      notes: c.notes,
      period: c.period,
      signatory: { label: c.signatory?.label || cfg.signatoryLabel, name: c.signatory?.name ?? cfg.signatoryName ?? entity.signatory, designation: c.signatory?.designation, forName: header.orgName },
      cancelled: o.status === 'CANCELLED' ? { reason: o.cancelReason ?? '' } : null,
      footer: cfg.footer,
      template: cfg,
    };
    const num = o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : ref;
    return { html: renderPoClassicHtml({ ...doc, fields: { ...(await this.pdfFields()).order, ...((c as any).print ?? {}) }, indentNo: c.indentNo, indentDate: c.indentDate ?? null, location: c.siteName || site.name }), fileName: `${o.type}-${num.replace(/[^\w-]+/g, '_')}.pdf`, footer: `${o.type} ${num}`, paper: cfg.paper };
  }

  async orderPdf(orderId: string) {
    const h = await this.orderHtml(orderId);
    return { pdf: await this.pdf.render(h.html, { footerLeft: h.footer, paper: h.paper }), fileName: h.fileName };
  }

  /** HTML of a quotation issued by a client entity. The letterhead is always the issuer entity's own. */
  async quotationHtml(id: string) {
    const q = await this.prisma.quotation.findUnique({ where: { id } });
    if (!q) throw fail.notFound('The quotation');
    const [issuer, site, district] = await Promise.all([
      this.prisma.entity.findUniqueOrThrow({ where: { id: q.issuerEntityId } }),
      this.prisma.site.findUniqueOrThrow({ where: { id: q.siteId } }),
      this.prisma.district.findUniqueOrThrow({ where: { id: q.districtId } }),
    ]);
    const cfg = await this.versionConfig(q.templateVersionId, q.issuerEntityId);
    const c = q.content as unknown as EntityQuotationContent;
    const totals = contentTotals(c);
    const baseLh = await this.letterhead(issuer, cfg, null);
    const h = c.header;
    const lh = {
      ...baseLh,
      orgName: h?.orgName?.trim() || baseLh.orgName,
      trustLine: h?.trustLine !== undefined ? h.trustLine : baseLh.trustLine,
      address: h?.address !== undefined ? h.address : baseLh.address,
      phones: h?.phones !== undefined ? h.phones : baseLh.phones,
      email: h?.email !== undefined ? h.email : baseLh.email,
      gstin: h?.gstin !== undefined ? h.gstin : baseLh.gstin,
      logoDataUrl: null,
    };
    const ref = `QT-${String(q.seqId).padStart(4, '0')}`;
    const doc: RenderDoc = {
      kind: 'QUOTATION',
      title: c.title || 'QUOTATION',
      status: q.status === 'CANCELLED' ? 'CANCELLED' : 'APPROVED',
      number: q.number,
      draftRef: ref,
      docDate: q.docDate,
      letterhead: lh,
      refs: [
        ['Site', c.siteName || site.name],
        ['District', district.name],
        ...(c.validity ? ([['Valid', c.validity]] as [string, string][]) : []),
      ],
      party: { label: 'To', name: c.to?.name ?? '', address: c.to?.address, gstin: c.to?.gstin },
      deliverTo: site.address ? `${site.name}\n${site.address}` : null,
      referenceText: c.referenceText,
      referenceDate: c.referenceDate,
      subject: c.subject,
      lines: c.lines ?? [],
      charges: c.charges ?? [],
      totals,
      amountInWords: c.amountInWords || totals.amountInWords,
      terms: c.terms ?? [],
      notes: c.notes,
      signatory: { label: c.signatory?.label || cfg.signatoryLabel, name: c.signatory?.name ?? issuer.signatory, designation: c.signatory?.designation, forName: lh.orgName },
      cancelled: q.status === 'CANCELLED' ? { reason: q.cancelReason ?? '' } : null,
      footer: cfg.footer,
      template: cfg,
    };
    const num = q.number ?? ref;
    return { html: renderDocumentHtml({ ...doc, fields: (await this.pdfFields()).quotation }), fileName: `Quotation-${num.replace(/[^\w-]+/g, '_')}.pdf`, footer: `Quotation ${num} · ${issuer.name}`, paper: cfg.paper };
  }

  async quotationPdf(id: string) {
    const h = await this.quotationHtml(id);
    return { pdf: await this.pdf.render(h.html, { footerLeft: h.footer, paper: h.paper }), fileName: h.fileName };
  }

  /** Settings › PDF fields: which columns and parts each PDF prints. */
  async pdfFields(): Promise<PdfFields> {
    const row = await this.prisma.setting.findUnique({ where: { key: 'pdfFields' } });
    return pdfFields(row?.value);
  }

  async renderPdf(html: string, footerLeft: string, extra: { band?: string; landscape?: boolean; paper?: string } = {}) {
    return this.pdf.render(html, { footerLeft, ...extra });
  }

  /** Several documents printed one after another on A4, with no blank space between them. */
  async renderFlow(htmls: string[], footerLeft: string, band?: string) {
    return this.pdf.renderFlow(htmls, { footerLeft, band });
  }

}
