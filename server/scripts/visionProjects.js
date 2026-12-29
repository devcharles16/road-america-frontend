#!/usr/bin/env node
// Admin CLI for the Vision & Projects records. Lets an authorized admin, or
// Claude acting on an admin's explicit request, read and update the SAME
// records the Admin dashboard shows, through the same save path (dated
// history, actor recorded, version check). See VISION_PROJECTS.md.
//
// Security: this needs the server's SUPABASE_SERVICE_ROLE_KEY (server/.env),
// so it only works on a machine that already holds the production server
// secret. Never paste that key anywhere else.
//
// Writes are a DRY RUN unless --apply is given.
//
//   node scripts/visionProjects.js list [--json]
//   node scripts/visionProjects.js show <id>
//   node scripts/visionProjects.js history [<id>] [--limit 50]
//   node scripts/visionProjects.js update <id> --version <n> --actor "<who>" --set field=value ... [--note "..."] [--apply]
//   node scripts/visionProjects.js add --actor "<who>" --set title="..." [--set field=value ...] [--note "..."] [--apply]
//   node scripts/visionProjects.js vision-set --file <vision.json> --actor "<who>" [--note "..."] [--apply]
//
// --actor is recorded in the change history. Claude must use the form
//   "Claude (requested by <admin name>)".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EDITABLE_FIELDS,
  createProject,
  diffChanges,
  getProject,
  listHistory,
  loadOverview,
  saveVision,
  updateProject,
  validateChanges,
} from '../utils/visionProjects.js';

export function parseArgs(argv) {
  const positional = [];
  const opts = { set: [], json: false, apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--json') opts.json = true;
    else if (a === '--apply') opts.apply = true;
    else if (a === '--set') opts.set.push(next());
    else if (a === '--actor') opts.actor = next();
    else if (a === '--note') opts.note = next();
    else if (a === '--version') opts.version = Number.parseInt(next(), 10);
    else if (a === '--limit') opts.limit = next();
    else if (a === '--file') opts.file = next();
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else positional.push(a);
  }
  return { command: positional[0], args: positional.slice(1), opts };
}

/** --set owner=Alex --set target_deadline= (empty clears) --set sort_order=3 */
export function parseSets(sets) {
  const changes = {};
  for (const s of sets) {
    const eq = s.indexOf('=');
    if (eq < 1) throw new Error(`--set expects field=value, got "${s}"`);
    const key = s.slice(0, eq).trim();
    const raw = s.slice(eq + 1);
    if (!EDITABLE_FIELDS.includes(key)) throw new Error(`field "${key}" cannot be changed`);
    if (key === 'sort_order') {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new Error('sort_order must be a whole number');
      changes[key] = n;
    } else {
      changes[key] = raw.trim() === '' ? null : raw;
    }
  }
  return changes;
}

function requireActor(opts) {
  if (!opts.actor || !opts.actor.trim()) {
    throw new Error('--actor is required for changes (Claude: "Claude (requested by <admin name>)")');
  }
  return { id: null, label: opts.actor.trim() };
}

function fmtProject(p) {
  const flags = p.reviewFlags.map((f) => f.label).join('; ');
  const sched = p.schedule.state + (p.schedule.daysRemaining === null ? '' : ` (${p.schedule.daysRemaining}d)`);
  return [
    `${p.id}  v${p.version}  ${p.title}`,
    `   status=${p.status}  owner=${p.owner ?? '-'}  target=${p.target_deadline ?? '-'} [${p.deadline_status}]  schedule=${sched}`,
    flags ? `   review: ${flags}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function run(db, argv, out = console.log) {
  const { command, args, opts } = parseArgs(argv);
  switch (command) {
    case 'list': {
      const o = await loadOverview(db);
      if (opts.json) return out(JSON.stringify(o, null, 2));
      out(`Today (${o.timeZone}): ${o.today}  overdue=${o.summary.overdue} dueSoon=${o.summary.dueSoon} needsReview=${o.summary.needsReview}`);
      for (const p of o.projects) out(fmtProject(p));
      return;
    }
    case 'show': {
      if (!args[0]) throw new Error('show needs a project id');
      return out(JSON.stringify(await getProject(db, args[0]), null, 2));
    }
    case 'history': {
      const rows = await listHistory(db, { projectId: args[0] || null, limit: opts.limit });
      if (opts.json) return out(JSON.stringify(rows, null, 2));
      for (const h of rows) {
        const what = h.change_type === 'updated' ? `${h.field}: ${h.old_value ?? '∅'} → ${h.new_value ?? '∅'}` : h.change_type === 'created' ? `Project created: ${h.new_value}` : 'note';
        out(`${h.changed_at}  ${h.changed_by_label}  [${h.project_title}] ${what}${h.note ? `  — ${h.note}` : ''}`);
      }
      return;
    }
    case 'update': {
      if (!args[0]) throw new Error('update needs a project id');
      if (!Number.isInteger(opts.version)) throw new Error('--version <n> is required (from list/show)');
      const actor = requireActor(opts);
      const changes = validateChanges(parseSets(opts.set));
      const current = await getProject(db, args[0]);
      const diff = diffChanges(current, changes);
      out(`Project: ${current.title} (v${current.version})`);
      if (current.version !== opts.version) out(`WARNING: current version is ${current.version}, not ${opts.version}; apply will be rejected.`);
      for (const d of diff) out(`  ${d.field}: ${d.from ?? '∅'} → ${d.to ?? '∅'}`);
      if (!diff.length) out('  (no field changes)');
      if (opts.note) out(`  note: ${opts.note}`);
      if (!opts.apply) return out('DRY RUN — nothing written. Re-run with --apply to save.');
      await updateProject(db, { id: args[0], expectedVersion: opts.version, changes, actor, note: opts.note });
      return out('Saved.');
    }
    case 'add': {
      const actor = requireActor(opts);
      const changes = validateChanges(parseSets(opts.set), { creating: true });
      out('New project:');
      for (const [k, v] of Object.entries(changes)) out(`  ${k}: ${v ?? '∅'}`);
      if (!opts.apply) return out('DRY RUN — nothing written. Re-run with --apply to save.');
      const p = await createProject(db, { changes, actor, note: opts.note });
      return out(`Created ${p.id}`);
    }
    case 'vision-set': {
      if (!opts.file) throw new Error('--file <vision.json> is required');
      const actor = requireActor(opts);
      const content = JSON.parse(fs.readFileSync(opts.file, 'utf8'));
      out(`Vision document with sections: ${Object.keys(content).join(', ')}`);
      if (!opts.apply) return out('DRY RUN — nothing written. Re-run with --apply to save.');
      await saveVision(db, { content, actor, note: opts.note });
      return out('Saved.');
    }
    default:
      throw new Error('commands: list, show, history, update, add, vision-set (see the header of this file)');
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { default: supabase } = await import('../supabaseClient.js');
  run(supabase, process.argv.slice(2)).catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  });
}
