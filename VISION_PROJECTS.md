# Admin: Vision & Projects

An admin-only section of the Admin console (`/admin/vision`, plus a summary
card on the `/admin` dashboard) showing the business vision, milestones,
profitability commitment, completed projects, and an editable project
backlog with deadline indicators and a dated change history.

**This repository is public.** The vision text, the project list and their
deadlines are business-private and are **never committed**. They live only in
the database. The initial data is loaded from a private seed file kept outside
the repository.

## Access and security

| Layer | Rule |
| --- | --- |
| Browser bundle | Contains only the page layout. All content is fetched at runtime after login. |
| Route `/admin/vision` | Admin role only (nested under `RequireRoles allowed={["admin"]}`). Hidden from employees in the sidebar and dashboard. |
| API `/api/admin/vision-projects` | `requireAuth` + `requireRole("admin")`. Responses are `Cache-Control: no-store, private`. |
| Database tables | RLS on, no policies, all privileges revoked from `anon`/`authenticated`. Only `service_role` (the server, or the CLI below) can read or write. |
| Writes | Only through `ra_project_save()` / `ra_vision_save()`. A trigger rejects any other write, so every change is recorded in history. |
| History | `ra_project_history` and `ra_vision_history` are append-only (update, delete and truncate are rejected for every role). |
| Edit conflicts | Each update must name the version it was based on; a stale edit is rejected (HTTP 409) instead of overwriting someone else's change. |

The person recorded in history is the signed-in admin's email (from the
session, never from the request body), or the `--actor` given to the CLI.

## Rules the data follows

- Deadlines are **targets, not delivery guarantees**. A deadline can be
  `Target`, `Target · pending review`, or `Unscheduled`.
- Nothing marks a project complete automatically. `Reported completed` means
  completion was reported in a source document and has not been verified; an
  admin can change it to `Completed (confirmed)` after checking.
- Unknown statuses are `Status not confirmed`. Projects with no owner, an
  unconfirmed status, an unverified completion, or a deadline pending review
  are flagged **Needs review**.
- **Overdue**: target date has passed and the project is not completed,
  reported completed, cancelled or on hold. **Due soon**: within 7 days
  (including today). Dates are evaluated in `America/New_York` (override with
  the server env var `PROJECTS_TIMEZONE`).
- History: creating a project is one "Project created" entry (its starting
  values stay on the project record, including its source). Every later field
  change records old and new values. Display-order changes are recorded in
  the database but not shown in the history.
- Automatic reminders are out of scope for this version.

## Release plan

### Why the migration comes before the merge

This change set includes the security-monitor update (the 4 new tables are on
the `LOCKED` list). The hourly **Scheduled checks** workflow runs from `main`,
and the backend's own monitor runs from the deployed server. A listed table
that does not exist yet is reported as "unverified", which is a FAIL. So the
tables must exist **before** this is merged or deployed.

### Deployment order

1. **Review and approve the PR.** Do not merge yet.
2. **Run the migration** — `vision_projects_setup.sql` in the Supabase SQL
   editor (one transaction; touches no existing table).
2a. **Databases already migrated from commit `374a9289` or earlier** (production was):
   run `vision_projects_patch_conflict_code.sql` once. It replaces only
   `ra_project_save`, so a version conflict returns "changed by someone else"
   instead of being retried by PostgREST until the gateway times out. No data
   is touched. Fresh installs already include the fix.
3. **Verify the database** — run `vision_projects_verify.sql` (read-only).
   Every row must be `ok = true`. If not, stop and roll back the application
   steps below (nothing has been deployed yet).
4. **Check public exposure from the branch** — on a trusted machine, from this
   branch: `SUPABASE_URL=… SUPABASE_ANON_KEY=… npm run security:exposure-check`
   must print `PASS` (the anon key cannot read any of the 14 locked tables).
5. **Load the private seed** — run the private seed file (kept outside this
   repository) once in the SQL editor. It refuses to run if data exists.
6. **Live Supabase checks** (server key, trusted machine, from `server/`):
   - `node scripts/visionProjects.js list` — overview query and ordering.
   - `node scripts/visionProjects.js history --limit 5` — history query, the
     `ra_projects(title)` embed and the display-order filter (expect
     "Project created" entries, no `sort_order` rows).
   - `node scripts/visionProjects.js update <id> --version <n> --actor "<admin> (release check)" --note "Release verification"`,
     check the dry run, then repeat with `--apply` — exercises the save
     function through PostgREST. It adds one dated note to that project's
     history and changes no field.
   - Repeat it with `--version <n+1>` and `--apply`: it must be rejected as
     changed by someone else (the version check works live). A note-only
     update does not change the version.
   - If a call fails with `PGRST202` (function not found), reload the API
     schema cache: `notify pgrst, 'reload schema';` and retry.
