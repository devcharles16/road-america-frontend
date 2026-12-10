// src/pages/AboutPage.tsx
//
// About page, matching the live homepage's operations, wording and styling
// (homepageRefresh.css, scoped to .ra-home).
import { Link } from "react-router-dom";
import SEO from "../components/SEO";
import founderImg from "../assets/homepage/founder.webp";
import "./homepageRefresh.css";

const PHONE_HREF = "tel:+17546005772";
const PHONE_LABEL = "(754) 600-5772";

const AboutPage = () => {
  return (
    <div className="ra-home">
      <SEO
        title="About Us"
        description="Road America Auto Transport is an FMCSA-authorized auto transport broker operated by A&D Charles Trading Company LLC. Clear quotes, easy online booking, shipment tracking, and personal support."
        canonical="/about"
      />

      <section className="section guide">
        <div className="wrap">
          <div className="eyebrow">ABOUT US</div>
          <h1 className="guide-title">About Road America Auto Transport</h1>
          <p className="guide-intro">
            Road America Auto Transport is an auto transport broker operated by A&amp;D Charles Trading Company LLC.
            We arrange your vehicle’s transportation with a carrier and stay involved from your first quote to delivery.
            We’re an FMCSA-authorized broker: MC-1320367 · USDOT 3735540.
          </p>
        </div>
      </section>

      <section className="section founder">
        <div className="wrap founder-grid">
          <img src={founderImg} alt="Amilcar Charles, founder of Road America Auto Transport" loading="lazy" />
          <div>
            <div className="eyebrow">ROOTED IN THE AUTOMOTIVE WORLD</div>
            <h2>Fleet experience.<br />Personal attention.</h2>
            <p>
              Road America was founded by Amilcar Charles, an ASE-Certified Master Technician with more than 25 years in
              the automotive industry, including leadership roles within some of the world’s largest fleet management
              organizations.
            </p>
            <p>
              That experience shapes how we work. We understand vehicles beyond the paperwork, and we built Road America
              to give customers more control, greater transparency, and peace of mind.
            </p>
            <p className="motto">Trust is earned, not sold.</p>
            <div className="signature"><strong>Amilcar Charles</strong><span>Founder · Road America Auto Transport</span></div>
          </div>
        </div>
      </section>

      <section className="section guide">
        <div className="wrap">
          <div className="eyebrow">WHAT YOU CAN EXPECT</div>
          <ol className="guide-steps">
            <li>
              <h2>A clear quote</h2>
              <p>
                Request a quote online with no credit card needed. Your personalized quote usually arrives by email within
                minutes.
              </p>
            </li>
            <li>
              <h2>Gold or Silver: you choose how to pay</h2>
              <ul>
                <li>
                  <strong>Gold:</strong> one all-inclusive payment to Road America. We pay the carrier, so there’s no
                  separate payment at delivery.
                </li>
                <li>
                  <strong>Silver:</strong> you pay Road America’s portion online, and you pay the separate carrier balance
                  directly to the carrier at delivery.
                </li>
              </ul>
            </li>
            <li>
              <h2>Easy online booking</h2>
              <p>
                Book online when you’re ready. Your price, payment terms, and cancellation terms are shown before you
                confirm, and our team is a phone call away if you have questions.
              </p>
            </li>
            <li>
              <h2>Updates you can count on</h2>
              <p>
                We keep you informed as your shipment moves forward. You can also check its status on our{" "}
                <Link to="/track">tracking page</Link> with your reference ID and email.
              </p>
            </li>
            <li>
              <h2>Our commitments to you</h2>
              <ul>
                <li>We never sell your information.</li>
                <li>We never spam.</li>
                <li>We never ask for your card details over the phone.</li>
                <li>We treat your vehicle and your plans with care.</li>
              </ul>
            </li>
          </ol>

          <div className="guide-contact">
            <h2>Prefer to talk to someone?</h2>
            <p>
              Call <a href={PHONE_HREF}>{PHONE_LABEL}</a> or{" "}
              <a href="https://wa.me/17546005772" target="_blank" rel="noopener noreferrer">message us on WhatsApp</a>,
              Monday–Friday, 9:00 AM–4:30 PM ET.
            </p>
            <div className="actions">
              <Link className="btn" to="/quote">Get my transport quote ↗</Link>
              <Link className="text-link" to="/track">Track a shipment ↗</Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};

export default AboutPage;
