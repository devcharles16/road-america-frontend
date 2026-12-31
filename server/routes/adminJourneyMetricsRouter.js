// GET /api/admin/journey-metrics?from=YYYY-MM-DD&to=YYYY-MM-DD&observationDays=7
//
// Customer Journey & Conversion report for the Admin Dashboard. Admin only
// (mounted behind requireAuth + requireRole('admin') in index.js). Read only.
// Returns aggregates only: no journey ids, references or personal data.
import express from 'express';
import supabase from '../supabaseClient.js';
import { computeJourneyMetrics, parseMetricsQuery } from '../utils/journeyMetrics.js';
import { journeyIdFor } from '../utils/journeyEvents.js';

const router = express.Router();
const PAGE = 1000;
const MAX_ROWS = 200_000;
const COLUMNS = 'journey_id, event, occurred_at, channel, package, device, detail';

/** Every event since `from` (a cohort's events all happen after it was submitted). */
export async function loadEventsSince(from, client = supabase) {
  const rows = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const { data, error } = await client
      .from('journey_events')
      .select(COLUMNS)
      .gte('occurred_at', from.toISOString())
      .order('occurred_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

/**
 * Payment records reduced to what the report needs, keyed by pseudonymous
 * journey id (computed here, server-side; references never leave the server).
 * The authoritative source for outstanding card holds and gross payments
 * collected. Returns null (report shows "unavailable") if they can't be read.
 */
export async function loadPaymentsSince(from, client = supabase) {
  const out = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const { data, error } = await client
      .from('payment_authorizations')
      .select('reference_id, status, amount_cents, captured_amount_cents, created_at')
      .gte('created_at', from.toISOString())
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) {
      console.error('Journey metrics: payment records unavailable:', error.code || '', String(error.message || '').slice(0, 120));
      return null;
    }
    for (const r of data || []) {
      if (!/^RA-\d{5,12}$/.test(String(r.reference_id || ''))) continue;
      out.push({ journey_id: journeyIdFor(r.reference_id), status: r.status, amount_cents: r.amount_cents, captured_amount_cents: r.captured_amount_cents });
    }
    if (!data || data.length < PAGE) return out;
  }
  return out;
}

router.get('/', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const parsed = parseMetricsQuery(req.query || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const [{ rows, truncated }, payments] = await Promise.all([loadEventsSince(parsed.from), loadPaymentsSince(parsed.from)]);
    const metrics = computeJourneyMetrics(rows, { ...parsed, now: new Date(), payments });
    return res.json({ ...metrics, truncated });
  } catch (err) {
    const missing = err?.code === '42P01' || err?.code === 'PGRST205' || /journey_events/.test(String(err?.message || ''));
    console.error('Journey metrics error:', err?.code || '', String(err?.message || err).slice(0, 200));
    return res.status(503).json({
      error: missing
        ? 'Journey analytics are not set up yet (the journey_events table has not been created).'
        : 'Journey metrics are temporarily unavailable. Please try again.',
    });
  }
});

export default router;
