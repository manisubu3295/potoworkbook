/*
 * Production-readiness test runner. Point it ONLY at the separate load-test API (pow_load database):
 *   node scripts/load/setup-db.js                 # fresh pow_load database
 *   (start an API on :4100 and a worker with DATABASE_URL=.../pow_load, REDIS_URL=redis://127.0.0.1:6391/1)
 *   node scripts/load/run.js setup|concurrency|ratelimit|abuse|load|stress|volume|chaos|all
 * Results go to scripts/load/results/<test>.json.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { BASE, req, runFor, sleep, pick, Stats } = require('./lib');

const apiDir = path.resolve(__dirname, '../../apps/api');
require(require.resolve('dotenv', { paths: [apiDir] })).config({ path: path.join(apiDir, '.env') });
const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [apiDir] }));
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = '/' + (process.env.LOAD_DB_NAME || 'pow_load');
if (!/^\/pow_(load|stress|chaos)/.test(dbUrl.pathname)) throw new Error('refusing: not a load-test database');
const prisma = new PrismaClient({ datasources: { db: { url: dbUrl.toString() } } });

const STATE = path.join(__dirname, 'results', 'state.json');
const RESULTS = path.join(__dirname, 'results');
fs.mkdirSync(RESULTS, { recursive: true });
const save = (name, data) => { fs.writeFileSync(path.join(RESULTS, `${name}.json`), JSON.stringify(data, null, 2)); return data; };
const state = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const PASSWORD = 'LoadUser!2026x';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const checks = [];
function check(name, ok, detail) { checks.push({ name, ok: !!ok, detail }); log(ok ? 'PASS' : 'FAIL', name, detail ?? ''); }

async function login(email, password = PASSWORD) {
  const r = await req('POST', '/auth/login', { body: { email, password } });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.token;
}

// ---------------------------------------------------------------- setup: sites, 10 admins, 10 staff, 2 viewers
async function setup() {
  const su = await login('superadmin@load.local', 'LoadAdmin!2026');
  const entity = (await req('GET', '/entities', { token: su })).json[0];
  const districts = (await req('GET', '/districts', { token: su })).json;
  const kk = districts.find((d) => d.code === 'KK');
  const md = districts.find((d) => d.code === 'MD');
  const sites = [];
  for (const [i, code] of ['LA', 'LB', 'LC', 'LD', 'LE'].entries()) {
    const r = await req('POST', '/sites', { token: su, body: { name: `Load Site ${code}`, districtId: kk.id, code, address: `${i + 1} Test Road, Nagercoil` } });
    if (r.status !== 201) throw new Error(`site: ${r.status} ${JSON.stringify(r.json)}`);
    sites.push(r.json);
  }
  const mk = async (role, n, districtIds) =>
    Promise.all(Array.from({ length: n }, async (_, i) => {
      const email = `${role.toLowerCase()}${i + 1}@load.local`;
      const r = await req('POST', '/users', { token: su, body: { email, name: `Load ${role} ${i + 1}`, role, password: PASSWORD, districtIds } });
      if (r.status !== 201) throw new Error(`user ${email}: ${r.status} ${JSON.stringify(r.json)}`);
      return { id: r.json.id, email, role };
    }));
  const admins = await mk('ADMIN', 10, [kk.id]);
  const staff = await mk('STAFF', 10, [kk.id]);
  const viewers = await mk('VIEWER', 2, [kk.id]);
  const outsider = (await mk('STAFF', 1, [md.id]).catch(() => []))[0];
  // all sign in at the same moment (rate limit is per address for sign-in: 10 per minute, so in two waves)
  const everyone = [...admins, ...staff, ...viewers];
  const tokens = {};
  for (let i = 0; i < everyone.length; i += 8) {
    await Promise.all(everyone.slice(i, i + 8).map(async (u) => { tokens[u.email] = await login(u.email); }));
    if (i + 8 < everyone.length) await sleep(61_000);
  }
  const st = { entityId: entity.id, districtId: kk.id, otherDistrictId: md.id, sites, admins, staff, viewers, su, tokens, outsider };
  fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
  check('setup: 10 admins, 10 staff, 2 viewers created and signed in', Object.keys(tokens).length === 22);
  return st;
}

// ---------------------------------------------------------------- fixtures straight into the load database
const LINES = [
  { description: 'Cement OPC 53', unit: 'BAG', qty: 100, rate: 380, gstRate: 28, amount: 38000 },
  { description: 'TMT bar 12 mm', unit: 'KG', qty: 500, rate: 62, gstRate: 18, amount: 31000 },
];
async function makeBill(st, siteId, createdById, extra = {}) {
  const sha = `load${Date.now()}${Math.random()}`;
  const file = await prisma.sourceFile.create({ data: { originalName: 'bill.pdf', mime: 'application/pdf', size: 1, sha256: sha, storageKey: `load/${sha}.pdf`, pageCount: 1, entityId: st.entityId, districtId: st.districtId, siteId, uploadedById: createdById, status: 'DONE', kind: 'BILL' } });
  const header = { vendorName: 'Load Hardwares', vendorAddress: '1 Market Road', vendorGstin: '33ABCDE1234F1Z5', billNo: `B${Math.floor(Math.random() * 1e9)}`, billDate: '2026-12-01' };
  const data = { header, lines: LINES, charges: [], printed: { grandTotal: 82220 }, pages: [1], supplyType: 'INTRA', overrides: {} };
  return prisma.bill.create({
    data: { fileId: file.id, kind: 'BILL', pages: [1], status: 'REVIEWED', path: 'RULES', extraction: data, data, entityId: st.entityId, districtId: st.districtId, siteId, vendorName: header.vendorName, vendorGstin: header.vendorGstin, billNo: header.billNo, billDate: new Date(header.billDate), grandTotal: 82220, orderType: 'PO', createdById, reviewedAt: new Date(), noQuotationReason: 'Load test: single shop near site', ...extra },
  });
}

// ---------------------------------------------------------------- concurrency
async function concurrency() {
  const st = state();
  const tok = (u) => st.tokens[u.email];
  const site = st.sites[0];

  // 1. double-click: 20 "create PO" at once on the same bill -> exactly one order
  const b = await makeBill(st, site.id, st.staff[0].id);
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => req('POST', '/orders/from-bill', { token: tok(st.staff[i % 10]), body: { billId: b.id } })));
  const created = rs.filter((r) => r.status === 201).length;
  const orders = await prisma.order.count({ where: { billId: b.id } });
  check('20 simultaneous "create PO" on one bill make exactly one order', created === 1 && orders === 1, { created, ordersInDb: orders, codes: rs.map((r) => r.status) });

  // 2. 60 bills -> 60 orders by 10 staff at once -> submit -> 10 admins approve at once: numbers unique and gap-free
  const code = String.fromCharCode(65 + Math.floor(Math.random() * 26), 65 + Math.floor(Math.random() * 26), 65 + Math.floor(Math.random() * 26));
  const ns = await req('POST', '/sites', { token: st.su, body: { name: `Load Site ${code} ${Date.now()}`, districtId: st.districtId, code } });
  if (ns.status !== 201) throw new Error('site ' + JSON.stringify(ns.json));
  const site2 = ns.json;
  const bills = await Promise.all(Array.from({ length: 60 }, (_, i) => makeBill(st, site2.id, st.staff[i % 10].id)));
  const mk = await Promise.all(bills.map((bb, i) => req('POST', '/orders/from-bill', { token: tok(st.staff[i % 10]), body: { billId: bb.id } })));
  const ids = mk.filter((r) => r.status === 201).map((r) => r.json.id);
  const sub = await Promise.all(ids.map((id, i) => req('POST', `/orders/${id}/submit`, { token: tok(st.staff[i % 10]) })));
  const ap = await Promise.all(ids.map((id, i) => req('POST', `/orders/${id}/approve`, { token: tok(st.admins[i % 10]) })));
  const nums = await prisma.order.findMany({ where: { id: { in: ids } }, select: { number: true, numberSeq: true, content: true } });
  const seqs = nums.map((n) => n.numberSeq).sort((a, b) => a - b);
  const indents = nums.map((n) => n.content.indentNo);
  check('60 orders created at once by 10 staff', ids.length === 60, { codes: count(mk) });
  check('60 orders submitted at once', sub.every((r) => r.status < 300), count(sub));
  check('60 approvals at once by 10 admins: all approved', ap.every((r) => r.status < 300), count(ap));
  check('PO numbers unique and gap-free (1..60) for the site', JSON.stringify(seqs) === JSON.stringify(Array.from({ length: 60 }, (_, i) => i + 1)) && new Set(nums.map((n) => n.number)).size === 60, { first: nums[0]?.number, seqs: seqs.slice(0, 5) });
  check('indent numbers unique', new Set(indents).size === indents.length, { sample: indents.slice(0, 3) });

  // 3. ten admins approve the same order at once -> one approval, one number
  const b3 = await makeBill(st, site2.id, st.staff[0].id);
  const o3 = await req('POST', '/orders/from-bill', { token: tok(st.staff[0]), body: { billId: b3.id } });
  await req('POST', `/orders/${o3.json.id}/submit`, { token: tok(st.staff[0]) });
  const ap3 = await Promise.all(st.admins.map((a) => req('POST', `/orders/${o3.json.id}/approve`, { token: tok(a) })));
  const issued = await prisma.issuedNumber.count({ where: { orderId: o3.json.id } });
  const wb = await prisma.workbookEntry.count({ where: { orderId: o3.json.id } });
  check('10 admins approve one order at once: one approval, one number, workbook rows once', ap3.filter((r) => r.status < 300).length === 1 && issued === 1 && wb === LINES.length, { codes: count(ap3), issued, workbookRows: wb });

  // 4. estimates (quotation numbers) made at once on different bills of one site -> unique numbers
  const site3 = st.sites[2];
  const eb = await Promise.all(Array.from({ length: 20 }, (_, i) => makeBill(st, site3.id, st.staff[i % 10].id, { noQuotationReason: null })));
  const es = await Promise.all(eb.map((bb, i) => req('POST', `/purchases/${bb.id}/estimate`, { token: tok(st.staff[i % 10]), body: {} })));
  const estNums = es.filter((r) => r.status === 201).map((r) => r.json.number);
  check('20 estimates at once: all made, numbers unique', estNums.length === 20 && new Set(estNums).size === 20, { codes: count(es), sample: estNums.slice(0, 2) });

  // 5. stock: 30 issues of 50 bags at once against 100 bags in stock -> never below zero
  const stockSite = site2; // has 61 approved orders x 100 bags cement = 6100 bags
  const stock0 = (await req('GET', `/stock?siteId=${stockSite.id}`, { token: tok(st.staff[0]) })).json;
  const cement = (stock0.rows ?? stock0).find((r) => /cement/i.test(r.item));
  const avail = cement?.closing ?? 0;
  const per = Math.ceil(avail / 10); // 30 requests of a tenth each: only 10 may succeed
  const iss = await Promise.all(Array.from({ length: 30 }, (_, i) => req('POST', '/stock/issues', { token: tok(st.staff[i % 10]), body: { siteId: stockSite.id, issuedTo: `Mason ${i}`, lines: [{ key: cement.key, qty: per }] } })));
  const stock1 = (await req('GET', `/stock?siteId=${stockSite.id}`, { token: tok(st.staff[0]) })).json;
  const after = (stock1.rows ?? stock1).find((r) => r.key === cement.key)?.closing;
  check('30 stock issues at once never take stock below zero', after >= 0 && iss.filter((r) => r.status < 300).length <= Math.floor(avail / per), { available: avail, eachIssue: per, succeeded: iss.filter((r) => r.status < 300).length, closingAfter: after, codes: count(iss) });

  // 6. 22 users read their dashboards at the same moment
  const all = [...st.admins, ...st.staff, ...st.viewers];
  const dash = await Promise.all(all.map((u) => req('GET', '/dashboard', { token: tok(u) })));
  check('22 users open the dashboard at the same moment', dash.every((r) => r.status === 200), count(dash));

  // 7. two admins edit the same draft at once -> no 500, last write wins or conflict
  const b7 = await makeBill(st, site.id, st.staff[1].id);
  const o7 = await req('POST', '/orders/from-bill', { token: tok(st.admins[0]), body: { billId: b7.id } });
  const g7 = await req('GET', `/orders/${o7.json.id}`, { token: tok(st.admins[0]) });
  const ed = await Promise.all(st.admins.slice(0, 5).map((a, i) => req('PUT', `/orders/${o7.json.id}`, { token: tok(a), body: { content: { ...g7.json.content, notes: `edit ${i}` } } })));
  check('5 admins save the same draft at once: no server error', ed.every((r) => typeof r.status === 'number' && r.status < 500), count(ed));

  return save('concurrency', { checks: checks.slice() });
}
const count = (rs) => rs.reduce((a, r) => ((a[r.status] = (a[r.status] || 0) + 1), a), {});

// ---------------------------------------------------------------- rate limits
async function ratelimit() {
  const st = state();
  // sign-in: 10 per minute per address
  const codes = [];
  for (let i = 0; i < 14; i++) codes.push((await req('POST', '/auth/login', { body: { email: 'nobody@load.local', password: 'x' } })).status);
  check('sign-in limited per address (429 after 10 a minute)', codes.slice(0, 10).every((c) => c === 401) && codes.slice(10).every((c) => c === 429), codes);
  const r429 = await req('POST', '/auth/login', { body: { email: 'nobody@load.local', password: 'x' } });
  check('429 answer has a readable message and Retry-After', r429.status === 429 && !!(r429.headers.get('retry-after') || r429.headers.get('retry-after-default')), { body: r429.json, retryAfter: r429.headers.get('retry-after') ?? r429.headers.get('retry-after-default') });

  // per-user API limit: one user floods, another user from the same address is not affected
  const flood = st.tokens[st.viewers[0].email];
  const calm = st.tokens[st.viewers[1].email];
  const limit = Number(process.env.RATE_LIMIT_PER_MINUTE || 600);
  const fc = {};
  for (let i = 0; i < limit + 40; i += 40) {
    const rs = await Promise.all(Array.from({ length: 40 }, () => req('GET', '/auth/me', { token: flood })));
    rs.forEach((r) => (fc[r.status] = (fc[r.status] || 0) + 1));
  }
  const other = await req('GET', '/auth/me', { token: calm });
  check(`one user over ${limit}/min gets 429`, (fc[429] ?? 0) > 0 && (fc[200] ?? 0) <= limit, fc);
  check('another user on the same address is not blocked', other.status === 200, other.status);
  const health = await req('GET', '/health');
  check('health check is never rate limited', health.status === 200, health.status);

  // made-up tokens cannot dodge the address limit
  const fake = await Promise.all(Array.from({ length: 5 }, (_, i) => req('GET', '/auth/me', { token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: 'x' + i })).toString('base64url')}.bad` })));
  check('forged tokens are refused (401) and counted per address', fake.every((r) => r.status === 401 || r.status === 429), count(fake));

  // account lockout after 5 wrong passwords (from a fresh address window: wait a minute first)
  log('waiting 61 s for the sign-in window to reset ...');
  await sleep(61_000);
  const victim = st.staff[9];
  const lock = [];
  for (let i = 0; i < 6; i++) lock.push((await req('POST', '/auth/login', { body: { email: victim.email, password: 'wrong-password' } })).json?.message);
  const right = await req('POST', '/auth/login', { body: { email: victim.email, password: PASSWORD } });
  check('account locks after 5 wrong passwords, even with the right one after', right.status === 401 && /lock/i.test(right.json?.message ?? ''), { last: right.json?.message });
  // unlock for later tests
  await req('PATCH', `/users/${victim.id}`, { token: st.su, body: { unlock: true } });
  return save('ratelimit', { checks: checks.slice() });
}

// ---------------------------------------------------------------- bad input must never give a 500
async function abuse() {
  const st = state();
  const t = st.tokens[st.admins[0].email];
  const staffT = st.tokens[st.staff[0].email];
  let outsiderT = null;
  {
    const email = 'outsider@load.local';
    await req('POST', '/users', { token: st.su, body: { email, name: 'Other district staff', role: 'STAFF', password: PASSWORD, districtIds: [st.otherDistrictId] } });
    outsiderT = await login(email).catch(() => null);
  }
  const cases = [
    ['POST', '/auth/login', { body: 'not json', headers: { 'content-type': 'application/json' } }],
    ['POST', '/auth/login', { body: { email: { $ne: '' }, password: { $gt: '' } } }],
    ['POST', '/auth/login', { body: { email: "' OR 1=1 --@x.com", password: "' OR '1'='1" } }],
    ['POST', '/auth/login', { body: { email: 'a@b.c', password: 'x'.repeat(100_000) } }],
    ['POST', '/orders/from-bill', { token: t, body: {} }],
    ['POST', '/orders/from-bill', { token: t, body: { billId: null } }],
    ['POST', '/orders/from-bill', { token: t, body: { billId: { a: 1 } } }],
    ['POST', '/orders/from-bill', { token: t, body: { billId: 'x'.repeat(5000) } }],
    ['GET', '/orders/does-not-exist', { token: t }],
    ['GET', '/orders?page=-1', { token: t }],
    ['GET', '/orders?page=abc&from=notadate&to=2026-99-99', { token: t }],
    ['GET', '/orders?page=999999999', { token: t }],
    ['GET', '/bills?page=0&pageSize=100000', { token: t }],
    ['GET', `/search?q=${encodeURIComponent("%' OR 1=1 --")}`, { token: t }],
    ['GET', `/search?q=${'a'.repeat(5000)}`, { token: t }],
    ['GET', '/stock?siteId=', { token: t }],
    ['GET', '/stock?siteId=nope', { token: t }],
    ['GET', '/workbook?from=2026-13-45', { token: t }],
    ['POST', '/sites', { token: t, body: { name: '', districtId: st.districtId } }],
    ['POST', '/sites', { token: t, body: { name: 'x'.repeat(10_000), districtId: st.districtId } }],
    ['POST', '/sites', { token: t, body: { name: 'Bad district', districtId: 'nope' } }],
    ['POST', '/sites', { token: t, body: { name: `Load Site LA`, districtId: st.districtId } }],
    ['POST', '/stock/issues', { token: staffT, body: { siteId: st.sites[0].id, lines: 'x' } }],
    ['POST', '/stock/issues', { token: staffT, body: { siteId: st.sites[0].id, lines: [{ key: 'x', qty: -5 }] } }],
    ['POST', '/stock/issues', { token: staffT, body: { siteId: st.sites[0].id, lines: [{ key: 'x', qty: 'NaN' }] } }],
    ['POST', '/stock/issues', { token: staffT, body: { siteId: st.sites[0].id, date: '9999-12-31', lines: [{ key: 'x', qty: 1 }] } }],
    ['POST', '/users', { token: st.su, body: {} }],
    ['POST', '/users', { token: st.su, body: { email: 'weak@load.local', name: 'W', role: 'ADMIN', password: '1' } }],
    ['POST', '/users', { token: st.su, body: { email: 'admin1@load.local', name: 'Dup', role: 'ADMIN', password: PASSWORD } }],
    ['POST', '/users', { token: st.su, body: { email: 'badrole@load.local', name: 'R', role: 'GOD', password: PASSWORD } }],
    ['PATCH', '/users/nope', { token: st.su, body: { name: 'x' } }],
    ['POST', '/vendors', { token: t, body: { name: '' } }],
    ['POST', '/vendors', { token: t, body: { name: 'V', gstin: 'not-a-gstin' } }],
    ['POST', '/orders/nope/approve', { token: t }],
    ['POST', '/orders/nope/submit', { token: t }],
    ['PUT', '/orders/nope', { token: t, body: { content: null } }],
    ['GET', '/files/nope/download', { token: t }],
    ['GET', '/files/signed/garbage', {}],
    ['GET', '/exports/nope', { token: t }],
    ['GET', '/reports/nope', { token: t }],
    ['POST', '/files', { token: t, body: new FormData() }],
    ['GET', '/auth/me', { token: 'garbage' }],
    ['GET', '/auth/me', { headers: { cookie: 'pow_session=%E0%A4%A' } }],
    ['GET', '/%', { token: t }],
  ];
  const results = [];
  for (const [m, p, o] of cases) {
    const r = await req(m, p, o);
    results.push({ m, p: p.slice(0, 80), status: r.status, msg: r.json?.message?.toString().slice(0, 100) });
  }
  // a 6 MB JSON body (limit 5 MB) and an upload over the size limit
  const big = await req('POST', '/sites', { token: t, body: { name: 'Big', districtId: st.districtId, address: 'x'.repeat(6 * 1024 * 1024) } });
  results.push({ m: 'POST', p: '/sites (6 MB body)', status: big.status });
  const fd = new FormData();
  ['entityId', 'districtId', 'siteId'].forEach((k) => fd.append(k, { entityId: st.entityId, districtId: st.districtId, siteId: st.sites[0].id }[k]));
  fd.append('files', new Blob([Buffer.alloc(60 * 1024 * 1024, 1)], { type: 'application/pdf' }), 'huge.pdf');
  const huge = await req('POST', '/files', { token: t, body: fd, timeoutMs: 120_000 });
  results.push({ m: 'POST', p: '/files (60 MB file)', status: huge.status, msg: huge.json?.message });
  const fd2 = new FormData();
  ['entityId', 'districtId', 'siteId'].forEach((k) => fd2.append(k, { entityId: st.entityId, districtId: st.districtId, siteId: st.sites[0].id }[k]));
  fd2.append('files', new Blob([Buffer.from('MZ\x90\x00 not a pdf')], { type: 'application/x-msdownload' }), 'virus.exe');
  results.push({ m: 'POST', p: '/files (.exe)', status: (await req('POST', '/files', { token: t, body: fd2 })).status });
  const fd3 = new FormData();
  ['entityId', 'districtId', 'siteId'].forEach((k) => fd3.append(k, { entityId: st.entityId, districtId: st.districtId, siteId: st.sites[0].id }[k]));
  for (let i = 0; i < 25; i++) fd3.append('files', new Blob([Buffer.from(`%PDF-1.4 tiny ${i}`)], { type: 'application/pdf' }), `f${i}.pdf`);
  results.push({ m: 'POST', p: '/files (25 files, max 20)', status: (await req('POST', '/files', { token: t, body: fd3 })).status });
  // access control: another district's staff and a viewer
  if (outsiderT) {
    results.push({ m: 'GET', p: '/stock (other district)', status: (await req('GET', `/stock?siteId=${st.sites[0].id}`, { token: outsiderT })).status, expect: 403 });
  }
  results.push({ m: 'POST', p: '/vendors (viewer)', status: (await req('POST', '/vendors', { token: st.tokens[st.viewers[0].email], body: { name: 'X' } })).status, expect: 403 });

  const fivexx = results.filter((r) => typeof r.status !== 'number' || r.status >= 500);
  check(`${results.length} malformed / hostile requests: no server error`, fivexx.length === 0, fivexx);
  const acl = results.filter((r) => r.expect);
  check('access control holds (other district, viewer)', acl.every((r) => r.status === r.expect), acl);
  check('6 MB JSON body refused with 413', big.status === 413, big.status);
  check('60 MB upload refused with 413 (not 500)', huge.status === 413, huge.status);
  return save('abuse', { checks: checks.slice(), results });
}

// ---------------------------------------------------------------- load: realistic mixed traffic of 22 users
function readMix(st, t, vu) {
  const site = st.sites[vu % st.sites.length];
  return pick([
    ['/auth/me'], ['/dashboard'], ['/districts'], [`/sites?districtId=${st.districtId}`], ['/orders'], ['/orders?type=PO'],
    [`/bills?siteId=${site.id}`], [`/stock?siteId=${site.id}`], [`/workbook?siteId=${site.id}`], ['/vendors'], ['/notifications/unread-count'],
    [`/workspace/sites`], ['/extraction/status'], [`/search?q=cement`], ['/units'], ['/tax-rates'],
  ])[0];
}
async function load(seconds = Number(process.env.LOAD_SECONDS || 90)) {
  const st = state();
  const users = [...st.admins, ...st.staff, ...st.viewers];
  // writers: each staff makes an order from a bill and an admin approves it, now and then
  const site = st.sites[3];
  const pool = await Promise.all(Array.from({ length: 80 }, (_, i) => makeBill(st, site.id, st.staff[i % 10].id)));
  let next = 0;
  const res = await runFor({
    name: `load: ${users.length} users, mixed reads + writes, ${seconds}s`, users: users.length, seconds, thinkMs: 1500,
    step: async (vu) => {
      const u = users[vu];
      const t = st.tokens[u.email];
      if (u.role === 'STAFF' && Math.random() < 0.15 && next < pool.length) {
        const b = pool[next++];
        const o = await req('POST', '/orders/from-bill', { token: t, body: { billId: b.id } });
        if (o.status === 201) {
          await req('POST', `/orders/${o.json.id}/submit`, { token: t });
          const a = pick(st.admins);
          return { r: await req('POST', `/orders/${o.json.id}/approve`, { token: st.tokens[a.email] }), label: 'approve' };
        }
        return { r: o, label: 'from-bill' };
      }
      const p = readMix(st, t, vu);
      return { r: await req('GET', p, { token: t }), label: p };
    },
  });
  check('load: no server errors', res.serverErrors === 0, res);
  check('load: p95 under 1 s', res.p95 < 1000, { p95: res.p95, p99: res.p99 });
  return save('load', res);
}

// ---------------------------------------------------------------- stress: ramp until it bends (needs RATE_LIMIT_PER_MINUTE high on the server)
async function stress() {
  const st = state();
  const users = [...st.admins, ...st.staff, ...st.viewers];
  const steps = (process.env.STRESS_STEPS || '25,50,100,200,400').split(',').map(Number);
  const out = [];
  for (const n of steps) {
    const res = await runFor({
      name: `stress: ${n} parallel clients, no pause, 30s`, users: n, seconds: Number(process.env.STRESS_SECONDS || 30),
      step: async (vu) => { const u = users[vu % users.length]; const p = readMix(st, null, vu); return { r: await req('GET', p, { token: st.tokens[u.email], timeoutMs: 60_000 }), label: p }; },
    });
    out.push(res);
    log(JSON.stringify({ n, rps: res.rps, p95: res.p95, p99: res.p99, err: res.errorRate, codes: res.codes }));
    const h = await req('GET', '/health');
    check(`stress ${n}: API still healthy afterwards`, h.status === 200, h.status);
  }
  check('stress: no server errors at any step', out.every((r) => r.serverErrors === 0), out.map((r) => ({ n: r.test, err: r.serverErrors, samples: r.samples })));
  return save('stress', out);
}

// ---------------------------------------------------------------- volume: a year+ of data, then time the heavy pages
async function seedVolume() {
  const st = state();
  const N_BILLS = Number(process.env.VOL_BILLS || 25_000);
  const N_ORDERS = Number(process.env.VOL_ORDERS || 8_000);
  const already = await prisma.bill.count({ where: { billNo: { startsWith: 'V' } } });
  if (already >= N_BILLS) return log('volume data already there');
  log(`seeding ${N_BILLS} bills, ${N_ORDERS} orders, ${N_ORDERS * 3} workbook rows, 10000 stock issues ...`);
  const site = st.sites[4];
  const data = { header: { vendorName: 'Volume Traders' }, lines: LINES, charges: [], printed: { grandTotal: 82220 } };
  for (let i = 0; i < N_BILLS; i += 2000) {
    const n = Math.min(2000, N_BILLS - i);
    const files = Array.from({ length: n }, (_, k) => ({ id: `vf${i + k}`, originalName: `bill ${i + k}.pdf`, mime: 'application/pdf', size: 1000, sha256: `vol${i + k}`, storageKey: `vol/${i + k}.pdf`, entityId: st.entityId, districtId: st.districtId, siteId: st.sites[(i + k) % 5].id, uploadedById: st.staff[k % 10].id, status: 'DONE', kind: 'BILL' }));
    await prisma.sourceFile.createMany({ data: files });
    await prisma.bill.createMany({ data: files.map((f, k) => ({ id: `vb${i + k}`, fileId: f.id, kind: 'BILL', pages: [1], status: (i + k) % 3 ? 'REVIEWED' : 'PO_CREATED', path: 'RULES', data, entityId: st.entityId, districtId: st.districtId, siteId: f.siteId, vendorName: `Volume Traders ${(i + k) % 300}`, vendorGstin: '33ABCDE1234F1Z5', billNo: `V${i + k}`, billDate: new Date(Date.UTC(2025, 3, 1) + ((i + k) % 600) * 86400000), grandTotal: 1000 + ((i + k) % 90000), orderType: 'PO', createdById: f.uploadedById })) });
  }
  for (let i = 0; i < N_ORDERS; i += 1000) {
    const n = Math.min(1000, N_ORDERS - i);
    const orders = Array.from({ length: n }, (_, k) => {
      const j = i + k;
      return { id: `vo${j}`, type: 'PO', status: 'APPROVED', number: `AVKK/V${j}/26-27`, numberSeq: 100000 + j, entityId: st.entityId, districtId: st.districtId, siteId: site.id, billId: `vb${j}`, docDate: new Date(Date.UTC(2025, 3, 1) + (j % 600) * 86400000), content: { title: 'PURCHASE ORDER', vendor: { name: `Volume Traders ${j % 300}` }, lines: LINES, charges: [] }, taxable: 69000, totalTax: 13220, grandTotal: 82220, createdById: st.staff[j % 10].id, approvedAt: new Date() };
    });
    await prisma.order.createMany({ data: orders });
    await prisma.workbookEntry.createMany({ data: orders.flatMap((o, k) => [0, 1, 2].map((x) => ({ orderId: o.id, date: o.docDate, entityId: st.entityId, districtId: st.districtId, siteId: site.id, vendorName: o.content.vendor.name, billNo: `V${i + k}`, poNumber: o.number, item: ['Cement OPC 53', 'TMT bar 12 mm', 'River sand'][x], unit: ['BAG', 'KG', 'UNIT'][x], qty: 10 + x, rate: 100, gstRate: 18, taxable: 1000, gstAmount: 180, total: 1180 }))) });
  }
  await prisma.stockIssue.createMany({ data: Array.from({ length: 10_000 }, (_, k) => ({ entityId: st.entityId, districtId: st.districtId, siteId: site.id, date: new Date(Date.UTC(2025, 3, 1) + (k % 600) * 86400000), item: 'Cement OPC 53', itemKey: 'cement opc 53|bag', unit: 'BAG', qty: 1, issuedTo: `Mason ${k % 40}`, createdById: st.staff[k % 10].id })) });
  await prisma.auditLog.createMany({ data: Array.from({ length: 50_000 }, (_, k) => ({ userId: st.staff[k % 10].id, action: 'VIEW', entityType: 'Order', entityId: `vo${k % N_ORDERS}`, at: new Date(Date.now() - k * 60000) })) }).catch((e) => log('audit seed skipped:', e.message.split('\n').pop()));
  log('volume data seeded');
}
async function volume() {
  await seedVolume();
  const st = state();
  const t = st.tokens[st.admins[0].email];
  const su = st.su;
  const vsite = st.sites[4];
  const pages = [
    ['/orders', t], ['/orders?page=50', t], ['/orders?type=PO&from=2025-04-01&to=2026-12-31', t], [`/bills?siteId=${vsite.id}`, t], ['/bills?page=200', t],
    [`/workbook?siteId=${vsite.id}`, t], ['/workbook/totals', t], [`/stock?siteId=${vsite.id}`, t], 
    ['/dashboard', t], ['/search?q=Volume', t], ['/vendors', t], ['/audit', su], ['/extraction/stats', t], ['/workspace/sites', t],
    [`/workbook/export.xlsx?siteId=${vsite.id}`, t], [`/stock/export.xlsx?siteId=${vsite.id}`, t], [`/stock/details.xlsx?siteId=${vsite.id}`, t],
  ];
  const results = [];
  for (const [p, tk] of pages) {
    const r = await req('GET', p, { token: tk, raw: p.includes('.xlsx'), timeoutMs: 120_000 });
    results.push({ page: p, status: r.status, ms: Math.round(r.ms), kb: Math.round(r.bytes / 1024) });
    log(r.status, Math.round(r.ms) + 'ms', Math.round(r.bytes / 1024) + 'KB', p);
  }
  // the same heavy pages, 20 users at once
  const conc = await runFor({ name: 'volume: 20 users on the big lists at once, 30s', users: 20, seconds: 30, step: async (vu) => { const [p, tk] = pick(pages.slice(0, 15)); return { r: await req('GET', p, { token: tk, timeoutMs: 60_000 }), label: p }; } });
  check('volume: every page answers', results.every((r) => r.status === 200), results.filter((r) => r.status !== 200));
  check('volume: lists answer under 2 s with 25k bills / 8k orders / 24k workbook rows', results.filter((r) => !r.page.includes('.xlsx')).every((r) => r.ms < 2000), results.filter((r) => r.ms >= 2000));
  check('volume: lists are paged (no response over 2 MB)', results.filter((r) => !r.page.includes('.xlsx')).every((r) => r.kb < 2048), results.filter((r) => r.kb >= 2048));
  check('volume: 20 users on big lists, no server error', conc.serverErrors === 0, conc);
  return save('volume', { results, concurrent: conc });
}

// ---------------------------------------------------------------- chaos: break Redis, Postgres, the extractor under load
function docker(cmd) { try { return execSync(`docker ${cmd}`, { stdio: 'pipe' }).toString().trim(); } catch (e) { return 'ERR ' + e.message; } }
async function waitHealthy(maxS = 90) {
  for (let i = 0; i < maxS; i++) { const h = await req('GET', '/health', { timeoutMs: 3000 }); if (h.status === 200) return i; await sleep(1000); }
  return -1;
}
async function chaos() {
  const st = state();
  const users = [...st.admins, ...st.staff];
  const container = (name) => docker(`ps -a --filter name=${name} --format {{.Names}}`).split('\n')[0];
  const pg = container('postgres'), redis = container('redis'), extractor = container('extractor');
  const bg = (seconds) => runFor({ name: 'background', users: 10, seconds, thinkMs: 300, step: async (vu) => { const u = users[vu]; const p = readMix(st, null, vu); return { r: await req('GET', p, { token: st.tokens[u.email], timeoutMs: 15_000 }), label: p }; } });
  const upload = async (t) => {
    const fd = new FormData();
    fd.append('entityId', st.entityId); fd.append('districtId', st.districtId); fd.append('siteId', st.sites[0].id);
    fd.append('files', new Blob([Buffer.from(`%PDF-1.4\n% chaos ${Date.now()} ${Math.random()}\n`)], { type: 'application/pdf' }), 'chaos.pdf');
    return req('POST', '/files', { token: t, body: fd });
  };
  const t = st.tokens[st.staff[0].email];
  const out = {};

  // A. Redis down: reads keep working, uploads are kept and read once Redis is back
  log('chaos A: stopping Redis under load');
  const loadA = bg(40);
  await sleep(5000);
  docker(`stop ${redis}`);
  await sleep(3000);
  const upDuring = await upload(t);
  const readDuring = await req('GET', '/orders', { token: t });
  await sleep(10_000);
  docker(`start ${redis}`);
  const a = await loadA;
  await sleep(8000);
  const upAfter = await upload(t);
  const fileDuring = upDuring.json?.files?.[0]?.id;
  let fileState = null;
  for (let i = 0; i < 60 && fileDuring; i++) { fileState = await prisma.sourceFile.findUnique({ where: { id: fileDuring }, select: { status: true, error: true } }); if (fileState && fileState.status !== 'UPLOADED') break; await sleep(2000); }
  out.redis = { readDuring: readDuring.status, uploadDuring: upDuring.status, uploadDuringMsg: upDuring.json?.message, uploadAfter: upAfter.status, fileDuringState: fileState, background: a };
  check('chaos Redis down: reading pages keeps working', readDuring.status === 200, readDuring.status);
  check('chaos Redis down: upload is not lost (accepted, or refused with a clear message, never a hang)', upDuring.status === 200 || upDuring.status === 201 || upDuring.status === 503, { status: upDuring.status, msg: upDuring.json?.message });
  check('chaos Redis down: a file accepted during the outage is read after Redis returns', !fileDuring || (fileState && fileState.status !== 'UPLOADED'), fileState);
  check('chaos Redis back: uploads work again', upAfter.status === 201 || upAfter.status === 200, upAfter.status);

  // B. Postgres down 15 s: API answers 503 (no crash), recovers by itself
  log('chaos B: stopping Postgres under load');
  const loadB = bg(60);
  await sleep(5000);
  docker(`stop ${pg}`);
  await sleep(2000);
  const hDown = await req('GET', '/health', { timeoutMs: 10_000 });
  const rDown = await req('GET', '/orders', { token: t, timeoutMs: 20_000 });
  await sleep(13_000);
  docker(`start ${pg}`);
  const recoveredIn = await waitHealthy(120);
  const b = await loadB;
  const rAfter = await req('GET', '/orders', { token: t });
  out.postgres = { healthDown: hDown.status, readDown: rDown.status, readDownMsg: rDown.json?.message, recoveredInS: recoveredIn, readAfter: rAfter.status, background: b };
  check('chaos Postgres down: health says 503, API process stays up', hDown.status === 503, hDown.status);
  check('chaos Postgres down: requests fail fast with 503, not hang or crash', rDown.status === 503 && rDown.ms < 20_000, { status: rDown.status, ms: Math.round(rDown.ms), msg: rDown.json?.message });
  check('chaos Postgres back: API recovers by itself', recoveredIn >= 0 && rAfter.status === 200, { recoveredIn, after: rAfter.status });

  // C. extractor down: upload accepted, file marked failed/needs review with a message (no stuck spinner forever)
  log('chaos C: stopping the extractor');
  docker(`stop ${extractor}`);
  const upC = await upload(t);
  let fc = null;
  for (let i = 0; i < 90 && upC.json?.files?.[0]?.id; i++) { fc = await prisma.sourceFile.findUnique({ where: { id: upC.json.files[0].id }, select: { status: true, error: true, progress: true } }); if (['DONE', 'FAILED', 'NEEDS_REVIEW'].includes(fc?.status)) break; await sleep(2000); }
  docker(`start ${extractor}`);
  out.extractor = { upload: upC.status, file: fc };
  check('chaos extractor down: upload accepted and the file ends in a final state with a message', (upC.status === 201 || upC.status === 200) && fc && ['DONE', 'FAILED', 'NEEDS_REVIEW'].includes(fc.status), fc);

  // D. abrupt client disconnects: 200 requests aborted after 5 ms
  const ctrlRes = await Promise.all(Array.from({ length: 200 }, () => req('GET', '/dashboard', { token: t, timeoutMs: 5 })));
  const hD = await req('GET', '/health');
  check('chaos 200 aborted requests: API unaffected', hD.status === 200, { aborted: ctrlRes.filter((r) => r.status === 'TIMEOUT').length });

  // E. Redis restarted again while the worker is busy: worker reconnects
  docker(`restart ${redis}`);
  await sleep(6000);
  const upE = await upload(t);
  let fe = null;
  for (let i = 0; i < 60 && upE.json?.files?.[0]?.id; i++) { fe = await prisma.sourceFile.findUnique({ where: { id: upE.json.files[0].id }, select: { status: true } }); if (fe && fe.status !== 'UPLOADED') break; await sleep(2000); }
  check('chaos Redis restart: worker reconnects and picks up new uploads', fe && fe.status !== 'UPLOADED', fe);
  return save('chaos', { checks: checks.slice(), out });
}

(async () => {
  const what = process.argv[2] || 'all';
  log(`target ${BASE}, database ${dbUrl.pathname.slice(1)}`);
  const h = await req('GET', '/health');
  if (h.status !== 200) throw new Error(`API at ${BASE} is not healthy: ${h.status}`);
  const run = { setup, concurrency, ratelimit, abuse, load, stress, volume, chaos, seedVolume };
  if (what === 'all') { for (const k of ['concurrency', 'abuse', 'load', 'volume', 'ratelimit', 'chaos']) await run[k](); }
  else await run[what]();
  const failed = checks.filter((c) => !c.ok);
  log(`${checks.length - failed.length}/${checks.length} checks passed`);
  save(`summary-${what}`, checks);
  await prisma.$disconnect();
  process.exit(failed.length ? 1 : 0);
})().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(2); });
