-- Admin "Vision & Projects" section: schema only.
--
-- Prepared for review. NOT applied by Claude. Run manually in the Supabase
-- SQL editor once approved. Rollback: vision_projects_rollback.sql.
--
-- This file deliberately contains NO business content. The repository is
-- public; the vision text, deadlines and project list are loaded from a
-- separate private seed file that is never committed (see
-- VISION_PROJECTS.md).
--
-- Access model (same as the other private tables):
--   * RLS is enabled and there are NO policies, and every privilege is
--     revoked from anon/authenticated. The browser can never read or write
--     these tables directly, even with a valid login.
--   * Only service_role (the Express server and the local admin CLI) can
--     reach them. The Express routes require an authenticated user whose
--     profiles.role is 'admin'.
--   * All project writes go through ra_project_save(). A trigger rejects any
--     other insert/update on ra_projects, so every change lands in
--     ra_project_history with a date and the person who made it.
--   * ra_project_history and ra_vision_history are append-only (update,
--     delete and truncate are rejected for every role).
--
-- Safe to run more than once: IF NOT EXISTS / CREATE OR REPLACE throughout.
-- No DROP, DELETE or TRUNCATE of existing data. Touches no existing table.

begin;

-- ---------------------------------------------------------------------------
-- Vision (one JSON document) and its history
-- ---------------------------------------------------------------------------
create table if not exists public.ra_vision (
  id smallint primary key default 1 check (id = 1),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  updated_by_label text not null
);

create table if not exists public.ra_vision_history (
  id bigint generated always as identity primary key,
  changed_at timestamptz not null default now(),
  changed_by uuid,
  changed_by_label text not null,
  previous_content jsonb,
  new_content jsonb not null,
  note text
);

-- ---------------------------------------------------------------------------
-- Projects and their change history
-- ---------------------------------------------------------------------------
create table if not exists public.ra_projects (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 200),
  description text,
  owner text,
  -- A target, never a delivery guarantee. NULL = unscheduled.
  target_deadline date,
  deadline_status text not null default 'unscheduled'
    check (deadline_status in ('target', 'pending_review', 'unscheduled')),
  -- 'unconfirmed' = nobody has confirmed the real status yet (flagged for
  -- review). 'reported_completed' = reported done in a source document but
  -- not independently verified. Nothing ever sets 'completed' automatically.
  status text not null default 'unconfirmed'
    check (status in ('unconfirmed', 'not_started', 'in_progress', 'blocked',
                      'on_hold', 'reported_completed', 'completed', 'cancelled')),
  next_action text,
  blockers text,
  notes text,
  source text,
  sort_order integer not null default 0,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by_label text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  updated_by_label text not null,
  constraint ra_projects_deadline_consistent
    check ((target_deadline is null) = (deadline_status = 'unscheduled'))
);

create index if not exists ra_projects_sort_idx on public.ra_projects (sort_order, created_at);

create table if not exists public.ra_project_history (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.ra_projects(id) on delete restrict,
  changed_at timestamptz not null default now(),
  changed_by uuid,
  changed_by_label text not null,
  change_type text not null check (change_type in ('created', 'updated', 'note')),
  field text,
  old_value text,
  new_value text,
  note text
);

create index if not exists ra_project_history_project_idx on public.ra_project_history (project_id, changed_at desc);
create index if not exists ra_project_history_changed_idx on public.ra_project_history (changed_at desc);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
create or replace function public.ra_reject_history_change() returns trigger
language plpgsql as $$
begin
  raise exception 'history is append-only' using errcode = 'P0001';
end;
$$;

drop trigger if exists ra_project_history_append_only on public.ra_project_history;
create trigger ra_project_history_append_only
  before update or delete on public.ra_project_history
  for each statement execute function public.ra_reject_history_change();
drop trigger if exists ra_project_history_no_truncate on public.ra_project_history;
create trigger ra_project_history_no_truncate
  before truncate on public.ra_project_history
  for each statement execute function public.ra_reject_history_change();

drop trigger if exists ra_vision_history_append_only on public.ra_vision_history;
create trigger ra_vision_history_append_only
  before update or delete on public.ra_vision_history
  for each statement execute function public.ra_reject_history_change();
drop trigger if exists ra_vision_history_no_truncate on public.ra_vision_history;
create trigger ra_vision_history_no_truncate
  before truncate on public.ra_vision_history
  for each statement execute function public.ra_reject_history_change();

-- Writes to ra_projects / ra_vision must come from the save functions,
-- which set this transaction-local flag and always record history.
create or replace function public.ra_require_save_function() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('ra.via_save_function', true), '') <> 'on' then
    raise exception 'write % directly is not allowed; use the save function so history is recorded', tg_table_name
      using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists ra_projects_via_save on public.ra_projects;
