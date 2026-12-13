import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const userA = '00000000-0000-4000-8000-000000000001';
const userB = '00000000-0000-4000-8000-000000000002';
const accountA = '00000000-0000-4000-8000-000000000003';
const accountB = '00000000-0000-4000-8000-000000000004';
const projectA = '00000000-0000-4000-8000-000000000005';
const projectB = '00000000-0000-4000-8000-000000000006';
let transactionA, transactionB;

before(async () => {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      'SELECT nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, anchor_pay_date date);
    CREATE TABLE public.payment_accounts (account_id uuid PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.expense_projects (project_id uuid PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.exempt_projects (project_id uuid PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.transactions (
      transaction_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
      source_account_id uuid NOT NULL REFERENCES public.payment_accounts(account_id) ON DELETE CASCADE,
      project_id uuid REFERENCES public.expense_projects(project_id) ON DELETE SET NULL,
      exempt_project_id uuid REFERENCES public.exempt_projects(project_id) ON DELETE SET NULL
    );
    CREATE TABLE public.grocery_trips (
      trip_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
      transaction_id uuid REFERENCES public.transactions(transaction_id) ON DELETE CASCADE,
      store_name text NOT NULL, receipt_items jsonb,
      trip_date date NOT NULL DEFAULT CURRENT_DATE,
      created_at timestamptz NOT NULL DEFAULT now(),
      raw_subtotal numeric(10, 2) DEFAULT 0,
      tax_and_fees numeric(10, 2) DEFAULT 0,
      discount_amount numeric(10, 2) DEFAULT 0,
      final_settled_total numeric(10, 2),
      CONSTRAINT valid_receipt_math CHECK (
        final_settled_total = raw_subtotal + tax_and_fees - discount_amount
      )
    );
  `);
  for (const table of ['payment_accounts', 'expense_projects', 'exempt_projects', 'transactions', 'grocery_trips']) {
    await db.exec(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY owner_access ON public.${table} TO authenticated
        USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.${table} TO authenticated;`);
  }
  for (const [account, user, project] of [[accountA, userA, projectA], [accountB, userB, projectB]]) {
    await db.query('INSERT INTO public.payment_accounts VALUES ($1, $2)', [account, user]);
    await db.query('INSERT INTO public.expense_projects VALUES ($1, $2)', [project, user]);
    await db.query('INSERT INTO public.exempt_projects VALUES ($1, $2)', [project, user]);
  }
  await db.exec(await readFile(new URL('../supabase/migrations/20261020_fix_anchor_payday_timezone.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261213182042_secure_request_boundaries.sql', import.meta.url), 'utf8'));
  // Reproduce the constraint found on the hosted database before applying its fix.
  await assert.rejects(db.query("INSERT INTO public.grocery_trips (user_id, store_name, final_settled_total) VALUES ($1, 'Market', 42.75)", [userA]), { code: '23514' });
  await db.exec(await readFile(new URL('../supabase/migrations/20261213200319_allow_manual_receipt_totals.sql', import.meta.url), 'utf8'));
  transactionA = (await db.query('INSERT INTO public.transactions (user_id, source_account_id) VALUES ($1, $2) RETURNING transaction_id', [userA, accountA])).rows[0].transaction_id;
  transactionB = (await db.query('INSERT INTO public.transactions (user_id, source_account_id) VALUES ($1, $2) RETURNING transaction_id', [userB, accountB])).rows[0].transaction_id;
});
after(async () => { await db.close(); });

async function asRole(role, userId, callback) {
  assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
  await db.exec(`SET ROLE ${role}`);
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userId || '']);
  try { return await callback(); }
  finally { await db.exec('RESET ROLE'); }
}

test('the migrated legacy function is inaccessible to anonymous and authenticated callers', async () => {
  for (const role of ['anon', 'authenticated']) {
    await asRole(role, userA, async () => {
      await assert.rejects(db.query('SELECT public.get_pay_cycle_status($1)', [userB]), { code: '42501' });
    });
  }
  const functionInfo = (await db.query("SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'public.get_pay_cycle_status(uuid)'::regprocedure")).rows[0];
  assert.equal(functionInfo.prosecdef, false);
  assert.deepEqual(functionInfo.proconfig, ['search_path=""']);
});

