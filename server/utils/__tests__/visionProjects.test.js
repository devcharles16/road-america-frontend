import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ValidationError,
  diffChanges,
  reviewFlags,
  scheduleState,
  summarize,
  enrichProject,
  todayIn,
  validateChanges,
} from '../visionProjects.js';
import { parseArgs, parseSets, run } from '../../scripts/visionProjects.js';

const base = { owner: 'Alex', status: 'in_progress', deadline_status: 'target', target_deadline: '2027-01-15' };

test('todayIn uses the business time zone, not UTC', () => {
  // 03:30 UTC on Mar 5 is still Mar 4 in New York.
  const now = new Date('2027-03-05T03:30:00Z');
  assert.equal(todayIn('America/New_York', now), '2027-03-04');
  assert.equal(todayIn('UTC', now), '2027-03-05');
});

test('scheduleState: overdue, due today, due soon, scheduled', () => {
  assert.deepEqual(scheduleState({ ...base, target_deadline: '2026-12-27' }, '2026-12-28'), { state: 'overdue', daysRemaining: -1 });
  assert.deepEqual(scheduleState({ ...base, target_deadline: '2026-12-28' }, '2026-12-28'), { state: 'due_soon', daysRemaining: 0 });
  assert.deepEqual(scheduleState({ ...base, target_deadline: '2027-01-04' }, '2026-12-28'), { state: 'due_soon', daysRemaining: 7 });
  assert.deepEqual(scheduleState({ ...base, target_deadline: '2027-01-05' }, '2026-12-28'), { state: 'scheduled', daysRemaining: 8 });
});

test('scheduleState: never alarms on closed, on-hold or unscheduled projects', () => {
  for (const status of ['reported_completed', 'completed', 'cancelled']) {
    assert.equal(scheduleState({ ...base, status, target_deadline: '2020-01-01' }, '2026-12-28').state, 'closed');
  }
  assert.equal(scheduleState({ ...base, status: 'on_hold', target_deadline: '2020-01-01' }, '2026-12-28').state, 'on_hold');
  assert.equal(scheduleState({ ...base, target_deadline: null, deadline_status: 'unscheduled' }, '2026-12-28').state, 'unscheduled');
});

test('scheduleState: a pending-review deadline is still tracked as a target', () => {
  const p = { ...base, deadline_status: 'pending_review', target_deadline: '2027-03-10' };
  assert.deepEqual(scheduleState(p, '2027-03-09'), { state: 'due_soon', daysRemaining: 1 });
  assert.deepEqual(scheduleState(p, '2027-03-11'), { state: 'overdue', daysRemaining: -1 });
});

test('reviewFlags: missing owner, unconfirmed status, unverified completion, pending deadline', () => {
  const codes = (p) => reviewFlags(p).map((f) => f.code);
  assert.deepEqual(codes(base), []);
  assert.deepEqual(codes({ ...base, owner: null, status: 'unconfirmed' }), ['owner_missing', 'status_unconfirmed']);
  assert.deepEqual(codes({ ...base, deadline_status: 'pending_review' }), ['deadline_pending_review']);
  assert.deepEqual(codes({ ...base, owner: null, status: 'reported_completed' }), ['owner_missing', 'completion_unverified']);
  assert.deepEqual(codes({ ...base, owner: null, status: 'completed' }), []);
  assert.deepEqual(codes({ ...base, owner: null, status: 'cancelled' }), []);
});

test('summarize counts overdue, due soon and needs review', () => {
  const today = '2026-12-28';
  const ps = [
    { ...base, target_deadline: '2026-12-20' },
    { ...base, target_deadline: '2026-12-30', owner: null },
    { ...base, status: 'reported_completed', owner: null, target_deadline: null, deadline_status: 'unscheduled' },
  ].map((p) => enrichProject(p, today));
  const s = summarize(ps);
  assert.equal(s.overdue, 1);
  assert.equal(s.dueSoon, 1);
  assert.equal(s.needsReview, 2);
  assert.equal(s.reportedCompleted, 1);
  assert.equal(s.open, 2);
});

