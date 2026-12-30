-- Patch for databases migrated with vision_projects_setup.sql from commit 374a9289 or earlier.
--
-- Replaces ONLY public.ra_project_save so a version conflict raises SQLSTATE P0001
-- instead of 40001. PostgREST automatically retries 40001 (serialization failure), so a
-- stale edit looped until the API gateway timed out instead of returning
-- "changed by someone else". Every retry was rolled back: no data was affected.
--
-- Touches no table, row, trigger or other function. Safe to run more than once.
-- The function body below is identical to the one in vision_projects_setup.sql.

begin;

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

revoke all on function public.ra_project_save(uuid, integer, jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.ra_project_save(uuid, integer, jsonb, uuid, text, text) to service_role;

commit;
