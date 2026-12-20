'use strict';
/**
 * End-to-end test suite. Starts the real app in-process and talks to it over HTTP.
 *
 *   DATABASE_URL=postgres://... JWT_SECRET=any-long-secret npm test
 *
 * WARNING: use a disposable/dev database. The test creates users named "tst..." and deletes them at the end.
 */
try {
  require('dotenv').config({ quiet: true });
} catch (_) {
  /* optional */
}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-123456';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('./logic');
const db = require('./db');
const app = require('./server');

let base = '';
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (err) {
    failed++;
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(err && err.stack ? err.stack : err).split('\n').slice(0, 6).join('\n       '));
  }
}

/* ------------------------- tiny HTTP client with cookie jar ------------------------- */
function client() {
  const jar = {};
  return {
    jar,
    async call(method, url, body, extra = {}) {
      const headers = { 'X-Requested-With': 'XMLHttpRequest', ...(extra.headers || {}) };
      if (extra.noCsrfHeader) delete headers['X-Requested-With'];
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      for (const sc of res.headers.getSetCookie()) {
        const [pair] = sc.split(';');
        const i = pair.indexOf('=');
        const k = pair.slice(0, i);
        const v = pair.slice(i + 1);
        if (v === '' || /expires=thu, 01 jan 1970/i.test(sc)) delete jar[k];
        else jar[k] = v;
      }
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (_) {
        /* not json */
      }
      return { status: res.status, json, text, headers: res.headers };
    },
  };
}

