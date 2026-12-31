// Confirmation-screen rules: polling schedule, response handling, wording.
// Run: npm run test:confirmation
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FAST_INTERVAL_MS,
  SLOW_INTERVAL_MS,
  TIMEOUT_MS,
  classifyResponse,
  formatUsd,
  isFinalState,
  maxScheduledChecks,
  nextDelayMs,
  waitBucket,
} from "../../src/lib/quoteStatusPolling.ts";
import { GOLD_ONLY_NOTE, PACKAGE_COPY, PAYMENT_TIMING_NOTE, screenCopy } from "../../src/lib/quoteConfirmationCopy.ts";

test("schedule: every 5 s for two minutes, then every 10 s, then stop at 10 minutes", () => {
  assert.equal(nextDelayMs(0), FAST_INTERVAL_MS);
  assert.equal(nextDelayMs(119_000), FAST_INTERVAL_MS);
  assert.equal(nextDelayMs(120_000), SLOW_INTERVAL_MS);
  assert.equal(nextDelayMs(595_000), 5_000, "never schedules past the timeout");
  assert.equal(nextDelayMs(TIMEOUT_MS), null);
  assert.equal(nextDelayMs(TIMEOUT_MS + 1), null);
  assert.equal(nextDelayMs(-5), FAST_INTERVAL_MS);
  assert.equal(nextDelayMs(Number.NaN), FAST_INTERVAL_MS);
});

test("worst case is about 80 checks per quote, well inside the server's limit of 200 per 10 minutes", () => {
  const n = maxScheduledChecks();
  assert.ok(n >= 70 && n <= 90, String(n));
});

test("only in_progress keeps polling", () => {
  for (const s of ["approved", "review", "booked", "expired", "invalid", "timeout", "error", "unavailable"] as const) {
    assert.equal(isFinalState(s), true, s);
  }
  assert.equal(isFinalState("in_progress"), false);
});

test("classifyResponse: states, retryable failures and unusable responses", () => {
  assert.deepEqual(classifyResponse(200, { state: "approved" }), { kind: "state", state: "approved" });
  assert.deepEqual(classifyResponse(200, { state: "in_progress" }), { kind: "state", state: "in_progress" });
  assert.deepEqual(classifyResponse(401, { state: "expired" }), { kind: "state", state: "expired" });
  assert.deepEqual(classifyResponse(404, { state: "invalid" }), { kind: "state", state: "invalid" });
  for (const code of [0, 429, 500, 502, 503]) assert.deepEqual(classifyResponse(code, null), { kind: "retryable" }, String(code));
  assert.deepEqual(classifyResponse(200, { state: "something_new" }), { kind: "final_error" });
  assert.deepEqual(classifyResponse(400, {}), { kind: "final_error" });
});

test("formatUsd", () => {
  assert.equal(formatUsd(1800.176148), "$1,800.18");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(null), "—");
  assert.equal(formatUsd(Number.NaN), "—");
});

test("waitBucket intervals for departure reporting", () => {
  assert.equal(waitBucket(10_000), "0-30s");
  assert.equal(waitBucket(45_000), "30-60s");
  assert.equal(waitBucket(90_000), "1-2m");
  assert.equal(waitBucket(150_000), "2-3m");
  assert.equal(waitBucket(240_000), "3-5m");
  assert.equal(waitBucket(400_000), "5-10m");
  assert.equal(waitBucket(900_000), "10m+");
});

test("in-progress wording is exactly as approved, with no countdown or promised time", () => {
  const c = screenCopy("in_progress");
  assert.equal(c.heading, "Your request has been received.");
  assert.deepEqual(c.body, [
    "We're calculating your shipping options.",
    "You can stay on this page to view your prices or continue with your day. We'll also email your quote when it's ready.",
  ]);
  const all = [c.heading, ...c.body].join(" ");
  assert.doesNotMatch(all, /\d+\s*(seconds?|minutes?|min)\b/i);
});

test("every state has distinct wording", () => {
  const states = ["in_progress", "approved", "review", "timeout", "error", "booked", "expired", "invalid"] as const;
  const headings = states.map((s) => screenCopy(s).heading);
  assert.equal(new Set(headings).size, states.length);
  assert.notEqual(screenCopy("expired", { reason: "canceled" }).heading, screenCopy("expired").heading);
});