7. **Merge the PR** and deploy the **server** (Render), then the
   **frontend** (Netlify), if they do not auto-deploy from `main`.
8. **Browser checks with real accounts**:
   - Admin: `/admin` shows the Vision & Projects card; `/admin/vision` loads;
     one edit saves and appears in the change history with the admin's email.
   - Employee: no sidebar link, no dashboard card; `/admin/vision` redirects
     to `/login`.
9. **Monitoring**: the next hourly runs show `Scheduled check: PASS` (GitHub
   Actions) and `[security-monitor] check: PASS` (Render logs).

### Rollback (keeps all project data)

The database objects are additive and private, so rolling back the
application never requires touching data.

- **Application rollback**: use Render's and Netlify's "roll back to previous
  deploy", or revert the merge commit on `main` and redeploy. The page and API
  disappear; the tables, project data and history stay in the database,
  untouched and still closed to the public (RLS on, no browser grants).
- **Keep the monitor entries** while the tables exist, so they stay covered by
  the hourly check. If the whole merge is reverted, re-apply only the
  security-monitor commit.
- **Database**: do nothing. Re-run `vision_projects_verify.sql` to confirm the
  tables are still locked. Redeploying later picks up the same data; the seed
  will refuse to run again, so nothing is duplicated.
- **Wrong data after the seed**: correct it through the page or the CLI (the
  history records the correction). Do not delete rows.
- `vision_projects_rollback.sql` is **not** a rollback step. It permanently
  deletes the tables, data and history and is only for removing the feature
  for good, after exporting the data (see its header). If it is ever run, the
  monitor entries must be removed first.

## Updating records from the command line (admins and Claude)

`server/scripts/visionProjects.js` reads and updates the same records the
dashboard shows, through the same save path. It needs the server's
`SUPABASE_SERVICE_ROLE_KEY` in `server/.env`, so it only works on a machine
that already holds the server secret. Never paste that key anywhere else.

Every write is a **dry run** that prints the field-by-field change unless
`--apply` is added. Updates must name the version they are based on (shown by
`list`/`show`).

```bash
cd server
node scripts/visionProjects.js list                 # status, owner, deadline, indicators, review flags
node scripts/visionProjects.js show <id>
node scripts/visionProjects.js history [<id>] [--limit 50]

# Preview, then apply
node scripts/visionProjects.js update <id> --version 3 \
  --actor "Claude (requested by <admin name>)" \
  --set owner="Alex" --set status=in_progress --set next_action="Write the plan" \
  --note "Agreed in review"
node scripts/visionProjects.js update <id> --version 3 ... --apply

# Clear a field with an empty value: --set blockers=
node scripts/visionProjects.js add --actor "..." --set title="..." [--set target_deadline=2027-02-01] --apply
node scripts/visionProjects.js vision-set --file vision.json --actor "..." --note "..." --apply
```

Editable fields: `title`, `description`, `owner`, `target_deadline`
(YYYY-MM-DD, empty = unscheduled), `deadline_status` (`target`,
`pending_review`, `unscheduled`), `status` (`unconfirmed`, `not_started`,
`in_progress`, `blocked`, `on_hold`, `reported_completed`, `completed`,
`cancelled`), `next_action`, `blockers`, `notes`, `source`, `sort_order`.

**Rules for Claude:** only change these records when an admin explicitly asks
in the current conversation; always use
`--actor "Claude (requested by <admin name>)"`; show the dry-run output before
running with `--apply`; never set `completed` or change a status or owner
unless the admin stated it; never copy this data into the repository, issues,
pull requests or logs.

## Tests

```bash
npm run test:vision-db        # real Postgres (PGlite): permissions, history, conflicts, verify script, rollback (runs in CI)
VISION_SEED_FILE=<private seed> VISION_SEED_CHECKS=<private checks> npm run test:vision-db   # also checks the seed
cd server && node --test utils/__tests__/visionProjects*.test.js utils/__tests__/adminVisionProjectsRouter.test.js
```

`visionProjectsSupabaseRequests.test.js` checks, with the real supabase-js client and no network, that the exact
PostgREST requests (embed, filters, RPC parameter names) match the migration. Whether a live Supabase project
answers them correctly is verified by steps 3, 4 and 6 of the deployment order.
