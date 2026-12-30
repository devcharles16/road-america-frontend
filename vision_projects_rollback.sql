-- Rollback for vision_projects_setup.sql.
--
-- WARNING: this permanently deletes the Vision & Projects data and its
-- change history. Export first if anything in it should be kept:
--   select * from public.ra_projects;
--   select * from public.ra_project_history order by changed_at;
--   select * from public.ra_vision;
--   select * from public.ra_vision_history order by changed_at;
-- Touches no other table.

begin;
drop function if exists public.ra_project_save(uuid, integer, jsonb, uuid, text, text);
drop function if exists public.ra_vision_save(jsonb, uuid, text, text);
drop table if exists public.ra_project_history;
drop table if exists public.ra_projects;
drop table if exists public.ra_vision_history;
drop table if exists public.ra_vision;
drop function if exists public.ra_reject_history_change();
drop function if exists public.ra_require_save_function();
commit;