test("package wording uses the approved names, buttons and payment timing", () => {
  assert.equal(PACKAGE_COPY.silver.tagline, "Cash Discount");
  assert.equal(PACKAGE_COPY.gold.tagline, "All-Inclusive");
  assert.equal(PACKAGE_COPY.silver.button, "Book Silver");
  assert.equal(PACKAGE_COPY.gold.button, "Book Gold");
  assert.match(PAYMENT_TIMING_NOTE, /authorized .*not charged/);
  assert.match(PAYMENT_TIMING_NOTE, /only after a carrier accepts your shipment and we confirm the carrier assignment/);
  assert.doesNotMatch(Object.values(PACKAGE_COPY).map((p) => Object.values(p).join(" ")).join(" "), /\bcharged at booking\b|\bpaid now\b/i);
  assert.match(GOLD_ONLY_NOTE, /U\.S\. Virgin Islands/);
});

test("journey report formatting", async () => {
  const { formatDuration, formatPct, formatUsdCents } = await import("../../src/lib/journeyFormat.ts");
  assert.equal(formatDuration(45), "45 s");
  assert.equal(formatDuration(166), "2 min 46 s");
  assert.equal(formatDuration(180), "3 min");
  assert.equal(formatDuration(3 * 3600 + 720), "3 h 12 min");
  assert.equal(formatDuration(4 * 86_400), "4 days");
  assert.equal(formatDuration(null), "—");
  assert.equal(formatPct(null), "—");
  assert.equal(formatUsdCents(812345), "$8,123");
});

test("package value statements match the Terms-checked wording", async () => {
  const { PACKAGE_COPY, WAITING_CLOSE_LABEL } = await import("../../src/lib/quoteConfirmationCopy.ts");
  assert.equal(PACKAGE_COPY.silver.description, "Save on transportation by paying the remaining carrier balance directly at delivery.");
  assert.equal(PACKAGE_COPY.gold.description, "Lock in your price when your booking is confirmed. Road America handles carrier payment, with nothing due at delivery.");
  assert.equal(WAITING_CLOSE_LABEL, "Close and wait for my email");
});

test("U.S. Virgin Islands route wording: inland, ocean freight, pickup port; never direct delivery to St. John", async () => {
  const { usviRouteCopy } = await import("../../src/lib/quoteConfirmationCopy.ts");
  const john = usviRouteCopy({ identified: true, island: "St. John", arrivalPort: "Crown Bay, St. Thomas", departurePort: "Port Everglades, Florida", viaOtherIsland: true }, "Atlanta, GA");
  assert.deepEqual(john.steps, ["Inland transport from Atlanta, GA to Port Everglades, Florida", "Ocean freight to Crown Bay, St. Thomas"]);
  assert.match(john.pickupNote, /not delivered directly to St\. John/);
  const croix = usviRouteCopy({ identified: true, island: "St. Croix", arrivalPort: "Container Port, St. Croix", departurePort: "Port Everglades, Florida", viaOtherIsland: false }, null);
  assert.equal(croix.pickupNote, "You pick up your vehicle at Container Port, St. Croix.");
  const unknown = usviRouteCopy({ identified: false, departurePort: "Port Everglades, Florida" }, "Atlanta, GA");
  assert.match(unknown.pickupNote, /Our team will confirm your arrival port/);
  assert.doesNotMatch(JSON.stringify(unknown), /Crown Bay|Container Port/);
});

test("expired status token is not an expired quote", async () => {
  const { screenCopy } = await import("../../src/lib/quoteConfirmationCopy.ts");
  const token = screenCopy("expired", { reason: "token_expired" });
  const quote = screenCopy("expired", { reason: "closed" });
  assert.notEqual(token.heading, quote.heading);
  assert.equal(token.actions?.some((a) => /New Quote/.test(a.label)), false);
  assert.equal(quote.actions?.[0].label, "Get a New Quote");
  assert.equal(screenCopy("expired", { reason: "canceled" }).actions?.[0].label, "Request a New Quote");
});