let seq = 0;
const stamp = Date.now().toString(36);
async function newShop(label = 'a') {
  const c = client();
  seq++;
  const username = `tst${label}${stamp}${seq}`;
  const r = await c.call('POST', '/api/auth/register', {
    shopkeeper_name: 'Ramesh Kumar',
    shop_name: 'Ramesh General Store',
    mobile: '9876500000',
    email: `${username}@example.com`,
    username,
    password: 'Secret123',
    confirm_password: 'Secret123',
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  c.username = username;
  return c;
}

const today = L.todayStr();
const ago = (n) => L.addDays(today, -n);
const uid = () => 'k' + Math.random().toString(36).slice(2) + Date.now().toString(36);

async function addCustomer(c, name = 'Ravi', mobile = '9876543210') {
  const r = await c.call('POST', '/api/customers', { name, mobile, address: 'Main Road' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.customer;
}
const credit = (c, customer_id, amount, daysAgo, extra = {}) =>
  c.call('POST', '/api/credits', { customer_id, txn_date: ago(daysAgo), description: 'Groceries', amount, idem_key: uid(), ...extra });
const pay = (c, customer_id, amount, daysAgo, extra = {}) =>
  c.call('POST', '/api/payments', { customer_id, pay_date: ago(daysAgo), amount, method: 'cash', idem_key: uid(), ...extra });

/* ================================== tests ================================== */
async function main() {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log(`Testing ${base}\n`);

  console.log('Unit: money, dates, ledger logic');
  await test('parseMoney accepts valid and rejects invalid amounts', () => {
    assert.equal(L.parseMoney('1100'), 110000);
    assert.equal(L.parseMoney('1,100.5'), 110050);
    assert.equal(L.parseMoney(0.1 + 0.2 > 0 ? '0.30' : ''), 30);
    assert.equal(L.parseMoney('12.345'), null);
    assert.equal(L.parseMoney('-5'), null);
    assert.equal(L.parseMoney('abc'), null);
    assert.equal(L.parseMoney(''), null);
    assert.equal(L.parseMoney('1e5'), null);
    assert.equal(L.parseMoney(NaN), null);
    assert.equal(L.paiseToStr(110050), '1100.50');
    assert.equal(L.paiseToStr(5), '0.05');
    assert.equal(L.formatInr(123456700), '12,34,567');
    assert.equal(L.formatInr(110050), '1,100.50');
  });
  await test('dates: validation, arithmetic, month helpers', () => {
    assert.ok(L.isValidDate('2026-02-28'));
    assert.ok(!L.isValidDate('2026-02-30'));
    assert.ok(!L.isValidDate('2026-2-3'));
    assert.ok(!L.isValidDate('1999-01-01'));
    assert.equal(L.daysBetween('2026-01-01', '2026-03-01'), 59);
    assert.equal(L.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(L.monthStartBack('2026-02-15', 5), '2025-09-01');
    assert.equal(L.lastDayOfMonth('2028-02'), '2028-02-29');
    assert.match(L.todayStr(), /^\d{4}-\d{2}-\d{2}$/);
  });
  await test('mobile normalisation', () => {
    assert.equal(L.normalizeMobile('98765 43210'), '9876543210');
    assert.equal(L.normalizeMobile('+91 98765-43210'), '9876543210');
    assert.equal(L.normalizeMobile('09876543210'), '9876543210');
    assert.equal(L.normalizeMobile('5876543210'), null);
    assert.equal(L.normalizeMobile('98765'), null);
  });
  await test('FIFO: payments clear the oldest credit first; overdue is per entry', () => {
    const credits = [
      { id: 1, txn_date: '2026-11-01', amount_p: 100000, due_date: '2026-11-10' },
      { id: 2, txn_date: '2026-11-05', amount_p: 50000, due_date: '2026-12-01' },
      { id: 3, txn_date: '2026-12-15', amount_p: 30000, due_date: '2027-01-05' },
    ];
    const s = L.dueSummary(credits, 120000, '2026-12-19');
    assert.equal(s.outstanding_p, 60000);
    assert.equal(s.overdue_amount_p, 30000); // only what is left of credit #2 is overdue
    assert.equal(s.overdue_days, 18);
    assert.equal(s.oldest_unpaid_date, '2026-11-05');
    assert.equal(s.due_date, '2026-12-01');
    assert.equal(s.status, 'overdue');
    // new purchase still inside its period must not make the account overdue
    const s2 = L.dueSummary([{ id: 1, txn_date: '2026-12-18', amount_p: 5000, due_date: '2027-01-01' }], 0, '2026-12-19');
    assert.equal(s2.status, 'pending');
    assert.equal(L.dueSummary(credits, 180000, '2026-12-19').status, 'paid');
    assert.equal(L.dueSummary([{ id: 1, txn_date: '2026-12-01', amount_p: 100, due_date: null }], 0, '2026-12-19').status, 'pending');
  });
  await test('firstNegativeBalance catches over/back-dated payments', () => {
    const e = [
      { kind: 'credit', id: 1, date: '2026-12-01', amount_p: 1000 },
      { kind: 'payment', id: 1, date: '2026-12-02', amount_p: 1000 },
    ];
    assert.equal(L.firstNegativeBalance(e), null);
    assert.ok(L.firstNegativeBalance([...e, { kind: 'payment', id: 2, date: '2026-12-03', amount_p: 1 }]));
    // same-day credit + payment is fine (credit sorts first)
    assert.equal(L.firstNegativeBalance([{ kind: 'payment', id: 1, date: '2026-12-01', amount_p: 500 }, { kind: 'credit', id: 9, date: '2026-12-01', amount_p: 500 }]), null);
    assert.ok(L.firstNegativeBalance([{ kind: 'payment', id: 1, date: '2026-11-30', amount_p: 500 }, { kind: 'credit', id: 9, date: '2026-12-01', amount_p: 500 }]));
  });

  console.log('\nStatic files and headers');
  await test('index and every registered static file is served with the right type', async () => {
    const c = client();
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
    for (const name of app.STATIC_FILES) {
      const r = await c.call('GET', name === 'index.html' ? '/' : '/' + name);
      assert.equal(r.status, 200, `${name} -> ${r.status}`);
      assert.ok(r.headers.get('content-type').startsWith(types[path.extname(name)]), `${name} content-type ${r.headers.get('content-type')}`);
      assert.ok(r.text.length > 20, `${name} is empty`);
    }
  });
  await test('every front-end file in the folder is registered in server.js (Vercel would otherwise drop it)', () => {
    const serverSide = new Set(['server.js', 'db.js', 'db-init.js', 'schema.js', 'logic.js', 'validate.js', 'http.js', 'auth.js', 'csv.js', 'summaries.js', 'demo.js', 'test-api.js']);
    const onDisk = fs.readdirSync(__dirname).filter((f) => /\.(js|html|css|svg)$/.test(f) && !serverSide.has(f) && !f.startsWith('routes-'));
    for (const f of onDisk) assert.ok(app.STATIC_FILES.includes(f), `${f} exists but is not registered in STATIC_FILES`);
    for (const f of app.STATIC_FILES) assert.ok(fs.existsSync(path.join(__dirname, f)), `${f} is registered but missing`);
  });
  await test('server source, config and secrets are never served', async () => {
    const c = client();
    for (const p of ['/server.js', '/db.js', '/auth.js', '/package.json', '/.env', '/schema.js', '/test-api.js', '/../server.js', '/%2e%2e/server.js', '/node_modules/express/package.json']) {
      const r = await c.call('GET', p);
      assert.equal(r.status, 404, `${p} -> ${r.status}`);
    }
  });
  await test('security headers present (CSP, nosniff, frame-ancestors)', async () => {
    const r = await client().call('GET', '/');
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
  });
  await test('front-end has no inline scripts/styles (would be blocked by CSP)', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'inline <script> found');
    assert.ok(!/\sstyle\s*=/i.test(html), 'inline style attribute found');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'inline event handler found');
    for (const f of app.STATIC_FILES.filter((n) => n.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
      assert.ok(!/\.innerHTML\s*=/.test(src), `${f} assigns innerHTML (XSS risk)`);
      assert.ok(!/setAttribute\(\s*['"]style['"]/.test(src), `${f} sets a style attribute (blocked by CSP)`);
      assert.ok(!/\beval\(|new Function\(/.test(src), `${f} uses eval`);
    }
  });
  await test('health endpoint reports ok', async () => {
    const r = await client().call('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
  });

  console.log('\nAuth and security');
  const A = await newShop('a');
  const B = await newShop('b');
  await test('register validates every field', async () => {
    const r = await client().call('POST', '/api/auth/register', { shopkeeper_name: 'R', shop_name: '', mobile: '123', email: 'nope', username: 'a b', password: 'short', confirm_password: 'x' });
    assert.equal(r.status, 400);
    for (const f of ['shopkeeper_name', 'shop_name', 'mobile', 'email', 'username', 'password']) assert.ok(r.json.fields[f], `no error for ${f}`);
    const r2 = await client().call('POST', '/api/auth/register', { shopkeeper_name: 'Ramesh', shop_name: 'Shop', mobile: '9876543210', email: 'x@y.com', username: 'validname', password: 'Secret123', confirm_password: 'Secret124' });
    assert.ok(r2.json.fields.confirm_password);
    const r3 = await client().call('POST', '/api/auth/register', { shopkeeper_name: 'Ramesh', shop_name: 'Shop', mobile: '9876543210', email: 'x@y.com', username: 'validname', password: 'onlyletters', confirm_password: 'onlyletters' });
    assert.ok(r3.json.fields.password);
  });
  await test('duplicate username / email rejected with field errors', async () => {
    const r = await client().call('POST', '/api/auth/register', { shopkeeper_name: 'Ramesh', shop_name: 'Shop', mobile: '9876543210', email: `${A.username}@example.com`, username: 'someoneelse' + stamp, password: 'Secret123', confirm_password: 'Secret123' });
    assert.equal(r.status, 409);
    assert.ok(r.json.fields.email);
    const r2 = await client().call('POST', '/api/auth/register', { shopkeeper_name: 'Ramesh', shop_name: 'Shop', mobile: '9876543210', email: `new${stamp}@example.com`, username: A.username.toUpperCase(), password: 'Secret123', confirm_password: 'Secret123' });
    assert.equal(r2.status, 409);
    assert.ok(r2.json.fields.username);
  });
  await test('session cookie is HttpOnly + SameSite=Lax; /me works; logout clears it', async () => {
    const c = client();
    const r = await c.call('POST', '/api/auth/login', { identifier: A.username, password: 'Secret123' });
    assert.equal(r.status, 200);
    const sc = r.headers.getSetCookie().join(' ');
    assert.match(sc, /HttpOnly/i);
    assert.match(sc, /SameSite=Lax/i);
    assert.ok(!('password_hash' in r.json.user));
    assert.equal((await c.call('GET', '/api/auth/me')).json.user.username, A.username);
    await c.call('POST', '/api/auth/logout', {});
    assert.equal((await c.call('GET', '/api/auth/me')).status, 401);
  });
  await test('login accepts email and username, rejects bad password with a generic message', async () => {
    const c = client();
    assert.equal((await c.call('POST', '/api/auth/login', { identifier: `${A.username}@example.com`, password: 'Secret123' })).status, 200);
    const bad = await client().call('POST', '/api/auth/login', { identifier: A.username, password: 'wrong-pass1' });
    const unknown = await client().call('POST', '/api/auth/login', { identifier: 'nobody' + stamp, password: 'wrong-pass1' });
    assert.equal(bad.status, 401);
    assert.equal(bad.json.error, unknown.json.error);
  });
  await test('account locks after 5 failed logins', async () => {
    const v = await newShop('lock');
    const c = client();
    for (let i = 0; i < 5; i++) assert.equal((await c.call('POST', '/api/auth/login', { identifier: v.username, password: 'bad-pass-1' + i })).status, 401);
    const locked = await c.call('POST', '/api/auth/login', { identifier: v.username, password: 'Secret123' });
    assert.equal(locked.status, 429);
  });
  await test('protected API requires login', async () => {
    for (const p of ['/api/customers', '/api/dashboard', '/api/dues', '/api/reports?type=overall']) {
      assert.equal((await client().call('GET', p)).status, 401, p);
    }
  });
  await test('forged / tampered session token is rejected', async () => {
    const c = client();
    c.jar.kud_token = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.';
    assert.equal((await c.call('GET', '/api/auth/me')).status, 401);
    const real = A.jar.kud_token;
    const c2 = client();
    c2.jar.kud_token = real.slice(0, -3) + 'abc';
    assert.equal((await c2.call('GET', '/api/auth/me')).status, 401);
  });
  await test('CSRF: state-changing requests need the custom header and a same-site Origin', async () => {
    const noHeader = await A.call('POST', '/api/customers', { name: 'Eve', mobile: '9876543210' }, { noCsrfHeader: true });
    assert.equal(noHeader.status, 403);
    const evil = await A.call('POST', '/api/customers', { name: 'Eve', mobile: '9876543210' }, { headers: { Origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    const own = await A.call('POST', '/api/customers', { name: 'Same Origin', mobile: '9876543210' }, { headers: { Origin: base } });
    assert.equal(own.status, 201);
  });
  await test('malformed JSON gives a clean 400', async () => {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: '{bad' });
    assert.equal(res.status, 400);
  });
  await test('SQL injection strings are treated as plain data', async () => {
    const r = await A.call('GET', '/api/customers?q=' + encodeURIComponent("'; DROP TABLE customers; --"));
    assert.equal(r.status, 200);
    assert.equal(r.json.customers.length, 0);
    const r2 = await A.call('GET', '/api/customers?q=%25');
    assert.equal(r2.status, 200);
    assert.equal(r2.json.customers.length, 0, '% must be matched literally');
    assert.equal((await A.call('GET', '/api/customers')).status, 200);
  });

  console.log('\nCustomers');
  let ravi;
  await test('create customers with sequential IDs C001, C002 ...', async () => {
    const x = await newShop('ids');
    const c1 = await addCustomer(x, 'Ravi', '9876543210');
    const c2 = await addCustomer(x, 'Priya', '+91 98765 43211');
    assert.equal(c1.code, 'C001');
    assert.equal(c2.code, 'C002');
    assert.equal(c2.mobile, '9876543211');
    assert.equal(c1.outstanding, '0.00');
    assert.equal(c1.pay_status, 'paid');
  });
  await test('customer validation', async () => {
    const r = await A.call('POST', '/api/customers', { name: '', mobile: '12345' });
    assert.equal(r.status, 400);
    assert.ok(r.json.fields.name && r.json.fields.mobile);
    assert.equal((await A.call('POST', '/api/customers', { name: 'X'.repeat(81), mobile: '9876543210' })).status, 400);
    assert.equal((await A.call('POST', '/api/customers', { name: 'Ok Name', mobile: '9876543210', address: 'a'.repeat(301) })).status, 400);
    assert.equal((await A.call('POST', '/api/customers', { name: { $ne: 1 }, mobile: '9876543210' })).status, 400);
  });
  await test('search by name, mobile and code; update; deactivate/activate', async () => {
    const x = await newShop('srch');
    const r = await addCustomer(x, 'Ravi Kumar', '9876543210');
    await addCustomer(x, 'Priya', '9123456789');
    assert.equal((await x.call('GET', '/api/customers?q=ravi')).json.customers.length, 1);
    assert.equal((await x.call('GET', '/api/customers?q=91234')).json.customers.length, 1);
    assert.equal((await x.call('GET', '/api/customers?q=c002')).json.customers[0].name, 'Priya');
    const up = await x.call('PUT', `/api/customers/${r.id}`, { name: 'Ravi K', mobile: '9876543299', address: 'New address' });
    assert.equal(up.json.customer.name, 'Ravi K');
    assert.equal((await x.call('POST', `/api/customers/${r.id}/status`, { status: 'inactive' })).json.customer.status, 'inactive');
    assert.equal((await x.call('GET', '/api/customers?status=active')).json.customers.length, 1);
    assert.equal((await x.call('GET', '/api/customers?status=inactive')).json.customers.length, 1);
    assert.equal((await x.call('POST', `/api/customers/${r.id}/status`, { status: 'bogus' })).status, 400);
    await x.call('POST', `/api/customers/${r.id}/status`, { status: 'active' });
  });
  await test('customer with history cannot be deleted; empty one can', async () => {
    const x = await newShop('del');
    const empty = await addCustomer(x, 'Empty', '9876543210');
    const used = await addCustomer(x, 'Used', '9876543211');
    assert.equal((await credit(x, used.id, '100', 1)).status, 201);
    assert.equal((await x.call('DELETE', `/api/customers/${used.id}`)).status, 409);
    assert.equal((await x.call('DELETE', `/api/customers/${empty.id}`)).status, 200);
    assert.equal((await x.call('GET', `/api/customers/${empty.id}`)).status, 404);
  });
  await test('tenant isolation: shop B cannot see or touch shop A data', async () => {
    const a = await newShop('isoA');
    const b = await newShop('isoB');
    const cust = await addCustomer(a, 'Secret Customer', '9876543210');
    const cr = await credit(a, cust.id, '500', 1);
    assert.equal((await b.call('GET', `/api/customers/${cust.id}`)).status, 404);
    assert.equal((await b.call('PUT', `/api/customers/${cust.id}`, { name: 'Hacked', mobile: '9876543210' })).status, 404);
    assert.equal((await b.call('GET', `/api/customers/${cust.id}/ledger`)).status, 404);
    assert.equal((await b.call('GET', `/api/customers/${cust.id}/ledger.csv`)).status, 404);
    assert.equal((await b.call('DELETE', `/api/customers/${cust.id}`)).status, 404);
    assert.equal((await b.call('POST', '/api/credits', { customer_id: cust.id, txn_date: ago(0), description: 'xx', amount: '1' })).status, 404);
    assert.equal((await b.call('POST', '/api/payments', { customer_id: cust.id, pay_date: ago(0), amount: '1', method: 'cash' })).status, 404);
    assert.equal((await b.call('DELETE', `/api/credits/${cr.json.entry_id}`)).status, 404);
    assert.equal((await b.call('POST', `/api/customers/${cust.id}/reminders`, { channel: 'copy' })).status, 404);
    assert.equal((await b.call('GET', '/api/customers')).json.customers.length, 0);
    assert.equal((await b.call('GET', '/api/dues?status=all')).json.dues.length, 0);
    assert.equal((await b.call('GET', '/api/dashboard')).json.cards.total_credit, '0.00');
  });

  console.log('\nCredit and payment rules (the spec examples)');
  await test('spec example: Ravi ledger with running balance 1000,1500,800,1100,600', async () => {
    const x = await newShop('spec');
    ravi = await addCustomer(x, 'Ravi', '9876543210');
    assert.equal((await credit(x, ravi.id, '1000', 18)).status, 201);
    assert.equal((await credit(x, ravi.id, '500', 14)).status, 201);
    assert.equal((await pay(x, ravi.id, '700', 9)).status, 201);
    assert.equal((await credit(x, ravi.id, '300', 4)).status, 201);
    assert.equal((await pay(x, ravi.id, '500', 1, { method: 'upi', reference: 'UPI123' })).status, 201);
    const r = await x.call('GET', `/api/customers/${ravi.id}/ledger`);
    assert.deepEqual(r.json.ledger.entries.map((e) => e.balance), ['1000.00', '1500.00', '800.00', '1100.00', '600.00']);
    assert.deepEqual(r.json.ledger.overall, { credit: '1800.00', payment: '1200.00', outstanding: '600.00' });
    assert.equal(r.json.customer.outstanding, '600.00');
    assert.equal(r.json.ledger.entries[4].reference, 'UPI123');
    // date filter keeps the running balance correct and reports the opening balance
    const f = await x.call('GET', `/api/customers/${ravi.id}/ledger?from=${ago(5)}&to=${ago(0)}`);
    assert.equal(f.json.ledger.opening_balance, '800.00');
    assert.deepEqual(f.json.ledger.entries.map((e) => e.balance), ['1100.00', '600.00']);
    assert.deepEqual(f.json.ledger.range, { credit: '300.00', payment: '500.00' });
    assert.equal((await x.call('GET', `/api/customers/${ravi.id}/ledger?from=${ago(0)}&to=${ago(5)}`)).status, 400);
    assert.equal((await x.call('GET', `/api/customers/${ravi.id}/ledger?from=garbage`)).status, 400);
  });
  await test('credit validation', async () => {
    const x = await newShop('cv');
    const c = await addCustomer(x);
    const bad = (body) => x.call('POST', '/api/credits', { customer_id: c.id, txn_date: ago(0), description: 'Rice', amount: '10', ...body });
    assert.equal((await bad({ amount: '0' })).status, 400);
    assert.equal((await bad({ amount: '-5' })).status, 400);
    assert.equal((await bad({ amount: '10.555' })).status, 400);
    assert.equal((await bad({ amount: 'abc' })).status, 400);
    assert.equal((await bad({ amount: '999999999999' })).status, 400);
    assert.equal((await bad({ description: '' })).status, 400);
    assert.equal((await bad({ txn_date: L.addDays(today, 1) })).status, 400, 'future date');
    assert.equal((await bad({ txn_date: '2026-13-45' })).status, 400);
    assert.equal((await bad({ due_date: ago(3), txn_date: ago(1) })).status, 400, 'due before purchase');
    assert.equal((await bad({ customer_id: 'abc' })).status, 400);
    assert.equal((await bad({ customer_id: 999999999 })).status, 404);
    assert.equal((await bad({ amount: '10.50' })).status, 201);
  });
  await test('credit to an inactive customer is refused', async () => {
    const x = await newShop('inact');
    const c = await addCustomer(x);
    await x.call('POST', `/api/customers/${c.id}/status`, { status: 'inactive' });
    const r = await credit(x, c.id, '100', 0);
    assert.equal(r.status, 409);
  });
  await test('payment: overpayment, zero, bad method, back-dated-before-credit are rejected; exact payment clears to Paid', async () => {
    const x = await newShop('pv');
    const c = await addCustomer(x);
    assert.equal((await pay(x, c.id, '10', 0)).status, 400, 'nothing owed yet');
    await credit(x, c.id, '1000', 5);
    const over = await pay(x, c.id, '1000.01', 0);
    assert.equal(over.status, 400);
    assert.match(over.json.fields.amount, /exceeds/i);
    assert.equal((await pay(x, c.id, '0', 0)).status, 400);
    assert.equal((await pay(x, c.id, '10', 0, { method: 'bitcoin' })).status, 400);
    assert.equal((await pay(x, c.id, '10', 0, { pay_date: L.addDays(today, 1) })).status, 400, 'future');
    const early = await pay(x, c.id, '10', 9);
    assert.equal(early.status, 400);
    assert.ok(early.json.fields.pay_date);
    const ok = await pay(x, c.id, '1000', 0);
    assert.equal(ok.status, 201);
    assert.equal(ok.json.customer.outstanding, '0.00');
    assert.equal(ok.json.customer.pay_status, 'paid');
  });
  await test('duplicate submissions are idempotent (credits and payments)', async () => {
    const x = await newShop('idem');
    const c = await addCustomer(x);
    const key = uid();
    const r1 = await credit(x, c.id, '400', 2, { idem_key: key });
    const r2 = await credit(x, c.id, '400', 2, { idem_key: key });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 200);
    assert.equal(r2.json.duplicate, true);
    assert.equal(r1.json.entry_id, r2.json.entry_id);
    assert.equal(r2.json.customer.total_credit, '400.00');
    const pk = uid();
    const p1 = await pay(x, c.id, '400', 1, { idem_key: pk });
    const p2 = await pay(x, c.id, '400', 1, { idem_key: pk }); // would be an "overpayment" if re-validated
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 200);
    assert.equal(p2.json.duplicate, true);
    assert.equal(p2.json.customer.total_payment, '400.00');
  });
  await test('concurrent payments cannot overshoot the balance (row lock)', async () => {
    const x = await newShop('race');
    const c = await addCustomer(x);
    await credit(x, c.id, '1000', 3);
    const results = await Promise.all(Array.from({ length: 6 }, () => pay(x, c.id, '1000', 0)));
    const okCount = results.filter((r) => r.status === 201).length;
    assert.equal(okCount, 1, results.map((r) => r.status).join(','));
    const cust = (await x.call('GET', `/api/customers/${c.id}`)).json.customer;
    assert.equal(cust.outstanding, '0.00');
  });
  await test('removing entries: payment-backed credit is blocked; voided entries leave all totals', async () => {
    const x = await newShop('void');
    const c = await addCustomer(x);
    const cr1 = await credit(x, c.id, '1000', 6);
    const cr2 = await credit(x, c.id, '500', 5);
    const p = await pay(x, c.id, '1200', 2);
    // removing credit #1 leaves 500 credit vs 1200 paid -> impossible
    assert.equal((await x.call('DELETE', `/api/credits/${cr1.json.entry_id}`)).status, 409);
    const rp = await x.call('DELETE', `/api/payments/${p.json.entry_id}`);
    assert.equal(rp.status, 200);
    assert.equal(rp.json.customer.outstanding, '1500.00');
    const rc = await x.call('DELETE', `/api/credits/${cr2.json.entry_id}`);
    assert.equal(rc.status, 200);
    assert.equal(rc.json.customer.outstanding, '1000.00');
    assert.equal((await x.call('DELETE', `/api/credits/${cr2.json.entry_id}`)).status, 404, 'already removed');
    const led = (await x.call('GET', `/api/customers/${c.id}/ledger`)).json.ledger;
    assert.equal(led.entries.length, 1);
    assert.equal(led.overall.outstanding, '1000.00');
  });
  await test('floating point trap: 0.1 + 0.2 style amounts stay exact', async () => {
    const x = await newShop('fp');
    const c = await addCustomer(x);
    await credit(x, c.id, '0.10', 3);
    await credit(x, c.id, '0.20', 2);
    const r = await pay(x, c.id, '0.30', 0);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.customer.outstanding, '0.00');
  });

  console.log('\nDues, overdue logic and reminders');
  const D = await newShop('dues');
  await test('due list: statuses, FIFO overdue, counts, sorting, search', async () => {
    const ravi2 = await addCustomer(D, 'Ravi', '9876543210');
    const priya = await addCustomer(D, 'Priya', '9876543211');
    const kumar = await addCustomer(D, 'Kumar', '9876543212');
    const suresh = await addCustomer(D, 'Suresh', '9876543213');
    // Ravi: 1000(due -10) + 500(due -10) + 300(due +5); paid 1200 -> 300 of the 2nd credit overdue
    await credit(D, ravi2.id, '1000', 30, { due_date: ago(10) });
    await credit(D, ravi2.id, '500', 25, { due_date: ago(10) });
    await pay(D, ravi2.id, '700', 20);
    await credit(D, ravi2.id, '300', 15, { due_date: L.addDays(today, 5) });
    await pay(D, ravi2.id, '500', 12);
    await credit(D, priya.id, '500', 10); // pending, no due date
    await credit(D, kumar.id, '800', 20);
    await pay(D, kumar.id, '800', 5);
    await credit(D, suresh.id, '1200', 60, { due_date: ago(30) });
    await credit(D, suresh.id, '800', 40, { due_date: ago(15) });

    const all = (await D.call('GET', '/api/dues?status=all')).json;
    assert.deepEqual(all.counts, { due: 3, pending: 1, overdue: 2, paid: 1, all: 4 });
    const by = Object.fromEntries(all.dues.map((d) => [d.name, d]));
    assert.equal(by.Ravi.pay_status, 'overdue');
    assert.equal(by.Ravi.outstanding, '600.00');
    assert.equal(by.Ravi.overdue_amount, '300.00');
    assert.equal(by.Ravi.overdue_days, 10);
    assert.equal(by.Ravi.oldest_unpaid_date, ago(25));
    assert.equal(by.Priya.pay_status, 'pending');
    assert.equal(by.Priya.overdue_days, 0);
    assert.equal(by.Kumar.pay_status, 'paid');
    assert.equal(by.Suresh.pay_status, 'overdue');
    assert.equal(by.Suresh.outstanding, '2000.00');
    assert.equal(by.Suresh.overdue_days, 30);

    const def = (await D.call('GET', '/api/dues')).json; // default = everyone who owes
    assert.deepEqual(def.dues.map((d) => d.name), ['Suresh', 'Ravi', 'Priya'], 'sorted by outstanding desc');
    assert.deepEqual((await D.call('GET', '/api/dues?status=overdue&sort=overdue_days')).json.dues.map((d) => d.name), ['Suresh', 'Ravi']);
    assert.deepEqual((await D.call('GET', '/api/dues?status=pending')).json.dues.map((d) => d.name), ['Priya']);
    assert.deepEqual((await D.call('GET', '/api/dues?status=paid')).json.dues.map((d) => d.name), ['Kumar']);
    assert.deepEqual((await D.call('GET', '/api/dues?status=due&q=sur')).json.dues.map((d) => d.name), ['Suresh']);
    assert.deepEqual((await D.call('GET', '/api/dues?sort=name')).json.dues.map((d) => d.name), ['Priya', 'Ravi', 'Suresh']);
  });
  await test('reminder text matches the spec and the log records the click', async () => {
    const dues = (await D.call('GET', '/api/dues')).json.dues;
    const priya = dues.find((d) => d.name === 'Priya');
    assert.equal(priya.reminder_message, 'Hello Priya, your pending balance at Ramesh General Store is \u20B9500. Kindly clear the pending amount at your convenience. Thank you for shopping with us!');
    assert.equal(priya.phone_e164, '919876543211');
    assert.equal(priya.last_reminder_at, null);
    assert.equal((await D.call('POST', `/api/customers/${priya.id}/reminders`, { channel: 'whatsapp' })).status, 201);
    assert.equal((await D.call('POST', `/api/customers/${priya.id}/reminders`, { channel: 'pigeon' })).status, 400);
    const again = (await D.call('GET', '/api/dues')).json.dues.find((d) => d.name === 'Priya');
    assert.ok(again.last_reminder_at);
  });
  await test('dashboard cards, 6-month series, top outstanding, status split', async () => {
    const r = (await D.call('GET', '/api/dashboard')).json;
    assert.equal(r.cards.total_customers, 4);
    assert.equal(r.cards.total_credit, '5100.00');
    assert.equal(r.cards.total_collection, '2000.00');
    assert.equal(r.cards.outstanding, '3100.00');
    assert.equal(r.cards.pending_customers, 3);
    assert.equal(r.cards.overdue_customers, 2);
    assert.deepEqual(r.status_counts, { paid: 1, pending: 1, overdue: 2 });
    assert.equal(r.monthly_credit.length, 6);
    assert.equal(r.monthly_collection.length, 6);
    const sum = (a) => a.reduce((s, m) => s + Number(m.total), 0);
    assert.ok(sum(r.monthly_credit) <= 5100 && sum(r.monthly_credit) > 0);
    assert.equal(r.top_outstanding[0].name, 'Suresh');
    assert.equal(r.monthly_credit[5].month, today.slice(0, 7));
  });

  console.log('\nReports and CSV');
  await test('all five reports return consistent tables', async () => {
    const ym = today.slice(0, 7);
    for (const q of ['type=daily-credit&date=' + ago(10), 'type=daily-payment&date=' + ago(12), `type=monthly&month=${ym}`, 'type=outstanding', 'type=overall']) {
      const r = await D.call('GET', '/api/reports?' + q);
      assert.equal(r.status, 200, q + ' ' + r.text);
      const rep = r.json.report;
      assert.ok(rep.title && rep.period && rep.columns.length && Array.isArray(rep.rows), q);
      for (const row of rep.rows) for (const col of rep.columns) assert.ok(col.key in row, `${q}: row missing ${col.key}`);
    }
    const out = (await D.call('GET', '/api/reports?type=outstanding')).json.report;
    assert.equal(out.rows.length, 3);
    assert.equal(out.totals.outstanding, '3100.00');
    const dp = (await D.call('GET', '/api/reports?type=daily-payment&date=' + ago(12))).json.report;
    assert.equal(dp.totals.amount, '500.00');
    assert.ok(dp.notes[0].includes('Cash'));
    const ov = (await D.call('GET', '/api/reports?type=overall')).json.report;
    assert.equal(ov.totals.collected_pct, 39);
  });
  await test('report parameter validation', async () => {
    assert.equal((await D.call('GET', '/api/reports?type=nope')).status, 400);
    assert.equal((await D.call('GET', '/api/reports?type=monthly&month=2026-13')).status, 400);
    assert.equal((await D.call('GET', '/api/reports?type=monthly')).status, 400);
    assert.equal((await D.call('GET', '/api/reports?type=daily-credit&date=31-12-2026')).status, 400);
  });
  await test('CSV export: BOM, headers, totals row, formula-injection guard', async () => {
    const x = await newShop('csv');
    const c = await addCustomer(x, '=HYPERLINK("http://evil")', '9876543210');
    await credit(x, c.id, '100', 1, { description: '+cmd|calc, "quoted"' });
    const r = await x.call('GET', `/api/customers/${c.id}/ledger.csv`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/csv/);
    assert.match(r.headers.get('content-disposition'), /attachment; filename="ledger-C001\.csv"/);
    const raw = new Uint8Array(await (await fetch(base + `/api/customers/${c.id}/ledger.csv`, { headers: { Cookie: Object.entries(x.jar).map(([k, v]) => `${k}=${v}`).join('; ') } })).arrayBuffer());
    assert.deepEqual([raw[0], raw[1], raw[2]], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
    assert.ok(r.text.includes('Date,Description,Quantity,Credit,Payment,Balance'));
    assert.ok(r.text.includes(`"'+cmd|calc, ""quoted"""`), r.text);
    const rep = await x.call('GET', `/api/reports/csv?type=daily-credit&date=${ago(1)}`);
    assert.equal(rep.status, 200);
    assert.ok(rep.text.includes("'=HYPERLINK"), 'customer name starting with = must be neutralised');
    assert.ok(rep.text.includes('Total (1 entry)'));
    assert.equal((await x.call('GET', '/api/reports/csv?type=bad')).status, 400);
  });

  console.log('\nDemo data');
  await test('demo seed works once, only on an empty shop, and produces the spec scenario', async () => {
    const x = await newShop('demo');
    const r = await x.call('POST', '/api/demo/seed', {});
    assert.equal(r.status, 201, r.text);
    const dues = (await x.call('GET', '/api/dues?status=all')).json;
    assert.deepEqual(dues.counts, { due: 5, pending: 2, overdue: 3, paid: 1, all: 6 });
    assert.equal(dues.dues.find((d) => d.name === 'Ravi').outstanding, '600.00');
    assert.equal((await x.call('POST', '/api/demo/seed', {})).status, 409);
    const used = await newShop('demo2');
    await addCustomer(used);
    assert.equal((await used.call('POST', '/api/demo/seed', {})).status, 409);
  });

  server.close();
  await db.query("DELETE FROM users WHERE username LIKE 'tst%'");
  await db.closePool();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) {
    console.log('Failed:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
}

main().catch(async (err) => {
  console.error('Test run crashed:', err);
  try {
    await db.query("DELETE FROM users WHERE username LIKE 'tst%'");
    await db.closePool();
  } catch (_) {
    /* ignore */
  }
  process.exit(1);
});
