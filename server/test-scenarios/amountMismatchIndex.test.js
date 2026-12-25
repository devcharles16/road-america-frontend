// RA-01 Phase 2B: payment_authorizations_amount_mismatch_index.sql, its rollback and its
// verification SQL, run in REAL Postgres (PGlite, in-process) against a stand-in for the production
// table and its current active-reference index (booking_cancellations_setup.sql). Nothing external
// is contacted.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = fs.readFileSync(new URL('../../payment_authorizations_amount_mismatch_index.sql', import.meta.url), 'utf8');
const ROLLBACK = fs.readFileSync(new URL('../../payment_authorizations_amount_mismatch_index_rollback.sql', import.meta.url), 'utf8');
const VERIFY = fs.readFileSync(new URL('../../payment_authorizations_amount_mismatch_index_verify.sql', import.meta.url), 'utf8');

const PREVIOUS = "'pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain'";
const EXPANDED = `${PREVIOUS}, 'amount_mismatch'`;
const TABLE = `
create table public.payment_authorizations (
  id bigint generated always as identity primary key,
  reference_id text not null,
  package text not null default 'silver',
  amount_cents bigint not null default 5181,
  stripe_payment_intent_id text,
  capture_before timestamptz,
  status_reason text,
  updated_at timestamptz not null default now(),
  status text not null check (status in (
    'pending', 'authorized', 'canceled', 'expired', 'failed', 'amount_mismatch', 'duplicate_canceled',
    'capturing', 'captured', 'capture_failed', 'capture_uncertain', 'canceling', 'cancel_uncertain'))
);`;
const INDEX = (body) => `create unique index payment_authorizations_active_reference_idx on public.payment_authorizations ${body};`;
const PRODUCTION_INDEX = INDEX(`(reference_id) where status in (${PREVIOUS})`);

async function db(indexSql = PRODUCTION_INDEX) {
  const pg = new PGlite();
  await pg.exec(TABLE);
  await pg.exec(indexSql);
  return pg;
}
async function liveDefinition(pg) {
  const r = await pg.query(`select indexdef from pg_indexes where schemaname = 'public' and indexname = 'payment_authorizations_active_reference_idx'`);
  return r.rows[0]?.indexdef ?? null;
}
async function indexNames(pg) {
  const r = await pg.query(`select indexname from pg_indexes where schemaname = 'public' and tablename = 'payment_authorizations' order by 1`);
  return r.rows.map((x) => x.indexname);
}
async function verify(pg) {
  const results = await pg.exec(VERIFY);
  const find = (col) => results.find((r) => r.fields?.some((f) => f.name === col));
  return {
    live: find('is_expanded_index').rows[0],
    leftovers: find('relname').rows,
    duplicates: find('active_rows').rows,
    mismatches: find('stripe_payment_intent_id').rows,
  };
}
const insert = (pg, ref, status, extra = {}) =>
  pg.query('insert into public.payment_authorizations (reference_id, status, amount_cents, package) values ($1, $2, $3, $4)', [ref, status, extra.amount ?? 5181, extra.pkg ?? 'silver']);
const isUniqueViolation = (err) => err?.code === '23505' && /payment_authorizations_active_reference_idx/.test(err.message);
async function refused(pg, sql, pattern) {
  const before = await liveDefinition(pg);
  const names = await indexNames(pg);
  await assert.rejects(pg.exec(sql), pattern);
  await pg.exec('rollback');
  assert.equal(await liveDefinition(pg), before, 'live index unchanged');
  assert.deepEqual(await indexNames(pg), names, 'no index added or removed');
}

