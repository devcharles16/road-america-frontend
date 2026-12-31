// Formatting for the Customer Journey & Conversion report.

/** "45 s", "2 min 50 s", "3 h 12 min", "4 days"; "—" when there is no value. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
  if (s < 172_800) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  return `${Math.round(s / 86_400)} days`;
}

export const formatPct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`);
export const formatCount = (v: number) => new Intl.NumberFormat("en-US").format(v);
export const formatUsdCents = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
