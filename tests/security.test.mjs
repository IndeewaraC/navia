import tsNode from 'ts-node';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

tsNode.register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', moduleResolution: 'node' } });
const require = createRequire(import.meta.url);
const userA = '00000000-0000-4000-8000-000000000001';
const userB = '00000000-0000-4000-8000-000000000002';
const accountA = '00000000-0000-4000-8000-000000000003';
const accountB = '00000000-0000-4000-8000-000000000004';
const projectA = '00000000-0000-4000-8000-000000000005';
const projectB = '00000000-0000-4000-8000-000000000006';
const accountA2 = '00000000-0000-4000-8000-000000000007';
const cronSecret = 'fixture-random-cron-secret-at-least-32-bytes';
let state;

const database = {
  auth: {
    getUser: async () => ({ data: { user: state.user ? { id: state.user } : null }, error: null }),
    signInWithOtp: async data => { state.sent.push(data); return { error: state.authError }; },
    verifyOtp: async data => { state.verified.push(data); return { data: { user: { id: userA } }, error: state.authError }; },
  },
  from(table) {
    const filters = [];
    let insert;
    const builder = {
      select() { return this; },
      eq(key, value) { filters.push([key, value]); return this; },
      gte() { return this; },
      insert(row) { insert = row; return this; },
      single() { return execute(true); },
      maybeSingle() { return execute(true); },
      then(resolve, reject) { return execute(false).then(resolve, reject); },
    };
    async function execute(single) {
      state.queries.push(table);
      if (state.queryError) return { data: null, error: { message: 'Unavailable' } };
      if (insert) {
        state.writes.push({ table, row: insert });
        return { data: { ...insert, transaction_id: 'new-transaction', trip_id: 'new-trip' }, error: null };
      }
      const rows = (state.tables[table] || []).filter(row => filters.every(([key, value]) => row[key] === value));
      return { data: single ? rows[0] || null : rows, error: null };
    }
    return builder;
  },
};

const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === '@/src/lib/supabase/server') return { createClient: () => database };
  if (id === './supabase/admin') return { createAdminClient: () => ({
    rpc: async (name, args) => {
      state.limits.push({ name, args });
      return { data: state.limiter, error: state.limitError };
    },
  }) };
  if (id === '@supabase/supabase-js') return { createClient: () => { state.adminClients++; return database; } };
  if (id === 'nodemailer') return { createTransport: () => {
    state.mailClients++;
    return { sendMail: async message => state.mail.push(message) };
  } };
  if (id === 'next/cache') return { revalidatePath() {} };
  if (id.startsWith('@/')) id = path.resolve(id.slice(2));
  return originalLoad.call(this, id, parent, isMain);
};
let login, verify, transaction, transfer, receipt, cron;
try {
  login = require('../src/app/api/auth/login/route.ts').POST;
  verify = require('../src/app/api/auth/verify-otp/route.ts').POST;
  transaction = require('../src/app/api/transactions/route.ts').POST;
  transfer = require('../src/app/api/transactions/magic-month/route.ts').POST;
  receipt = require('../src/app/api/groceries/receipt/route.ts').POST;
  cron = require('../src/app/api/cron/weekly-report/route.ts').GET;
} finally { Module._load = originalLoad; }

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.VERCEL = '1';
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'fixture-site-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-secret';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.CRON_SECRET = cronSecret;
  process.env.GMAIL_USER = 'fixture@example.com';
  process.env.GMAIL_APP_PASSWORD = 'fixture-email-secret';
  state = {
    user: userA, sent: [], verified: [], writes: [], limits: [], mail: [], queries: [], adminClients: 0, mailClients: 0,
    limiter: { allowed: true, retry_after: 0 }, limitError: null, authError: null, queryError: false,
    tables: {
      payment_accounts: [
        { account_id: accountA, user_id: userA, routine_monthly_limit: 0 },
        { account_id: accountA2, user_id: userA, routine_monthly_limit: 0 },
        { account_id: accountB, user_id: userB, routine_monthly_limit: 0 },
      ],
      exempt_projects: [{ project_id: projectA, user_id: userA }, { project_id: projectB, user_id: userB }],
      profiles: [{ id: userA, email: 'fixture@example.com', report_delivery_day: new Date().getDay() }],
    },
  };
});

const request = (body, headers = {}) => new Request('http://localhost/api', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-vercel-forwarded-for': '192.0.2.10', ...headers }, body: JSON.stringify(body),
});
const expense = (extra = {}) => ({ source_account_id: accountA, txn_type: 'EXPENSE', amount: 5,
  transaction_date: '2026-12-13', category: 'Groceries', ...extra });
