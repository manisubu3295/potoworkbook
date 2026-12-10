import { config } from '../src/common/config';
import { extractWithGemini } from '../src/extraction/ai';

/** The Gemini Flash reader, against a mocked HTTP endpoint (no key or network needed). */
const page = { page: 1, png: Buffer.from('png') };
const bill = {
  docKind: 'BILL',
  header: { vendorName: 'Kanyakumari Timber Depot', vendorAddress: null, vendorGstin: '33AFKPT7788L1ZF', vendorPhone: null, billNo: 'KTD-318', billDate: '21/04/2026', vehicleNo: null, billingName: null, billingAddress: null, partyGstin: null, irn: null, ackNo: null },
  lines: [{ serial: '1', description: 'Country Teak Wood', hsn: '4407', unit: 'CFT', qty: 12.5, rate: 2400, discountPct: null, amount: 30000, gstRate: 18 }],
  charges: [{ label: 'Transportation', amount: 1500, taxable: true }],
  printed: { subtotal: 31500, cgst: 2835, sgst: 2835, igst: null, roundOff: null, grandTotal: 37170, amountInWords: null, taxRows: [] },
  lowConfidenceFields: ['lines.0.rate'],
};
const reply = (status: number, body: unknown) => ({ status, json: async () => body }) as unknown as Response;
const ok = (text: string) => reply(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 50 }, modelVersion: 'gemini-test' });

describe('Gemini Flash reader', () => {
  beforeAll(() => {
    (config as any).geminiKey = 'test-key';
  });
  afterAll(() => {
    (config as any).geminiKey = '';
  });

  it('sends the page images with the key and schema, and maps the JSON into a bill', async () => {
    const calls: any[] = [];
    const f = (async (url: string, init: any) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return ok(JSON.stringify(bill));
    }) as unknown as typeof fetch;
    const r = await extractWithGemini([page], 'Rates are per CFT', f);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/v1beta\/models\/.+:generateContent$/);
    expect(calls[0].init.headers['x-goog-api-key']).toBe('test-key');
    const b = calls[0].body;
    expect(b.generationConfig.responseMimeType).toBe('application/json');
    expect(b.generationConfig.responseJsonSchema).toBeDefined();
    expect(b.contents[0].parts.some((p: any) => p.inlineData?.mimeType === 'image/png')).toBe(true);
    expect(JSON.stringify(b.contents)).toMatch(/Rates are per CFT/);
    expect(r.bill.path).toBe('AI');
    expect(r.bill.header.billNo).toBe('KTD-318');
    expect(r.bill.header.billDate).toBe('2026-04-21');
    expect(r.bill.lines[0].qty).toBe(12.5);
    expect(r.bill.confidence['lines.0.rate']).toBe(0.5);
    expect(r.inputTokens).toBe(1200);
    expect(r.outputTokens).toBe(350);
    expect(r.model).toBe('gemini-test');
  });

  it('retries without the schema field when the endpoint rejects it', async () => {
    const bodies: any[] = [];
    const f = (async (_u: string, init: any) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return body.generationConfig.responseJsonSchema ? reply(400, { error: { message: 'Unknown name "responseJsonSchema"' } }) : ok('```json\n' + JSON.stringify(bill) + '\n```');
    }) as unknown as typeof fetch;
    const r = await extractWithGemini([page], null, f);
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[1].contents)).toMatch(/JSON Schema/);
    expect(r.bill.header.vendorGstin).toBe('33AFKPT7788L1ZF');
  });

  it('gives clear errors for a bad key, unknown model, quota and a blocked page', async () => {
    const one = (res: Response) => (async () => res) as unknown as typeof fetch;
    await expect(extractWithGemini([page], null, one(reply(403, {})))).rejects.toThrow(/GEMINI_API_KEY/);
    await expect(extractWithGemini([page], null, one(reply(400, { error: { message: 'API key not valid.' } })))).rejects.toThrow(/GEMINI_API_KEY/);
    await expect(extractWithGemini([page], null, one(reply(404, {})))).rejects.toThrow(/GEMINI_MODEL/);
    await expect(extractWithGemini([page], null, one(reply(429, {})))).rejects.toThrow(/quota/);
    await expect(extractWithGemini([page], null, one(reply(200, { promptFeedback: { blockReason: 'SAFETY' } })))).rejects.toThrow(/declined/);
    await expect(extractWithGemini([page], null, one(reply(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] })))).rejects.toThrow(/too long/);
  });
});