create trigger ra_projects_via_save
  before insert or update or delete on public.ra_projects
  for each row execute function public.ra_require_save_function();
drop trigger if exists ra_vision_via_save on public.ra_vision;
create trigger ra_vision_via_save
  before insert or update or delete on public.ra_vision
  for each row execute function public.ra_require_save_function();

-- ---------------------------------------------------------------------------
-- ra_project_save: the only way to create or change a project.
--   p_project_id NULL      -> create (p_changes must include title)
--   p_expected_version     -> required for updates; a mismatch raises
--                             'version_conflict' so two editors never
--                             silently overwrite each other.
--   p_changes              -> object of whitelisted fields; unknown keys are
--                             rejected. Empty strings become NULL.
--   p_actor_label          -> required: who made the change (shown in history).
--   p_note                 -> optional reason, stored with the history rows.
-- ---------------------------------------------------------------------------
create or replace function public.ra_project_save(
  p_project_id uuid,
  p_expected_version integer,
  p_changes jsonb,
  p_actor_id uuid,
  p_actor_label text,
  p_note text default null
) returns public.ra_projects
language plpgsql as $$
declare
  v_allowed constant text[] := array['title', 'description', 'owner', 'target_deadline', 'deadline_status',
                                     'status', 'next_action', 'blockers', 'notes', 'source', 'sort_order'];
  v_label text := nullif(btrim(coalesce(p_actor_label, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_changes jsonb := coalesce(p_changes, '{}'::jsonb);
  v_key text;
  v_old public.ra_projects;
  v_new public.ra_projects;
  v_old_j jsonb;
  v_new_j jsonb;
  v_changed int := 0;
  v_creating boolean := p_project_id is null;
begin
  if v_label is null then
    raise exception 'actor label is required' using errcode = '22023';
  end if;
  if jsonb_typeof(v_changes) <> 'object' then
    raise exception 'changes must be an object' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_changes) loop
    if not v_key = any (v_allowed) then
      raise exception 'field % cannot be changed', v_key using errcode = '22023';
    end if;
  end loop;

  perform set_config('ra.via_save_function', 'on', true);

  if v_creating then
    v_old := null;
    v_new.id := gen_random_uuid();
    v_new.status := 'unconfirmed';
    v_new.deadline_status := 'unscheduled';
    v_new.sort_order := 0;
    v_new.version := 1;
  else
    select * into v_old from public.ra_projects where id = p_project_id for update;
    if not found then
      raise exception 'project not found' using errcode = 'P0002';
    end if;
    if p_expected_version is null or p_expected_version <> v_old.version then
      -- Must NOT use 40001/40P01: PostgREST retries those automatically, so a
      -- conflict would loop until the API gateway times out.
      raise exception 'version_conflict' using errcode = 'P0001',
        detail = format('expected version %s, current version %s', p_expected_version, v_old.version);
    end if;
    v_new := v_old;
  end if;

  if v_changes ? 'title' then v_new.title := nullif(btrim(v_changes->>'title'), ''); end if;
  if v_changes ? 'description' then v_new.description := nullif(btrim(v_changes->>'description'), ''); end if;
  if v_changes ? 'owner' then v_new.owner := nullif(btrim(v_changes->>'owner'), ''); end if;
  if v_changes ? 'status' then v_new.status := nullif(btrim(v_changes->>'status'), ''); end if;
  if v_changes ? 'next_action' then v_new.next_action := nullif(btrim(v_changes->>'next_action'), ''); end if;
  if v_changes ? 'blockers' then v_new.blockers := nullif(btrim(v_changes->>'blockers'), ''); end if;
  if v_changes ? 'notes' then v_new.notes := nullif(btrim(v_changes->>'notes'), ''); end if;
  if v_changes ? 'source' then v_new.source := nullif(btrim(v_changes->>'source'), ''); end if;
  if v_changes ? 'sort_order' then v_new.sort_order := coalesce((v_changes->>'sort_order')::integer, 0); end if;
  if v_changes ? 'target_deadline' then
    v_new.target_deadline := nullif(btrim(v_changes->>'target_deadline'), '')::date;
  end if;
  if v_changes ? 'deadline_status' then
    v_new.deadline_status := nullif(btrim(v_changes->>'deadline_status'), '');
  elsif v_new.target_deadline is null then
    v_new.deadline_status := 'unscheduled';
  elsif v_new.deadline_status = 'unscheduled' then
    v_new.deadline_status := 'target';
  end if;

  if v_new.title is null then
    raise exception 'title is required' using errcode = '22023';
  end if;
  if v_new.status is null then
    raise exception 'status is required' using errcode = '22023';
  end if;

  v_new.updated_at := now();
  v_new.updated_by := p_actor_id;
  v_new.updated_by_label := v_label;

  if v_creating then
    v_new.created_at := now();
    v_new.created_by_label := v_label;
    insert into public.ra_projects select v_new.*;
    -- One "Project created" entry. The initial values live on the project
    -- row itself; every later change records its old and new value, so the
    -- starting state can always be reconstructed.
    insert into public.ra_project_history (project_id, changed_by, changed_by_label, change_type, new_value, note)
    values (v_new.id, p_actor_id, v_label, 'created', v_new.title, v_note);
    return v_new;
  end if;

  v_old_j := to_jsonb(v_old);
  v_new_j := to_jsonb(v_new);
  for v_key in select unnest(v_allowed) loop
    if (v_old_j->>v_key) is distinct from (v_new_j->>v_key) then
      v_changed := v_changed + 1;
      insert into public.ra_project_history (project_id, changed_by, changed_by_label, change_type, field, old_value, new_value, note)
      values (v_old.id, p_actor_id, v_label, 'updated', v_key, v_old_j->>v_key, v_new_j->>v_key, v_note);
    end if;
  end loop;

  if v_changed = 0 then
    if v_note is not null then
      insert into public.ra_project_history (project_id, changed_by, changed_by_label, change_type, note)
      values (v_old.id, p_actor_id, v_label, 'note', v_note);
    end if;
    return v_old;
  end if;

  v_new.version := v_old.version + 1;
  update public.ra_projects set
    title = v_new.title, description = v_new.description, owner = v_new.owner,
    target_deadline = v_new.target_deadline, deadline_status = v_new.deadline_status,
    status = v_new.status, next_action = v_new.next_action, blockers = v_new.blockers,
    notes = v_new.notes, source = v_new.source, sort_order = v_new.sort_order,
    version = v_new.version, updated_at = v_new.updated_at,
    updated_by = v_new.updated_by, updated_by_label = v_new.updated_by_label
  where id = v_old.id;
  return v_new;
end;
$$;

create or replace function public.ra_vision_save(
  p_content jsonb,
  p_actor_id uuid,
  p_actor_label text,
  p_note text default null
) returns public.ra_vision
language plpgsql as $$
declare
  v_label text := nullif(btrim(coalesce(p_actor_label, '')), '');
  v_prev jsonb;
  v_row public.ra_vision;
begin
  if v_label is null then
    raise exception 'actor label is required' using errcode = '22023';
  end if;
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'vision content must be an object' using errcode = '22023';
  end if;
  perform set_config('ra.via_save_function', 'on', true);
  select content into v_prev from public.ra_vision where id = 1 for update;
  insert into public.ra_vision (id, content, updated_at, updated_by, updated_by_label)
  values (1, p_content, now(), p_actor_id, v_label)
  on conflict (id) do update set content = excluded.content, updated_at = excluded.updated_at,
    updated_by = excluded.updated_by, updated_by_label = excluded.updated_by_label
  returning * into v_row;
  insert into public.ra_vision_history (changed_by, changed_by_label, previous_content, new_content, note)
  values (p_actor_id, v_label, v_prev, p_content, nullif(btrim(coalesce(p_note, '')), ''));
  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: server (service_role) only
-- ---------------------------------------------------------------------------
alter table public.ra_vision enable row level security;
alter table public.ra_vision_history enable row level security;
alter table public.ra_projects enable row level security;
alter table public.ra_project_history enable row level security;

-- Supabase's default privileges grant ALL on new tables to service_role too,
-- so revoke from it as well and grant back only what the server needs.
revoke all on public.ra_vision, public.ra_vision_history, public.ra_projects, public.ra_project_history
  from public, anon, authenticated, service_role;
grant select on public.ra_vision, public.ra_vision_history, public.ra_projects, public.ra_project_history
  to service_role;
grant insert, update on public.ra_vision, public.ra_projects to service_role;
grant insert on public.ra_vision_history, public.ra_project_history to service_role;

revoke all on function public.ra_project_save(uuid, integer, jsonb, uuid, text, text) from public, anon, authenticated;
revoke all on function public.ra_vision_save(jsonb, uuid, text, text) from public, anon, authenticated;
revoke all on function public.ra_reject_history_change() from public, anon, authenticated;
revoke all on function public.ra_require_save_function() from public, anon, authenticated;
grant execute on function public.ra_project_save(uuid, integer, jsonb, uuid, text, text) to service_role;
grant execute on function public.ra_vision_save(jsonb, uuid, text, text) to service_role;

commit;
