import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const userA = '00000000-0000-4000-8000-000000000001';
const userB = '00000000-0000-4000-8000-000000000002';
const legacyProject = '00000000-0000-4000-8000-000000000003';
const foreignProject = '00000000-0000-4000-8000-000000000004';

before(async () => {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE SCHEMA private;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      'SELECT nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.transactions (transaction_id uuid PRIMARY KEY);
    CREATE TABLE public.payment_accounts (balance numeric NOT NULL);
    INSERT INTO public.payment_accounts VALUES (200);
  `);
  await db.query('INSERT INTO auth.users VALUES ($1), ($2)', [userA, userB]);
  await db.exec(await readFile(new URL('../supabase/migrations/20260923_exempt_projects.sql', import.meta.url), 'utf8'));
  await db.exec(`ALTER TABLE public.exempt_projects ADD CONSTRAINT exempt_projects_id_owner_key UNIQUE (project_id, user_id);
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.exempt_projects TO authenticated;`);
  await db.query("INSERT INTO public.exempt_projects (project_id, user_id, name, saved_amount) VALUES ($1, $2, 'ISTQB', 90), ($3, $4, 'Private', 20)", [legacyProject, userA, foreignProject, userB]);
  await db.exec(await readFile(new URL('../supabase/migrations/20261214010000_project_funding_history.sql', import.meta.url), 'utf8'));
});

after(async () => { await db.close(); });

async function asUser(userId, callback) {
  await db.exec('SET ROLE authenticated');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userId]);
  try { return await callback(); }
  finally {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  }
}

async function createProject(saved = 0) {
  const id = randomUUID();
  await asUser(userA, () => db.query("INSERT INTO public.exempt_projects (project_id, user_id, name, saved_amount) VALUES ($1, $2, 'New project', $3)", [id, userA, saved]));
  return id;
}

const history = async id => (await db.query('SELECT amount::text, entry_type, recorded_at FROM public.project_funding_history WHERE project_id = $1 ORDER BY recorded_at DESC NULLS LAST', [id])).rows;
const saved = async id => Number((await db.query('SELECT saved_amount FROM public.exempt_projects WHERE project_id = $1', [id])).rows[0].saved_amount);

test('migration preserves existing savings as an undated earlier balance', async () => {
  assert.deepEqual(await history(legacyProject), [{ amount: '90.00', entry_type: 'opening_balance', recorded_at: null }]);
  assert.equal(await saved(legacyProject), 90);
});

test('each added amount is recorded with the database time and exact cents', async () => {
  const id = await createProject();
  const started = Date.now();
  await asUser(userA, async () => {
    for (const amount of ['40.00', '0.10', '0.20']) {
      await db.query('UPDATE public.exempt_projects SET saved_amount = saved_amount + $1 WHERE project_id = $2', [amount, id]);
    }
  });
  const entries = await history(id);
  assert.deepEqual(entries.map(row => row.amount).sort(), ['0.10', '0.20', '40.00']);
  for (const entry of entries) {
    assert.equal(entry.entry_type, 'contribution');
    assert.ok(new Date(entry.recorded_at).getTime() >= started);
    assert.ok(new Date(entry.recorded_at).getTime() <= Date.now());
  }
  assert.equal(await saved(id), 40.3);
  assert.equal((await db.query('SELECT balance FROM public.payment_accounts')).rows[0].balance, '200');
  assert.equal((await db.query('SELECT count(*)::integer AS count FROM public.transactions')).rows[0].count, 0);
});

test('new funded projects are dated while project edits and unchanged balances add no entries', async () => {
  const id = await createProject(10);
  await asUser(userA, () => db.query("UPDATE public.exempt_projects SET name = 'Renamed', target_amount = 300, saved_amount = saved_amount WHERE project_id = $1", [id]));
  const entries = await history(id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].amount, '10.00');
  assert.equal(entries[0].entry_type, 'contribution');
  assert.ok(entries[0].recorded_at);
  assert.deepEqual(await history(await createProject()), []);
});

test('a stale concurrent update cannot overwrite savings or create a duplicate entry', async () => {
  const id = await createProject();
  await asUser(userA, async () => {
    assert.equal((await db.query('UPDATE public.exempt_projects SET saved_amount = 10 WHERE project_id = $1 AND saved_amount = 0 RETURNING project_id', [id])).rows.length, 1);
    assert.equal((await db.query('UPDATE public.exempt_projects SET saved_amount = 20 WHERE project_id = $1 AND saved_amount = 0 RETURNING project_id', [id])).rows.length, 0);
  });
  assert.equal(await saved(id), 10);
  assert.deepEqual((await history(id)).map(row => row.amount), ['10.00']);
});

test('failure to record history rolls back the project balance update', async () => {
  const id = await createProject();
  await db.exec(`CREATE FUNCTION public.reject_fixture_funding() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Fixture history storage failure'; END; $$;
    CREATE TRIGGER reject_fixture_funding BEFORE INSERT ON public.project_funding_history
      FOR EACH ROW EXECUTE FUNCTION public.reject_fixture_funding();`);
  try {
    await asUser(userA, () => assert.rejects(db.query('UPDATE public.exempt_projects SET saved_amount = 40 WHERE project_id = $1', [id]), /Fixture history storage failure/));
    assert.equal(await saved(id), 0);
    assert.deepEqual(await history(id), []);
  } finally {
    await db.exec('DROP TRIGGER reject_fixture_funding ON public.project_funding_history; DROP FUNCTION public.reject_fixture_funding()');
  }
});

test('history is private and authenticated clients cannot insert, rewrite, or delete entries', async () => {
  const id = await createProject(15);
  await asUser(userA, async () => {
    const rows = (await db.query('SELECT project_id FROM public.project_funding_history')).rows;
    assert.ok(rows.some(row => row.project_id === id));
    assert.ok(rows.every(row => row.project_id !== foreignProject));
    for (const query of [
      "INSERT INTO public.project_funding_history (project_id, user_id, amount) VALUES ($1, $2, 100)",
      'UPDATE public.project_funding_history SET amount = 100 WHERE project_id = $1 AND user_id = $2',
      'DELETE FROM public.project_funding_history WHERE project_id = $1 AND user_id = $2',
    ]) await assert.rejects(db.query(query, [id, userA]), { code: '42501' });
    assert.equal((await db.query('UPDATE public.exempt_projects SET saved_amount = 100 WHERE project_id = $1 RETURNING project_id', [foreignProject])).rows.length, 0);
  });
  await db.exec('SET ROLE anon');
  try { await assert.rejects(db.query('SELECT * FROM public.project_funding_history'), { code: '42501' }); }
  finally { await db.exec('RESET ROLE'); }
  const functionInfo = (await db.query("SELECT prosecdef, proconfig, has_function_privilege('authenticated', oid, 'EXECUTE') AS executable FROM pg_proc WHERE oid = 'private.record_project_funding()'::regprocedure")).rows[0];
  assert.deepEqual(functionInfo, { prosecdef: true, proconfig: ['search_path=""'], executable: false });
});

test('the database rejects invalid entries and mismatched project owners', async () => {
  for (const amount of [0, -1, 'NaN']) {
    await assert.rejects(db.query('INSERT INTO public.project_funding_history (project_id, user_id, amount) VALUES ($1, $2, $3)', [legacyProject, userA, amount]), { code: '23514' });
  }
  await assert.rejects(db.query('INSERT INTO public.project_funding_history (project_id, user_id, amount) VALUES ($1, $2, 10)', [foreignProject, userA]), { code: '23503' });
  await assert.rejects(db.query("INSERT INTO public.project_funding_history (project_id, user_id, amount, entry_type) VALUES ($1, $2, 10, 'opening_balance')", [legacyProject, userA]), { code: '23514' });
});

test('deleting a project removes only its own funding history', async () => {
  const id = await createProject(5);
  await asUser(userA, () => db.query('DELETE FROM public.exempt_projects WHERE project_id = $1', [id]));
  assert.deepEqual(await history(id), []);
  assert.equal((await history(foreignProject)).length, 1);
});
