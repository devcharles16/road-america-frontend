-- Rollback for payment_authorizations_capture_before.sql. Not run automatically.
--
-- Preferred rollback: redeploy the previous backend and LEAVE this column in
-- place. Nothing else reads it, so an unused nullable column is harmless,
-- and keeping it preserves any deadlines already recorded.
--
-- Dropping the column is destructive (recorded deadlines are lost) and is
-- only needed if the column itself must be removed. Do it deliberately, and
-- only AFTER the backend that writes it has been rolled back: the current
-- backend tolerates the column being absent, but the drop should still not
-- race a deployment.
--
-- Optional check before dropping (how many deadlines would be lost):
--
--   select count(*) from public.payment_authorizations where capture_before is not null;

begin;

alter table public.payment_authorizations drop column if exists capture_before;

commit;
