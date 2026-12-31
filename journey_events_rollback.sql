-- Rollback for journey_events_setup.sql.
--
-- Prepared for review. NOT applied by Claude. Run manually in the Supabase
-- SQL editor only if the journey analytics must be removed.
--
-- Order: first deploy (or roll back to) a backend without journey analytics,
-- or set JOURNEY_ANALYTICS_DISABLED=true, and remove "journey_events" from
-- server/security/exposureCheck.js; then run this. The backend never fails
-- a customer request when this table is missing, it only stops recording.
--
-- This permanently deletes the analytics history (no customer, quote,
-- booking or payment data is affected). Export it first if it is needed:
--   copy (select * from public.journey_events) to stdout with csv header;

begin;
drop table if exists public.journey_events;
commit;

select to_regclass('public.journey_events') is null as rolled_back;
