import { ExtractedBill, parseIndianDate } from '@pow/core';
import { config } from '../common/config';

/**
 * AI reader (section 6.4): send the bill's page images to Gemini Flash and get structured JSON back.
 * Asks for JSON matching BILL_SCHEMA (responseJsonSchema); if the model or endpoint does not accept the
 * schema field, it retries in plain JSON mode with the schema in the prompt. The result then goes through the
 * same totals check as the rules, so a misread number is flagged, never silently accepted.
 * Only called when the rules result fails the check (or in AI_ONLY mode), and never when the AI step is off.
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
  return !!config.geminiKey;
}

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

async function callGemini(parts: Part[], withSchema: boolean, fetchImpl: typeof fetch) {
  const url = `${config.geminiEndpoint.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 32768,
      responseMimeType: 'application/json',
      ...(withSchema ? { responseJsonSchema: BILL_SCHEMA } : {}),
    },
  };
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const json: any = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

export async function extractWithGemini(
  images: { page: number; png: Buffer }[],
  hints: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<AiResult> {
  const parts: Part[] = [];
  for (const img of images) {
    parts.push({ text: `Page ${img.page}:` });
    parts.push({ inlineData: { mimeType: 'image/png', data: img.png.toString('base64') } });
  }
  const ask =
    `These ${images.length} page(s) are one bill. Extract it into the JSON schema.` +
    (hints ? `\n\nPast corrections made by our staff for this vendor (use them only as hints for how this vendor prints things):\n${hints}` : '');

  let res = await callGemini([...parts, { text: ask }], true, fetchImpl);
  if (res.status === 400 && !/api key/i.test(res.json?.error?.message ?? '')) {
    // schema field not accepted: plain JSON mode with the schema written into the request
    res = await callGemini([...parts, { text: `${ask}\n\nReturn only JSON that matches this JSON Schema:\n${JSON.stringify(BILL_SCHEMA)}` }], false, fetchImpl);
  }
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api key/i.test(res.json?.error?.message ?? ''))) throw new Error('Gemini refused the API key. Check GEMINI_API_KEY.');
  if (res.status === 404) throw new Error(`Gemini model "${config.geminiModel}" was not found. Set GEMINI_MODEL to a current Flash model.`);
  if (res.status === 429) throw new Error('Gemini rate limit or quota reached. Try again later or raise the quota.');
  if (res.status !== 200) throw new Error(`Gemini error ${res.status}: ${res.json?.error?.message ?? 'no details'}`);

  const j = res.json;
  if (j.promptFeedback?.blockReason) throw new Error(`Gemini declined to read this bill (${j.promptFeedback.blockReason}).`);
  const cand = j.candidates?.[0];
  if (!cand) throw new Error('Gemini returned no data.');
  if (cand.finishReason === 'MAX_TOKENS') throw new Error('The bill is too long for one AI pass.');
  if (cand.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(cand.finishReason)) throw new Error(`Gemini stopped early (${cand.finishReason}).`);
  const text = (cand.content?.parts ?? [])
    .filter((p: any) => typeof p.text === 'string' && !p.thought)
    .map((p: any) => p.text)
    .join('');
  if (!text) throw new Error('Gemini returned no data.');
  const raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const u = j.usageMetadata ?? {};
  return {
    bill: toExtracted(raw, images.map((i) => i.page)),
    inputTokens: u.promptTokenCount ?? 0,
    outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    model: j.modelVersion ?? config.geminiModel,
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
