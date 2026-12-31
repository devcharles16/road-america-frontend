// Compact Customer Journey & Conversion summary (last 30 days) for the Admin
// dashboard. Rendered only for admins; data comes from the admin-only API.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getJourneyMetrics, type JourneyMetrics } from "../../services/adminJourneyMetricsService";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export default function JourneySummaryCard() {
  const [data, setData] = useState<JourneyMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getJourneyMetrics({ from: isoDay(new Date(Date.now() - 29 * 86_400_000)), to: isoDay(new Date()), observationDays: 7 })
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`);

  return (
    <Link
      to="/admin/journey"
      className="block rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 transition-colors hover:border-brand-redSoft/50 hover:bg-[#172B3D]/5"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Customer Journey &amp; Conversion</h2>
        <span className="text-[11px] text-text-supporting">Admin only · last 30 days</span>
      </div>
      {error && <p className="mt-3 text-sm text-text-muted">Unavailable: {error}</p>}
      {!error && !data && <p className="mt-3 text-sm text-text-muted">Loading…</p>}
      {data && (
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><dt className="text-[11px] uppercase tracking-wide text-text-muted">Quote requests</dt><dd className="font-semibold">{data.totals.quoteRequests}</dd></div>
          <div><dt className="text-[11px] uppercase tracking-wide text-text-muted">Prices viewed</dt><dd className="font-semibold">{data.totals.pricesViewed}</dd></div>
          <div><dt className="text-[11px] uppercase tracking-wide text-text-muted">Bookings</dt><dd className="font-semibold">{data.totals.bookingCompleted}</dd></div>
          <div><dt className="text-[11px] uppercase tracking-wide text-text-muted">Conversion</dt><dd className="font-semibold">{pct(data.rates.bookingConversionRate)}</dd></div>
        </dl>
      )}
    </Link>
  );
}
