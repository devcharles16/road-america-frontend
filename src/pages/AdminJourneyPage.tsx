// Admin → Customer Journey & Conversion. Admin only. Aggregates from the
// first-party journey analytics (server/utils/journeyMetrics.js); no customer
// names, emails or quote references are shown.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getJourneyMetrics, type GroupRow, type JourneyMetrics, type Timing } from "../services/adminJourneyMetricsService";
import { formatCount as num, formatDuration, formatPct as pct, formatUsdCents as usd } from "../lib/journeyFormat";

// One series, one hue (reference palette slot 1); the track is a lighter step of the same ramp.
const BAR = "#257de0";
const TRACK = "#dce9fa";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 86_400_000));

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-[#172B3D]/10 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
        {note && <p className="text-[11px] text-text-supporting">{note}</p>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm px-4 py-3">
      <p className="text-[11px] uppercase tracking-wide text-text-muted">{label}</p>
      <p className="mt-2 text-xl font-semibold text-text-primary">{value}</p>
      {sub && <p className="mt-1 text-xs text-text-supporting">{sub}</p>}
    </div>
  );
}

type MeterRow = { label: string; value: number; figure: string; title?: string };

/**
 * A meter list: name, bar and figure per row, one hue. Every bar track has the
 * same length, so equal values always draw equal bars. "row" puts name, bar
 * and figure side by side (figure column fixed width); "stacked" puts the name
 * and figure on one line with the bar below, for narrow cards.
 */
