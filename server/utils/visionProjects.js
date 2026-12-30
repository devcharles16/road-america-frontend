// Shared logic for the admin "Vision & Projects" section. Used by the
// Express routes (routes/adminVisionProjectsRouter.js) and by the local
// admin CLI (scripts/visionProjects.js), so both write through exactly the
// same path: the ra_project_save / ra_vision_save database functions, which
// always record dated history with the person who made the change.
//
// Deadlines are targets, not delivery guarantees. Nothing here ever marks a
// project complete or changes its status on its own.

export const PROJECT_STATUSES = [
  'unconfirmed',
  'not_started',
  'in_progress',
  'blocked',
  'on_hold',
  'reported_completed',
  'completed',
  'cancelled',
];

export const DEADLINE_STATUSES = ['target', 'pending_review', 'unscheduled'];

export const EDITABLE_FIELDS = [
  'title',
  'description',
  'owner',
  'target_deadline',
  'deadline_status',
  'status',
  'next_action',
  'blockers',
  'notes',
  'source',
  'sort_order',
];

// Not tracked for deadlines: done (as reported or confirmed) or cancelled.
const CLOSED_STATUSES = new Set(['reported_completed', 'completed', 'cancelled']);

export const DUE_SOON_DAYS = 7;
export const PROJECTS_TIMEZONE = process.env.PROJECTS_TIMEZONE || 'America/New_York';

const TEXT_LIMITS = {
  title: 200,
  owner: 120,
  description: 4000,
  next_action: 2000,
  blockers: 2000,
  notes: 4000,
  source: 500,
};

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** Calendar date (YYYY-MM-DD) for `now` in the given IANA time zone. */
export function todayIn(timeZone = PROJECTS_TIMEZONE, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000);
}

/**
 * Deadline indicator for one project.
 * state: 'closed' | 'on_hold' | 'unscheduled' | 'overdue' | 'due_soon' | 'scheduled'
 * daysRemaining: negative when overdue, 0 when due today, null when no date applies.
 */
export function scheduleState(project, today, dueSoonDays = DUE_SOON_DAYS) {
  if (CLOSED_STATUSES.has(project.status)) return { state: 'closed', daysRemaining: null };
  if (project.status === 'on_hold') return { state: 'on_hold', daysRemaining: null };
  if (!project.target_deadline) return { state: 'unscheduled', daysRemaining: null };
  const daysRemaining = daysBetween(today, project.target_deadline);
  if (daysRemaining < 0) return { state: 'overdue', daysRemaining };
  if (daysRemaining <= dueSoonDays) return { state: 'due_soon', daysRemaining };
  return { state: 'scheduled', daysRemaining };
}

/** Items a person should look at. Never changes the project itself. */
export function reviewFlags(project) {
  if (CLOSED_STATUSES.has(project.status) && project.status !== 'reported_completed') return [];
  const flags = [];
  if (!project.owner) flags.push({ code: 'owner_missing', label: 'Owner not assigned' });
  if (project.status === 'unconfirmed') flags.push({ code: 'status_unconfirmed', label: 'Status not confirmed' });
  if (project.status === 'reported_completed') {
    flags.push({ code: 'completion_unverified', label: 'Reported completed, not verified' });
  }
  if (project.deadline_status === 'pending_review') {
    flags.push({ code: 'deadline_pending_review', label: 'Target deadline pending review' });
  }
  return flags;
}

export function enrichProject(project, today) {
  return { ...project, schedule: scheduleState(project, today), reviewFlags: reviewFlags(project) };
}

export function summarize(projects) {
  return {
    overdue: projects.filter((p) => p.schedule.state === 'overdue').length,
    dueSoon: projects.filter((p) => p.schedule.state === 'due_soon').length,
    needsReview: projects.filter((p) => p.reviewFlags.length > 0).length,
    reportedCompleted: projects.filter((p) => p.status === 'reported_completed').length,
    open: projects.filter((p) => !CLOSED_STATUSES.has(p.status)).length,
  };
}

/**
 * Validates and normalizes a change set before it reaches the database
 * (which validates again). Unknown fields are rejected, not ignored.
 */
export function validateChanges(changes, { creating = false } = {}) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    throw new ValidationError('changes must be an object');
  }
  const out = {};
  for (const [key, raw] of Object.entries(changes)) {
    if (!EDITABLE_FIELDS.includes(key)) throw new ValidationError(`field "${key}" cannot be changed`);
    if (key === 'sort_order') {
      if (!Number.isInteger(raw)) throw new ValidationError('sort_order must be a whole number');
      out[key] = raw;
      continue;
    }
    if (raw !== null && typeof raw !== 'string') throw new ValidationError(`${key} must be text or null`);
    const value = raw === null ? null : raw.trim() || null;
    if (key === 'target_deadline' && value !== null && !isIsoDate(value)) {
      throw new ValidationError('target_deadline must be a date in YYYY-MM-DD format');
    }
    if (key === 'status' && !PROJECT_STATUSES.includes(value)) {
      throw new ValidationError(`status must be one of: ${PROJECT_STATUSES.join(', ')}`);
    }
    if (key === 'deadline_status' && !DEADLINE_STATUSES.includes(value)) {
      throw new ValidationError(`deadline_status must be one of: ${DEADLINE_STATUSES.join(', ')}`);
    }
    if (key === 'title' && !value) throw new ValidationError('title cannot be empty');
    if (TEXT_LIMITS[key] && value && value.length > TEXT_LIMITS[key]) {
      throw new ValidationError(`${key} is too long (max ${TEXT_LIMITS[key]} characters)`);
    }
    out[key] = value;
  }
  if (creating && !out.title) throw new ValidationError('title is required');
  if ('deadline_status' in out || 'target_deadline' in out) {
    const ds = out.deadline_status;
    const td = out.target_deadline;
    if (ds === 'unscheduled' && td) throw new ValidationError('an unscheduled project cannot have a target deadline');
    if ((ds === 'target' || ds === 'pending_review') && td === null) {
      throw new ValidationError('a target deadline date is required unless the project is unscheduled');
    }
  }
  return out;
}

