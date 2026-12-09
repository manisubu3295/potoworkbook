/** Money helpers. All arithmetic is done in integer paise to avoid float drift. */

export const toPaise = (rupees: number): number => Math.round((rupees + Number.EPSILON) * 100);
export const fromPaise = (paise: number): number => paise / 100;

/** Round to 2 decimals (half away from zero). */
export function round2(n: number): number {
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(n) * 100 + 1e-9)) / 100;
}

export function sum(values: Array<number | null | undefined>): number {
  return fromPaise(values.reduce<number>((acc, v) => acc + (v == null || isNaN(v) ? 0 : toPaise(v)), 0));
}

export function approxEqual(a: number, b: number, tolerance: number): boolean {
  return Math.abs(round2(a) - round2(b)) <= tolerance + 1e-9;
}

/** Parse an Indian-formatted amount such as "1,23,456.50", "Rs. 450/-", "₹ 12,000" or "(120.00)". */
export function parseAmount(text: string | null | undefined): number | null {
  if (text == null) return null;
  let s = String(text).trim();
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/rs\.?|inr|₹|\/-|\(|\)|\s/gi, '').replace(/,/g, '');
  s = s.replace(/^-/, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = parseFloat(s);
  if (isNaN(n)) return null;
  return negative ? -n : n;
}

/** Format with Indian digit grouping: 1234567.5 -> "12,34,567.50". */
export function formatINR(n: number | null | undefined, withSymbol = false): string {
  if (n == null || isNaN(n)) return '';
  const negative = n < 0;
  const fixed = Math.abs(round2(n)).toFixed(2);
  const [intPart, dec] = fixed.split('.');
  let grouped: string;
  if (intPart.length <= 3) grouped = intPart;
  else {
    const last3 = intPart.slice(-3);
    const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${rest},${last3}`;
  }
  return `${negative ? '-' : ''}${withSymbol ? '₹ ' : ''}${grouped}.${dec}`;
}
