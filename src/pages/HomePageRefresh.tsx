// src/pages/HomePageRefresh.tsx
//
// Refreshed homepage: a close port of the approved prototype with the approved copy.
// The hero quote form is src/components/HomeQuoteForm.tsx (submits exactly like /quote).
// The bottom CTA links to the existing /quote page.
// Styles: ./homepageRefresh.css, scoped to .ra-home (Manrope used only here).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import SEO from "../components/SEO";
import HomeQuoteForm from "../components/HomeQuoteForm";
import transportImg from "../assets/homepage/transport.webp";

// transport.webp: "2015 Peterbilt 388 car hauler in Black, Front Left, 09-26-2022" by Elise240SX,
// Wikimedia Commons, CC BY-SA 4.0; cropped (cab removed). The cropped image is shared under the same
// licence. Details: src/assets/homepage/PHOTO-CREDITS.md.
const PHOTO_SOURCE_URL = "https://commons.wikimedia.org/wiki/File:2015_Peterbilt_388_car_hauler_in_Black,_Front_Left,_09-26-2022.jpg";
const PHOTO_LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/";

// One credit for both placements of transport.webp (hero and services), shown at the end of the page.
function PhotoCredits() {
  return (
    <div className="photo-credits">
      <div className="wrap">
        <p>
          Photo credit (truck photo at the top of this page and in “The right transport for your vehicle”):
          “2015 Peterbilt 388 car hauler in Black, Front Left, 09-26-2022” by Elise240SX, via{" "}
          <a href={PHOTO_SOURCE_URL} target="_blank" rel="noopener noreferrer">Wikimedia Commons</a>, licensed under{" "}
          <a href={PHOTO_LICENSE_URL} target="_blank" rel="noopener noreferrer license">CC BY-SA 4.0</a>. Cropped and
          resized from the original; this adapted image is also shared under CC BY-SA 4.0.
        </p>
      </div>
    </div>
  );
}
import founderImg from "../assets/homepage/founder.webp";
import "./homepageRefresh.css";

const PHONE_HREF = "tel:+17546005772";
const PHONE_LABEL = "(754) 600-5772";

const FAQS: Array<[string, string]> = [
  ["Is Road America the company driving the truck?",
    "Road America is an auto transport broker. We arrange your transport with independent motor carriers and coordinate your shipment from booking through delivery."],
  ["What’s the difference between Silver and Gold?",
    "With Silver, you authorize Road America’s portion at booking and pay the remaining balance directly to your carrier at delivery. With Gold, you authorize the full transportation amount and Road America handles payment to your carrier. You choose after you receive your personalized quote."],
  ["When will my card be charged?",
    "Your card is charged only after a carrier accepts your shipment and dispatch is confirmed. Booking places an authorization hold, not a completed charge."],
  ["What is an authorization hold?",
    "Your bank temporarily reserves the applicable payment amount. This may appear as a pending transaction and reduce your available balance."],
  ["Is my payment information secure?",
    "Pay securely online. Our team never collects your card information over the phone."],
  ["Is my quote a guaranteed final price?",
    "Your quote shows the price and payment terms for your move. With Gold, your transportation price is locked once your booking is confirmed. Changes to your shipment details may require an updated price, which we will explain before you approve the change."],
  ["Are pickup and delivery dates guaranteed?",
    "Pickup and delivery windows are estimates unless explicitly guaranteed in writing. Carrier availability, weather, traffic, and mechanical issues can affect timing. We help coordinate updates when plans change."],
  ["Do I have to speak with someone to book?",
    "No. You can request your quote, book, and track your shipment online. Our team is available if you prefer personal assistance."],
  ["Will I receive unwanted sales calls?",
    "We never sell your information or spam you. We communicate with you about your quote and transportation needs."],
  ["Can you transport a vehicle that doesn’t run?",
    "We can help arrange transport for non-running vehicles. Tell us whether it rolls, steers, and brakes, and describe any modifications so we can quote accurately."],
];