test('direct authenticated inserts and updates cannot reference another tenant’s accounts or projects', async () => {
  await asRole('authenticated', userA, async () => {
    for (const [column, value] of [['source_account_id', accountB], ['destination_account_id', accountB], ['project_id', projectB], ['exempt_project_id', projectB]]) {
      const source = column === 'source_account_id' ? accountB : accountA;
      const extra = column === 'source_account_id' ? '' : `, ${column}`;
      const values = column === 'source_account_id' ? [userA, source] : [userA, source, value];
      await assert.rejects(db.query(`INSERT INTO public.transactions (user_id, source_account_id${extra}) VALUES ($1, $2${extra ? ', $3' : ''})`, values), { code: '23503' });
      await assert.rejects(db.query(`UPDATE public.transactions SET ${column} = $1 WHERE transaction_id = $2`, [value, transactionA]), { code: '23503' });
    }
    await db.query('INSERT INTO public.transactions (user_id, source_account_id, destination_account_id, project_id, exempt_project_id) VALUES ($1, $2, $2, $3, $3)', [userA, accountA, projectA]);
    await assert.rejects(db.query('INSERT INTO public.transactions (user_id, source_account_id) VALUES ($1, $2)', [userB, accountB]), { code: '42501' });
  });
  assert.equal((await db.query('SELECT count(*)::integer AS count FROM public.transactions')).rows[0].count, 3);
});

test('direct receipt inserts cannot attach another tenant’s ledger transaction', async () => {
  await asRole('authenticated', userA, async () => {
    await assert.rejects(db.query("INSERT INTO public.grocery_trips (user_id, transaction_id, store_name) VALUES ($1, $2, 'Market')", [userA, transactionB]), { code: '23503' });
    await db.query("INSERT INTO public.grocery_trips (user_id, transaction_id, store_name) VALUES ($1, $2, 'Market')", [userA, transactionA]);
  });
});

test('deleting a project nulls its reference without changing transaction ownership', async () => {
  const project = '00000000-0000-4000-8000-000000000099';
  await db.query('INSERT INTO public.exempt_projects VALUES ($1, $2)', [project, userA]);
  const id = (await db.query('INSERT INTO public.transactions (user_id, source_account_id, exempt_project_id) VALUES ($1, $2, $3) RETURNING transaction_id', [userA, accountA, project])).rows[0].transaction_id;
  await asRole('authenticated', userA, () => db.query('DELETE FROM public.exempt_projects WHERE project_id = $1', [project]));
  const row = (await db.query('SELECT user_id, exempt_project_id FROM public.transactions WHERE transaction_id = $1', [id])).rows[0];
  assert.deepEqual(row, { user_id: userA, exempt_project_id: null });
});

test('shared counters admit the allowed burst, reject further attempts, and reset after expiry', async () => {
  const key = 'a'.repeat(64);
  const rules = JSON.stringify([{ key, max_requests: 10, window_seconds: 60 }]);
  await asRole('service_role', null, async () => {
    const results = await Promise.all(Array.from({ length: 15 }, () => db.query('SELECT public.consume_request_limits($1::jsonb) AS result', [rules])));
    assert.equal(results.filter(result => result.rows[0].result.allowed).length, 10);
    assert.ok(results.slice(10).every(result => result.rows[0].result.retry_after > 0));
    await db.query("UPDATE private.request_rate_limits SET expires_at = now() - interval '1 second' WHERE key = $1", [key]);
    assert.equal((await db.query('SELECT public.consume_request_limits($1::jsonb) AS result', [rules])).rows[0].result.allowed, true);
  });
});

test('email cooldowns still apply when callers change IP buckets, and limiter state is private', async () => {
  const emailKey = 'b'.repeat(64);
  await asRole('service_role', null, async () => {
    for (const [key, allowed] of [['c'.repeat(64), true], ['d'.repeat(64), false]]) {
      const rules = [{ key, max_requests: 10, window_seconds: 60 }, { key: emailKey, max_requests: 1, window_seconds: 60 }];
      const result = (await db.query('SELECT public.consume_request_limits($1::jsonb) AS result', [JSON.stringify(rules)])).rows[0].result;
      assert.equal(result.allowed, allowed);
    }
  });
  for (const role of ['anon', 'authenticated']) {
    await asRole(role, userA, async () => {
      await assert.rejects(db.query('SELECT * FROM private.request_rate_limits'), { code: '42501' });
      await assert.rejects(db.query('SELECT public.consume_request_limits($1::jsonb)', ['[]']), { code: '42501' });
    });
  }
});

