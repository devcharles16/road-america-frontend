// Records which quote notifications (staff alert, customer confirmation) have
// been sent, so each is delivered at most once and only failures are retried.
//
// Storage: public.quote_notifications (created by the database hardening
// migration), one row per (reference_id, kind). Claims are compare-and-swap
// updates on that row, so they hold across restarts and multiple instances.
//
// Before the table exists, a per-process in-memory ledger is used. The table
// is re-checked at most once a minute, so the database is picked up
// automatically after the migration (no restart needed). Emails already sent
// from memory are carried into the table as "sent" so they are not repeated.
//
// Duplicate protection when recording fails: a row stays "sending" if the
// outcome could not be written. Such rows are NEVER re-sent automatically;
// only staff can re-send them (includeStuck), and every send carries a stable
// idempotency key so the email provider itself refuses a repeat within 24h.
import supabase from "../supabaseClient.js";

const TABLE = "quote_notifications";
export const MAX_ATTEMPTS = 5;
export const TABLE_RECHECK_MS = 60 * 1000;
const RECORD_RETRY_DELAYS_MS = [100, 400, 1200];

let mode = "unknown"; // "db" | "memory"
let recheckAt = 0;
const memory = new Map(); // `${ref}|${kind}` -> { status, attempts, updated_at }

export function resetLedgerForTests() {
  mode = "unknown";
  recheckAt = 0;
  memory.clear();
}
export function ledgerMode() {
  return mode;
}
export function idempotencyKeyFor(referenceId, kind) {
  return `quote-notification:${referenceId}:${kind}`;
}

function isMissingTable(error) {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = String(error.message || "");
  return /quote_notifications/.test(msg) && /does not exist|could not find/i.test(msg);
}

function useMemory(error, now) {
  if (mode !== "memory") {
    console.warn("[quote-notifications] quote_notifications table not available; using in-memory duplicate prevention and re-checking every minute.", error?.message || "");
  }
  mode = "memory";
  recheckAt = now + TABLE_RECHECK_MS;
}

// Whether a row may be (re)claimed now.
function reclaimable(row, { allowStuck = false } = {}) {
  if (!row) return true;
  if (row.status === "sent") return false;
  if ((row.attempts ?? 0) >= MAX_ATTEMPTS) return false;
  if (row.status === "failed") return true;
  if (row.status === "sending") return allowStuck; // outcome unknown: staff only
  return false;
}

/**
 * Try to claim the right to send one notification.
 * Returns { claimed, status?, store }.
 */
export async function claimNotification(referenceId, kind, { now = Date.now(), allowStuck = false } = {}) {
  const nowIso = new Date(now).toISOString();
  const key = `${referenceId}|${kind}`;
  const mem = memory.get(key);

  if (mode !== "memory" || now >= recheckAt) {
    // Carry an email already sent from memory into the table, then stop.
    const seedSent = mem?.status === "sent";
    const ins = await supabase
      .from(TABLE)
      .insert({
        reference_id: referenceId,
        kind,
        status: seedSent ? "sent" : "sending",
        attempts: seedSent ? mem.attempts ?? 1 : (mem?.attempts ?? 0) + 1,
        sent_at: seedSent ? mem.sent_at ?? nowIso : null,
        updated_at: nowIso,
      })
      .select("reference_id")
      .maybeSingle();

    if (!ins.error) {
      if (mode !== "db") console.log("[quote-notifications] using the quote_notifications table.");
      mode = "db";
      return seedSent ? { claimed: false, status: "sent", store: "db" } : { claimed: true, store: "db" };
    }
    if (isMissingTable(ins.error)) {
      useMemory(ins.error, now);
    } else if (ins.error.code === "23505") {
      mode = "db";
      const { data: row, error } = await supabase
        .from(TABLE)
        .select("status, attempts")
        .eq("reference_id", referenceId)
        .eq("kind", kind)
        .maybeSingle();
      if (error) throw error;
      if (!reclaimable(row, { allowStuck })) return { claimed: false, status: row?.status, store: "db" };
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

  if (!reclaimable(mem, { allowStuck })) return { claimed: false, status: mem?.status, store: "memory" };
  memory.set(key, { status: "sending", attempts: (mem?.attempts ?? 0) + 1, updated_at: nowIso });
  return { claimed: true, store: "memory" };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Record the outcome of a claimed send. Retries the write a few times.
 * Returns true if recorded. If it can't be recorded, the row stays
 * "sending" and will not be re-sent automatically.
 */
export async function recordResult(referenceId, kind, ok, errorMessage, { now = Date.now(), delays = RECORD_RETRY_DELAYS_MS } = {}) {
  const nowIso = new Date(now).toISOString();
  const patch = ok
    ? { status: "sent", sent_at: nowIso, last_error: null, updated_at: nowIso }
    : { status: "failed", last_error: String(errorMessage || "send failed").slice(0, 500), updated_at: nowIso };
  const key = `${referenceId}|${kind}`;

  if (mode === "db") {
    for (let i = 0; i <= delays.length; i++) {
      const { data, error } = await supabase
        .from(TABLE)
        .update(patch)
        .eq("reference_id", referenceId)
        .eq("kind", kind)
        .select("reference_id")
        .maybeSingle();
      if (!error && data) return true;
      if (i < delays.length) await sleep(delays[i]);
      else console.error(`[quote-notifications] could not record ${kind} ${ok ? "delivery" : "failure"} for ${referenceId}; it stays "sending" and will not be re-sent automatically.`, error?.message || "");
    }
    // Keep a local note so this process does not re-send either.
    memory.set(key, { ...(memory.get(key) || {}), status: ok ? "sent" : "sending", updated_at: nowIso });
    return false;
  }
  const row = memory.get(key) || { attempts: 1 };
  memory.set(key, { ...row, ...patch });
  return true;
}
