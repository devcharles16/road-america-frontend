// src/pages/FirstCarShipmentPage.tsx
//
// Plain-language beginner's guide: "Your First Car Shipment, Explained".
// Content follows the Terms (payment authorization and capture, cancellation, vehicle preparation,
// inspections and claims). Reuses the homepage styles (homepageRefresh.css, scoped to .ra-home).
import { Link } from "react-router-dom";
import SEO from "../components/SEO";
import "./homepageRefresh.css";

const PHONE_HREF = "tel:+17546005772";
const PHONE_LABEL = "(754) 600-5772";

export default function FirstCarShipmentPage() {
  return (
    <div className="ra-home">
      <SEO
        title="Your First Car Shipment, Explained"
        description="A plain-language guide to shipping a car with Road America: quotes, Gold and Silver payment options, payment holds, carrier assignment, timing, vehicle preparation and inspections."
        canonical="/first-car-shipment"
      />

      <section className="section guide">
        <div className="wrap">
          <div className="eyebrow">BEGINNER’S GUIDE</div>
          <h1 className="guide-title">Your First Car Shipment, Explained</h1>
          <p className="guide-intro">
            Never shipped a car before? Here’s what happens from your first quote to the moment you get your keys back,
            and what we’ll ask of you along the way.
          </p>

          <ol className="guide-steps">
            <li>
              <h2>1. Get your quote</h2>
              <p>
                Tell us your pickup and delivery cities, your vehicle, and when you’d like it picked up. No credit card is
                needed. Your personalized quote arrives by email, typically within minutes. Some requests need a little
                more time for our team to review.
              </p>
              <p>
                Your quote email includes a secure link to book. The link is valid for 14 days. If it expires, contact us
                for a new one; if your price has changed, we’ll explain it before you book.
              </p>
            </li>

            <li>
              <h2>2. Choose Gold or Silver</h2>
              <p>Both options get the same service. The difference is how you pay.</p>
              <ul>
                <li>
                  <strong>Gold (all-inclusive):</strong> one price that covers everything. You pay Road America, and we
                  pay the carrier, so there’s no separate payment at delivery. Once your booking is confirmed, your Gold
                  price is locked.
                </li>
                <li>
                  <strong>Silver (cash discount, split payments):</strong> you pay Road America’s portion through our secure
                  booking, and you pay the rest directly to the carrier at delivery, using the payment method agreed for
                  your shipment. Your booking page shows both amounts before you book.
                </li>
              </ul>
              <p>Road America’s broker fee is included in either price. It’s not an extra charge.</p>
            </li>

            <li>
              <h2>3. Book and authorize payment</h2>
              <p>
                On your booking page you’ll enter the pickup and delivery addresses, contact names and phone numbers, the
                date your vehicle is available, and any access notes. Then you accept our Terms and authorize payment
                through our secure booking page.
              </p>
              <p>
                <strong>A hold is not a charge.</strong> Authorizing asks your bank to set aside the amount for now. It may
                show as a pending transaction and reduce your available balance, but no money is collected yet. Your bank
                decides how long a pending hold is shown.
              </p>
            </li>

            <li>
              <h2>4. We arrange your carrier</h2>
              <p>
                We search for a licensed carrier for your route. We charge your card only after a carrier accepts your
                shipment and we confirm the assignment. Posting your shipment for carriers to see is not the same as
                assigning one, and doesn’t trigger a charge.
              </p>
              <p>
                If your hold expires before a carrier is assigned, we’ll help you renew it. If anything about your price
                or terms needs to change, we’ll explain it and ask for your approval first. If a carrier cancels, we’ll
                work to find a replacement on your agreed terms.
              </p>
            </li>

            <li>
              <h2>5. Know what to expect on timing</h2>
              <p>
                The pickup window you choose (for example “ASAP” or “flexible”) tells us your preference. Pickup and
                delivery dates are estimates, not guarantees: carrier availability, distance, weather, traffic and
                mechanical issues can all affect timing. We’ll keep you updated, and you can check your status any time
                on our <Link to="/track">tracking page</Link> with your reference ID and email.
              </p>
            </li>

            <li>
              <h2>6. Get your vehicle ready</h2>
              <ul>
                <li>Keep the fuel at about a quarter tank or less.</li>
                <li>Remove personal belongings and valuables. They’re not allowed inside unless the carrier agrees, and they aren’t covered.</li>
                <li>Turn off any alarm system.</li>
                <li>Tell us about modifications (such as a lift or lowering) and whether the vehicle runs, rolls, steers and brakes.</li>
                <li>Take clear photos of the vehicle from all sides before pickup.</li>
              </ul>
            </li>

            <li>
              <h2>7. Make pickup and delivery easy to reach</h2>
              <p>
                Car carriers are large trucks. If a street is too narrow, has low trees, or doesn’t allow large trucks,
                the driver may meet you at the nearest safe and legal spot nearby, such as a large parking lot. Add any
                gate codes or access restrictions to your booking notes, and make sure someone is available at pickup and
                delivery.
              </p>
            </li>

            <li>
              <h2>8. Inspect at pickup</h2>
              <p>
                The driver inspects your vehicle with you and records its condition on the Bill of Lading, the
                inspection and receipt form for your shipment. Check it carefully before you sign, and keep your copy.
              </p>
            </li>

            <li>
              <h2>9. Inspect at delivery</h2>
              <p>
                Before you sign, look over the vehicle in good light and take photos from all angles. If you see new
                damage, write it on the Bill of Lading <strong>before the vehicle is moved</strong>. Any damage claim must
                be emailed to <a href="mailto:claims@roadamericatransport.com">claims@roadamericatransport.com</a> within
                15 calendar days of delivery, with photos. For Silver bookings, this is also when you pay the carrier’s
                balance.
              </p>
            </li>

            <li>
              <h2>10. Need to cancel?</h2>
              <p>
                Before a carrier assignment is confirmed, you can cancel with no broker cancellation fee and we’ll release
                your hold. After that, we keep only the broker fee for your shipment and refund the rest of what you paid
                us. Full details are in our <Link to="/terms">Terms &amp; Conditions</Link>.
              </p>
            </li>
          </ol>

          <div className="guide-contact">
            <h2>Questions? We’re here to help.</h2>
            <p>
              Call <a href={PHONE_HREF}>{PHONE_LABEL}</a> or{" "}
              <a href="https://wa.me/17546005772" target="_blank" rel="noopener noreferrer">message us on WhatsApp</a>,
              Monday–Friday, 9:00 AM–4:30 PM ET.
            </p>
            <div className="actions">
              <Link className="btn" to="/">Get my transport quote ↗</Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
