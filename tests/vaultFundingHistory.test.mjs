import tsNode from 'ts-node';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

tsNode.register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', moduleResolution: 'node' } });
const require = createRequire(import.meta.url);
let database;
const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === '@/src/lib/supabase/server') return { createClient: () => database };
  if (id.startsWith('@/')) id = path.resolve(id.slice(2));
  return originalLoad.call(this, id, parent, isMain);
};
let getHistory;
try { getHistory = require('../src/app/api/vault/projects/[projectId]/funding-history/route.ts').GET; }
finally { Module._load = originalLoad; }

const userId = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
function fixture({ authenticated = true, owner = userId, readError = '', count = 0 } = {}) {
  const queries = [];
  database = {
    auth: { getUser: async () => ({ data: { user: authenticated ? { id: userId } : null }, error: null }) },
    from(table) {
      const filters = [], orders = [];
      const query = { table, filters, orders };
      queries.push(query);
      return {
        select() { return this; },
        eq(key, value) { filters.push([key, value]); return this; },
        order(key, options) { orders.push([key, options]); return this; },
        async maybeSingle() {
          if (readError === 'project') return { data: null, error: {} };
          return { data: owner === userId ? { project_id: projectId } : null, error: null };
        },
        async range(start, end) {
          query.range = [start, end];
          if (readError === 'history') return { data: null, error: {} };
          return { data: Array.from({ length: count }, (_, i) => ({ id: `entry-${i}`, amount: 10, entry_type: 'contribution', recorded_at: '2026-12-14T04:30:00Z' })).slice(start, end + 1), error: null };
        },
      };
    },
  };
  return queries;
}
const request = (query = '', id = projectId) => getHistory(new Request(`http://localhost/api/vault/projects/${id}/funding-history${query}`), { params: Promise.resolve({ projectId: id }) });

test('history requires authentication and verifies project ownership before reading entries', async () => {
  let queries = fixture({ authenticated: false });
  assert.equal((await request()).status, 401);
  assert.equal(queries.length, 0);
  queries = fixture({ owner: 'another-user' });
  assert.equal((await request()).status, 404);
  assert.deepEqual(queries.map(query => query.table), ['exempt_projects']);
});

test('history pages are bounded, ordered and scoped to the authenticated owner and project', async () => {
  const queries = fixture({ count: 25 });
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const first = await response.json();
  assert.equal(first.entries.length, 20);
  assert.match(first.entries[0].recorded_at_display, /Dec 13, 2026.*11:30:00/);
  assert.equal(first.nextOffset, 20);
  for (const query of queries) assert.deepEqual(query.filters, [['project_id', projectId], ['user_id', userId]]);
  assert.deepEqual(queries[1].orders, [['recorded_at', { ascending: false, nullsFirst: false }], ['id', { ascending: false }]]);
  const second = await (await request('?offset=20')).json();
  assert.equal(second.entries.length, 5);
  assert.equal(second.entries[0].id, 'entry-20');
  assert.equal(second.nextOffset, null);
});

test('an empty history is returned without fabricating a contribution', async () => {
  fixture();
  assert.deepEqual(await (await request()).json(), { entries: [], nextOffset: null });
});

test('invalid IDs and paging parameters never query project or history data', async () => {
  for (const query of ['?offset=-1', '?offset=0.5', '?offset=oops', '?offset=1000001']) {
    const queries = fixture();
    assert.equal((await request(query)).status, 400);
    assert.equal(queries.length, 0);
  }
  const queries = fixture();
  assert.equal((await request('', 'invalid')).status, 400);
  assert.equal(queries.length, 0);
});

test('database failures return a retryable error rather than an empty history', async () => {
  for (const readError of ['project', 'history']) {
    fixture({ readError });
    const response = await request();
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /try again/i);
  }
});
