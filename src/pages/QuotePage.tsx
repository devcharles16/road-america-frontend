// src/pages/QuotePage.tsx
//
// /quote uses the same incremental quote form as the homepage (src/components/HomeQuoteForm.tsx):
// same fields, validation, reCAPTCHA, createQuote payload, notification and success modal.
// Styling reuses the homepage styles (homepageRefresh.css, scoped to .ra-home).
import { useMemo } from "react";
import { Link, useLocation } from "react-router-dom";
import SEO from "../components/SEO";
import HomeQuoteForm from "../components/HomeQuoteForm";
import { parseRoutePrefill } from "../lib/routePrefill";
import "./homepageRefresh.css";

const QuotePage = () => {
  // Optional, validated route prefill from the link (?pickup_city=…&delivery_state=…). Re-read on
  // every navigation, so a new route link works even when /quote is already open; HomeQuoteForm
  // decides what that may replace. The canonical stays "/quote", so prefilled links are not
  // separate pages.
  const { search } = useLocation();
  const initialRoute = useMemo(() => parseRoutePrefill(search), [search]);

  return (
    <div className="ra-home">
      <SEO
        title="Get A Quote"
        description="Request your auto transport quote online. No credit card needed. Tell us your route, vehicle, and timing, then choose Gold or Silver and book online when you're ready."
        canonical="/quote"
      />

      <section className="hero quote-hero">
        <div className="wrap">
          <div className="hero-copy">
            <div className="eyebrow">REQUEST A QUOTE</div>
            <h1>Get your<br />transport quote.</h1>
            <p>
              Tell us your route, vehicle and timing. No credit card is needed. Your quote usually arrives by email
              within minutes, with a secure link to book online when you’re ready.
            </p>
            <ul className="quote-points">
              <li>
                <strong>Choose Gold or Silver.</strong> Gold is one all-inclusive payment to Road America, and we pay
                the carrier. With Silver, you pay part to us and the rest directly to the carrier at delivery.
              </li>
              <li>
                <strong>What we need.</strong> Pickup and delivery cities, your vehicle’s year, make, and model, whether
                it runs, open or enclosed transport, and when it will be ready.
              </li>
              <li>
                <strong>What happens next.</strong> Review your quote and book online when you’re ready. Your price and
                payment terms are shown before you confirm, and we keep you updated through delivery.
              </li>
              <li>
                <strong>Your privacy matters.</strong> We never sell your information, and we never spam.
              </li>
            </ul>
            <Link className="text-link" to="/first-car-shipment">New to car shipping? Read: Your First Car Shipment, Explained ↗</Link>
          </div>
          <HomeQuoteForm initialRoute={initialRoute} />
        </div>
      </section>
    </div>
  );
};

export default QuotePage;
