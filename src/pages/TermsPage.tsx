// src/pages/TermsPage.tsx
import SEO from "../components/SEO";

// Effective date of this version: set to the date it is published (Section 15 refers to it).
const TERMS_EFFECTIVE_DATE = "December 15, 2026";

const TermsPage = () => {
  return (
    <main className="min-h-screen bg-brand-dark px-4 py-12 text-text-primary">
      <SEO
        title="Terms & Conditions"
        description="Road America Auto Transport Terms & Conditions. Read our service agreement, payment authorization, cancellation, and liability terms."
        canonical="/terms"
      />
      <div className="mx-auto max-w-4xl">
        <header className="mb-10">
          <h1 className="font-display text-3xl font-bold">Terms &amp; Conditions</h1>
          <p className="mt-2 text-sm text-text-muted">
            Effective date: {TERMS_EFFECTIVE_DATE}
          </p>

          <p className="mt-6 text-sm leading-6 text-text-primary">
            These Terms &amp; Conditions (“Terms”) govern the agreement between{" "}
            <span className="font-semibold text-text-primary">Road America Auto Transport</span>{" "}
            (“Road America Auto Transport,” “we,” “us,” or “our”) and the customer (“Customer,”
            “you,” or “your”). Requesting or receiving a quote does not create a binding agreement.
            These Terms become a legally binding agreement when you accept them during booking or
            authorize payment for your booking, as described in Section 2. By doing so, you
            acknowledge that you have read, understood, and agreed to these Terms.
          </p>
        </header>

        {/* 1 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">
            1. Role of Road America Auto Transport (Broker Disclosure)
          </h2>

          <p className="text-sm leading-6 text-text-primary">
            Road America Auto Transport is a <span className="font-semibold text-text-primary">licensed transportation broker</span>,
            not a motor carrier. Road America Auto Transport arranges transportation services by matching customers with{" "}
            <span className="font-semibold text-text-primary">federally licensed and insured motor carriers</span>{" "}
            registered with the Federal Motor Carrier Safety Administration (FMCSA).
          </p>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm font-semibold text-text-primary">Road America Auto Transport does not:</p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-text-primary">
              <li>Transport vehicles</li>
              <li>Take physical possession of vehicles</li>
              <li>Act as a carrier</li>
              <li>Assume carrier liability for loss or damage</li>
            </ul>
            <p className="mt-4 text-sm text-text-primary">
              All transportation services are performed by independent third-party carriers.
            </p>
          </div>
        </section>

        {/* 2 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">2. Contract Formation</h2>

          <p className="text-sm leading-6 text-text-primary">
            Requesting or receiving a quote does not create a booking or obligate you to book. This
            agreement becomes binding when you accept these Terms during booking (by checking the
            Booking Terms &amp; Conditions box before submitting your booking details) or when you
            authorize payment for your booking, whichever happens first.
          </p>
        </section>

        {/* 3 */}
        <section className="mt-12">
          <h2 className="mb-6 text-2xl font-bold text-text-primary">
            3. Quotes, Booking &amp; Payment
          </h2>

          <div className="grid gap-6 md:grid-cols-2">
            {/* GOLD */}
            <div className="rounded-2xl border border-gold-border bg-gold-bg p-6 shadow-soft-card">
              <h3 className="mb-4 text-lg font-semibold text-gold-heading">
                Gold Package (all-inclusive)
              </h3>

              <ul className="space-y-2 text-sm text-text-primary">
                <li>• One all-inclusive price, which includes Road America Auto Transport’s broker fee (not an additional charge), the carrier’s transportation charge, and applicable electronic payment processing fees</li>
                <li>• At booking, you authorize the full all-inclusive amount</li>
                <li>• Road America Auto Transport pays the assigned carrier; you make no separate payment to the carrier</li>
                <li>• Once your booking is confirmed, your Gold price is locked, except for a change you approve under Sections 3.5 and 3.6.</li>
              </ul>

              <div className="mt-4 text-xs text-gold-label">
                Best for clients who want one payment and hands-off coordination
              </div>
            </div>

            {/* SILVER */}
            <div className="rounded-2xl border border-[#172B3D]/15 bg-white p-6 shadow-soft-card">
              <h3 className="mb-4 text-lg font-semibold text-text-primary">
                Silver Package (cash discount, split payments)
              </h3>

              <ul className="space-y-2 text-sm text-text-primary">
                <li>• At booking, you authorize the amount payable to Road America Auto Transport, which includes the applicable broker fee and processing fees</li>
                <li>
                  • You pay the carrier’s balance (shown as “Pay carrier at delivery”) directly to the
                  carrier at delivery, using the payment method agreed for your shipment
                </li>
                <li>• Your booking page shows the total, the amount payable to Road America Auto Transport, and the carrier balance before you book</li>
              </ul>

              <div className="mt-4 text-xs text-text-muted">
                Best for clients comfortable paying the carrier directly
              </div>
            </div>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.1 Your Quote</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                Your quote is based on the route, vehicle, condition, modifications, transport type,
                and pickup timing you provide, and on current market conditions. Your quote usually
                arrives by email within minutes. Some requests take longer to review. Your secure booking page shows the Gold all-inclusive
                price and, for Silver, the total, the amount payable to Road America Auto Transport, and
                the carrier balance. Receiving a quote does not reserve a carrier or a pickup date.
                The secure booking link sent with your quote is valid for 14 days after it is issued.
                This is a link expiry, not a price guarantee: if your link has expired, contact us for
                a new one, and if your price has changed we will explain it before you book.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.2 Booking</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                To book, you select Gold or Silver on your secure booking page, provide pickup and
                delivery details, accept these Terms, and authorize payment through our secure payment processor. Your
                booking is confirmed when your payment authorization is completed and the booking page
                confirms that your payment has been authorized. By booking, you authorize Road America
                Auto Transport to arrange transportation of your vehicle on the booked terms,
                including searching for and assigning a carrier. Road America Auto Transport’s broker
                fee is included in the amount you authorize and is not an additional charge. It is
                based on your shipment’s route mileage and is not shown as a separate amount during
                booking. If a cancellation requires it, our team calculates the broker fee for your
                shipment and tells you that amount together with your refund.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.3 Payment Authorization</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                A payment authorization asks your card issuer to temporarily reserve the authorized
                amount (the Gold all-inclusive amount, or for Silver the amount payable to Road America
                Auto Transport) from your available
                funds. It is not a completed charge. It may appear as a pending transaction and reduce
                your available balance. How long a pending authorization is shown, and when released
                funds become available again, is determined by your card issuer. Payments are processed
                by our payment processor; our team does not collect card information over the phone.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.4 Carrier Search</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                After your booking is confirmed and any required review of your booking details is
                complete, we begin arranging a carrier for your shipment. Searching for a carrier does
                not earn our broker fee and does not authorize us to charge your card.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.5 Pricing &amp; Price Changes</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                <span className="font-semibold">Gold:</span> once your booking is confirmed, your Gold
                all-inclusive price is locked and will not change, except for a change you approve under
                Section 3.6.{" "}
                <span className="font-semibold">Silver:</span> the carrier’s portion of the price can
                change with carrier availability and market conditions.{" "}
                <span className="font-semibold">Either package:</span> we will explain any proposed
                change to the price or to other material terms of your shipment, and we will not
                confirm a carrier assignment, or charge your card, on changed terms unless you approve
                the change.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.6 Changes and Inaccurate or Incomplete Information</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                You can contact our team to request changes to your booking. If you request a change,
                or if the vehicle or shipment information you provided is inaccurate or incomplete
                (including size, weight, operability, modifications, or pickup accessibility), an
                updated price or other changed terms may be required. We will explain the change and
                ask for your approval. If you do not approve it, you may cancel under Section 4, or we
                may cancel the booking if the shipment cannot be completed as booked.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.7 Confirmed Carrier Assignment &amp; Payment Capture</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                A “Confirmed Carrier Assignment” occurs when a specific carrier has accepted your
                shipment, Road America Auto Transport has approved that carrier, and the assignment
                matches the price and material terms you approved. Only after a Confirmed Carrier
                Assignment do we capture (charge) your authorized payment, and only up to the amount you
                authorized. Our broker fee is earned at the same time. Searching for a carrier is not a
                Confirmed Carrier Assignment.
                Where our website or messages refer to your carrier being “dispatched” or to
                “dispatch,” they mean a Confirmed Carrier Assignment.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="text-lg font-semibold text-text-primary">3.8 If Your Authorization Expires</h3>
              <p className="mt-2 text-sm leading-6 text-text-primary">
                Card authorizations are held only for a limited time set by the card networks and
                our payment processor. If your authorization expires or is released before a Confirmed Carrier
                Assignment, it can no longer be charged. We will contact you to renew it through your
                secure booking page. A renewed authorization is for your booked amount unless you
                approve a change under Section 3.5 or 3.6. We will not confirm a carrier assignment or
                charge your card until a valid authorization is in place.
              </p>
            </div>
          </div>
        </section>

        {/* 4 */}
        <section className="mt-12">
          <h2 className="mb-4 text-2xl font-bold text-text-primary">
            4. Cancellation &amp; Refunds
          </h2>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="mb-3 text-lg font-semibold text-text-primary">Before a Confirmed Carrier Assignment</h3>
              <p className="text-sm leading-6 text-text-primary">
                You may cancel by contacting our team. There is no broker cancellation fee and no
                processing-fee deduction. We release any uncaptured authorization and refund any
                payment we have collected. When released or refunded funds become available again is
                determined by your card issuer. The same applies if you decline a proposed change under
                Section 3.5 or 3.6 before a Confirmed Carrier Assignment.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="mb-3 text-lg font-semibold text-text-primary">After a Confirmed Carrier Assignment</h3>
              <p className="text-sm leading-6 text-text-primary">
                If you cancel after a Confirmed Carrier Assignment, Road America Auto Transport retains
                only the broker fee for your shipment, calculated as described in Section 3.2, and refunds
                everything else you paid to Road America Auto Transport, including the processing
                portion. Road America Auto Transport absorbs its processing costs and any carrier or
                third-party cancellation charges it incurs because of your cancellation; none are passed
                on to you.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card lg:col-span-2">
              <h3 className="mb-3 text-lg font-semibold text-text-primary">If a Carrier Cancels</h3>
              <p className="text-sm leading-6 text-text-primary">
                A carrier’s cancellation is not a cancellation by you. We will offer you a replacement
                carrier under your agreed terms. If a replacement would involve a material change to your
                price or other terms, we will explain it and ask for your approval; your Gold price remains
                locked unless you approve a change. If we cannot provide a replacement under your agreed
                terms, including if you do not approve a proposed change, we will cancel the booking,
                release any uncaptured authorization, and refund everything you paid to Road America Auto
                Transport, including the broker fee and the processing portion.
              </p>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card lg:col-span-2">
              <h3 className="mb-3 text-lg font-semibold text-text-primary">Payments to Road America and Payments to the Carrier</h3>
              <p className="text-sm leading-6 text-text-primary">
                The refunds described in this Section cover amounts paid to Road America Auto Transport.
                With Silver, you pay the carrier’s balance directly to the carrier at delivery; that
                payment is made to the carrier, not to us, and we cannot refund money paid to or held by
                a carrier. Any carrier cancellation charge resulting from a cancellation under this
                Section is handled by Road America Auto Transport as described above.
              </p>
            </div>
          </div>
        </section>

        {/* 5 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">5. Pickup &amp; Delivery Terms</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <ul className="list-disc space-y-2 pl-5 text-sm text-text-primary">
              <li>
                Pickup and delivery dates are <span className="font-semibold text-text-primary">estimates only</span> and are not guaranteed.
              </li>
              <li>
                Delivery may occur at the nearest safe and legal location due to road restrictions,
                vehicle size, weather, or safety concerns.
              </li>
              <li>
                Customer is responsible for ensuring vehicle accessibility at pickup and delivery.
              </li>
            </ul>
          </div>
        </section>

        {/* 6 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">6. Vehicle Condition &amp; Preparation</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm font-semibold text-text-primary">Customer represents and warrants that:</p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-text-primary">
              <li>Vehicle is accurately described (operable or inoperable)</li>
              <li>
                Vehicle has no personal belongings, hazardous materials, illegal items, firearms,
                alcohol, drugs, or electronics inside
              </li>
              <li>Fuel level does not exceed approximately one-quarter (¼) tank</li>
              <li>Alarm systems are disabled</li>
              <li>Any aftermarket modifications are disclosed</li>
            </ul>

            <p className="mt-5 text-sm font-semibold text-text-primary">
              Road America Auto Transport and the carrier are not responsible for:
            </p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-text-primary">
              <li>Pre-existing damage</li>
              <li>Mechanical failures</li>
              <li>Fluid leaks</li>
              <li>Battery issues</li>
              <li>Suspension or undercarriage damage on low-clearance vehicles</li>
            </ul>
          </div>
        </section>

        {/* 7 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">7. Personal Property Disclaimer</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              Personal items are <span className="font-semibold text-text-primary">not permitted</span> inside vehicles unless expressly
              authorized by the carrier. Road America Auto Transport and carriers assume{" "}
              <span className="font-semibold text-text-primary">no liability</span> for loss, theft, or damage to personal property
              left inside the vehicle.
            </p>
          </div>
        </section>

        {/* 8 */}
        <section className="mt-12">
          <h2 className="mb-4 text-2xl font-bold text-text-primary">
            8. Insurance &amp; Liability Disclosure (Mandatory Acknowledgment)
          </h2>
          <p className="text-sm leading-6 text-text-primary">
            All carriers dispatched by Road America Auto Transport are required to maintain active cargo and liability insurance and provide proof of coverage prior to dispatch. Upon request, customers may also obtain a copy of the carrier’s Certificate of Insurance directly from the carrier for their records. Road America does not act as an insurer and does not provide cargo insurance coverage.
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="mb-2 text-lg font-semibold text-text-primary">Customer Acknowledgment</h3>

              <p className="text-sm leading-6 text-text-primary">
                By booking transport services, the Customer acknowledges and agrees to the following:
              </p>

              <ul className="mt-4 space-y-2 text-sm text-text-primary">
                <li>
                  • <span className="font-semibold text-text-primary">Road America Auto Transport is a broker</span>, not a motor carrier
                </li>
                <li>• The transporting carrier’s cargo insurance applies during transit</li>
                <li>• Road America Auto Transport’s liability is limited to its role as a broker</li>
                <li>• Carrier insurance coverage may include exclusions and deductibles</li>
                <li>
                  • <span className="font-semibold text-text-primary">Supplemental insurance</span> is the Customer’s responsibility if desired
                </li>
              </ul>

              <div className="mt-5 rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
                <p className="text-xs font-semibold text-text-primary">Important</p>
                <p className="mt-1 text-xs leading-5 text-text-primary">
                  Customers can request a copy of the assigned carrier’s insurance certificate upon dispatch
                  and review coverage limits, exclusions, and deductible amounts.
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-brand-red/25 bg-brand-red/10 p-6 shadow-soft-card">
              <h3 className="mb-2 text-lg font-semibold text-text-primary">Liability Disclosure</h3>

              <p className="text-sm leading-6 text-text-primary">
                The transporting motor carrier is responsible for loss or damage occurring during transport,
                subject to the carrier’s insurance terms and the Bill of Lading.
              </p>

              <ul className="mt-4 space-y-2 text-sm text-text-primary">
                <li>• Claims must be pursued primarily through the carrier’s insurance</li>
                <li>• Pre-existing damage and mechanical issues are not covered</li>
                <li>• Delays caused by weather, traffic, or mechanical issues are not guaranteed events</li>
                <li>• Broker liability (if any) is limited to fees paid to Road America Auto Transport</li>
              </ul>

              <div className="mt-5 rounded-xl border border-[#172B3D]/10 bg-background-warm p-4">
                <p className="text-xs font-semibold text-text-primary">Reminder</p>
                <p className="mt-1 text-xs leading-5 text-text-primary">
                  Inspect the vehicle at pickup and delivery, and ensure all new damage is documented on the
                  Bill of Lading before signing.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 9 */}
        <section className="mt-12">
          <h2 className="mb-4 text-2xl font-bold text-text-primary">9. Damage Claims Procedure</h2>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="mb-2 text-lg font-semibold text-text-primary">Strict Requirements</h3>
              <p className="text-sm leading-6 text-text-primary">
                To be valid, all damage claims must meet all requirements below.
              </p>

              <ol className="mt-4 space-y-3 text-sm text-text-primary">
                <li className="flex gap-3">
                  <span className="mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#172B3D]/10 text-xs font-bold text-text-primary">
                    1
                  </span>
                  <div>
                    <p className="font-semibold text-text-primary">Note it on the Bill of Lading</p>
                    <p className="text-xs leading-5 text-text-muted">
                      Damage must be written on the Bill of Lading at delivery{" "}
                      <span className="font-semibold text-text-primary">before the vehicle is moved</span>.
                    </p>
                  </div>
                </li>

                <li className="flex gap-3">
                  <span className="mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#172B3D]/10 text-xs font-bold text-text-primary">
                    2
                  </span>
                  <div>
                    <p className="font-semibold text-text-primary">Take photos</p>
                    <p className="text-xs leading-5 text-text-muted">
                      Document the condition clearly with photographs at delivery.
                    </p>
                  </div>
                </li>

                <li className="flex gap-3">
                  <span className="mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#172B3D]/10 text-xs font-bold text-text-primary">
                    3
                  </span>
                  <div>
                    <p className="font-semibold text-text-primary">Submit in writing by email only</p>
                    <p className="text-xs leading-5 text-text-muted">
                      Claims must be submitted by email (no phone or verbal claims).
                    </p>
                  </div>
                </li>

                <li className="flex gap-3">
                  <span className="mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#172B3D]/10 text-xs font-bold text-text-primary">
                    4
                  </span>
                  <div>
                    <p className="font-semibold text-text-primary">Send within 15 calendar days</p>
                    <p className="text-xs leading-5 text-text-muted">
                      Claims must be submitted within{" "}
                      <span className="font-semibold text-text-primary">fifteen (15)</span> calendar days of delivery.
                    </p>
                  </div>
                </li>
              </ol>

              <div className="mt-5 rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
                <p className="text-xs font-semibold text-text-primary">Claims Email</p>
                <p className="mt-1 text-sm font-semibold text-brand-red">
                  claims@roadamericatransport.com
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-red-400/20 bg-red-400/10 p-6 shadow-soft-card">
              <h3 className="mb-2 text-lg font-semibold text-red-200">Enforcement Clause</h3>

              <p className="text-sm leading-6 text-text-primary">
                Failure to comply with <span className="font-semibold text-text-primary">any</span> requirement above voids the claim.
              </p>

              <ul className="mt-4 space-y-2 text-sm text-text-primary">
                <li>• Road America Auto Transport does not process verbal or phone claims</li>
                <li>• Late submissions are not accepted</li>
                <li>• Claims not noted on the Bill of Lading at delivery are invalid</li>
              </ul>

              <div className="mt-5 rounded-xl border border-[#172B3D]/10 bg-background-warm p-4">
                <p className="text-xs leading-5 text-text-primary">
                  Tip: Before signing the Bill of Lading, inspect your vehicle carefully in good lighting
                  and take photos from all angles.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 10 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">10. Limitation of Broker Liability</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">Road America Auto Transport shall not be liable for:</p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-text-primary">
              <li>Carrier delays</li>
              <li>Acts or omissions of carriers</li>
              <li>Mechanical failures</li>
              <li>Weather delays</li>
              <li>Acts of God</li>
              <li>Consequential, incidental, or indirect damages</li>
            </ul>
            <p className="mt-4 text-sm text-text-primary">
              Broker liability, if any, is strictly limited to the broker fee actually paid.
            </p>
          </div>
        </section>

        {/* 11 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">11. Indemnification</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              Customer agrees to indemnify and hold harmless Road America from any claims,
              damages, fines, penalties, or expenses arising from:
            </p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-text-primary">
              <li>Inaccurate vehicle information</li>
              <li>Prohibited items in the vehicle</li>
              <li>Failure to comply with these Terms</li>
              <li>Acts or omissions of the Customer or their agents</li>
            </ul>
          </div>
        </section>

        {/* 12 */}
        <section className="mt-12">
          <h2 className="mb-4 text-2xl font-bold text-text-primary">12. Dispute Resolution</h2>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="mb-2 text-lg font-semibold text-text-primary">Step 1: Mediation First</h3>
              <p className="text-sm leading-6 text-text-primary">
                Any dispute arising out of or relating to these Terms shall first be submitted
                to good-faith mediation. The parties agree to cooperate and make reasonable efforts
                to resolve the dispute before escalating further.
              </p>

              <div className="mt-5 rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
                <p className="text-xs font-semibold text-text-primary">Why mediation?</p>
                <p className="mt-1 text-xs leading-5 text-text-primary">
                  Mediation is typically faster, lower cost, and avoids unnecessary legal proceedings.
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
              <h3 className="mb-2 text-lg font-semibold text-text-primary">Step 2: Binding Arbitration</h3>

              <p className="text-sm leading-6 text-text-primary">
                If mediation fails, disputes shall be resolved by binding arbitration.
                Arbitration will be conducted on an{" "}
                <span className="font-semibold text-text-primary">individual basis only</span>.
              </p>

              <div className="mt-4 rounded-xl border border-brand-red/20 bg-brand-red/10 p-4">
                <p className="text-sm font-semibold text-text-primary">Arbitration Terms</p>
                <ul className="mt-2 space-y-2 text-xs leading-5 text-text-primary">
                  <li>• No class actions</li>
                  <li>• No consolidated or representative claims</li>
                  <li>• Arbitration shall be conducted in the State of Florida</li>
                </ul>
              </div>

              <p className="mt-4 text-xs leading-5 text-text-muted">
                Nothing in this section prevents either party from seeking relief in small claims court
                where permitted by law.
              </p>
            </div>
          </div>
        </section>

        {/* 13 */}
        <section className="mt-12 space-y-4">
          <h2 className="text-2xl font-bold text-text-primary">13. Governing Law &amp; Venue</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              These Terms are governed by the laws of the{" "}
              <span className="font-semibold text-text-primary">State of Florida</span>, without regard to conflict-of-law principles.
            </p>

            <div className="mt-4 rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
              <p className="text-xs font-semibold text-text-primary">Venue</p>
              <p className="mt-1 text-xs leading-5 text-text-primary">
                Any permitted court proceedings shall be brought exclusively in{" "}
                <span className="font-semibold text-text-primary">Florida</span>.
              </p>
            </div>
          </div>
        </section>

        {/* 14 */}
        <section className="mt-12 space-y-4">
          <h2 className="text-2xl font-bold text-text-primary">14. Severability</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              If any provision of these Terms is found unenforceable, the remaining provisions shall remain
              in full force and effect.
            </p>
          </div>
        </section>

        {/* 15 */}
        <section className="mt-12 space-y-4">
          <h2 className="text-2xl font-bold text-text-primary">15. Entire Agreement &amp; Modifications</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              These Terms, together with the booking details you accepted when booking and any later
              changes that you and Road America Auto Transport both approve, constitute the entire
              agreement between the parties regarding the services offered by Road America Auto
              Transport.
            </p>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
                <p className="text-xs font-semibold text-text-primary">Updates</p>
                <p className="mt-1 text-xs leading-5 text-text-primary">
                  Road America Auto Transport may update these Terms periodically. Revised Terms will be
                  posted on our website with an updated effective date.
                </p>
              </div>

              <div className="rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
                <p className="text-xs font-semibold text-text-primary">Existing Bookings</p>
                <p className="mt-1 text-xs leading-5 text-text-primary">
                  Each booking is governed by the version of the Terms in effect when the agreement
                  became binding. Subsequent revisions will apply only to new bookings unless otherwise
                  required by law or expressly agreed to by both parties.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 16 */}
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold text-text-primary">16. Contact Information</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              Customer communications should be directed through official Road America Auto Transport communication channels.
              Damage claims are accepted <span className="font-semibold text-text-primary">by email only</span> as stated above.
            </p>
          </div>
        </section>

        {/* 17 */}
        <section className="mt-10 space-y-4 pb-6">
          <h2 className="text-xl font-bold text-text-primary">17. Electronic &amp; SMS Communications</h2>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 shadow-soft-card">
            <p className="text-sm leading-6 text-text-primary">
              By providing a phone number, email address, or submitting a request through our website,
              Customer consents to receive communications from Road America Auto Transport via phone, email, and SMS for purposes
              related to quotes, dispatch, transport updates, billing, and customer service.
            </p>

            <div className="mt-4 rounded-xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-4">
              <p className="text-xs leading-5 text-text-primary">
                Consent to receive SMS messages is not a condition of purchasing any services. Message and data rates
                may apply. Customers may opt out of SMS communications at any time by replying STOP.
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
};

export default TermsPage;
