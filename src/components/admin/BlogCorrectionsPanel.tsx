import { useState } from "react";
import {
  applyRevisionPlan,
  buildRestorePack,
  parseRevisionPack,
  planIsApplicable,
  planRevisionPack,
  type ApplyResult,
  type PlanItem,
  type RevisionPack,
} from "../../lib/blogRevisionPack";
import { adminListPosts, adminUpdatePost } from "../../services/blogService";

const STATE_LABEL: Record<PlanItem["state"], string> = {
  ready: "Ready",
  applied: "Already corrected",
  changed: "Changed since review. Blocked",
  missing: "Article not found. Blocked",
  "slug-mismatch": "URL differs. Blocked",
};

type RowStatus = "updating" | "updated" | "skipped" | "failed";

function download(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Admin → Blog → "Apply article corrections". Loads a reviewed revision pack,
// checks every article against the live text, requires a backup download, then
// updates title, excerpt and content one article at a time.
export default function BlogCorrectionsPanel({ onApplied }: { onApplied: () => void }) {
  const [pack, setPack] = useState<RevisionPack | null>(null);
  const [fileName, setFileName] = useState("");
  const [plan, setPlan] = useState<PlanItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [backupName, setBackupName] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [rowStatus, setRowStatus] = useState<Record<string, RowStatus>>({});
  const [result, setResult] = useState<ApplyResult | null>(null);

  async function check(p: RevisionPack) {
    setChecking(true);
    setError(null);
    try {
      const live = await adminListPosts();
      setPlan(planRevisionPack(p, live));
    } catch (err) {
      setPlan(null);
      setError(err instanceof Error ? err.message : "Couldn't load the live articles.");
    } finally {
      setChecking(false);
    }
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    setPack(null);
    setPlan(null);
    setBackupName(null);
    setResult(null);
    setRowStatus({});
    setError(null);
    if (!file) return;
    try {
      const parsed = parseRevisionPack(JSON.parse(await file.text()));
      setPack(parsed);
      setFileName(file.name);
      await check(parsed);
    } catch (err) {
      setError(err instanceof SyntaxError ? "The file isn't valid JSON." : err instanceof Error ? err.message : String(err));
    }
  }

  function handleBackup() {
    if (!plan) return;
    const stamp = new Date().toISOString();
    const name = `blog-backup-${stamp.replace(/[:.]/g, "-")}.json`;
    download(name, buildRestorePack(plan, stamp));
    setBackupName(name);
  }

  const readyCount = plan?.filter((i) => i.state === "ready").length ?? 0;
  const applicable = !!plan && planIsApplicable(plan);
  const canApply = applicable && readyCount > 0 && !!backupName && !running && !result;

  async function handleApply() {
    if (!pack || !plan) return;
    const titles = plan.filter((i) => i.state === "ready").map((i, n) => `${n + 1}. ${i.entry.after.title}`);
    if (!window.confirm(`Update these ${titles.length} articles?\n\n${titles.join("\n")}\n\nOnly the title, excerpt and text change.`)) return;

    setRunning(true);
    setError(null);
    try {
      // Re-check against the live text immediately before writing.
      const fresh = planRevisionPack(pack, await adminListPosts());
      setPlan(fresh);
      if (!planIsApplicable(fresh)) {
        setError("An article changed while this screen was open. Nothing was updated. Review the list below.");
        return;
      }
      const res = await applyRevisionPlan(
        fresh,
        (id, body) => adminUpdatePost(id, body),
        (slug, status) => setRowStatus((s) => ({ ...s, [slug]: status }))
      );
      setResult(res);
      onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  return (
    <details className="mb-6 rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 shadow-soft-card" data-testid="corrections-panel">
      <summary className="cursor-pointer text-sm font-semibold">Apply article corrections</summary>
      <div className="mt-3 space-y-3 text-xs">
        <p className="text-text-supporting max-w-2xl">
          Load a reviewed revision file. Each article is checked against its live text first. Only the title, excerpt and
          article text are changed. URLs, publication dates, images and status stay as they are. To undo, load the backup
          file you download in step 2.
        </p>

        <div>
          <p className="font-semibold">1. Choose the revision file</p>
          <input type="file" accept="application/json,.json" onChange={handleFile} disabled={running} aria-label="Revision file" />
          {pack && (
            <p className="mt-1 text-text-muted">
              {fileName}: {pack.posts.length} articles{pack.description ? `. ${pack.description}` : ""}
            </p>
          )}
          {checking && <p className="text-text-muted" role="status">Checking live articles…</p>}
        </div>

        {error && (
          <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700" role="alert">
            {error}
          </p>
        )}

        {plan && (
          <>
            <table className="w-full text-left">
              <thead>
                <tr className="text-text-muted">
                  <th className="py-1 pr-2">#</th>
                  <th className="py-1 pr-2">Article (title after correction)</th>
                  <th className="py-1 pr-2">Check</th>
                  <th className="py-1">Result</th>
                </tr>
              </thead>
              <tbody>
                {plan.map((item, n) => (
                  <tr key={item.entry.id} className="border-t border-[#172B3D]/10" data-state={item.state}>
                    <td className="py-1 pr-2 align-top">{n + 1}</td>
                    <td className="py-1 pr-2 align-top">
                      <span className="font-semibold">{item.entry.after.title}</span>
                      <br />
                      <span className="text-text-muted">/blog/{item.entry.slug}</span>
                    </td>
                    <td className={`py-1 pr-2 align-top ${item.state === "ready" || item.state === "applied" ? "" : "font-semibold text-red-700"}`}>
                      {STATE_LABEL[item.state]}
                    </td>
                    <td className="py-1 align-top" data-testid={`row-status-${item.entry.slug}`}>
                      {rowStatus[item.entry.slug] ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!applicable && (
              <p className="font-semibold text-red-700" role="alert">
                Some articles don't match the reviewed text. Nothing can be applied until the revision file is updated.
              </p>
            )}
            {applicable && readyCount === 0 && !result && <p className="font-semibold text-green-700">All articles already have the corrected text.</p>}

            {applicable && readyCount > 0 && (
              <div className="space-y-2">
                <p className="font-semibold">2. Download a backup of the current text</p>
                <button
                  type="button"
                  onClick={handleBackup}
                  disabled={running}
                  className="rounded-full border border-[#172B3D]/30 px-4 py-1.5 font-semibold hover:border-brand-redSoft"
                >
                  Download backup
                </button>
                {backupName && <p className="text-green-700">✓ Saved {backupName}. Keep this file until you've checked the articles.</p>}

                <p className="font-semibold">3. Apply</p>
                <button
                  type="button"
                  onClick={handleApply}
                  disabled={!canApply}
                  className="rounded-full bg-brand-red px-5 py-2 font-semibold text-white hover:bg-brand-redSoft disabled:opacity-50"
                >
                  {running ? "Updating…" : `Apply ${readyCount} corrections`}
                </button>
              </div>
            )}
          </>
        )}

        {result && (
          <div className={`rounded-lg border px-3 py-2 ${result.failed ? "border-red-300 bg-red-50" : "border-green-300 bg-green-50"}`} role="status">
            <p className="font-semibold">
              {result.failed ? `Stopped at /blog/${result.failed.slug}: ${result.failed.reason}` : "Done. All corrections were applied and checked."}
            </p>
            <p>Updated ({result.updated.length}): {result.updated.join(", ") || "none"}</p>
            {result.skipped.length > 0 && <p>Already corrected ({result.skipped.length}): {result.skipped.join(", ")}</p>}
            {result.failed && <p>Not updated ({result.remaining.length + 1}): {[result.failed.slug, ...result.remaining].join(", ")}</p>}
          </div>
        )}
      </div>
    </details>
  );
}