test('hosted receipt constraints allow manual totals, edits and restoration without changing ledger spending', async () => {
  const ledger = (await db.query('SELECT * FROM public.transactions ORDER BY transaction_id')).rows;
  await asRole('authenticated', userA, async () => {
    const manual = (await db.query(`INSERT INTO public.grocery_trips
      (user_id, transaction_id, store_name, receipt_items, raw_subtotal, tax_and_fees, discount_amount, final_settled_total)
      VALUES ($1, $2, 'Market', '[]', 10, 2, 1, 42.75) RETURNING *`, [userA, transactionA])).rows[0];
    assert.equal(Number(manual.final_settled_total), 42.75);
    assert.equal(Number(manual.raw_subtotal), 10);

    for (const initialTotal of [null, 12]) {
      const original = (await db.query(`INSERT INTO public.grocery_trips
        (user_id, transaction_id, store_name, receipt_items, raw_subtotal, tax_and_fees, final_settled_total)
        VALUES ($1, $2, 'Market', '[{"id":"milk","name":"Milk","shelfPrice":10,"isChecked":true}]', 10, 2, $3)
        RETURNING *`, [userA, transactionA, initialTotal])).rows[0];
      const edited = (await db.query('UPDATE public.grocery_trips SET final_settled_total = 75.50 WHERE trip_id = $1 RETURNING *', [original.trip_id])).rows[0];
      assert.equal(Number(edited.final_settled_total), 75.5);
      assert.deepEqual({ ...edited, final_settled_total: original.final_settled_total }, original);

      const deleted = (await db.query('DELETE FROM public.grocery_trips WHERE trip_id = $1 RETURNING to_jsonb(grocery_trips) AS receipt', [original.trip_id])).rows[0].receipt;
      const restored = (await db.query(`INSERT INTO public.grocery_trips
        SELECT * FROM jsonb_populate_record(NULL::public.grocery_trips, $1::jsonb) RETURNING *`, [JSON.stringify(deleted)])).rows[0];
      assert.deepEqual(restored, edited);
    }
  });
  assert.deepEqual((await db.query('SELECT * FROM public.transactions ORDER BY transaction_id')).rows, ledger);
});

test('manual receipt totals still reject zero, negative and non-finite values in direct database writes', async () => {
  await asRole('authenticated', userA, async () => {
    for (const total of [0, -1, 'NaN']) {
      await assert.rejects(db.query("INSERT INTO public.grocery_trips (user_id, store_name, final_settled_total) VALUES ($1, 'Market', $2)", [userA, total]), { code: '23514' });
    }
    await db.query("INSERT INTO public.grocery_trips (user_id, store_name, final_settled_total) VALUES ($1, 'Market', NULL)", [userA]);
  });
});

test('database receipt limits also protect direct Supabase writes', async () => {
  await asRole('authenticated', userA, async () => {
    for (const [name, items] of [['x'.repeat(121), []], ['Market', Array(501).fill({})], ['Market', { invalid: 'object' }], ['Market', [{ name: 'x'.repeat(262144) }]]]) {
      await assert.rejects(db.query('INSERT INTO public.grocery_trips (user_id, store_name, receipt_items) VALUES ($1, $2, $3)', [userA, name, JSON.stringify(items)]), { code: '23514' });
    }
  });
  await db.exec('TRUNCATE private.request_rate_limits');
  await asRole('authenticated', userA, async () => {
    await db.query("INSERT INTO public.grocery_trips (user_id, store_name) SELECT $1, 'Market' FROM generate_series(1, 60)", [userA]);
    await assert.rejects(db.query("INSERT INTO public.grocery_trips (user_id, store_name) VALUES ($1, 'Market')", [userA]), { code: 'PGRST' });
  });
});
