// Describes what changed in a booking-details submission, for the staff review email.
//
// "Changed" compares the new submission with the previous revision on file. "Triggered review"
// marks the fields that upsert_booking_details() (booking_details_setup.sql) found not matching
// the terms in force, using the same rules:
//   - first submission: pickup/delivery city and state against the quote;
//   - later submissions: city and state against the quote, ZIPs, availability date and special
//     instructions against the customer's first submission, or against what staff last approved
//     (resolve_material_change_review) when an approval exists.
// The database decides whether a booking is held; this module only explains it.

export const REVIEW_FIELD_LABELS = {
  pickup_address: 'Pickup address',
  pickup_unit: 'Pickup unit',
  pickup_city: 'Pickup city',
  pickup_state: 'Pickup state',
  pickup_zip: 'Pickup ZIP',
  pickup_contact_name: 'Pickup contact',
  pickup_contact_phone: 'Pickup phone',
  delivery_address: 'Delivery address',
  delivery_unit: 'Delivery unit',
  delivery_city: 'Delivery city',
  delivery_state: 'Delivery state',
  delivery_zip: 'Delivery ZIP',
  delivery_contact_name: 'Delivery contact',
  delivery_contact_phone: 'Delivery phone',
  vehicle_available_date: 'Vehicle available',
  special_instructions: 'Special instructions',
};

// Request field (validateBookingDetails) for each booking_details column.
const FIELD_KEYS = {
  pickup_address: 'pickupAddress', pickup_unit: 'pickupUnit', pickup_city: 'pickupCity',
  pickup_state: 'pickupState', pickup_zip: 'pickupZip', pickup_contact_name: 'pickupContactName',
  pickup_contact_phone: 'pickupContactPhone', delivery_address: 'deliveryAddress',
  delivery_unit: 'deliveryUnit', delivery_city: 'deliveryCity', delivery_state: 'deliveryState',
  delivery_zip: 'deliveryZip', delivery_contact_name: 'deliveryContactName',
  delivery_contact_phone: 'deliveryContactPhone', vehicle_available_date: 'vehicleAvailableDate',
  special_instructions: 'specialInstructions',
};

const text = (v) => (v == null ? '' : String(v));
const trimmed = (v) => text(v).trim();
const loose = (v) => trimmed(v).toLowerCase(); // lower(trim(x)), as in the SQL
const dateText = (v) => {
  if (v == null || v === '') return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

function value(column, v) {
  return column === 'vehicle_available_date' ? dateText(v) : text(v);
}

/** Fields the database compares, and whether each one differs from the terms in force. */
export function triggeredFields(previous, submitted, quote) {
  const n = (c) => submitted[FIELD_KEYS[c]];
  const out = [];
  const cmp = (column, base, kind = 'loose') => {
    const a = column === 'vehicle_available_date' ? dateText(n(column)) : n(column);
    const b = column === 'vehicle_available_date' ? dateText(base) : base;
    const same = kind === 'trim' ? trimmed(a) === trimmed(b) : kind === 'date' ? a === b : loose(a) === loose(b);
    if (!same) out.push(column);
  };

  if (!previous) {
    cmp('pickup_city', quote?.pickup_city);
    cmp('pickup_state', quote?.pickup_state);
    cmp('delivery_city', quote?.delivery_city);
    cmp('delivery_state', quote?.delivery_state);
    return out;
  }

  if (previous.approved_pickup_city != null) {
    cmp('pickup_city', previous.approved_pickup_city);
    cmp('pickup_state', previous.approved_pickup_state);
    cmp('delivery_city', previous.approved_delivery_city);
    cmp('delivery_state', previous.approved_delivery_state);
    cmp('pickup_zip', previous.approved_pickup_zip ?? previous.baseline_pickup_zip);
    cmp('delivery_zip', previous.approved_delivery_zip ?? previous.baseline_delivery_zip);
    cmp('vehicle_available_date', previous.approved_vehicle_available_date ?? previous.baseline_vehicle_available_date, 'date');
    cmp('special_instructions', previous.approved_special_instructions ?? previous.baseline_special_instructions, 'trim');
  } else {
    cmp('pickup_city', previous.quoted_pickup_city);
    cmp('pickup_state', previous.quoted_pickup_state);
    cmp('delivery_city', previous.quoted_delivery_city);
    cmp('delivery_state', previous.quoted_delivery_state);
    cmp('pickup_zip', previous.baseline_pickup_zip);
    cmp('delivery_zip', previous.baseline_delivery_zip);
    cmp('vehicle_available_date', previous.baseline_vehicle_available_date, 'date');
    cmp('special_instructions', previous.baseline_special_instructions, 'trim');
  }
  return out;
}

/**
 * Rows for the review email: every field that changed from the previous revision, plus any field
 * that triggered review without changing in this submission. On a first submission (no previous
 * revision), the quoted city and state are the previous values.
 * Returns [{ field, label, previous, submitted, changed, triggered }] in form order.
 */
export function describeReviewChanges(previous, submitted, quote) {
  const triggered = new Set(triggeredFields(previous, submitted, quote));
  const rows = [];
  for (const column of Object.keys(REVIEW_FIELD_LABELS)) {
    let before;
    if (previous) before = value(column, previous[column]);
    else if (['pickup_city', 'pickup_state', 'delivery_city', 'delivery_state'].includes(column)) before = text(quote?.[column]);
    else before = null; // not submitted before
    const after = value(column, submitted[FIELD_KEYS[column]]);
    const changed = before == null ? false : trimmed(before) !== trimmed(after);
    if (changed || triggered.has(column)) {
      rows.push({ field: column, label: REVIEW_FIELD_LABELS[column], previous: before, submitted: after, changed, triggered: triggered.has(column) });
    }
  }
  return rows;
}

/** Columns to read from the previous revision before saving a new one. */
export const PREVIOUS_REVISION_COLUMNS = [
  ...Object.keys(REVIEW_FIELD_LABELS),
  'status', 'revision',
  'quoted_pickup_city', 'quoted_pickup_state', 'quoted_delivery_city', 'quoted_delivery_state',
  'baseline_pickup_zip', 'baseline_delivery_zip', 'baseline_vehicle_available_date', 'baseline_special_instructions',
  'approved_pickup_city', 'approved_pickup_state', 'approved_delivery_city', 'approved_delivery_state',
  'approved_pickup_zip', 'approved_delivery_zip', 'approved_vehicle_available_date', 'approved_special_instructions',
].join(', ');
