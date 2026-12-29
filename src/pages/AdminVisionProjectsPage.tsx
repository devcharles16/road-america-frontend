// src/pages/AdminVisionProjectsPage.tsx
// Admin-only Vision & Projects. Everything shown here is loaded from the
// server after an admin signs in; nothing is hard-coded in the site bundle.
// Deadlines are targets, not delivery guarantees. Nothing on this page
// changes a project's status automatically.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createProject,
  getProjectHistory,
  getVisionProjectsOverview,
  updateProject,
  type DeadlineStatus,
  type HistoryEntry,
  type Overview,
  type Project,
  type ProjectChanges,
  type ProjectStatus,
} from "../services/adminVisionProjectsService";

const STATUS_LABELS: Record<ProjectStatus, string> = {
  unconfirmed: "Status not confirmed",
  not_started: "Not started",
  in_progress: "In progress",
  blocked: "Blocked",
  on_hold: "On hold",
  reported_completed: "Reported completed",
  completed: "Completed (confirmed)",
  cancelled: "Cancelled",
};

const DEADLINE_LABELS: Record<DeadlineStatus, string> = {
  target: "Target",
  pending_review: "Target · pending review",
  unscheduled: "Unscheduled",
};

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  description: "Description",
  owner: "Owner",
  target_deadline: "Target deadline",
  deadline_status: "Deadline status",
  status: "Status",
  next_action: "Next action",
  blockers: "Blockers",
  notes: "Notes",
  source: "Source",
};

const CARD = "rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4";
const INPUT =
  "w-full rounded-lg border border-[#172B3D]/15 bg-white px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-redSoft/40";
const BTN_PRIMARY =
  "rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50";
const BTN_SECONDARY =
  "rounded-lg border border-[#172B3D]/15 px-3 py-1.5 text-xs text-text-primary hover:bg-[#172B3D]/5 disabled:opacity-50";

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function historyValue(field: string | null, value: string | null): string {
  if (value === null || value === "") return "(empty)";
  if (field === "status") return STATUS_LABELS[value as ProjectStatus] ?? value;
  if (field === "deadline_status") return DEADLINE_LABELS[value as DeadlineStatus] ?? value;
  if (field === "target_deadline") return formatDate(value);
  return value;
}

function ScheduleBadge({ project }: { project: Project }) {
  const { state, daysRemaining } = project.schedule;
  if (state === "overdue") {
    const n = Math.abs(daysRemaining ?? 0);
    return <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-800">Overdue · {n} day{n === 1 ? "" : "s"}</span>;
  }
  if (state === "due_soon") {
    const label = daysRemaining === 0 ? "Due today" : `Due in ${daysRemaining} day${daysRemaining === 1 ? "" : "s"}`;
    return <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">{label}</span>;
  }
  if (state === "unscheduled") return <span className="rounded-full bg-[#172B3D]/5 px-2 py-0.5 text-[11px] text-text-muted">Unscheduled</span>;
  if (state === "on_hold") return <span className="rounded-full bg-[#172B3D]/5 px-2 py-0.5 text-[11px] text-text-muted">On hold</span>;
  return null;
}

