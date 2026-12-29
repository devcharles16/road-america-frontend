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

## Setup (not yet applied)

1. Review and run `vision_projects_setup.sql` in the Supabase SQL editor.
2. Run the private seed file (kept outside this repository) in the SQL
   editor. It refuses to run if any project already exists.
3. **Only after step 1**, add `ra_projects`, `ra_project_history`,
   `ra_vision` and `ra_vision_history` to `LOCKED` in
   `server/security/exposureCheck.js` (and update
   `tests/security/exposureCheck.test.mjs`), so the hourly security monitor
   also proves these tables stay closed to the public. Doing this before the
   tables exist would make the monitor report FAIL (a missing table is
   "unverified").
4. Deploy the server and frontend.

Rollback: `vision_projects_rollback.sql` (deletes the data and its history;
export first).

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
npm run test:vision-db                 # real Postgres (PGlite): permissions, history, conflicts, rollback
VISION_SEED_FILE=<path to private seed> npm run test:vision-db   # also checks the seed data
cd server && node --test utils/__tests__/visionProjects.test.js utils/__tests__/adminVisionProjectsRouter.test.js
```