function MeterList({ rows, max, layout = "row" }: { rows: MeterRow[]; max: number; layout?: "row" | "stacked" }) {
  const bar = (r: MeterRow) => (
    <span className="block h-3 w-full rounded" style={{ background: TRACK }} aria-hidden="true">
      <span className="block h-3 rounded" style={{ background: BAR, width: `${max > 0 ? Math.max(r.value > 0 ? 1.5 : 0, (r.value / max) * 100) : 0}%` }} />
    </span>
  );
  return (
    <ul className={layout === "stacked" ? "space-y-3" : "space-y-2"}>
      {rows.map((r) =>
        layout === "stacked" ? (
          <li key={r.label} title={r.title ?? `${r.label}: ${r.figure}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="text-text-primary">{r.label}</span>
              <span className="tabular-nums text-text-primary">{r.figure}</span>
            </div>
            <div className="mt-1">{bar(r)}</div>
          </li>
        ) : (
          <li key={r.label} className="grid grid-cols-1 items-center gap-1 sm:grid-cols-[minmax(10rem,16rem)_minmax(0,1fr)_11rem] sm:gap-3" title={r.title ?? `${r.label}: ${r.figure}`}>
            <span className="text-sm text-text-primary">{r.label}</span>
            {bar(r)}
            <span className="text-sm tabular-nums text-text-primary sm:text-right">{r.figure}</span>
          </li>
        ),
      )}
    </ul>
  );
}

function Table({ head, rows, caption }: { head: string[]; rows: (string | number)[][]; caption: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-[#172B3D]/10 text-[11px] uppercase tracking-wide text-text-muted">
            {head.map((h, i) => (
              <th key={h} scope="col" className={`py-2 pr-3 font-medium ${i > 0 ? "text-right" : ""}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={head.length} className="py-3 text-text-muted">No data in this range.</td></tr>
          )}
          {rows.map((r) => (
            <tr key={String(r[0])} className="border-b border-[#172B3D]/5 last:border-0">
              {r.map((c, i) => (
                <td key={i} className={`py-2 pr-3 ${i > 0 ? "text-right tabular-nums" : ""}`}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const groupRows = (rows: GroupRow[]) => rows.map((r) => [r.key, num(r.requests), num(r.approved), num(r.completed), pct(r.conversionRate)]);
const GROUP_HEAD = ["", "Quote requests", "Approved", "Bookings confirmed", "Conversion"];
const timingRow = (label: string, t: Timing) => [label, num(t.count), formatDuration(t.medianSeconds), formatDuration(t.averageSeconds), formatDuration(t.p90Seconds)];

export default function AdminJourneyPage() {
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(isoDay(new Date()));
  const [observationDays, setObservationDays] = useState(7);
  const [data, setData] = useState<JourneyMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (f: string, t: string, o: number) => {
    setLoading(true);
    setError(null);
    try {
      setData(await getJourneyMetrics({ from: f, to: t, observationDays: o }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(daysAgo(29), isoDay(new Date()), 7);
  }, [load]);

  const quick = (days: number) => {
    const f = daysAgo(days - 1);
    const t = isoDay(new Date());
    setFrom(f);
    setTo(t);
    void load(f, t, observationDays);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-display font-semibold md:text-3xl">Customer Journey &amp; Conversion</h1>
        <p className="mt-2 max-w-2xl text-sm text-text-muted">
          From quote request to booking and payment, for quotes requested in the selected dates. Pseudonymous first-party
          data: no names, emails or quote references. Definitions are at the bottom of the page.
        </p>
      </div>

      {/* Filters: one row above the reports. */}
      <form
        className="flex flex-wrap items-end gap-3 rounded-2xl border border-[#172B3D]/10 bg-background-warm p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void load(from, to, observationDays);
        }}
      >
        <label className="text-xs text-text-muted">
          From
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="mt-1 block rounded-lg border border-[#172B3D]/20 px-2 py-1 text-sm text-text-primary" />
        </label>
        <label className="text-xs text-text-muted">
          To
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="mt-1 block rounded-lg border border-[#172B3D]/20 px-2 py-1 text-sm text-text-primary" />
        </label>
        <label className="text-xs text-text-muted">
          Abandonment observation period
          <select value={observationDays} onChange={(e) => setObservationDays(Number(e.target.value))} className="mt-1 block rounded-lg border border-[#172B3D]/20 px-2 py-1 text-sm text-text-primary">
            {[3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </label>
        <button type="submit" disabled={loading} className="rounded-lg bg-brand-red px-4 py-2 text-sm font-semibold text-white hover:bg-brand-redSoft disabled:opacity-60">
          {loading ? "Loading…" : "Apply"}
        </button>
        <div className="flex gap-2 text-xs">
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" onClick={() => quick(d)} className="rounded-lg border border-[#172B3D]/20 px-2 py-1 hover:bg-white">Last {d} days</button>
          ))}
        </div>
      </form>

      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!data && !error && <p className="text-sm text-text-muted">Loading…</p>}

      {data && (
        <>
          {data.truncated && (
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">This range has more events than one report reads; narrow the dates for complete figures.</p>
          )}

          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Tile label="Quote requests" value={num(data.totals.quoteRequests)} />
            <Tile label="Pricing approved" value={num(data.totals.pricingApproved)} sub={`${pct(data.rates.approvalRate)} of requests · ${num(data.totals.manualReview)} manual review`} />
            <Tile label="Prices viewed on website" value={num(data.totals.pricesViewed)} sub={`${pct(data.rates.viewRateOfApproved)} of approved · ${num(data.totals.approvedNotViewedOnWebsite)} approved, not viewed on the website`} />
            <Tile label="Bookings confirmed" value={num(data.totals.bookingCompleted)} sub={`${pct(data.rates.bookingConversionRate)} of requests · ${pct(data.rates.bookingConversionOfApproved)} of approved`} />
            <Tile label="Payment authorization rate" value={pct(data.rates.authorizationRate)} sub={`${num(data.payments.authorized)} of ${num(data.payments.checkoutStarted)} started`} />
            <Tile label="Capture rate" value={pct(data.rates.captureRate)} sub={`${num(data.payments.captured)} of ${num(data.payments.authorized)} authorized`} />
            <Tile
              label="Outstanding card holds"
              value={data.payments.outstandingAuthorizedCents == null ? "—" : usd(data.payments.outstandingAuthorizedCents)}
              sub={data.payments.outstandingHolds == null ? "Payment records unavailable" : `${num(data.payments.outstandingHolds)} active authorizations, not yet captured`}
            />
            <Tile
              label="Gross payments collected"
              value={data.payments.grossPaymentsCollectedCents == null ? "—" : usd(data.payments.grossPaymentsCollectedCents)}
              sub={data.payments.paymentsCaptured == null ? "Payment records unavailable" : `${num(data.payments.paymentsCaptured)} captured payments · not earnings or profit`}
            />
          </section>

          <Card title="Booking funnel and drop-off" note="Quote-level progression; website price views are reported separately">
            <MeterList
              max={data.totals.quoteRequests}
              rows={data.funnel.map((s) => ({
                label: s.label,
                value: s.count,
                figure: `${num(s.count)} · ${pct(s.ofRequests)}${s.dropOff ? ` · −${num(s.dropOff)}` : ""}`,
                title: `${s.label}: ${num(s.count)} (${pct(s.ofRequests)} of requests${s.ofPrevious != null ? `, ${pct(s.ofPrevious)} of the previous stage` : ""})`,
              }))}
            />
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Quote outcomes" note={`Each quote counted once · observation period ${data.abandonment.observationDays} days`}>
              <MeterList
                layout="stacked"
                max={data.totals.quoteRequests}
                rows={data.outcomes.map((o) => ({ label: o.label, value: o.count, figure: `${num(o.count)} · ${pct(o.ofRequests)}` }))}
              />
            </Card>
            <Card title="Booking abandonment" note={`Observation period: ${data.abandonment.observationDays} days`}>
              <div className="grid grid-cols-2 gap-3">
                <Tile label="Confirmed abandonment" value={pct(data.abandonment.abandonmentRate)} sub={`${num(data.abandonment.abandoned)} of ${num(data.abandonment.eligible)} decided`} />
                <Tile label="Pending" value={num(data.abandonment.stillObserving)} sub="Still within the period; not counted" />
              </div>
              <p className="mt-3 text-xs text-text-supporting">
                Of quotes whose booking page was opened and whose outcome is decided: opened, and no payment authorization within {data.abandonment.observationDays} days of the first opening (canceled bookings excluded). Closing a tab is never counted.
              </p>
            </Card>
          </div>

          <Card title="Website, email and combined booking conversion" note="Each quote in exactly one row; unknown = no source on the link, never assumed to be email">
            <Table
              caption="Booking conversion by channel"
              head={["", "Booking page opened", "Package selected", "Bookings confirmed", "Conversion of opened"]}
              rows={[
                ...data.channels.rows.map((r) => [r.label, num(r.bookingOpened), num(r.packageSelected), num(r.bookingCompleted), pct(r.conversionOfOpened)]),
                ["Combined (no double counting)", num(data.channels.combined.bookingOpened), num(data.channels.combined.packageSelected), num(data.channels.combined.bookingCompleted), pct(data.channels.combined.conversionOfOpened)],
              ]}
            />
            <p className="mt-3 text-xs text-text-supporting">
              Website exposure: {num(data.channels.websiteExposure.viewedOnWebsite)} of {num(data.channels.websiteExposure.approved)} approved quotes ({pct(data.channels.websiteExposure.viewRate)}) saw prices on the website;{" "}
              {num(data.channels.websiteExposure.bookedAfterWebsiteView)} of them booked ({pct(data.channels.websiteExposure.viewToBookRate)}): {num(data.channels.websiteExposure.bookedViaWebsite)} from the website, {num(data.channels.websiteExposure.bookedViaEmailAfterWebsiteView)} later from the email.
            </p>
          </Card>

          <Card title="Silver and Gold" note={`Eligible quotes only · ${num(data.packages.summary.goldOnlyQuotes)} Gold-only quotes excluded from Silver`}>
            <Table
              caption="Package exposure, selection and conversion"
              head={["", "Eligible quotes", "Detailed card viewed", "Any price shown", "Selected", "Bookings confirmed", "Card view → booking"]}
              rows={(["silver", "gold"] as const).map((p) => {
                const s = data.packages[p];
                return [
                  p === "silver" ? "Silver (Cash Discount)" : "Gold (All-Inclusive)",
                  num(s.eligibleQuotes),
                  `${num(s.cardViewed)} · ${pct(s.cardViewRate)}`,
                  `${num(s.anyPriceExposure)} · ${pct(s.exposureRate)}`,
                  `${num(s.selected)} · ${pct(s.selectionRate)}`,
                  `${num(s.completed)} · ${pct(s.completionRate)}`,
                  pct(s.viewToBookRate),
                ];
              })}
            />
            <p className="mt-3 text-xs text-text-supporting">
              Both prices seen: {num(data.packages.summary.bothPricesSeen)} of {num(data.packages.summary.bothEligible)} quotes eligible for both ({pct(data.packages.summary.bothPricesSeenRate)}), of which {num(data.packages.summary.bothCardsViewed)} viewed both detailed cards; any others saw both totals in the earlier compact price comparison (phones, before the full-screen quote experience). Share of selections: Silver {pct(data.packages.summary.silverShareOfSelections)}, Gold {pct(data.packages.summary.goldShareOfSelections)}.
            </p>
          </Card>

          <Card title="Timing" note="Quotes with both events">
            <Table
              caption="Time between journey steps"
              head={["", "Quotes", "Median", "Average", "90th percentile"]}
              rows={[
                timingRow("Submission → pricing approved (quote processing)", data.timing.submissionToApproval),
                timingRow("Pricing approved → first price viewed on the website", data.timing.approvalToPricesViewed),
                timingRow("First price viewed → package selected", data.timing.pricesViewedToPackageSelected),
                timingRow("First price viewed → booking confirmed", data.timing.pricesViewedToBookingCompleted),
              ]}
            />
          </Card>

          <Card title="Departure while waiting for prices" note={`${num(data.departures.departedWhileWaiting)} customers left before prices were shown`}>
            <MeterList
              layout="stacked"
              max={Math.max(1, ...data.departures.byWaitInterval.map((r) => r.left))}
              rows={data.departures.byWaitInterval.map((r) => ({
                label: `Left after ${r.interval}`,
                value: r.left,
                figure: `${num(r.left)} left · ${num(r.returnedToScreen)} came back · ${num(r.booked)} booked`,
              }))}
            />
            <p className="mt-3 text-xs text-text-supporting">
              A departure is not abandonment: customers still receive the quote email. Returning customers: {num(data.departures.returning.departedThenReturnedToScreen)} came back to the screen; {num(data.departures.returning.departedThenBookedFromEmail)} left while waiting and later booked from the email.
            </p>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Mobile and desktop conversion" note="Device class at quote request">
              <Table caption="Conversion by device" head={GROUP_HEAD} rows={groupRows(data.devices)} />
            </Card>
            <Card title="Traffic source conversion" note="First touch, normalized; paid is never inferred">
              <Table
                caption="Conversion by traffic source and medium"
                head={["Source", "Medium", "Quote requests", "Bookings confirmed", "Conversion"]}
                rows={data.sources.map((r) => [r.source ?? r.key, r.medium ?? "—", num(r.requests), num(r.completed), pct(r.conversionRate)])}
              />
            </Card>
            <Card title="Campaigns" note="UTM campaign, where present">
              <Table caption="Conversion by campaign" head={GROUP_HEAD} rows={groupRows(data.campaigns)} />
            </Card>
            <Card title="Original landing page" note="First page of the visit">
              <Table caption="Conversion by landing page" head={GROUP_HEAD} rows={groupRows(data.landingPages)} />
            </Card>
          </div>

          <Card title="Technical failures" note="Events in the range, and quotes affected">
            <Table
              caption="Technical failure rates"
              head={["", "Events", "Quotes affected", "Rate"]}
              rows={[
                ["Status check errors (server)", num(data.failures.statusErrors.events), num(data.failures.statusErrors.journeys), `${pct(data.failures.statusErrors.rateOfRequests)} of requests`],
                ["\"Couldn't load prices\" shown", num(data.failures.screenErrorsShown.events), num(data.failures.screenErrorsShown.journeys), `${pct(data.failures.screenErrorsShown.rateOfScreens)} of screens`],
                ["\"Taking longer than usual\" shown", "—", num(data.failures.timeoutsShown.journeys), `${pct(data.failures.timeoutsShown.rateOfScreens)} of screens`],
                ["Booking page errors", num(data.failures.bookingApiErrors.events), num(data.failures.bookingApiErrors.journeys), "—"],
                ["Card authorization failures", num(data.failures.checkoutPaymentFailures.events), num(data.failures.checkoutPaymentFailures.journeys), `${pct(data.failures.checkoutPaymentFailures.rateOfCheckouts)} of checkouts`],
                ["Capture failures", num(data.failures.captureFailures.events), num(data.failures.captureFailures.journeys), "—"],
              ]}
            />
          </Card>

          <details className="rounded-2xl border border-[#172B3D]/10 bg-white p-4 text-sm text-text-muted">
            <summary className="cursor-pointer font-semibold text-text-primary">How each metric is calculated</summary>
            <ul className="mt-3 list-disc space-y-1 pl-5">
              <li><b>Cohort:</b> quotes requested between the selected dates (inclusive). Each is followed through all later events, so a quote requested in the range and booked later still counts.</li>
              <li><b>Counts</b> are distinct quotes, never raw events, so retries, reloads and duplicate webhooks cannot inflate them.</li>
              <li><b>Funnel:</b> how far each quote progressed through the steps every booking passes, whichever channel it used. A quote that reached a later step counts as having passed the earlier ones, so drop-off is never negative. Viewing prices on the website is not a required step (email bookings skip it); it is reported as website exposure.</li>
              <li><b>Outcomes:</b> every quote in exactly one group. <b>Pending</b> = approved and still within the observation period (from approval, or from the first booking-page opening). <b>Confirmed abandonment</b> = booking page opened, the period has passed, no payment authorization.</li>
              <li><b>Channel:</b> Website = links from the confirmation screen; Email = links in the quote email, split by whether the customer had first seen prices on the website; Unknown = a link without a source (for example a reference-and-email lookup or a copied link). Each quote belongs to one channel (the one used to select a package, else the first booking-page opening), so customers who used both channels are not counted twice.</li>
              <li><b>Packages:</b> only quotes eligible for a package count in its denominators (Gold-only U.S. Virgin Islands quotes are excluded from Silver). <b>Detailed card viewed</b> = that package's card was at least half on screen for 1 second. <b>Any price shown</b> also includes the compact price comparison that phones showed before the full-screen quote experience (historical data only; the current design shows both cards instead). <b>Card view → booking</b> = quotes that viewed the card and booked that package ÷ quotes that viewed the card.</li>
              <li><b>Bookings confirmed:</b> the first successful card authorization. <b>Booking conversion</b> = bookings confirmed ÷ quote requests.</li>
              <li><b>Authorization rate</b> = authorized ÷ quotes that started payment authorization. <b>Capture rate</b> = captured ÷ authorized.</li>
              <li><b>Outstanding card holds</b> (from payment records) = active authorizations only: captured, released, canceled and expired holds are excluded. <b>Gross payments collected</b> = captured amounts payable to Road America (for Gold this includes the carrier's charge); it is not earnings or profit.</li>
              <li><b>Quote processing time:</b> quote saved → approved pricing synced to the website (when the price email is released).</li>
              <li><b>Departure:</b> the first time a customer hid the tab or closed the confirmation screen before prices were shown, by how long they had waited; never counted as abandonment.</li>
              <li><b>Traffic source:</b> the visitor's first touch (kept 90 days), with equivalent sources normalized (for example www.google.com and Google → google). <b>Medium</b> is the tagged UTM medium; "ad click (click id)" only when an ad network's click id was present; "referral" for an untagged referring site; "(none)" for direct. Paid traffic is never inferred. Raw values stay stored unchanged.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
