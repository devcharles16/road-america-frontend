// src/pages/QuotePage.tsx
//
// /quote uses the same incremental quote form as the homepage (src/components/HomeQuoteForm.tsx):
// same fields, validation, reCAPTCHA, createQuote payload, notification and success modal.
// Styling reuses the homepage styles (homepageRefresh.css, scoped to .ra-home).
import { Link } from "react-router-dom";
import SEO from "../components/SEO";
import HomeQuoteForm from "../components/HomeQuoteForm";
import "./homepageRefresh.css";

const QuotePage = () => {
  return (
    <div className="ra-home">
      <SEO
        title="Get A Quote"
        description="Get an instant auto transport quote online. No credit card needed. Choose Gold or Silver, then book securely online and track your shipment."
        canonical="/quote"
      />

      <section className="hero quote-hero">
        <div className="wrap">
          <div className="hero-copy">
            <div className="eyebrow">INSTANT QUOTE</div>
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
                <strong>Book securely online.</strong> Authorizing payment places a hold. A hold is not a charge: your
                card is charged only after a carrier accepts and we confirm the assignment.
              </li>
              <li>
                <strong>Your privacy matters.</strong> We never sell your information, and we never spam.
              </li>
            </ul>
            <Link className="text-link" to="/first-car-shipment">New to car shipping? Read: Your First Car Shipment, Explained ↗</Link>
          </div>
          <HomeQuoteForm />
        </div>
      </section>
    </div>
  );
};

export default QuotePage;
