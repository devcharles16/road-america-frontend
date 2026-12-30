// src/services/adminVisionProjectsService.ts
// Admin-only Vision & Projects API. All content comes from the server at
// runtime (admin login required); none of it is bundled into the site.
import { fetchWithAuth } from "./apiClient";

export type ProjectStatus =
  | "unconfirmed"
  | "not_started"
  | "in_progress"
  | "blocked"
  | "on_hold"
  | "reported_completed"
  | "completed"
  | "cancelled";

export type DeadlineStatus = "target" | "pending_review" | "unscheduled";

export type ScheduleState = "closed" | "on_hold" | "unscheduled" | "overdue" | "due_soon" | "scheduled";

export type Project = {
  id: string;
  title: string;
  description: string | null;
  owner: string | null;
  target_deadline: string | null;
  deadline_status: DeadlineStatus;
  status: ProjectStatus;
  next_action: string | null;
  blockers: string | null;
  notes: string | null;
  source: string | null;
  sort_order: number;
  version: number;
  updated_at: string;
  updated_by_label: string;
  schedule: { state: ScheduleState; daysRemaining: number | null };
  reviewFlags: { code: string; label: string }[];
};

export type VisionContent = {
  source?: string;
  summary?: string;
  strategy?: { title: string; text: string }[];
  responsibilities?: { team: string; focus?: string; areas: string[] }[];
  milestones?: { period: string; objective: string }[];
  commitment?: { deadline?: string; text: string };
  principles?: string[];
  onHold?: string[];
};

export type Overview = {
  today: string;
  timeZone: string;
  dueSoonDays: number;
  vision: { content: VisionContent; updated_at: string; updated_by_label: string } | null;
  projects: Project[];
  summary: { overdue: number; dueSoon: number; needsReview: number; reportedCompleted: number; open: number };
};

export type HistoryEntry = {
  id: number;
  project_id: string;
  project_title: string | null;
  changed_at: string;
  changed_by_label: string;
  change_type: "created" | "updated" | "note";
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  note: string | null;
};

export type ProjectChanges = Partial<
  Pick<Project, "title" | "description" | "owner" | "target_deadline" | "deadline_status" | "status" | "next_action" | "blockers" | "notes">
>;

const BASE = "/api/admin/vision-projects";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const message = (body as { error?: string } | null)?.error;
    const err = new Error(
      res.status === 403
        ? "Only admins can view Vision & Projects."
        : message || `Request failed (${res.status}).`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return body as T;
}

export function getVisionProjectsOverview() {
  return request<Overview>("");
}

export function getProjectHistory(projectId?: string, limit = 100) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (projectId) qs.set("projectId", projectId);
  return request<{ history: HistoryEntry[] }>(`/history?${qs}`).then((r) => r.history);
}

export function createProject(changes: ProjectChanges, note?: string) {
  return request<{ project: Project }>("/projects", {
    method: "POST",
    body: JSON.stringify({ changes, note }),
  }).then((r) => r.project);
}

export function updateProject(id: string, expectedVersion: number, changes: ProjectChanges, note?: string) {
  return request<{ project: Project }>(`/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ expectedVersion, changes, note }),
  }).then((r) => r.project);
}