test('validateChanges rejects unknown fields and bad values', () => {
  assert.throws(() => validateChanges({ version: 3 }), ValidationError);
  assert.throws(() => validateChanges({ updated_by_label: 'x' }), ValidationError);
  assert.throws(() => validateChanges({ status: 'done' }), ValidationError);
  assert.throws(() => validateChanges({ target_deadline: '2027-02-30' }), ValidationError);
  assert.throws(() => validateChanges({ target_deadline: 'Jan 3' }), ValidationError);
  assert.throws(() => validateChanges({ title: '   ' }), ValidationError);
  assert.throws(() => validateChanges({ owner: 5 }), ValidationError);
  assert.throws(() => validateChanges({ deadline_status: 'unscheduled', target_deadline: '2027-01-03' }), ValidationError);
  assert.throws(() => validateChanges({ deadline_status: 'target', target_deadline: null }), ValidationError);
  assert.throws(() => validateChanges({}, { creating: true }), ValidationError);
  assert.throws(() => validateChanges(['owner']), ValidationError);
});

test('validateChanges trims text and turns blanks into null', () => {
  assert.deepEqual(validateChanges({ owner: '  Alex ', blockers: '   ', target_deadline: '2027-01-03' }), {
    owner: 'Alex',
    blockers: null,
    target_deadline: '2027-01-03',
  });
});

test('diffChanges lists only real changes', () => {
  assert.deepEqual(diffChanges({ owner: 'Alex', blockers: null }, { owner: 'Alex', blockers: 'Waiting on vendor' }), [
    { field: 'blockers', from: null, to: 'Waiting on vendor' },
  ]);
});

test('CLI argument parsing', () => {
  const { command, args, opts } = parseArgs(['update', 'abc', '--version', '3', '--actor', 'Claude (requested by Alex)', '--set', 'owner=Alex', '--set', 'blockers=', '--apply']);
  assert.equal(command, 'update');
  assert.deepEqual(args, ['abc']);
  assert.equal(opts.version, 3);
  assert.equal(opts.apply, true);
  assert.deepEqual(parseSets(opts.set), { owner: 'Alex', blockers: null });
  assert.deepEqual(parseSets(['next_action=Call carrier = today']), { next_action: 'Call carrier = today' });
  assert.throws(() => parseSets(['version=4']));
  assert.throws(() => parseArgs(['list', '--force']));
});

test('CLI update is a dry run without --apply and requires an actor', async () => {
  let rpcCalls = 0;
  const project = { id: 'p1', title: 'Example project A', version: 2, owner: null, status: 'unconfirmed', deadline_status: 'target', target_deadline: '2027-04-17' };
  const db = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: project, error: null }) }) }) }),
    rpc: async () => {
      rpcCalls++;
      return { data: project, error: null };
    },
  };
  const lines = [];
  await run(db, ['update', 'p1', '--version', '2', '--actor', 'Claude (requested by Alex)', '--set', 'owner=Alex'], (l) => lines.push(l));
  assert.equal(rpcCalls, 0);
  assert.ok(lines.some((l) => l.includes('owner: ∅ → Alex')));
  assert.ok(lines.some((l) => l.startsWith('DRY RUN')));

  await assert.rejects(() => run(db, ['update', 'p1', '--version', '2', '--set', 'owner=Alex', '--apply'], () => {}), /--actor is required/);
  assert.equal(rpcCalls, 0);

  await run(db, ['update', 'p1', '--version', '2', '--actor', 'Claude (requested by Alex)', '--set', 'owner=Alex', '--apply'], () => {});
  assert.equal(rpcCalls, 1);
});

test('server mounts the Vision & Projects API behind auth and the admin role', () => {
  const src = fs.readFileSync(new URL('../../index.js', import.meta.url), 'utf8');
  assert.match(src, /app\.use\("\/api\/admin\/vision-projects", requireAuth, requireRole\("admin"\), adminVisionProjectsRouter\)/);
});

test('listHistory asks Supabase to hide display-order rows but keep created/note rows', async () => {
  const { listHistory, VISIBLE_HISTORY_FILTER } = await import('../visionProjects.js');
  assert.equal(VISIBLE_HISTORY_FILTER, 'field.is.null,field.not.in.(sort_order)');
  const calls = [];
  const q = {
    select: (c) => (calls.push(['select', c]), q),
    or: (e) => (calls.push(['or', e]), q),
    order: (c) => (calls.push(['order', c]), q),
    limit: (n) => (calls.push(['limit', n]), q),
    eq: (c, v) => (calls.push(['eq', c, v]), q),
    then: (r) => r({ data: [{ id: 1, field: null, ra_projects: { title: 'T' } }], error: null }),
  };
  const rows = await listHistory({ from: () => q }, { projectId: 'p1', limit: 5 });
  assert.deepEqual(calls.find((c) => c[0] === 'or'), ['or', VISIBLE_HISTORY_FILTER]);
  assert.deepEqual(calls.find((c) => c[0] === 'eq'), ['eq', 'project_id', 'p1']);
  assert.equal(rows[0].project_title, 'T');
});
