// src/components/admin/VisionProjectsSummaryCard.tsx
// Compact Vision & Projects summary for the Admin dashboard. Rendered only
// for admins; data comes from the admin-only API.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getVisionProjectsOverview, type Overview } from "../../services/adminVisionProjectsService";

function formatDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export default function VisionProjectsSummaryCard() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getVisionProjectsOverview()
      .then(setOverview)
      .catch((e: Error) => setError(e.message));
  }, []);

  const attention = (overview?.projects ?? [])
    .filter((p) => p.schedule.state === "overdue" || p.schedule.state === "due_soon")
    .sort((a, b) => (a.schedule.daysRemaining ?? 0) - (b.schedule.daysRemaining ?? 0))
    .slice(0, 5);

  return (
    <Link
      to="/admin/vision"
      className="block rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 transition-colors hover:border-brand-redSoft/50 hover:bg-[#172B3D]/5"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Vision &amp; Projects</h2>
        <span className="text-[11px] text-text-supporting">Admin only · targets, not guarantees</span>
      </div>
      {error && <p className="mt-3 text-sm text-text-muted">Unavailable: {error}</p>}
      {!error && !overview && <p className="mt-3 text-sm text-text-muted">Loading…</p>}
      {overview && (
        <>
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            <span className={overview.summary.overdue ? "font-semibold text-red-700" : ""}>
              {overview.summary.overdue} overdue
            </span>
            <span className={overview.summary.dueSoon ? "font-semibold text-amber-800" : ""}>
              {overview.summary.dueSoon} due within {overview.dueSoonDays} days
            </span>
            <span className={overview.summary.needsReview ? "text-amber-800" : ""}>
              {overview.summary.needsReview} need review
            </span>
          </div>
          {attention.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm">
              {attention.map((p) => (
                <li key={p.id} className="flex justify-between gap-3">
                  <span className="truncate">{p.title}</span>
                  <span
                    className={`shrink-0 text-xs ${p.schedule.state === "overdue" ? "text-red-700" : "text-amber-800"}`}
                  >
                    {p.schedule.state === "overdue" ? "Overdue · " : ""}
                    {p.target_deadline ? formatDate(p.target_deadline) : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Link>
  );
}