const validReceipt = { store_name: 'Market', trip_date: '2026-12-13', raw_subtotal: 5, final_settled_total: 5,
  items: [{ id: 'milk', name: 'Milk', shelfPrice: 5, isChecked: true }] };

test('OTP delivery forwards the challenge token and uses hashed IP and normalized email limits', async () => {
  assert.equal((await login(request({ email: ' User@Example.com ', captchaToken: 'valid-challenge' }))).status, 200);
  assert.deepEqual(state.sent, [{ email: 'user@example.com', options: { shouldCreateUser: true, captchaToken: 'valid-challenge' } }]);
  assert.equal(state.limits[0].name, 'consume_request_limits');
  const first = state.limits[0].args.p_rules;
  assert.equal(first.length, 4);
  assert.ok(first.every(rule => /^[a-f0-9]{64}$/.test(rule.key)));
  assert.doesNotMatch(JSON.stringify(first), /user@example|192\.0\.2/);
  await login(request({ email: 'user@example.com', captchaToken: 'second-challenge' }));
  assert.deepEqual(state.limits[1].args.p_rules, first);
});

test('missing or failed CAPTCHA never dispatches a code, and missing production configuration fails closed', async () => {
  assert.equal((await login(request({ email: 'user@example.com' }))).status, 400);
  assert.equal(state.sent.length, 0);
  state.authError = { status: 400, message: 'captcha verification failed' };
  assert.equal((await login(request({ email: 'user@example.com', captchaToken: 'invalid-challenge' }))).status, 400);
  process.env.NODE_ENV = 'production';
  delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  assert.equal((await login(request({ email: 'user@example.com', captchaToken: 'challenge' }))).status, 503);
  assert.equal(state.sent.length, 1);
});

test('throttled OTP sends and guesses return 429 and Retry-After before accessing Auth', async () => {
  state.limiter = { allowed: false, retry_after: 42 };
  for (const [handler, body] of [[login, { email: 'user@example.com', captchaToken: 'challenge' }], [verify, { email: 'user@example.com', token: '123456' }]]) {
    const response = await handler(request(body));
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '42');
  }
  assert.deepEqual(state.sent, []);
  assert.deepEqual(state.verified, []);
});

test('unavailable shared counters fail closed, and Supabase throttling remains a 429', async () => {
  state.limitError = { message: 'Connection failed' };
  assert.equal((await verify(request({ email: 'user@example.com', token: '123456' }))).status, 503);
  assert.equal(state.verified.length, 0);
  state.limitError = null;
  state.authError = { status: 429, message: 'Too many requests' };
  assert.equal((await verify(request({ email: 'user@example.com', token: '123456' }))).status, 429);
  assert.equal((await login(request({ email: 'user@example.com', captchaToken: 'challenge' }))).status, 429);
});

test('OTP accepts six digits, rejects malformed codes, and preserves expired-code handling', async () => {
  assert.equal((await verify(request({ email: 'USER@example.com', token: '123456' }))).status, 200);
  assert.equal(state.verified[0].email, 'user@example.com');
  assert.equal((await verify(request({ email: 'user@example.com', token: 'abcdef' }))).status, 400);
  assert.equal(state.verified.length, 1);
  state.authError = { status: 401, message: 'Token expired' };
  assert.equal((await verify(request({ email: 'user@example.com', token: '123456' }))).status, 401);
});

test('IPv6 addresses in one /64 share their IP limit even when the email changes', async () => {
  for (const [ip, email] of [['2001:db8::1', 'one@example.com'], ['2001:0db8:0:0::ffff', 'two@example.com']]) {
    await login(request({ email, captchaToken: 'challenge' }, { 'x-vercel-forwarded-for': ip }));
  }
  assert.equal(state.limits[0].args.p_rules[0].key, state.limits[1].args.p_rules[0].key);
  assert.notEqual(state.limits[0].args.p_rules[2].key, state.limits[1].args.p_rules[2].key);
});

test('all transaction types reject another user’s account, including exempt expenses', async () => {
  for (const txn_type of ['EXPENSE', 'TRANSFER', 'INCOME']) {
    for (const is_budget_cap_exempt of [false, true]) {
      assert.equal((await transaction(request(expense({ source_account_id: accountB, txn_type, is_budget_cap_exempt })))).status, 404);
    }
  }
  assert.deepEqual(state.writes, []);
});

