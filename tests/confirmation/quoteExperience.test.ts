// Pure helpers of the full-screen quote experience (presentation only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXTENDED_WAIT_S, WAITING_STAGES, formatCents, formatElapsed, silverSavingsCents, toCents, waitingStage } from "../../src/lib/quoteExperience.ts";

const opt = (pkg: "silver" | "gold", total: number | null) => ({ package: pkg, total, bookingUrl: "https://example.test/" });

test("waiting reassurance changes at 45 s, 90 s and 180 s", () => {
  assert.equal(waitingStage(0), 0);
  assert.equal(waitingStage(44_999), 0);
  assert.equal(waitingStage(45_000), 1);
  assert.equal(waitingStage(89_999), 1);
  assert.equal(waitingStage(90_000), 2);
  assert.equal(waitingStage(179_999), 2);
  assert.equal(waitingStage(180_000), 3);
  assert.equal(waitingStage(-5_000), 0, "a clock skew never shows a later message");
  assert.equal(EXTENDED_WAIT_S, 180);
  assert.equal(WAITING_STAGES[0].message, "Your prices will appear here automatically. No need to refresh.");
  assert.equal(WAITING_STAGES[3].message, "This is taking a little longer than usual. Your request is safely recorded.");
});

test("elapsed time is whole seconds since submission, never negative", () => {
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(1_000), "0:01");
  assert.equal(formatElapsed(84_999), "1:24");
  assert.equal(formatElapsed(723_000), "12:03");
  assert.equal(formatElapsed(-1_000), "0:00");
});

test("savings: integer cents from the two approved totals; only when Silver is strictly lower", () => {
  assert.equal(silverSavingsCents([opt("silver", 493.1), opt("gold", 766.22)]), 27312);
  assert.equal(formatCents(27312), "$273.12");
  // Floating-point safe: 1096.19 - 812.45 is 283.74000000000007 in floats.
  assert.equal(silverSavingsCents([opt("silver", 812.45), opt("gold", 1096.19)]), 28374);
  assert.equal(silverSavingsCents([opt("silver", 950), opt("gold", 950)]), null, "equal totals: no saving");
  assert.equal(silverSavingsCents([opt("silver", 1200), opt("gold", 1100)]), null, "Silver higher: no saving");
  assert.equal(silverSavingsCents([opt("gold", 766.22)]), null, "Gold only: no saving");
  assert.equal(silverSavingsCents([opt("silver", null), opt("gold", 766.22)]), null, "missing total: no saving");
  assert.equal(silverSavingsCents([opt("silver", 0), opt("gold", 766.22)]), null, "zero total: no saving");
  assert.equal(silverSavingsCents([opt("silver", Number.NaN), opt("gold", 766.22)]), null);
  assert.equal(toCents(-3), null);
});
