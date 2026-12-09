const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Parse Indian-style dates (dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy, 12-Apr-2026, 12 April 2026, yyyy-mm-dd) to ISO. */
export function parseIndianDate(text: string | null | undefined): string | null {
  if (!text) return null;
  const s = text.trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{2,4})/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[\s.\-/,]*([A-Za-z]{3,9})[\s.\-/,]*(\d{2,4})/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase().slice(0, 4)] ?? MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mon) return iso(+m[3], mon, +m[1]);
  }
  m = s.match(/([A-Za-z]{3,9})[\s.\-/]*(\d{1,2}),?[\s.\-/]*(\d{2,4})/);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase().slice(0, 3)];
    if (mon) return iso(+m[3], mon, +m[2]);
  }
  return null;
}

/** ISO yyyy-mm-dd -> dd-mm-yyyy for display */
export function displayDate(isoDate: string | Date | null | undefined): string {
  if (!isoDate) return '';
  // a plain date ("2026-11-30") is shown as is; a moment in time is shown as the calendar day in India
  const d = typeof isoDate === 'string' && !isoDate.includes('T') ? isoDate.slice(0, 10) : toLocalIso(new Date(isoDate));
  const [y, m, day] = d.split('-');
  return `${day}-${m}-${y}`;
}

/** True when bill date is strictly earlier than the document (creation) date, compared by calendar day. */
export function isRatifiedAfterPurchase(billDate: string | null | undefined, docDate: Date | string): boolean {
  if (!billDate) return false;
  const doc = typeof docDate === 'string' ? docDate.slice(0, 10) : toLocalIso(docDate);
  return billDate.slice(0, 10) < doc;
}

/** Calendar date in India Standard Time (UTC+5:30), as yyyy-mm-dd. */
export function toLocalIso(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}