test('foreign projects cannot be attached, while owned accounts and projects can be saved', async () => {
  assert.equal((await transaction(request(expense({ project_id: projectB })))).status, 404);
  assert.deepEqual(state.writes, []);
  assert.equal((await transaction(request(expense({ project_id: projectA })))).status, 201);
  assert.equal(state.writes[0].row.user_id, userA);
  assert.equal(state.writes[0].row.exempt_project_id, projectA);
  state.queryError = true;
  assert.equal((await transaction(request(expense()))).status, 500);
  assert.equal(state.writes.length, 1);
});

test('transfers validate both owners, reject self transfers, and retain the owned destination', async () => {
  assert.equal((await transaction(request(expense({ txn_type: 'TRANSFER', destination_account_id: accountB })))).status, 404);
  for (const [source, destination, status] of [[accountB, accountA, 404], [accountA, accountB, 404], [accountA, accountA, 400]]) {
    assert.equal((await transfer(request({ source_account_id: source, destination_account_id: destination, amount: 10 }))).status, status);
  }
  assert.deepEqual(state.writes, []);
  assert.equal((await transfer(request({ source_account_id: accountA, destination_account_id: accountA2, amount: 10 }))).status, 201);
  assert.equal(state.writes[0].row.destination_account_id, accountA2);
});

test('receipt field and item limits reject invalid requests without writes', async () => {
  for (const body of [
    { ...validReceipt, items: Array(501).fill(validReceipt.items[0]) },
    { ...validReceipt, store_name: 'a'.repeat(121) },
    { ...validReceipt, items: [{ ...validReceipt.items[0], name: 'a'.repeat(201) }] },
    { ...validReceipt, items: [{ ...validReceipt.items[0], id: 'a'.repeat(129) }] },
    { ...validReceipt, trip_date: '2026-02-30' },
  ]) assert.equal((await receipt(request(body))).status, 400);
  assert.deepEqual(state.writes, []);
  assert.equal((await receipt(request(validReceipt))).status, 201);
});

test('body limits check actual bytes even without Content-Length or when its value is forged', async () => {
  const oversized = { ...validReceipt, padding: 'x'.repeat(262_144) };
  assert.equal((await receipt(request(oversized))).status, 413);
  assert.equal((await receipt(request(oversized, { 'Content-Length': '1' }))).status, 413);
  assert.equal((await login(request({ email: 'a@example.com', padding: 'x'.repeat(16384) }))).status, 413);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sent, []);
});

test('malformed JSON returns 400, unauthenticated writes return 401, and write limits return 429', async () => {
  assert.equal((await receipt(new Request('http://localhost/api', { method: 'POST', body: '{' }))).status, 400);
  state.user = null;
  assert.equal((await receipt(request(validReceipt))).status, 401);
  assert.equal(state.limits.length, 0);
  state.user = userA;
  state.limiter = { allowed: false, retry_after: 60 };
  assert.equal((await receipt(request(validReceipt))).status, 429);
  assert.equal((await transaction(request(expense()))).status, 429);
  assert.deepEqual(state.writes, []);
});

test('cron rejects missing configuration and invalid authorization before creating privileged clients', async () => {
  for (const secret of [undefined, '', '   ', 'undefined', 'short-secret']) {
    if (secret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = secret;
    assert.equal((await cron(new Request('http://localhost/api/cron', { headers: { authorization: 'Bearer undefined' } }))).status, 503);
  }
  process.env.CRON_SECRET = cronSecret;
  for (const authorization of ['', 'Bearer wrong-token']) {
    assert.equal((await cron(new Request('http://localhost/api/cron', { headers: { authorization } }))).status, 401);
  }
  assert.equal(state.adminClients, 0);
  assert.equal(state.mailClients, 0);
  assert.deepEqual(state.queries, []);
  assert.deepEqual(state.mail, []);
});

test('an authorized cron invocation sends the report, while incomplete service configuration sends nothing', async () => {
  const headers = { authorization: `Bearer ${cronSecret}` };
  delete process.env.GMAIL_APP_PASSWORD;
  assert.equal((await cron(new Request('http://localhost/api/cron', { headers }))).status, 503);
  assert.equal(state.adminClients, 0);
  process.env.GMAIL_APP_PASSWORD = 'fixture-email-secret';
  assert.equal((await cron(new Request('http://localhost/api/cron', { headers }))).status, 200);
  assert.equal(state.mail.length, 1);
});