function validateActor(actor) {
  const label = typeof actor?.label === 'string' ? actor.label.trim() : '';
  if (!label) throw new ValidationError('actor label is required');
  if (label.length > 200) throw new ValidationError('actor label is too long');
  return { id: actor.id || null, label };
}

function normalizeNote(note) {
  if (note === undefined || note === null) return null;
  if (typeof note !== 'string') throw new ValidationError('note must be text');
  const t = note.trim();
  if (t.length > 2000) throw new ValidationError('note is too long (max 2000 characters)');
  return t || null;
}

function mapDbError(error) {
  const msg = error?.message || String(error);
  if (/version_conflict/.test(msg)) {
    return new ConflictError('This project was changed by someone else. Reload it and apply your edit again.');
  }
  if (error?.code === 'P0002' || /project not found/.test(msg)) return new NotFoundError('Project not found');
  if (error?.code === '22023' || error?.code === '23514' || error?.code === '22007' || error?.code === '22008') {
    return new ValidationError(msg);
  }
  return error instanceof Error ? error : new Error(msg);
}

// ---------------------------------------------------------------------------
// Data access (db = a service-role Supabase client)
// ---------------------------------------------------------------------------

export async function loadOverview(db, { now = new Date(), timeZone = PROJECTS_TIMEZONE } = {}) {
  const [visionRes, projectsRes] = await Promise.all([
    db.from('ra_vision').select('content, updated_at, updated_by_label').eq('id', 1).maybeSingle(),
    db.from('ra_projects').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
  ]);
  if (visionRes.error) throw visionRes.error;
  if (projectsRes.error) throw projectsRes.error;
  const today = todayIn(timeZone, now);
  const projects = (projectsRes.data || []).map((p) => enrichProject(p, today));
  return {
    today,
    timeZone,
    dueSoonDays: DUE_SOON_DAYS,
    vision: visionRes.data || null,
    projects,
    summary: summarize(projects),
  };
}

export async function getProject(db, id, { now = new Date(), timeZone = PROJECTS_TIMEZONE } = {}) {
  const { data, error } = await db.from('ra_projects').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) throw new NotFoundError('Project not found');
  return enrichProject(data, todayIn(timeZone, now));
}

// Recorded in the database (complete audit trail) but not shown in the
// history people read: display order is a presentation detail.
export const HIDDEN_HISTORY_FIELDS = ['sort_order'];

// PostgREST: keep rows with no field (created / note) or a visible field.
export const VISIBLE_HISTORY_FILTER = `field.is.null,field.not.in.(${HIDDEN_HISTORY_FIELDS.join(',')})`;

export async function listHistory(db, { projectId = null, limit = 100 } = {}) {
  const n = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), 500);
  let q = db
    .from('ra_project_history')
    .select('id, project_id, changed_at, changed_by_label, change_type, field, old_value, new_value, note, ra_projects(title)')
    .or(VISIBLE_HISTORY_FILTER)
    .order('changed_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(n);
  if (projectId) q = q.eq('project_id', projectId);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []).map(({ ra_projects: proj, ...row }) => ({ ...row, project_title: proj?.title ?? null }));
}

export async function createProject(db, { changes, actor, note }) {
  const fields = validateChanges(changes, { creating: true });
  const who = validateActor(actor);
  const { data, error } = await db.rpc('ra_project_save', {
    p_project_id: null,
    p_expected_version: null,
    p_changes: fields,
    p_actor_id: who.id,
    p_actor_label: who.label,
    p_note: normalizeNote(note),
  });
  if (error) throw mapDbError(error);
  return data;
}

export async function updateProject(db, { id, expectedVersion, changes, actor, note }) {
  if (!id) throw new ValidationError('project id is required');
  if (!Number.isInteger(expectedVersion)) throw new ValidationError('expectedVersion is required');
  const fields = validateChanges(changes);
  const who = validateActor(actor);
  const n = normalizeNote(note);
  if (Object.keys(fields).length === 0 && !n) throw new ValidationError('nothing to change');
  const { data, error } = await db.rpc('ra_project_save', {
    p_project_id: id,
    p_expected_version: expectedVersion,
    p_changes: fields,
    p_actor_id: who.id,
    p_actor_label: who.label,
    p_note: n,
  });
  if (error) throw mapDbError(error);
  return data;
}

export async function saveVision(db, { content, actor, note }) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new ValidationError('vision content must be a JSON object');
  }
  const who = validateActor(actor);
  const { data, error } = await db.rpc('ra_vision_save', {
    p_content: content,
    p_actor_id: who.id,
    p_actor_label: who.label,
    p_note: normalizeNote(note),
  });
  if (error) throw mapDbError(error);
  return data;
}

/** Field-by-field preview of what an update would change (used by the CLI dry run). */
export function diffChanges(project, changes) {
  const out = [];
  for (const [key, value] of Object.entries(changes)) {
    const before = project[key] ?? null;
    if (String(before ?? '') !== String(value ?? '')) out.push({ field: key, from: before, to: value });
  }
  return out;
}