describe('payment_authorizations_amount_mismatch_index.sql (real Postgres)', () => {
  test('correct original index: migrated to exactly the expanded index; every previous status kept', async () => {
    const pg = await db();
    await pg.exec(MIGRATION);
    const v = await verify(pg);
    assert.equal(v.live.is_expanded_index, true);
    assert.equal(v.live.is_previous_index, false);
    for (const s of ['pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch']) {
      assert.ok(v.live.definition.includes(`'${s}'`), s);
    }
    assert.deepEqual(v.leftovers, []);
    assert.deepEqual(await indexNames(pg), ['payment_authorizations_active_reference_idx', 'payment_authorizations_pkey']);
    const temp = await pg.query(`select count(*)::int as n from pg_class where relname like 'ra01_%'`);
    assert.equal(temp.rows[0].n, 0, 'no temporary objects left after commit');
  });

  test('after migration: a mismatch blocks a second active attempt; ended attempts do not', async () => {
    const pg = await db();
    await pg.exec(MIGRATION);
    await insert(pg, 'RA-1', 'amount_mismatch');
    for (const s of ['pending', 'authorized', 'amount_mismatch', 'canceling']) {
      await assert.rejects(insert(pg, 'RA-1', s), isUniqueViolation, `${s} refused beside amount_mismatch`);
    }
    await insert(pg, 'RA-1', 'pending', { amount: 100 }).catch(() => {}); // below any threshold: still refused
    const n = await pg.query(`select count(*)::int as n from public.payment_authorizations where reference_id = 'RA-1'`);
    assert.equal(n.rows[0].n, 1);
    await pg.query(`update public.payment_authorizations set status = 'expired' where reference_id = 'RA-1'`);
    await insert(pg, 'RA-1', 'pending'); // renewal possible once resolved
    await insert(pg, 'RA-2', 'pending');
    await pg.query(`update public.payment_authorizations set status = 'amount_mismatch' where reference_id = 'RA-2'`);
    await assert.rejects(insert(pg, 'RA-2', 'pending'), isUniqueViolation);
    for (const s of ['expired', 'canceled', 'failed', 'duplicate_canceled', 'capture_failed']) await insert(pg, 'RA-2', s);
  });

  test('correct expanded index already in place: the migration changes nothing', async () => {
    const pg = await db(INDEX(`(reference_id) where status in (${EXPANDED})`));
    const before = await liveDefinition(pg);
    await pg.exec(MIGRATION);
    assert.equal(await liveDefinition(pg), before);
    assert.equal((await verify(pg)).live.is_expanded_index, true);
  });

  test('repeated migration is a no-op', async () => {
    const pg = await db();
    await pg.exec(MIGRATION);
    const once = await liveDefinition(pg);
    await pg.exec(MIGRATION);
    await pg.exec(MIGRATION);
    assert.equal(await liveDefinition(pg), once);
    assert.deepEqual(await indexNames(pg), ['payment_authorizations_active_reference_idx', 'payment_authorizations_pkey']);
  });

  // The reviewer's reproduction and its variants: right statuses, wrong protection.
  const WEAKENED = {
    'expanded statuses plus an amount filter': `(reference_id) where status in (${EXPANDED}) and amount_cents > 100000`,
    'expanded statuses plus a package filter': `(reference_id) where status in (${EXPANDED}) and package = 'gold'`,
    'expanded statuses with OR logic': `(reference_id) where status in (${EXPANDED}) or amount_cents > 100000`,
    'expanded statuses negated': `(reference_id) where not (status in (${EXPANDED}))`,
    'expanded statuses on the wrong columns': `(reference_id, package) where status in (${EXPANDED})`,
    'expanded statuses on an expression': `(lower(reference_id)) where status in (${EXPANDED})`,
    'previous statuses plus an amount filter': `(reference_id) where status in (${PREVIOUS}) and amount_cents > 100000`,
    'previous statuses with OR logic': `(reference_id) where status in (${PREVIOUS}) or package = 'gold'`,
    'previous statuses on the wrong columns': `(package) where status in (${PREVIOUS})`,
    'previous statuses in a different order': `(reference_id) where status in ('authorized', 'pending', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain')`,
  };
  for (const [name, body] of Object.entries(WEAKENED)) {
    test(`refused, nothing changed: ${name}`, async () => {
      const pg = await db(INDEX(body));
      await refused(pg, MIGRATION, /is not the expected index/);
      const v = await verify(pg);
      assert.equal(v.live.is_expanded_index, false);
      assert.equal(v.live.is_previous_index, false, 'verification flags it as neither known-good index');
    });
  }

  test('reviewer reproduction: the weakened expanded index lets a low-amount duplicate through, and is now refused', async () => {
    const pg = await db();
    await pg.exec(MIGRATION);
    await pg.exec(`drop index public.payment_authorizations_active_reference_idx; ${INDEX(`(reference_id) where status in (${EXPANDED}) and amount_cents > 100000`)}`);
    await insert(pg, 'RA-5', 'amount_mismatch', { amount: 5181 });
    await insert(pg, 'RA-5', 'pending', { amount: 5181 }); // both succeed under the weakened index
    await refused(pg, MIGRATION, /is not the expected index/);
    await refused(pg, ROLLBACK, /is not the expanded index/);
  });

  test('non-unique index with the right predicate: refused', async () => {
    const pg = await db(`create index payment_authorizations_active_reference_idx on public.payment_authorizations (reference_id) where status in (${PREVIOUS});`);
    await refused(pg, MIGRATION, /is not the expected index/);
  });

  test('invalid index: refused', async () => {
    const pg = await db();
    await pg.exec(`update pg_index set indisvalid = false where indexrelid = 'public.payment_authorizations_active_reference_idx'::regclass`);
    await refused(pg, MIGRATION, /is not the expected index/);
  });

  test('index of that name on another table: refused', async () => {
    const pg = new PGlite();
    await pg.exec(TABLE);
    await pg.exec(`create table public.other_table (reference_id text, status text); create unique index payment_authorizations_active_reference_idx on public.other_table (reference_id) where status in (${PREVIOUS});`);
    await assert.rejects(pg.exec(MIGRATION), /is not the expected index/);
    await pg.exec('rollback');
  });

  test('missing index: refused', async () => {
    const pg = new PGlite();
    await pg.exec(TABLE);
    await assert.rejects(pg.exec(MIGRATION), /is missing/);
    await pg.exec('rollback');
  });

  test('pre-flight: conflicting rows stop the migration, list the bookings, and keep the old protection', async () => {
    const pg = await db();
    await insert(pg, 'RA-7', 'amount_mismatch');
    await insert(pg, 'RA-7', 'authorized');
    await insert(pg, 'RA-8', 'amount_mismatch');
    await refused(pg, MIGRATION, /resolve these bookings first: RA-7 \(amount_mismatch #1, authorized #2\)\. Nothing changed\./);
    await insert(pg, 'RA-8', 'pending');
    await assert.rejects(insert(pg, 'RA-8', 'authorized'), isUniqueViolation, 'old index still enforced');
  });

  test('before migration the same second attempt is accepted (the gap being closed)', async () => {
    const pg = await db();
    await insert(pg, 'RA-1', 'amount_mismatch');
    await insert(pg, 'RA-1', 'pending');
  });

  test('rollback restores exactly the previous index, is re-runnable, and needs no data change', async () => {
    const pg = await db();
    const original = await liveDefinition(pg);
    await pg.exec(MIGRATION);
    await insert(pg, 'RA-4', 'amount_mismatch');
    await pg.exec(ROLLBACK);
    assert.equal(await liveDefinition(pg), original);
    const v = await verify(pg);
    assert.equal(v.live.is_previous_index, true);
    assert.equal(v.live.is_expanded_index, false);
    await pg.exec(ROLLBACK);
    assert.equal(await liveDefinition(pg), original);
    assert.deepEqual(await indexNames(pg), ['payment_authorizations_active_reference_idx', 'payment_authorizations_pkey']);
    await insert(pg, 'RA-4', 'pending'); // allowed again, as before the migration
    // Re-applying the migration now meets conflicting rows: refused, rolled-back index kept.
    await refused(pg, MIGRATION, /resolve these bookings first: RA-4/);
  });

  test('verification SQL changes nothing and reports the expected results', async () => {
    const pg = await db();
    await pg.exec(MIGRATION);
    await insert(pg, 'RA-3', 'amount_mismatch');
    const before = await liveDefinition(pg);
    const v = await verify(pg);
    assert.equal(v.live.index_exists, true);
    assert.equal(v.live.is_expanded_index, true);
    assert.deepEqual(v.leftovers, []);
    assert.deepEqual(v.duplicates, []);
    assert.equal(v.mismatches.length, 1);
    assert.equal(await liveDefinition(pg), before);
    const temp = await pg.query(`select count(*)::int as n from pg_class where relname like 'ra01_%'`);
    assert.equal(temp.rows[0].n, 0);
    const fn = await pg.query(`select count(*)::int as n from pg_proc where proname = 'ra01_index_matches'`);
    assert.equal(fn.rows[0].n, 0, 'no function left behind');
  });
});
