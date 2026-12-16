// Records which quote notifications (staff alert, customer confirmation) have
// been sent, so each is delivered at most once and failures can be retried.
//
// Storage: the public.quote_notifications table (created by the database
// hardening migration), one row per (reference_id, kind), with a unique key.
// Claiming a notification is a compare-and-swap on that row, so it holds
// across server restarts and multiple instances. Until the table exists, a
// per-process in-memory ledger is used instead (logged once), so this code
// can be deployed before the migration is run.
import supabase from "../supabaseClient.js";

const TABLE = "quote_notifications";
// A "sending" claim older than this is treated as abandoned (e.g. a crash
// mid-send) and may be retried.
export const STALE_SENDING_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;

let mode = "unknown"; // "db" | "memory"
const memory = new Map(); // `${ref}|${kind}` -> { status, attempts, updated_at }

export function resetLedgerForTests() {
  mode = "unknown";
  memory.clear();
}
export function ledgerMode() {
  return mode;
}

function isMissingTable(error) {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /quote_notifications/.test(String(error.message || "")) && /does not exist|could not find/i.test(String(error.message || ""));
}
function useMemory(error) {
  if (mode !== "memory") {
    console.warn("[quote-notifications] quote_notifications table not found; using in-memory duplicate prevention until the migration is run.", error?.message || "");
  }
  mode = "memory";
}

// May this row be (re)claimed now?
function reclaimable(row, now) {
  if (!row) return true;
  if (row.status === "sent") return false;
  if ((row.attempts ?? 0) >= MAX_ATTEMPTS) return false;
  if (row.status === "failed") return true;
  if (row.status === "sending") return now - Date.parse(row.updated_at) > STALE_SENDING_MS;
  return false;
}

/**
 * Try to claim the right to send one notification.
 * Returns { claimed: boolean, status?: string, store: "db" | "memory" }.
 */
export async function claimNotification(referenceId, kind, now = Date.now()) {
  const nowIso = new Date(now).toISOString();

  if (mode !== "memory") {
    const ins = await supabase
      .from(TABLE)
      .insert({ reference_id: referenceId, kind, status: "sending", attempts: 1, updated_at: nowIso })
      .select("reference_id")
      .maybeSingle();
    if (!ins.error) {
      mode = "db";
      return { claimed: true, store: "db" };
    }
    if (isMissingTable(ins.error)) {
      useMemory(ins.error);
    } else if (ins.error.code === "23505") {
      mode = "db";
      const { data: row, error } = await supabase
        .from(TABLE)
        .select("status, attempts, updated_at")
        .eq("reference_id", referenceId)
        .eq("kind", kind)
        .maybeSingle();
      if (error) throw error;
      if (!reclaimable(row, now)) return { claimed: false, status: row?.status, store: "db" };
      // Compare-and-swap: only one caller can move this exact row state.
      const { data: won, error: casErr } = await supabase
        .from(TABLE)
        .update({ status: "sending", attempts: (row.attempts ?? 0) + 1, updated_at: nowIso })
        .eq("reference_id", referenceId)
        .eq("kind", kind)
        .eq("status", row.status)
        .eq("attempts", row.attempts ?? 0)
        .select("reference_id")
        .maybeSingle();
      if (casErr) throw casErr;
      return won ? { claimed: true, store: "db" } : { claimed: false, status: "sending", store: "db" };
    } else {
      throw ins.error;
    }
  }

  const key = `${referenceId}|${kind}`;
  const row = memory.get(key);
  if (!reclaimable(row, now)) return { claimed: false, status: row?.status, store: "memory" };
  memory.set(key, { status: "sending", attempts: (row?.attempts ?? 0) + 1, updated_at: nowIso });
  return { claimed: true, store: "memory" };
}

/** Record the outcome of a claimed send. */
export async function recordResult(referenceId, kind, ok, errorMessage, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  const patch = ok
    ? { status: "sent", sent_at: nowIso, last_error: null, updated_at: nowIso }
    : { status: "failed", last_error: String(errorMessage || "send failed").slice(0, 500), updated_at: nowIso };
  if (mode === "db") {
    const { error } = await supabase.from(TABLE).update(patch).eq("reference_id", referenceId).eq("kind", kind);
    if (error) console.error(`[quote-notifications] could not record ${kind} result for ${referenceId}:`, error.message);
    return;
  }
  const key = `${referenceId}|${kind}`;
  const row = memory.get(key) || { attempts: 1 };
  memory.set(key, { ...row, ...patch });
}