function StatusBadge({ status }: { status: ProjectStatus }) {
  const tone =
    status === "blocked"
      ? "bg-red-50 text-red-800 border-red-200"
      : status === "in_progress"
        ? "bg-sky-50 text-sky-900 border-sky-200"
        : status === "completed"
          ? "bg-emerald-50 text-emerald-900 border-emerald-200"
          : status === "unconfirmed"
            ? "bg-amber-50 text-amber-900 border-amber-200"
            : "bg-white text-text-muted border-[#172B3D]/15";
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] ${tone}`}>{STATUS_LABELS[status] ?? status}</span>;
}

type FormState = {
  title: string;
  description: string;
  owner: string;
  status: ProjectStatus;
  target_deadline: string;
  deadline_status: DeadlineStatus;
  next_action: string;
  blockers: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  title: "",
  description: "",
  owner: "",
  status: "unconfirmed",
  target_deadline: "",
  deadline_status: "unscheduled",
  next_action: "",
  blockers: "",
  notes: "",
};

function toForm(p: Project): FormState {
  return {
    title: p.title,
    description: p.description ?? "",
    owner: p.owner ?? "",
    status: p.status,
    target_deadline: p.target_deadline ?? "",
    deadline_status: p.deadline_status,
    next_action: p.next_action ?? "",
    blockers: p.blockers ?? "",
    notes: p.notes ?? "",
  };
}

/** Only the fields that actually changed; blank text becomes null. */
function changedFields(form: FormState, original: FormState): ProjectChanges {
  const out: Record<string, string | null> = {};
  (Object.keys(form) as (keyof FormState)[]).forEach((k) => {
    const next = form[k].trim();
    if (next !== original[k].trim()) out[k] = next === "" ? null : next;
  });
  // Keep the deadline fields consistent with each other.
  if ("target_deadline" in out || "deadline_status" in out) {
    if (!form.target_deadline) {
      out.deadline_status = "unscheduled";
      out.target_deadline = null;
    } else {
      out.target_deadline = form.target_deadline;
      out.deadline_status = form.deadline_status === "unscheduled" ? "target" : form.deadline_status;
    }
  }
  return out as ProjectChanges;
}

function ProjectForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: FormState;
  submitLabel: string;
  busy: boolean;
  onSubmit: (form: FormState, note: string) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<FormState>(initial);
  const [note, setNote] = useState("");
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <form
      className="mt-3 grid gap-3 rounded-xl border border-[#172B3D]/10 bg-white p-3 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(form, note);
      }}
    >
      <label className="text-xs md:col-span-2">
        <span className="text-text-muted">Title</span>
        <input className={INPUT} value={form.title} onChange={(e) => set("title", e.target.value)} required maxLength={200} />
      </label>
      <label className="text-xs">
        <span className="text-text-muted">Owner</span>
        <input className={INPUT} value={form.owner} onChange={(e) => set("owner", e.target.value)} placeholder="Not assigned" maxLength={120} />
      </label>
      <label className="text-xs">
        <span className="text-text-muted">Status</span>
        <select className={INPUT} value={form.status} onChange={(e) => set("status", e.target.value as ProjectStatus)}>
          {(Object.keys(STATUS_LABELS) as ProjectStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs">
        <span className="text-text-muted">Target deadline (leave empty if unscheduled)</span>
        <input type="date" className={INPUT} value={form.target_deadline} onChange={(e) => set("target_deadline", e.target.value)} />
      </label>
      <label className="text-xs">
        <span className="text-text-muted">Deadline status</span>
        <select
          className={INPUT}
          value={form.target_deadline ? (form.deadline_status === "unscheduled" ? "target" : form.deadline_status) : "unscheduled"}
          onChange={(e) => set("deadline_status", e.target.value as DeadlineStatus)}
          disabled={!form.target_deadline}
        >
          <option value="target">Target</option>
          <option value="pending_review">Target · pending review</option>
          {!form.target_deadline && <option value="unscheduled">Unscheduled</option>}
        </select>
      </label>
      <label className="text-xs md:col-span-2">
        <span className="text-text-muted">Next action</span>
        <input className={INPUT} value={form.next_action} onChange={(e) => set("next_action", e.target.value)} maxLength={2000} />
      </label>
      <label className="text-xs md:col-span-2">
        <span className="text-text-muted">Blockers</span>
        <input className={INPUT} value={form.blockers} onChange={(e) => set("blockers", e.target.value)} maxLength={2000} />
      </label>
      <label className="text-xs md:col-span-2">
        <span className="text-text-muted">Description</span>
        <textarea className={INPUT} rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={4000} />
      </label>
      <label className="text-xs md:col-span-2">
        <span className="text-text-muted">Notes</span>
        <textarea className={INPUT} rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} maxLength={4000} />
      </label>
      <label className="text-xs md:col-span-2">
        <span className="text-text-muted">Reason for this change (optional, saved in history)</span>
        <input className={INPUT} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
      </label>
      <div className="flex gap-2 md:col-span-2">
        <button type="submit" className={BTN_PRIMARY} disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </button>
        <button type="button" className={BTN_SECONDARY} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ProjectRow({
  project,
  editing,
  busy,
  onEdit,
  onSave,
  onCancel,
  onShowHistory,
}: {
  project: Project;
  editing: boolean;
  busy: boolean;
  onEdit: () => void;
  onSave: (form: FormState, note: string) => void;
  onCancel: () => void;
  onShowHistory: () => void;
}) {
  const overdue = project.schedule.state === "overdue";
  return (
    <li className={`rounded-xl border bg-white p-3 ${overdue ? "border-red-300" : "border-[#172B3D]/10"}`}>
      <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">{project.title}</p>
            <StatusBadge status={project.status} />
            <ScheduleBadge project={project} />
          </div>
          {project.description && <p className="mt-1 text-xs text-text-muted">{project.description}</p>}
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
            <div>
              <dt className="inline text-text-supporting">Owner: </dt>
              <dd className="inline">{project.owner ?? <span className="text-amber-800">Not assigned</span>}</dd>
            </div>
            <div>
              <dt className="inline text-text-supporting">{DEADLINE_LABELS[project.deadline_status]}: </dt>
              <dd className="inline">{project.target_deadline ? formatDate(project.target_deadline) : "—"}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="inline text-text-supporting">Next action: </dt>
              <dd className="inline">{project.next_action ?? "—"}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="inline text-text-supporting">Blockers: </dt>
              <dd className="inline">{project.blockers ?? "—"}</dd>
            </div>
            {project.notes && (
              <div className="sm:col-span-2">
                <dt className="inline text-text-supporting">Notes: </dt>
                <dd className="inline whitespace-pre-line">{project.notes}</dd>
              </div>
            )}
          </dl>
          {project.reviewFlags.length > 0 && (
            <p className="mt-2 text-[11px] text-amber-900">
              ⚑ Needs review: {project.reviewFlags.map((f) => f.label).join(" · ")}
            </p>
          )}
        </div>
        {!editing && (
          <div className="flex shrink-0 gap-2">
            <button type="button" className={BTN_SECONDARY} onClick={onShowHistory}>
              History
            </button>
            <button type="button" className={BTN_SECONDARY} onClick={onEdit}>
              Edit
            </button>
          </div>
        )}
      </div>
      {editing && <ProjectForm initial={toForm(project)} submitLabel="Save changes" busy={busy} onSubmit={onSave} onCancel={onCancel} />}
      <p className="mt-2 text-[10px] text-text-supporting">
        Last updated {formatTimestamp(project.updated_at)} by {project.updated_by_label}
        {project.source ? ` · Source: ${project.source}` : ""}
      </p>
    </li>
  );
}

function VisionSection({ overview }: { overview: Overview }) {
  const v = overview.vision?.content;
  if (!v) {
    return (
      <section className={CARD}>
        <h2 className="text-sm font-semibold">Business vision</h2>
        <p className="mt-2 text-sm text-text-muted">No vision has been loaded yet.</p>
      </section>
    );
  }
  return (
    <section className="space-y-4">
      {v.commitment && (
        <div className="rounded-2xl border border-brand-redSoft/40 bg-white p-4">
          <p className="text-[11px] uppercase tracking-wide text-text-muted">Financial commitment</p>
          <p className="mt-1 text-sm font-semibold">{v.commitment.text}</p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={CARD}>
          <h2 className="text-sm font-semibold">Business strategy</h2>
          {v.summary && <p className="mt-2 text-sm text-text-muted">{v.summary}</p>}
          <ol className="mt-3 space-y-2">
            {(v.strategy ?? []).map((s, i) => (
              <li key={s.title} className="text-sm">
                <span className="font-semibold">{s.title}</span>
                <span className="text-text-muted"> — {s.text}</span>
                {i < (v.strategy?.length ?? 0) - 1 && <div className="pl-2 text-text-supporting">↓</div>}
              </li>
            ))}
          </ol>
          {(v.principles ?? []).length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-text-muted">
              {v.principles!.map((p) => (
                <li key={p}>• {p}</li>
              ))}
            </ul>
          )}
          {(v.onHold ?? []).length > 0 && (
            <ul className="mt-3 space-y-1 text-xs">
              {v.onHold!.map((p) => (
                <li key={p} className="text-text-primary">
                  ⏸ {p}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={CARD}>
          <h2 className="text-sm font-semibold">Key milestones</h2>
          <table className="mt-3 w-full text-sm">
            <tbody>
              {(v.milestones ?? []).map((m) => (
                <tr key={m.period} className="border-t border-[#172B3D]/10 first:border-t-0">
                  <td className="py-1.5 pr-4 align-top text-xs font-semibold whitespace-nowrap">{m.period}</td>
                  <td className="py-1.5 text-text-muted">{m.objective}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className={CARD}>
        <h2 className="text-sm font-semibold">Responsibilities</h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          {(v.responsibilities ?? []).map((r) => (
            <div key={r.team} className="rounded-xl border border-[#172B3D]/10 bg-white p-3">
              <p className="text-sm font-semibold">{r.team}</p>
              {r.focus && <p className="text-xs text-text-muted">{r.focus}</p>}
              <ul className="mt-2 space-y-1 text-sm">
                {r.areas.map((a) => (
                  <li key={a}>• {a}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <p className="text-[10px] text-text-supporting">
        {v.source ? `Source: ${v.source}. ` : ""}
        Last updated {formatTimestamp(overview.vision!.updated_at)} by {overview.vision!.updated_by_label}.
      </p>
    </section>
  );
}

export default function AdminVisionProjectsPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyFilter, setHistoryFilter] = useState<string>("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const o = await getVisionProjectsOverview();
      setOverview(o);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);

  const loadHistory = useCallback(async (projectId: string) => {
    try {
      setHistory(await getProjectHistory(projectId || undefined, 150));
    } catch (e) {
      setActionError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadHistory(historyFilter);
  }, [historyFilter, loadHistory]);

  const { backlog, completed } = useMemo(() => {
    const ps = overview?.projects ?? [];
    return {
      backlog: ps.filter((p) => p.status !== "reported_completed" && p.status !== "completed"),
      completed: ps.filter((p) => p.status === "reported_completed" || p.status === "completed"),
    };
  }, [overview]);

  async function afterSave() {
    setEditingId(null);
    setAdding(false);
    await Promise.all([load(), loadHistory(historyFilter)]);
  }

  async function saveProject(project: Project, form: FormState, note: string) {
    const changes = changedFields(form, toForm(project));
    if (Object.keys(changes).length === 0 && !note.trim()) {
      setEditingId(null);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await updateProject(project.id, project.version, changes, note.trim() || undefined);
      await afterSave();
    } catch (e) {
      const err = e as Error & { status?: number };
      setActionError(err.message);
      if (err.status === 409) await load();
    } finally {
      setBusy(false);
    }
  }

  async function addProject(form: FormState, note: string) {
    const changes = changedFields(form, EMPTY_FORM);
    setBusy(true);
    setActionError(null);
    try {
      await createProject(changes, note.trim() || undefined);
      await afterSave();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function showHistoryFor(id: string) {
    setHistoryFilter(id);
    document.getElementById("change-history")?.scrollIntoView({ behavior: "smooth" });
  }

  if (loadError) {
    return (
      <div className="space-y-3">
        <h1 className="text-2xl md:text-3xl font-display font-semibold">Vision &amp; Projects</h1>
        <p className="text-sm text-red-700">{loadError}</p>
        <button type="button" className={BTN_SECONDARY} onClick={load}>
          Retry
        </button>
      </div>
    );
  }

  if (!overview) return <p className="text-sm text-text-muted">Loading Vision &amp; Projects…</p>;

  const s = overview.summary;
  const stats = [
    { label: "Overdue", value: s.overdue, tone: s.overdue ? "text-red-700" : "" },
    { label: `Due within ${overview.dueSoonDays} days`, value: s.dueSoon, tone: s.dueSoon ? "text-amber-800" : "" },
    { label: "Needs review", value: s.needsReview, tone: s.needsReview ? "text-amber-800" : "" },
    { label: "Open projects", value: s.open, tone: "" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-display font-semibold">Vision &amp; Projects</h1>
        <p className="mt-2 max-w-2xl text-sm text-text-muted">
          Private to admins. Deadlines are targets, not delivery guarantees. Statuses change only when someone edits
          them; nothing is marked complete automatically. Today: {formatDate(overview.today)} ({overview.timeZone}).
        </p>
      </div>

      <section className="grid gap-4 md:grid-cols-4">
        {stats.map((st) => (
          <div key={st.label} className="rounded-2xl border border-[#172B3D]/10 bg-background-warm px-4 py-3">
            <p className="text-[11px] uppercase tracking-wide text-text-muted">{st.label}</p>
            <p className={`mt-2 text-xl font-semibold ${st.tone}`}>{st.value}</p>
          </div>
        ))}
      </section>

      {actionError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{actionError}</div>
      )}

      <VisionSection overview={overview} />

      <section className={CARD}>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Project backlog</h2>
          {!adding && (
            <button type="button" className={BTN_SECONDARY} onClick={() => setAdding(true)}>
              Add project
            </button>
          )}
        </div>
        {adding && (
          <ProjectForm initial={EMPTY_FORM} submitLabel="Add project" busy={busy} onSubmit={addProject} onCancel={() => setAdding(false)} />
        )}
        <ul className="mt-3 space-y-2">
          {backlog.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              editing={editingId === p.id}
              busy={busy}
              onEdit={() => setEditingId(p.id)}
              onCancel={() => setEditingId(null)}
              onSave={(form, note) => saveProject(p, form, note)}
              onShowHistory={() => showHistoryFor(p.id)}
            />
          ))}
          {backlog.length === 0 && <li className="text-sm text-text-muted">No open projects.</li>}
        </ul>
      </section>

      <section className={CARD}>
        <h2 className="text-sm font-semibold">Completed projects</h2>
        <p className="mt-1 text-xs text-text-muted">
          “Reported completed” means completion was reported in the source email and has not been independently
          verified. An admin can change it to “Completed (confirmed)” after checking.
        </p>
        <ul className="mt-3 space-y-2">
          {completed.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              editing={editingId === p.id}
              busy={busy}
              onEdit={() => setEditingId(p.id)}
              onCancel={() => setEditingId(null)}
              onSave={(form, note) => saveProject(p, form, note)}
              onShowHistory={() => showHistoryFor(p.id)}
            />
          ))}
        </ul>
      </section>

      <section id="change-history" className={CARD}>
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <h2 className="text-sm font-semibold">Change history</h2>
          <select className={`${INPUT} md:w-80`} value={historyFilter} onChange={(e) => setHistoryFilter(e.target.value)}>
            <option value="">All projects (latest 150 changes)</option>
            {(overview.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>
        <ul className="mt-3 divide-y divide-[#172B3D]/10 text-sm">
          {history.map((h) => (
            <li key={h.id} className="py-2">
              <p className="text-[11px] text-text-supporting">
                {formatTimestamp(h.changed_at)} · {h.changed_by_label}
                {!historyFilter && h.project_title ? ` · ${h.project_title}` : ""}
              </p>
              {h.change_type === "created" && <p className="font-medium">Project created: {h.new_value}</p>}
              {h.change_type === "updated" && h.field && (
                <p>
                  {FIELD_LABELS[h.field] ?? h.field}: <span className="text-text-muted">{historyValue(h.field, h.old_value)}</span> →{" "}
                  <span className="font-medium">{historyValue(h.field, h.new_value)}</span>
                </p>
              )}
              {h.note && <p className="text-xs text-text-muted">Note: {h.note}</p>}
            </li>
          ))}
          {history.length === 0 && <li className="py-2 text-text-muted">No changes recorded yet.</li>}
        </ul>
      </section>
    </div>
  );
}
