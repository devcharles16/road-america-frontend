import { useEffect, useState } from "react";
import LoadingState from "../components/LoadingState";
import { fetchStaffSop } from "../services/staffSopService";

// Internal staff SOP (booking review). The document comes from the backend, which serves it only
// to admin and employee accounts, and is shown in a sandboxed frame: no scripts run in it and its
// styles cannot affect the admin console.
export default function AdminStaffSopPage() {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchStaffSop()
      .then((doc) => {
        if (active) setHtml(doc);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : "Could not load the staff SOP.");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="min-h-[70vh]">
      <p className="text-xs uppercase tracking-[0.2em] text-brand-redSoft">Admin</p>
      <h1 className="mt-2 font-display text-2xl font-semibold">Staff SOP</h1>
      <p className="mt-1 text-sm text-text-muted">Internal procedure for booking reviews. Staff only; do not share outside Road America.</p>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
      {!html && !error && <LoadingState className="mt-8" />}
      {html && (
        <iframe
          title="Staff SOP: booking review"
          srcDoc={html}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          className="mt-6 h-[calc(100vh-220px)] min-h-[600px] w-full rounded-xl border border-[#172B3D]/10 bg-white"
        />
      )}
    </section>
  );
}
