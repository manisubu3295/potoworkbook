import Anthropic from '@anthropic-ai/sdk';
import { ExtractedBill, parseIndianDate } from '@pow/core';
import { config } from '../common/config';

/**
 * Vision fallback (section 6.4): send the bill's page images to Claude and get structured JSON back.
 * Uses structured outputs (output_config.format) so the response always matches BILL_SCHEMA.
 * Only called when the rules result fails the validation gate (or in AI_ONLY mode), and never when
 * the AI step is switched off in settings.
 */

const str = { type: ['string', 'null'] } as const;
const num = { type: ['number', 'null'] } as const;

export const BILL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['docKind', 'header', 'lines', 'charges', 'printed', 'lowConfidenceFields'],
  properties: {
    docKind: { type: 'string', enum: ['BILL', 'QUOTATION', 'WORK_ORDER', 'PURCHASE_ORDER', 'OTHER'] },
    header: {
      type: 'object',
      additionalProperties: false,
      required: ['vendorName', 'vendorAddress', 'vendorGstin', 'vendorPhone', 'billNo', 'billDate', 'vehicleNo', 'billingName', 'billingAddress', 'partyGstin', 'irn', 'ackNo'],
      properties: {
        vendorName: str,
        vendorAddress: str,
        vendorGstin: str,
        vendorPhone: str,
        billNo: str,
        billDate: { type: ['string', 'null'], description: 'Bill date exactly as printed, e.g. 05/04/2026' },
        vehicleNo: str,
        billingName: str,
        billingAddress: str,
        partyGstin: str,
        irn: str,
        ackNo: str,
      },
    },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['serial', 'description', 'hsn', 'unit', 'qty', 'rate', 'discountPct', 'amount', 'gstRate'],
        properties: {
          serial: str,
          description: { type: 'string' },
          hsn: str,
          unit: str,
          qty: num,
          rate: num,
          discountPct: num,
          amount: num,
          gstRate: num,
        },
      },
    },
    charges: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'amount', 'taxable'],
        properties: { label: { type: 'string' }, amount: { type: 'number' }, taxable: { type: 'boolean' } },
      },
    },
    printed: {
      type: 'object',
      additionalProperties: false,
      required: ['subtotal', 'cgst', 'sgst', 'igst', 'roundOff', 'grandTotal', 'amountInWords', 'taxRows'],
      properties: {
        subtotal: num,
        cgst: num,
        sgst: num,
        igst: num,
        roundOff: num,
        grandTotal: num,
        amountInWords: str,
        taxRows: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['rate', 'taxable', 'cgst', 'sgst', 'igst'],
            properties: { rate: { type: 'number' }, taxable: { type: 'number' }, cgst: { type: 'number' }, sgst: { type: 'number' }, igst: { type: 'number' } },
          },
        },
      },
    },
    lowConfidenceFields: {
      type: 'array',
      description: 'Field paths you could not read clearly, e.g. "header.billDate", "lines.2.rate"',
      items: { type: 'string' },
    },
  },
} as const;

const SYSTEM = `You read Indian vendor bills (GST tax invoices, cash bills, quotations, work orders) for a construction office in Tamil Nadu.
Transcribe what is printed. Never invent, correct or round values: if a value is not printed or not legible, return null and list the field in lowConfidenceFields.
Rules:
- Amounts are rupees as plain numbers (1,23,456.50 -> 123456.5). Quantities may be decimal (71.50 days, 12.35 CFT).
- One entry in "lines" per printed item row, in printed order. Lump-sum rows have qty and rate null and the amount filled.
- Transport, labour, loading, sawing or similar rows printed INSIDE the item table are lines; when printed BELOW the item table as separate charges, put them in "charges" (taxable=true when they appear before the tax lines).
- gstRate is the full GST percent of the line (CGST 9% + SGST 9% = 18). If the bill only prints a rate summary, assign each line the rate whose taxable total it belongs to.
- The vendor is the seller who issued the bill, not the buyer ("Billed to", "M/s"). On the client's own purchase or work order, the vendor is the "To" party.
- Keep Tamil text as Tamil Unicode. Keep the English vendor name if both Tamil and English are printed.`;

export interface AiResult {
  bill: ExtractedBill & { docKind: string };
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export function aiAvailable() {
  return !!config.anthropicKey || !!process.env.ANTHROPIC_AUTH_TOKEN;
}

export async function extractWithClaude(
  images: { page: number; png: Buffer }[],
  hints: string | null,
  client = new Anthropic(),
): Promise<AiResult> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const img of images) {
    content.push({ type: 'text', text: `Page ${img.page}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: img.png.toString('base64') } });
  }
  content.push({
    type: 'text',
    text:
      `These ${images.length} page(s) are one bill. Extract it into the JSON schema.` +
      (hints ? `\n\nPast corrections made by our staff for this vendor (use them only as hints for how this vendor prints things):\n${hints}` : ''),
  });

  const response = await client.beta.messages.create({
    model: config.anthropicModel,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: BILL_SCHEMA as any } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content }],
  } as any);

  if (response.stop_reason === 'refusal') throw new Error('The AI model declined to read this bill.');
  if (response.stop_reason === 'max_tokens') throw new Error('The bill is too long for one AI pass.');
  const text = response.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')?.text;
  if (!text) throw new Error('AI returned no data.');
  const raw = JSON.parse(text);
  return {
    bill: toExtracted(raw, images.map((i) => i.page)),
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    model: response.model,
  };
}

/** Map the AI JSON into the shared ExtractedBill shape with per-field confidence. */
export function toExtracted(raw: any, pages: number[]): ExtractedBill & { docKind: string } {
  const low = new Set<string>(raw.lowConfidenceFields ?? []);
  const confidence: Record<string, number> = {};
  const header = { ...raw.header };
  header.billDate = parseIndianDate(header.billDate) ?? null;
  for (const k of Object.keys(header)) if (header[k] != null) confidence[`header.${k}`] = low.has(`header.${k}`) ? 0.5 : 0.9;
  const lines = (raw.lines ?? []).map((l: any, i: number) => {
    for (const k of ['description', 'hsn', 'unit', 'qty', 'rate', 'amount', 'gstRate']) confidence[`lines.${i}.${k}`] = low.has(`lines.${i}.${k}`) ? 0.5 : 0.88;
    return { ...l, hsn: l.hsn ? String(l.hsn).replace(/\D/g, '') || null : null };
  });
  const p = raw.printed ?? {};
  return {
    header,
    lines,
    charges: (raw.charges ?? []).map((c: any) => ({ ...c, gstRate: null })),
    printed: { ...p, taxRows: p.taxRows?.length ? p.taxRows : undefined },
    confidence,
    pages,
    path: 'AI',
    docKind: raw.docKind ?? 'BILL',
  };
}