function scrollToQuote() {
  const card = document.getElementById("quick-quote");
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "start" });
  // Move keyboard focus to the first field of the visible step without a second (instant) scroll.
  card.querySelector<HTMLElement>("[data-step]:not([hidden]) input, [data-step]:not([hidden]) select")?.focus({ preventScroll: true });
}

const REVIEWS = [
  { name: "Chris Sorhaindo", date: "October 30, 2025", text: "Road America shipped my car from Atlanta to Florida fast and safely.", excerpt: true },
  { name: "Edwin Christopher", date: "May 4, 2025", text: "Very reliable and hassle free.", excerpt: false },
  { name: "Eddie Wyke", date: "January 5, 2023", text: "Excellent communication! Excellent customer service!", excerpt: false },
];
const GOOGLE_REVIEWS_URL = "https://share.google/EiRIrmiwUu80aoLvm";

/** Hide the mobile sticky bar whenever any part of the hero form is on screen. */
function useFormInView() {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const card = document.getElementById("quick-quote");
    if (!card || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { threshold: 0 });
    io.observe(card);
    return () => io.disconnect();
  }, []);
  return inView;
}

export default function HomePageRefresh() {
  const formInView = useFormInView();
  return (
    <div className="ra-home">
      <SEO
        title="Car Shipping. Less Stress. More Peace of Mind."
        tabTitle="RA Auto Transport"
        description="Get your car shipping quote by email, typically within minutes. Choose Silver or Gold, book securely online, and pay only when your carrier is dispatched."
        canonical="/"
      />

      <div className="benefit-bar">Your next move deserves <span>real people, clear pricing, and careful coordination.</span></div>

      <section className="hero">
        <img className="hero-photo" src={transportImg} alt="Vehicles secured on an open auto transport carrier" />
        <div className="wrap">
          <div className="hero-copy">
            <div className="eyebrow">ROAD AMERICA AUTO TRANSPORT</div>
            <h1>Car shipping.<br />Less stress.<br /><em>More peace of mind.</em></h1>
            <p>Moving, buying a car, or heading south for the season? Get your quote, choose how you pay, and book securely online. Our team takes care of coordinating your transportation.</p>
            <div className="trip-types"><span>Relocations</span><span>Online car purchases</span><span>Seasonal moves</span></div>
            <div className="actions" style={{ marginTop: 24 }}>
              <button className="btn" type="button" onClick={scrollToQuote}>Get my transport quote <span>↗</span></button>
              <a className="text-link" href={PHONE_HREF}>Talk to our team ↗</a>
            </div>
            <p className="micro"><span>✓ No credit card needed for a quote</span><span>✓ We never sell your information</span></p>
          </div>
          <HomeQuoteForm />
        </div>
      </section>

      <section className="proof" aria-label="Verify Road America and payment information">
        <div className="wrap proof-grid">
          <div className="proof-item">
            <div className="proof-mark">FMCSA<small>REGISTRATION</small></div>
            <div>
              <strong>FMCSA Authorized Broker</strong>
              <p>MC-1320367 · USDOT 3735540</p>
              <a href="https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=USDOT&query_string=3735540" target="_blank" rel="noopener noreferrer">View our official record ↗</a>
            </div>
          </div>
          <div className="proof-item">
            <svg className="proof-icon" viewBox="0 0 40 44" aria-hidden="true"><rect x="7" y="17" width="26" height="22" rx="4" /><path d="M13 17v-5a7 7 0 0 1 14 0v5M20 24v7" /></svg>
            <div>
              <strong>Secure Online Payments</strong>
              <p>Authorize your payment at booking. Your card is charged only when your carrier is dispatched.</p>
            </div>
          </div>
          <div className="proof-item">
            <svg className="proof-icon" viewBox="0 0 40 44" aria-hidden="true"><path d="M20 3 35 9v12c0 9-8 15-15 19C13 36 5 30 5 21V9Z" /><path d="m12 21 6 6 11-12" /></svg>
            <div>
              <strong>Your Privacy Matters</strong>
              <p>We never sell your information. We never spam.</p>
              <Link to="/privacy">Our privacy policy ↗</Link>
            </div>
          </div>
        </div>
      </section>
      <div className="trust">
        <div className="wrap">
          <span><i className="tick">✓</i> Self-service quotes, booking &amp; tracking</span>
          <span><i className="tick">✓</i> No payment collected until dispatch</span>
          <span><i className="tick">✓</i> Secure online payments</span>
          <span><i className="tick">✓</i> Personal help during office hours</span>
        </div>
      </div>

      {/* Static snapshot of the Google Business Profile (no widget, no structured data).
          Maintenance steps: road-america-docs/homepage-refresh-release-notes.md ("Google reviews"). */}
      <section className="reviews" aria-labelledby="reviewsTitle">
        <div className="wrap reviews-grid">
          <div className="reviews-summary">
            <div className="eyebrow">GOOGLE REVIEWS</div>
            <h2 id="reviewsTitle" className="reviews-title">What customers say</h2>
            <div className="rating">
              <span className="stars" aria-hidden="true">★★★★★</span>
            </div>
            <p className="rating-count"><strong>5.0/5</strong> from 6 Google reviews</p>
            <a className="text-link" href={GOOGLE_REVIEWS_URL} target="_blank" rel="noopener noreferrer">Read our reviews on Google ↗</a>
            <p className="snapshot-note">Rating snapshot: November 29, 2026.</p>
          </div>
          <div className="review-cards">
            {REVIEWS.map((r) => (
              <figure className="review" key={r.name}>
                <div className="review-head">
                  <span className="stars" role="img" aria-label="5 out of 5 stars">★★★★★</span>
                  {r.excerpt && <span className="excerpt-tag">Excerpt</span>}
                </div>
                <blockquote>“{r.text}”</blockquote>
                <figcaption><strong>{r.name}</strong><span>{r.date} · Google</span></figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      <section className="track-strip" aria-label="Shipment tracking">
        <div className="wrap track-inner">
          <div className="track-copy">
            <span className="track-symbol" aria-hidden="true">⌖</span>
            <div><h3>Already shipping with us?</h3><p>Check your shipment status or reach your transport team.</p></div>
          </div>
          <div className="actions">
            <a className="text-link" href={PHONE_HREF}>Call our team ↗</a>
            <Link className="btn btn-outline" to="/track">Track my shipment ↗</Link>
          </div>
        </div>
      </section>

      <section className="section" id="why-ra">
        <div className="wrap">
          <div className="section-head">
            <div>
              <div className="eyebrow">THE ROAD AMERICA DIFFERENCE</div>
              <h2>A quote is just the start.<br />Follow-through is what matters.</h2>
            </div>
            <p>You’re trusting someone with your vehicle and your plans. Here’s how we earn that trust.</p>
          </div>
          <div className="reasons">
            <article className="reason">
              <span className="num">01 / SELF-SERVICE</span>
              <h3>Your move, on your terms.</h3>
              <p>Get your quote, book securely, and track your shipment online without unnecessary phone calls or sales pressure.</p>
            </article>
            <article className="reason">
              <span className="num">02 / PEOPLE BEHIND THE PROCESS</span>
              <h3>We’re here when you need us.</h3>
              <p>Enjoy the convenience of self-service with the reassurance of a real team available to help.</p>
            </article>
            <article className="reason">
              <span className="num">03 / CAREFUL COORDINATION</span>
              <h3>More than an available truck.</h3>
              <p>We take carrier selection seriously, coordinate your transportation, and stay with you through delivery.</p>
            </article>
          </div>
        </div>
      </section>

      <section className="section plans-section" id="plans">
        <div className="wrap">
          <div className="center">
            <div className="eyebrow">TWO OPTIONS. ONE ROAD AMERICA STANDARD.</div>
            <h2>Your move. Your way to pay.</h2>
            <p>Choose the payment option that fits you after you receive your quote. Both options receive the same commitment to excellent customer service.</p>
          </div>
          <div className="plans">
            <article className="plan">
              <div className="plan-tag">Cash discount</div>
              <h3>Silver</h3>
              <p className="subtitle">Cash discount. Split payments.</p>
              <ul>
                <li>Authorize Road America’s portion at booking.</li>
                <li>Your card is charged only when we dispatch your carrier.</li>
                <li>Pay the remaining balance directly to your carrier at delivery.</li>
                <li>Know your payment breakdown before you book.</li>
              </ul>
              <button className="btn btn-outline" type="button" onClick={scrollToQuote}>Get my quote ↗</button>
              <small>A practical option when you’re comfortable paying your carrier at delivery.</small>
            </article>
            <article className="plan gold">
              <div className="plan-tag">All-inclusive</div>
              <h3>Gold</h3>
              <p className="subtitle">One payment. We handle the rest.</p>
              <ul>
                <li>Authorize the full transportation amount at booking.</li>
                <li>Your card is charged only when we dispatch your carrier.</li>
                <li>Road America handles payment to your carrier.</li>
                <li>No separate payment to the carrier.</li>
              </ul>
              <button className="btn" type="button" onClick={scrollToQuote}>Get my quote ↗</button>
              <small>A convenient option when you’d like Road America to handle carrier payment.</small>
            </article>
          </div>

          <div className="hold" aria-labelledby="holdTitle">
            <div className="hold-head">
              <div>
                <div className="eyebrow" style={{ color: "#a7352c" }}>HOW PAYMENT WORKS</div>
                <h3 id="holdTitle">Book with confidence. Pay at dispatch.</h3>
              </div>
              <div>
                <p>When you book, your bank temporarily reserves the applicable payment amount. This is an authorization hold, not a completed charge. It may appear as a pending transaction and reduce your available balance.</p>
                <p>Road America only collects your authorized payment once a carrier accepts your shipment and dispatch is confirmed.</p>
              </div>
            </div>
            <div className="hold-steps">
              <div><b>01</b><strong>Booking</strong><span>Payment authorized.</span></div>
              <div><b>02</b><strong>Awaiting carrier</strong><span>No payment collected.</span></div>
              <div><b>03</b><strong>Carrier dispatched</strong><span>Authorized payment charged.</span></div>
            </div>
            <p className="hold-foot">Pay securely online. Our team never collects your card information over the phone.</p>
          </div>

          <p className="plan-note">Your written quote explains the total price, payment schedule, and terms. Prices and pickup windows depend on your shipment and carrier availability. Any price guarantee must be stated in your written agreement.</p>
        </div>
      </section>

      <section className="section" id="services">
        <div className="wrap service-grid">
          <figure className="service-figure">
            <img className="service-img" src={transportImg} alt="Open carrier transportation for everyday vehicles" loading="lazy" />
          </figure>
          <div>
            <div className="eyebrow">THE RIGHT TRANSPORT FOR YOUR VEHICLE</div>
            <h2>Daily driver.<br />Dream purchase.<br />We’ll help you move it.</h2>
            <div className="service-options">
              <Link className="service-option" to="/quote"><strong>Open transport <span>↗</span></strong><p>A practical choice for everyday cars, SUVs, and trucks.</p></Link>
              <Link className="service-option" to="/quote"><strong>Enclosed transport <span>↗</span></strong><p>Added protection from road debris and weather for classics and high-value vehicles.</p></Link>
              <Link className="service-option" to="/business-auto-transport"><strong>Dealership &amp; fleet moves <span>↗</span></strong><p>Vehicle transfers, employee relocations, and recurring business transport.</p></Link>
            </div>
          </div>
        </div>
      </section>

      <section className="section founder">
        <div className="wrap founder-grid">
          <img src={founderImg} alt="Amilcar Charles, founder of Road America Auto Transport" loading="lazy" />
          <div>
            <div className="eyebrow">FLEET EXPERIENCE. PERSONAL ATTENTION.</div>
            <h2>The discipline of fleet management.<br />The care of a small business.</h2>
            <p>We built Road America because we’re passionate about delivering an excellent customer experience.</p>
            <p>Drawing on years of automotive and fleet management experience, we wanted to create a better way to ship vehicles — one that gives customers more control, greater transparency, and peace of mind.</p>
            <p>For those who love the convenience of self-service, we’ve made it easy to get a quote, book securely, and track your shipment online. For those who prefer to speak with someone, our team is here to help.</p>
            <p>However you choose to move, our commitment remains the same.</p>
            <p className="motto">Trust is earned, not sold.</p>
            <div className="signature"><strong>Amilcar Charles</strong><span>Founder · Road America Auto Transport</span></div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <div className="section-head">
            <div>
              <div className="eyebrow">FROM QUOTE TO KEYS</div>
              <h2>Three steps.<br />A team alongside you.</h2>
            </div>
            <Link className="text-link" to="/track">Already booked? Track your shipment ↗</Link>
          </div>
          <div className="steps">
            <article><b>01</b><h3>Tell us about your move.</h3><p>Enter your route, vehicle, and timing. Your personalized quote arrives by email, typically within minutes. Some requests need a little more time for our team to review.</p></article>
            <article><b>02</b><h3>Choose your option.</h3><p>Select Silver or Gold, confirm your shipment details, and securely authorize your payment online.</p></article>
            <article><b>03</b><h3>We coordinate. You carry on.</h3><p>We arrange your carrier, charge your authorized payment at dispatch, and keep you informed through delivery.</p></article>
          </div>
        </div>
      </section>

      <section className="section first-time" aria-labelledby="firstTimeTitle">
        <div className="wrap">
          <div className="section-head">
            <div>
              <div className="eyebrow">NEW TO CAR SHIPPING?</div>
              <h2 id="firstTimeTitle">Shipping a car for the first time?</h2>
            </div>
            <Link className="text-link" to="/first-car-shipment">Read: Your First Car Shipment, Explained ↗</Link>
          </div>
          <ol className="first-steps">
            <li><b>1</b><span><strong>Request an instant quote.</strong> No credit card needed; it usually arrives by email within minutes.</span></li>
            <li><b>2</b><span><strong>Choose Gold or Silver.</strong> Gold is one all-inclusive payment. With Silver, you pay part to us and the rest to the carrier at delivery.</span></li>
            <li><b>3</b><span><strong>Book and authorize payment.</strong> Your bank places a hold. A hold is not a charge.</span></li>
            <li><b>4</b><span><strong>We arrange your carrier.</strong> Your card is charged only after a carrier accepts and we confirm the assignment.</span></li>
            <li><b>5</b><span><strong>Prepare, inspect, track.</strong> Get your vehicle ready, inspect it with the driver at pickup, track the move, and inspect it again at delivery.</span></li>
          </ol>
        </div>
      </section>

      <section className="section plans-section">
        <div className="wrap faq">
          <div>
            <div className="eyebrow">A LITTLE CLARITY GOES A LONG WAY</div>
            <h2>Before you<br />hand over the keys.</h2>
            <p>Still have a question?<br /><a href={PHONE_HREF}><strong>Call {PHONE_LABEL} ↗</strong></a><br />Mon–Fri, 9:00 AM–4:30 PM ET</p>
          </div>
          <div>
            {FAQS.map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p>{a}</p></details>
            ))}
          </div>
        </div>
      </section>

      <section className="section cta">
        <div className="wrap">
          <div className="eyebrow">LET’S GET YOUR NEXT CHAPTER MOVING</div>
          <h2>Your car has somewhere to be.<br />Let’s make a plan.</h2>
          <p>Tell us where it’s going. We’ll help you take it from there.</p>
          <div className="actions">
            <Link className="btn" to="/quote">Get my transport quote ↗</Link>
            <a className="text-link" href="https://wa.me/17546005772" target="_blank" rel="noopener noreferrer">Message us on WhatsApp ↗</a>
          </div>
        </div>
      </section>

      <PhotoCredits />

      <div className={`mobile-cta${formInView ? " is-hidden" : ""}`} aria-hidden={formInView || undefined} inert={formInView || undefined}>
        <a className="btn btn-outline" href={PHONE_HREF}>Call RA</a>
        <Link className="btn btn-outline track-mobile" to="/track">Track</Link>
        <button className="btn" type="button" onClick={scrollToQuote}>Get my quote ↗</button>
      </div>
    </div>
  );
}
