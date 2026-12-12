/* Small HTTP load-testing helpers (Node 20+, no extra packages). */
const BASE = process.env.LOAD_API || 'http://127.0.0.1:4100';

async function req(method, path, { token, body, headers = {}, raw = false, timeoutMs = 30_000 } = {}) {
  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload = body;
  if (body && !(body instanceof FormData) && typeof body !== 'string') {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  try {
    const r = await fetch(BASE + path, { method, headers: h, body: payload, signal: ctrl.signal });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    if (!raw && (r.headers.get('content-type') || '').includes('json')) {
      try { json = JSON.parse(buf.toString('utf8')); } catch { /* ignore */ }
    }
    return { status: r.status, ms: performance.now() - t0, json, bytes: buf.length, buf, headers: r.headers };
  } catch (e) {
    return { status: e.name === 'AbortError' ? 'TIMEOUT' : 'NETERR', ms: performance.now() - t0, error: e.message, json: null, bytes: 0 };
  } finally {
    clearTimeout(timer);
  }
}

class Stats {
  constructor(name) { this.name = name; this.lat = []; this.codes = {}; this.bytes = 0; this.t0 = performance.now(); this.samples = []; }
  add(r, label) {
    this.lat.push(r.ms);
    this.codes[r.status] = (this.codes[r.status] || 0) + 1;
    this.bytes += r.bytes || 0;
    const bad = typeof r.status !== 'number' || r.status >= 500;
    if (bad && this.samples.length < 5) this.samples.push(`${label ?? ''} ${r.status} ${r.error ?? JSON.stringify(r.json)?.slice(0, 200)}`);
  }
  pct(p) { const s = [...this.lat].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0; }
  summary() {
    const secs = (performance.now() - this.t0) / 1000;
    const n = this.lat.length;
    const errors = Object.entries(this.codes).filter(([c]) => isNaN(+c) || +c >= 500).reduce((a, [, v]) => a + v, 0);
    return {
      test: this.name, requests: n, seconds: +secs.toFixed(1), rps: +(n / secs).toFixed(1),
      p50: +this.pct(50).toFixed(0), p95: +this.pct(95).toFixed(0), p99: +this.pct(99).toFixed(0), max: +Math.max(0, ...this.lat).toFixed(0),
      codes: this.codes, serverErrors: errors, errorRate: n ? +((errors / n) * 100).toFixed(2) : 0, mb: +(this.bytes / 1e6).toFixed(1), samples: this.samples,
    };
  }
}

/** Run `users` virtual users for `seconds`, each looping `step(vu, i)` which returns { r, label }. */
async function runFor({ name, users, seconds, step, thinkMs = 0 }) {
  const stats = new Stats(name);
  const until = performance.now() + seconds * 1000;
  await Promise.all(Array.from({ length: users }, async (_, vu) => {
    let i = 0;
    while (performance.now() < until) {
      const out = await step(vu, i++);
      if (out) stats.add(out.r, out.label);
      if (thinkMs) await new Promise((res) => setTimeout(res, Math.random() * thinkMs));
    }
  }));
  return stats.summary();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

module.exports = { BASE, req, Stats, runFor, sleep, pick };
