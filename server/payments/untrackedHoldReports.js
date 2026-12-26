// Untracked Stripe holds reported by the webhook (RA-01 Phase 2D).
//
// When checkout.session.completed finds a live hold that no payment record tracks, the webhook
// reports it here. The internal alert module (authorizationAlerts.js), when enabled, registers a
// listener and alerts staff immediately; otherwise the report is a no-op. This module imports
// nothing, so the webhook can use it without depending on the alert module, and reporting can
// never throw into, or delay, webhook processing.
let listener = null;

/** Registers (or clears, with null) the function that receives untracked-hold reports. */
export function setUntrackedHoldListener(fn) {
  listener = typeof fn === 'function' ? fn : null;
}

/** Reports an untracked hold. Never throws and never waits for the listener. */
export function reportUntrackedHold(report) {
  const fn = listener;
  if (!fn) return;
  try {
    Promise.resolve(fn({ ...report, reportedAt: Date.now() })).catch((err) => {
      console.error('[authorization-alerts] untracked-hold report failed:', err?.message || err);
    });
  } catch (err) {
    console.error('[authorization-alerts] untracked-hold report failed:', err?.message || err);
  }
}
