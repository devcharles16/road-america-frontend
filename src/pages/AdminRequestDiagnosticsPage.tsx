// Admin-only: measures how requests reach the backend, to choose the
// TRUST_PROXY_HOPS setting and confirm the Netlify proxy signature. The
// backend returns only salted fingerprints (never IP addresses), and the
// endpoints are off unless REQUEST_DIAGNOSTICS_ENABLED=true on the backend.
// Not linked from any menu; open /admin/request-diagnostics directly.
import { useState } from "react";
import { API_BASE_URL } from "../config/api";
import { getAccessTokenOrThrow } from "../services/apiClient";

type Diagnostics = {
  trustProxyHops: number;
  clientFingerprint: string | null;
  forwardedForEntries: number;
  forwardedForFingerprints: (string | null)[];
  socketFingerprint: string | null;
  headersPresent: string[];
  netlifySignature: string;
  instance: string | null;
};
type Row = { path: "direct" | "netlify"; n: number; d?: Diagnostics; error?: string };

const ROUTES = {
  direct: () => `${API_BASE_URL}/api/admin/request-diagnostics`,
  netlify: () => `${window.location.origin}/book/api/admin/request-diagnostics`,
};

export default function AdminRequestDiagnosticsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    setRows([]);
    const out: Row[] = [];
    try {
      const token = await getAccessTokenOrThrow();
      for (const path of ["direct", "netlify"] as const) {
        for (let n = 1; n <= 5; n++) {
          try {
            const res = await fetch(ROUTES[path](), { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
            if (!res.ok) out.push({ path, n, error: res.status === 404 ? "Diagnostics are turned off on the backend." : `Error ${res.status}` });
            else out.push({ path, n, d: (await res.json()) as Diagnostics });
          } catch (err) {
            out.push({ path, n, error: err instanceof Error ? err.message : "Request failed" });
          }
          setRows([...out]);
        }
      }
    } finally {
      setRunning(false);
    }
  }

  const summary = rows
    .map((r) =>
      r.d
        ? [r.path, r.n, r.d.trustProxyHops, r.d.clientFingerprint, r.d.forwardedForEntries, r.d.forwardedForFingerprints.join("|"), r.d.socketFingerprint, r.d.headersPresent.join("|"), r.d.netlifySignature, r.d.instance].join(", ")
        : `${r.path}, ${r.n}, ERROR ${r.error}`
    )
    .join("\n");

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Request diagnostics</h1>
      <p className="max-w-3xl text-sm text-text-supporting">
        Sends five requests directly to the backend and five through the website&apos;s booking proxy. The results contain
        only scrambled fingerprints, never IP addresses. Copy the result text and send it to your developer.
      </p>
      <button
        type="button"
        onClick={run}
        disabled={running}
        className="rounded-full bg-brand-red px-5 py-2 text-xs font-semibold text-white disabled:opacity-60"
      >
        {running ? "Running…" : "Run diagnostics"}
      </button>
      {rows.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="text-left text-xs">
              <thead>
                <tr>
                  {["Path", "#", "Client", "Forwarded entries", "Forwarded fingerprints", "Socket", "Signature", "Instance"].map((h) => (
                    <th key={h} className="pr-3 pb-1">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.path}-${r.n}`} className="border-t border-[#172B3D]/10 font-mono">
                    <td className="pr-3">{r.path}</td>
                    <td className="pr-3">{r.n}</td>
                    {r.d ? (
                      <>
                        <td className="pr-3">{r.d.clientFingerprint}</td>
                        <td className="pr-3">{r.d.forwardedForEntries}</td>
                        <td className="pr-3">{r.d.forwardedForFingerprints.join(" | ")}</td>
                        <td className="pr-3">{r.d.socketFingerprint}</td>
                        <td className="pr-3">{r.d.netlifySignature}</td>
                        <td className="pr-3">{r.d.instance}</td>
                      </>
                    ) : (
                      <td colSpan={6} className="text-red-700">{r.error}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <textarea readOnly value={summary} rows={10} className="w-full rounded-lg border border-[#172B3D]/15 p-2 font-mono text-xs" aria-label="Result text" />
        </>
      )}
    </div>
  );
}
