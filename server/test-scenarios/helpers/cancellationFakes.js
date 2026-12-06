// Shared test doubles for the cancellation additions (booking_cancellations_setup.sql), used by the
// in-memory Supabase stand-ins in test-scenarios/*.test.js. JavaScript runs each of these
// synchronously, which gives the same guarantee as the advisory lock in the real functions:
// a capture claim and a cancellation request never interleave.

export function makeRpc(db) {
  return async (name, args) => {
    const ref = args?.p_reference_id;
    if (name === 'begin_capture_unless_canceled') {
      if ((db.booking_cancellations || []).some((c) => c.reference_id === ref)) {
        return { data: { blocked: true, claimed: null }, error: null };
      }
      const row = db.payment_authorizations.find((r) => r.reference_id === ref && r.status === 'authorized');
      if (!row) return { data: { blocked: false, claimed: null }, error: null };
      row.status = 'capturing';
      const { id, package: pkg, amount_cents, stripe_payment_intent_id } = row;
      return { data: { blocked: false, claimed: { id, package: pkg, amount_cents, stripe_payment_intent_id } }, error: null };
    }
    if (name === 'record_cancellation_request') {
      db.booking_cancellations = db.booking_cancellations || [];
      let rec = db.booking_cancellations.find((c) => c.reference_id === ref);
      if (rec) {
        rec.request_count += 1;
        rec.hubspot_ticket_id = rec.hubspot_ticket_id ?? args.p_ticket_id;
      } else {
        rec = { reference_id: ref, hubspot_ticket_id: args.p_ticket_id, request_count: 1, payment_outcome: null, payment_detail: null };
        db.booking_cancellations.push(rec);
      }
      return { data: { ...rec }, error: null };
    }
    return { data: null, error: new Error(`rpc ${name} not implemented in tests`) };
  };
}

/** Recorded no-op stand-ins for the cancellation exports of utils/hubspotTickets.js. */
export function cancellationHubspotStubs(hs) {
  return {
    getCancellationConfig: () => ({ requestProperty: null }),
    findUniqueTicketIdForReference: hs,
    getTicketForCancellation: hs,
    getTicketOptionValueByLabel: hs,
    writeCancellationOutcome: async () => ({ propertiesWritten: true, stageMoved: false }),
  };
}
