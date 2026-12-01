// src/pages/BusinessAutoTransportPage.tsx
//
// Business auto transport page. Sequence: hero → who we help → how it works (two customer paths)
// → commercial billing → founder experience & service approach → FAQs → business inquiry.
// Claims are limited to what current operations support (see the Terms: broker role, carrier
// insurance, payment authorization and capture).
import React, { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Building2,
  Truck,
  ShieldCheck,
  Phone,
  MessageCircle,
  ArrowRight,
  ChevronDown,
  CheckCircle2,
  DollarSign,
  FileCheck,
  Layers,
  Sparkles,
  RefreshCw,
  Users,
  Anchor,
  Briefcase,
  ClipboardList,
  Receipt,
  UserCheck,
} from "lucide-react";
import SEO from "../components/SEO";
import { createBusinessInquiry } from "../services/businessInquiriesService";

const SAFER_URL =
  "https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=USDOT&query_string=3735540";

// Section 1: Hero
function HeroSection() {
  const processSteps = [
    { icon: ClipboardList, title: "You send the request", desc: "Online quote for a single shipment, or a business inquiry for recurring and specialized needs." },
    { icon: Truck, title: "We arrange a carrier", desc: "We match your shipment with a licensed, insured motor carrier for the route and vehicle." },
    { icon: MessageCircle, title: "We keep you informed", desc: "We share meaningful updates, and you can reach our team by phone or WhatsApp." },
    { icon: FileCheck, title: "Delivery is confirmed", desc: "We coordinate delivery confirmation and the transport documentation." },
  ];

  return (
    <section className="relative overflow-hidden bg-white py-16 md:py-24 border-b border-[#172B3D]/10">
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-7xl h-[500px] opacity-25 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-brand-redSoft via-brand-red/20 to-transparent pointer-events-none" />

      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-12 lg:items-center">
          {/* Left Column */}
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-brand-red/40 bg-brand-red/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-widest text-brand-redSoft backdrop-blur-md">
              <Building2 className="w-3.5 h-3.5" />
              BUSINESS AUTO TRANSPORT
            </div>

            <h1 className="font-display text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl md:text-5xl lg:text-6xl leading-[1.15]">
              Vehicle transport that works{" "}
              <span className="bg-gradient-to-r from-brand-redSoft via-red-400 to-amber-300 bg-clip-text text-transparent">
                with your business.
              </span>
            </h1>

            <p className="text-base sm:text-lg text-text-primary leading-relaxed max-w-2xl font-light">
              Road America helps dealerships, fleets, auction buyers, and businesses move vehicles with clear coordination,
              the convenience of online quotes and booking, and personal support from a team you can reach.
            </p>

            <p className="text-sm text-text-primary font-medium">
              Use us as your primary transportation provider, a backup option, or overflow support when your regular
              provider cannot cover a shipment.
            </p>

            <div className="pt-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
              <Link
                to="/quote"
                className="inline-flex items-center justify-center rounded-full bg-brand-red px-8 py-4 text-sm font-bold text-white shadow-lg shadow-brand-red/30 transition-all duration-300 hover:bg-brand-redSoft hover:shadow-brand-red/50 hover:-translate-y-0.5 active:translate-y-0 text-center"
              >
                Get a shipment quote
                <ArrowRight className="ml-2 w-4 h-4" />
              </Link>
              <a
                href="#business-inquiry"
                className="inline-flex items-center justify-center rounded-full border border-[#172B3D]/20 bg-[#172B3D]/5 backdrop-blur-sm px-7 py-4 text-sm font-semibold text-text-primary transition-all duration-300 hover:bg-[#172B3D]/10 hover:border-[#172B3D]/40 hover:-translate-y-0.5 text-center"
              >
                Discuss a business account
              </a>
            </div>

            <div className="pt-4 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-[#172B3D]/10 text-xs sm:text-sm text-text-primary">
              <a href={SAFER_URL} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 hover:text-brand-redSoft">
                <ShieldCheck className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                <span>FMCSA Authorized Broker ↗</span>
              </a>
              <div className="flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                <span>Primary, backup, or overflow</span>
              </div>
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                <span>25+ years of automotive and fleet experience</span>
              </div>
            </div>
          </div>

          {/* Right Column: simple process illustration */}
          <div className="lg:col-span-5">
            <div className="rounded-3xl border border-[#172B3D]/15 bg-white/95 p-6 sm:p-8 shadow-2xl backdrop-blur-xl relative overflow-hidden">
              <p className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">How a shipment moves</p>
              <h2 className="mt-2 text-xl font-bold text-text-primary">Clear updates. A team you can reach.</h2>
              <ol className="mt-6 space-y-5">
                {processSteps.map((s, idx) => (
                  <li key={s.title} className="flex items-start gap-4">
                    <div className="relative flex flex-col items-center">
                      <div className="h-10 w-10 rounded-xl bg-brand-red/15 border border-brand-red/20 flex items-center justify-center text-brand-redSoft">
                        <s.icon className="w-5 h-5" />
                      </div>
                      {idx < processSteps.length - 1 && <div className="w-px h-6 bg-[#172B3D]/15 mt-1" aria-hidden="true" />}
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-text-primary">{s.title}</p>
                      <p className="text-xs text-text-muted leading-relaxed mt-0.5">{s.desc}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 2: Who we help and the transportation needs we support
function WhoWeHelpSection() {
  const solutions = [
    { title: "Dealer Inventory Moves", desc: "Vehicle transportation between auctions, dealerships, storage facilities, customers, and reconditioning centers.", icon: Building2 },
    { title: "Auction Purchases", desc: "Pickup of vehicles purchased at physical or online auctions (such as Manheim, Copart, and IAAI) once release details are provided.", icon: DollarSign },
    { title: "Fleet Vehicle Moves", desc: "Relocations, assignments, transfers, replacements, upfitting movements, and terminations.", icon: Truck },
    { title: "Employee & Executive Relocations", desc: "Vehicle moves for employee transfers and corporate assignments, with direct communication with the employee whose vehicle is moving.", icon: Users },
    { title: "Recurring & Multi-Vehicle Needs", desc: "Recurring routes, inventory batches, and multi-car moves, reviewed through a business inquiry with agreed pricing and coordination.", icon: Layers },
    { title: "Port & Freight Forwarder Delivery", desc: "Domestic delivery to ports, terminals, and freight forwarders. Ocean transportation, including to the Caribbean, only when we specifically agree to arrange it.", icon: Anchor },
    { title: "Specialty & Commercial Vehicles", desc: "Transportation options for oversized, modified, inoperable, specialty, and commercial vehicles, depending on equipment availability.", icon: Sparkles },
    { title: "Overflow & Backup Coverage", desc: "An additional option when your primary provider lacks capacity, coverage on a lane, or responsiveness.", icon: RefreshCw },
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-16">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            Who We Help
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            Transportation Support Built Around Your Business
          </h2>
          <p className="mt-4 text-sm sm:text-base text-text-primary leading-relaxed font-light">
            Already have a transportation provider? You don’t need to replace them. Many businesses add Road America as a
            backup or overflow resource first, and some make us their primary provider.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {solutions.map((item) => (
            <div key={item.title} className="rounded-2xl border border-[#172B3D]/10 bg-white p-6 hover:border-brand-red/40 transition group flex flex-col justify-between">
              <div>
                <div className="h-10 w-10 rounded-xl bg-brand-red/20 flex items-center justify-center text-brand-redSoft mb-4 group-hover:scale-110 transition-transform">
                  <item.icon className="w-5 h-5" />
                </div>
                <h3 className="text-base font-bold text-text-primary mb-2">{item.title}</h3>
                <p className="text-xs text-text-muted leading-relaxed">{item.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// Section 3: How it works (two customer paths + shared process)
function HowItWorksSection() {
  const stages = [
    { num: "01", title: "Request", desc: "You share vehicle details, origin, destination, condition, timing, and any special requirements." },
    { num: "02", title: "Review & Pricing", desc: "We review route access, vehicle details, and timing, and explain the factors that affect price and schedule." },
    { num: "03", title: "Carrier Assignment", desc: "We arrange transport with a federally licensed and insured motor carrier. Carriers must provide proof of cargo and liability insurance before dispatch." },
    { num: "04", title: "Pickup Coordination", desc: "We coordinate pickup details with your team, the releasing party, auction, or dealership." },
    { num: "05", title: "Updates in Transit", desc: "We stay involved after dispatch, share meaningful updates, and help coordinate if conditions change." },
    { num: "06", title: "Delivery & Documentation", desc: "We coordinate delivery confirmation and transport documentation. Your contacts and the carrier inspect the vehicle at pickup and delivery and record its condition on the Bill of Lading." },
  ];

  return (
    <section className="py-16 md:py-24 bg-background-warm border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-12">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            How It Works
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            Two Ways to Work With Us
          </h2>
        </div>

        <div className="grid gap-6 lg:grid-cols-2 mb-14">
          <div className="rounded-3xl border border-[#172B3D]/10 bg-white p-6 sm:p-8 shadow-xl space-y-4">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">Individual business shipments</span>
            <h3 className="text-xl font-bold text-text-primary">Quote and book online</h3>
            <ul className="space-y-3 text-sm text-text-primary">
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>Get a quote online, then choose Gold or Silver. Gold is one all-inclusive payment to Road America, and we pay the carrier. With Silver, you pay part to us and the rest directly to the carrier at delivery.</span></li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>Authorizing payment at booking places a hold. A hold is not a charge.</span></li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>We charge your card only after a carrier accepts the shipment and we confirm the assignment.</span></li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>Starting with one shipment is a good way to see how we work. It’s a regular, paid shipment.</span></li>
            </ul>
            <Link to="/quote" className="inline-flex items-center justify-center rounded-full bg-brand-red px-7 py-3.5 text-xs font-bold text-white shadow-lg hover:bg-brand-redSoft transition">
              Get a shipment quote
              <ArrowRight className="ml-2 w-4 h-4" />
            </Link>
          </div>

          <div className="rounded-3xl border border-[#172B3D]/10 bg-white p-6 sm:p-8 shadow-xl space-y-4">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">Recurring, multi-vehicle, or specialized requests</span>
            <h3 className="text-xl font-bold text-text-primary">Start with a business inquiry</h3>
            <ul className="space-y-3 text-sm text-text-primary">
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>Tell us about your routes, volume, vehicles, and timing.</span></li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>We review your requirements and agree pricing, coordination, and billing arrangements with you.</span></li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-4 h-4 text-brand-redSoft mt-0.5 flex-shrink-0" /><span>Our team then coordinates each move with you directly.</span></li>
            </ul>
            <a href="#business-inquiry" className="inline-flex items-center justify-center rounded-full border border-[#172B3D]/20 bg-[#172B3D]/5 px-7 py-3.5 text-xs font-bold text-text-primary hover:bg-[#172B3D]/10 transition">
              Discuss a business account
            </a>
          </div>
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {stages.map((stage) => (
            <div key={stage.num} className="rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-6 relative backdrop-blur-sm">
              <div className="flex items-center justify-between mb-3">
                <span className="font-mono text-xl font-bold text-brand-redSoft">{stage.num}</span>
                <div className="h-2 w-2 rounded-full bg-brand-redSoft" />
              </div>
              <h3 className="text-sm font-bold text-text-primary mb-2">{stage.title}</h3>
              <p className="text-xs text-text-muted leading-relaxed">{stage.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// Section 4: Commercial billing
function BillingSection() {
  return (
    <section className="py-16 md:py-24 bg-white border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl border-2 border-brand-red/30 bg-background-warm p-8 sm:p-12 shadow-2xl grid gap-8 md:grid-cols-12 items-center">
          <div className="md:col-span-2 flex md:justify-center">
            <div className="h-14 w-14 rounded-2xl bg-brand-red/15 border border-brand-red/20 flex items-center justify-center text-brand-redSoft">
              <Receipt className="w-7 h-7" />
            </div>
          </div>
          <div className="md:col-span-10 space-y-4">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">Commercial Billing</span>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-text-primary">Billing that fits your business</h2>
            <p className="text-sm sm:text-base text-text-primary leading-relaxed font-light">
              Book individual shipments securely online. For recurring or specialized transportation needs, contact us to
              discuss commercial invoicing and payment arrangements. Account billing and payment terms are subject to
              approval.
            </p>
            <p className="text-sm font-semibold text-text-primary">
              Pay securely online. Our team never collects your card information over the phone.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 5: Founder experience and service approach
function FounderApproachSection() {
  const experiences = [
    "Fleet operations leadership",
    "Vehicle maintenance management",
    "Vendor performance & accountability",
    "Customer experience improvement",
    "Escalation management & downtime reduction",
    "Process improvement & KPI reporting",
    "Commercial-client relationships across North America",
    "Cross-functional operational leadership",
  ];
  const approach = [
    { title: "Responsive communication", desc: "A team that understands your shipment and responds to your questions." },
    { title: "Realistic expectations", desc: "Honest conversations about pricing, carrier availability, timing, and route conditions." },
    { title: "Follow-up through delivery", desc: "Continued involvement from carrier assignment to delivery, not just until dispatch." },
    { title: "Issue coordination", desc: "Help communicating with carriers, auctions, dealerships, or ports when conditions change." },
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl border border-[#172B3D]/10 bg-founder-bg p-8 sm:p-12 shadow-2xl relative overflow-hidden">
          <div className="grid gap-8 lg:grid-cols-12 items-center">
            {/* Left Column */}
            <div className="lg:col-span-4 flex flex-col items-center text-center">
              <div className="relative mb-4">
                <div className="h-36 w-36 sm:h-44 sm:w-44 rounded-full border-4 border-brand-red/40 bg-[#172B3D]/10 flex items-center justify-center overflow-hidden shadow-2xl">
                  <img
                    src="/amilcar-charles.jpg"
                    alt="Amilcar Charles - Founder, Road America Auto Transport"
                    className="w-full h-full object-cover object-top"
                  />
                </div>
                <img
                  src="/ase-logo.png"
                  alt="ASE Certified Master Tech"
                  className="absolute bottom-0 right-0 h-10 w-auto bg-white p-1 rounded-md shadow-md"
                />
              </div>
              <h3 className="text-xl font-bold text-text-primary">Amilcar Charles</h3>
              <p className="text-xs text-brand-redSoft font-semibold uppercase tracking-wider mt-1">
                Founder, Road America Auto Transport
              </p>
              <p className="text-xs text-text-muted mt-1">Former fleet operations leader</p>
            </div>

            {/* Right Column */}
            <div className="lg:col-span-8 space-y-6">
              <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
                BUILT BY A FLEET OPERATIONS LEADER
              </span>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-text-primary">
                Road America Was Built With an Operator’s Mindset.
              </h2>

              <p className="text-sm text-text-primary leading-relaxed font-light">
                Road America Auto Transport was founded by Amilcar Charles, an ASE-Certified Master Technician with more
                than 25 years of automotive and fleet experience.
              </p>

              <p className="text-sm text-text-primary leading-relaxed font-light">
                Before building Road America, Amilcar worked across automotive service, fleet operations, vendor management, customer experience, process improvement, and enterprise client support. In his most recent fleet leadership role, he led a team supporting approximately <span className="font-semibold text-text-primary">2,400 enterprise clients</span> and a portfolio representing roughly <span className="font-semibold text-text-primary">870,000 vehicles</span> across North America.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-text-primary pt-2">
                {experiences.map((exp) => (
                  <div key={exp} className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                    <span>{exp}</span>
                  </div>
                ))}
              </div>

              <blockquote className="p-6 rounded-2xl border-l-4 border-brand-redSoft bg-brand-red/10 italic text-sm text-text-primary">
                “Businesses do not need another person who can post a vehicle for transport. They need a partner who understands how a delayed vehicle affects the rest of their operation.”
                <span className="block mt-2 not-italic font-bold text-xs text-brand-redSoft">
                  — Amilcar Charles, Founder
                </span>
              </blockquote>
            </div>
          </div>

          <div className="mt-10 pt-8 border-t border-[#172B3D]/10">
            <h3 className="text-xs font-bold uppercase tracking-widest text-brand-redSoft mb-4">Our service approach</h3>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {approach.map((a) => (
                <div key={a.title} className="rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-5">
                  <h4 className="text-sm font-bold text-text-primary mb-1">{a.title}</h4>
                  <p className="text-xs text-text-muted leading-relaxed">{a.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 6: Frequently Asked Business Questions (Accordion)
function CommercialFAQSection() {
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  const faqs = [
    { q: "Can Road America work alongside our current transportation provider?", a: "Yes. Road America can serve as your primary provider, a backup, overflow support, or an option for specific lanes." },
    { q: "Do we have to commit to a minimum number of vehicles?", a: "No minimum commitment is required. Many businesses start with a single shipment, which is booked and paid like any other shipment." },
    { q: "How do we pay?", a: "Individual shipments are booked securely online with Gold or Silver. Authorizing payment at booking places a hold, not a charge, and we charge only after a carrier accepts and we confirm the assignment. For recurring or specialized needs, contact us to discuss commercial invoicing and payment arrangements, which are subject to approval." },
    { q: "Can you support recurring routes or multiple vehicles?", a: "Yes. Send a business inquiry with your routes, volume, and timing. We’ll review your requirements and agree pricing, coordination, and billing arrangements with you." },
    { q: "Can you move vehicles purchased at auctions?", a: "Yes. We coordinate eligible auction pickups (such as Manheim, Copart, and IAAI) once the required release information, payment status, and vehicle condition details are provided." },
    { q: "Can you deliver vehicles to ports and freight forwarders?", a: "Yes, within the United States. We coordinate domestic transportation to eligible ports, terminals, and freight forwarders. Ocean transportation, including to the Caribbean, is not included unless we specifically agree to arrange it for your shipment." },
    { q: "Can you transport inoperable vehicles?", a: "Potentially. Tell us whether the vehicle starts, steers, rolls, and brakes. Special winching equipment and additional carrier fees may apply." },
    { q: "Do you guarantee pickup and delivery dates?", a: "Dates are estimates and are not guaranteed unless confirmed in writing. Auto transport depends on carrier availability, route conditions, weather, traffic, and driver hours-of-service rules." },
    { q: "Who transports the vehicle?", a: "Road America is an FMCSA-authorized broker. Your vehicle is physically transported by an independent, federally licensed and insured motor carrier assigned to the shipment." },
    { q: "Does Road America provide cargo insurance?", a: "No. Carriers must maintain active cargo and liability insurance and provide proof of coverage before dispatch. Coverage is subject to the carrier’s policy terms, exclusions, and deductibles." },
    { q: "Who will we work with?", a: "Our team handles your shipments directly. Reach us by phone or WhatsApp at (754) 600-5772, Monday–Friday, 9:00 AM–4:30 PM ET." },
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-16">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            Business FAQs
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            Frequently Asked Business Questions
          </h2>
        </div>

        <div className="space-y-4">
          {faqs.map((faq, idx) => {
            const isOpen = openIdx === idx;
            return (
              <div
                key={idx}
                className="rounded-2xl border border-[#172B3D]/10 bg-background-warm overflow-hidden transition"
              >
                <button
                  type="button"
                  onClick={() => setOpenIdx(isOpen ? null : idx)}
                  aria-expanded={isOpen}
                  className="w-full p-6 text-left flex items-center justify-between gap-4 text-text-primary hover:text-brand-redSoft font-semibold text-sm sm:text-base"
                >
                  <span>{faq.q}</span>
                  <ChevronDown className={`w-5 h-5 flex-shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                </button>
                {isOpen && (
                  <div className="px-6 pb-6 text-xs sm:text-sm text-text-primary leading-relaxed border-t border-[#172B3D]/5 pt-4">
                    {faq.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// Section 7: Business inquiry (form fields, integration and submission behaviour unchanged)
function CommercialInquiryFormSection() {
  const [searchParams] = useSearchParams();

  // Form State - input name attributes preserved for Zapier/HubSpot integration
  const [formData, setFormData] = useState({
    firstName: "",
    lastName: "",
    businessName: "",
    jobTitle: "",
    email: "",
    phone: "",
    businessType: "Franchise dealership",
    transportNeed: "One immediate shipment",
    estimatedVolume: "1–4 vehicles per month",
    pickupCityState: "",
    deliveryCityState: "",
    additionalDetails: "",
    // UTM parameters captured from URL
    utmSource: searchParams.get("utm_source") || "",
    utmMedium: searchParams.get("utm_medium") || "",
    utmCampaign: searchParams.get("utm_campaign") || "",
    qrCampaign: searchParams.get("qr_campaign") || "",
  });

  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const siteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined;
      if (!siteKey) throw new Error("Missing VITE_RECAPTCHA_SITE_KEY");
      if (!window.grecaptcha) throw new Error("Captcha not ready. Please refresh and try again.");

      const captchaToken: string = await new Promise((resolve, reject) => {
        window.grecaptcha!.ready(async () => {
          try {
            const token = await window.grecaptcha!.execute(siteKey, {
              action: "submit_business_inquiry",
            });
            resolve(token);
          } catch (err) {
            reject(err);
          }
        });
      });

      await createBusinessInquiry({ ...formData, captchaToken });

      setSubmitted(true);
    } catch (err) {
      console.error("Business inquiry submission failed:", err);
      setError("Something went wrong submitting your inquiry. Please try again or call us directly.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section id="business-inquiry" className="py-16 md:py-24 bg-white text-text-primary">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-12 items-start">
          {/* Left Column: Heading, CTAs & Desktop Trust Sidebar */}
          <div className="lg:col-span-5 space-y-6">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
              START WITH ONE SHIPMENT
            </span>
            <h2 className="font-display text-3xl sm:text-4xl font-extrabold text-text-primary leading-tight">
              Let Road America Earn the Next One.
            </h2>
            <p className="text-sm text-text-primary leading-relaxed font-light">
              Whether you need coverage for one difficult move, additional capacity, recurring transportation support, or a more responsive business relationship, Road America is ready to learn how your operation works.
            </p>

            <div className="space-y-3 pt-2">
              <a
                href="tel:17546005772"
                className="flex items-center gap-3 p-4 rounded-2xl bg-[#172B3D]/5 border border-[#172B3D]/10 hover:bg-[#172B3D]/10 transition text-sm font-semibold"
              >
                <Phone className="w-5 h-5 text-brand-redSoft" />
                <span>Call Road America: (754) 600-5772 (Mon–Fri, 9:00 AM–4:30 PM ET)</span>
              </a>

              <a
                href="https://wa.me/17546005772"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-3 p-4 rounded-2xl bg-emerald-950/40 border border-emerald-500/30 hover:bg-emerald-900/40 transition text-sm font-semibold text-emerald-300"
              >
                <MessageCircle className="w-5 h-5 text-emerald-400" />
                <span>Message Us on WhatsApp</span>
              </a>
            </div>

            {/* Desktop View Sidebar: Trust Shield Info */}
            <div className="hidden lg:block rounded-2xl border border-[#172B3D]/15 bg-background-warm p-6 space-y-4 shadow-xl">
              <h4 className="text-xs font-bold uppercase tracking-widest text-brand-redSoft flex items-center gap-2 border-b border-[#172B3D]/10 pb-3">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                Compliance & Payments
              </h4>
              <ul className="space-y-3.5 text-xs text-text-primary">
                <li className="flex items-start gap-2.5">
                  <span className="text-base leading-none">🛡️</span>
                  <div>
                    <strong className="text-text-primary block font-semibold">FMCSA Authorized Broker</strong>
                    <span className="text-text-primary">USDOT 3735540 · MC-1320367 ·{" "}<a href={SAFER_URL} target="_blank" rel="noopener noreferrer" className="underline hover:text-brand-redSoft">View our official record ↗</a></span>
                  </div>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="text-base leading-none">🔒</span>
                  <div>
                    <strong className="text-text-primary block font-semibold">Secure online payments</strong>
                    <span className="text-text-primary">Pay securely online. Our team never collects your card information over the phone.</span>
                  </div>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="text-base leading-none">🚛</span>
                  <div>
                    <strong className="text-text-primary block font-semibold">Licensed, insured carriers</strong>
                    <span className="text-text-primary">We arrange transport with federally licensed and insured motor carriers, who must provide proof of cargo and liability insurance before dispatch.</span>
                  </div>
                </li>
              </ul>
            </div>

            <p className="text-xs text-text-muted italic border-t border-[#172B3D]/10 pt-4">
              No long-term commitment is required to start a conversation or request an initial shipment review.
            </p>
          </div>

          {/* Right Column: B2B Commercial Inquiry Form */}
          <div className="lg:col-span-7">
            <div className="rounded-3xl border border-[#172B3D]/15 bg-white p-6 sm:p-10 shadow-2xl space-y-6">
              {/* Form Title & Context Copy */}
              <div>
                <h3 className="text-xl sm:text-2xl font-extrabold text-text-primary tracking-wide uppercase font-display">
                  COMMERCIAL TRANSPORT INQUIRY
                </h3>
                <p className="text-xs sm:text-sm text-text-primary mt-1 font-light">
                  For recurring, multi-vehicle, or specialized transportation needs, and business account discussions.
                </p>
              </div>

              {/* Mobile View: Inline Trust Signals stacked directly above form fields */}
              <div className="lg:hidden rounded-2xl border border-[#172B3D]/15 bg-[#172B3D]/5 p-4 space-y-3">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-brand-redSoft flex items-center gap-1.5 border-b border-[#172B3D]/10 pb-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Compliance & Payments
                </h4>
                <ul className="space-y-2.5 text-[11px] text-text-primary">
                  <li className="flex items-start gap-2">
                    <span className="text-sm leading-none">🛡️</span>
                    <div>
                      <strong className="text-text-primary block font-semibold">FMCSA Authorized Broker</strong>
                      <span className="text-text-primary">USDOT 3735540 · MC-1320367 ·{" "}<a href={SAFER_URL} target="_blank" rel="noopener noreferrer" className="underline hover:text-brand-redSoft">View our official record ↗</a></span>
                    </div>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-sm leading-none">🔒</span>
                    <div>
                      <strong className="text-text-primary block font-semibold">Secure online payments</strong>
                      <span className="text-text-primary">Pay securely online. Our team never collects your card information over the phone.</span>
                    </div>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-sm leading-none">🚛</span>
                    <div>
                      <strong className="text-text-primary block font-semibold">Licensed, insured carriers</strong>
                      <span className="text-text-primary">We arrange transport with federally licensed and insured motor carriers, who must provide proof of cargo and liability insurance before dispatch.</span>
                    </div>
                  </li>
                </ul>
              </div>

              {submitted ? (
                <div className="p-8 rounded-2xl bg-emerald-950/40 border border-emerald-500/40 text-center space-y-4 animate-fadeIn">
                  <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
                  <h4 className="text-lg font-bold text-text-primary">Thank You for Reaching Out</h4>
                  <p className="text-xs sm:text-sm text-emerald-200">
                    We’ll review your requirements and email you the next steps.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-4 text-xs">
                  {/* Contact Info */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">First Name *</label>
                      <input
                        type="text"
                        name="firstName"
                        required
                        value={formData.firstName}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="John"
                      />
                    </div>
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Last Name *</label>
                      <input
                        type="text"
                        name="lastName"
                        required
                        value={formData.lastName}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="Doe"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Business Name / Company Name *</label>
                      <input
                        type="text"
                        name="businessName"
                        required
                        value={formData.businessName}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="e.g., Apex Logistics or Auto Group"
                      />
                    </div>
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Job Title</label>
                      <input
                        type="text"
                        name="jobTitle"
                        value={formData.jobTitle}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="Inventory Manager"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Business Email *</label>
                      <input
                        type="email"
                        name="email"
                        required
                        value={formData.email}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="john@apexauto.com"
                      />
                    </div>
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Phone Number *</label>
                      <input
                        type="tel"
                        name="phone"
                        required
                        value={formData.phone}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="(555) 000-0000"
                      />
                    </div>
                  </div>

                  {/* Dropdowns */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Business Type</label>
                      <select
                        name="businessType"
                        value={formData.businessType}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                      >
                        <option value="Franchise dealership">Franchise dealership</option>
                        <option value="Independent dealership">Independent dealership</option>
                        <option value="Dealer group">Dealer group</option>
                        <option value="Auction buyer or seller">Auction buyer or seller</option>
                        <option value="Fleet operator">Fleet operator</option>
                        <option value="Corporate relocation">Corporate relocation</option>
                        <option value="Rental or mobility company">Rental or mobility company</option>
                        <option value="Repair or body shop">Repair or body shop</option>
                        <option value="Exporter">Exporter</option>
                        <option value="Freight forwarder">Freight forwarder</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Transportation Need</label>
                      <select
                        name="transportNeed"
                        value={formData.transportNeed}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                      >
                        <option value="One immediate shipment">One immediate shipment</option>
                        <option value="Recurring shipments">Recurring shipments</option>
                        <option value="Overflow or backup provider">Overflow or backup provider</option>
                        <option value="Dealer inventory">Dealer inventory</option>
                        <option value="Auction pickup">Auction pickup</option>
                        <option value="Fleet relocation">Fleet relocation</option>
                        <option value="Employee relocation">Employee relocation</option>
                        <option value="Port or freight-forwarder delivery">Port or freight-forwarder delivery</option>
                        <option value="Caribbean shipping coordination">Caribbean shipping coordination</option>
                        <option value="Specialty vehicle">Specialty vehicle</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-text-primary mb-1 font-medium">Estimated Monthly Volume</label>
                    <select
                      name="estimatedVolume"
                      value={formData.estimatedVolume}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                    >
                      <option value="One-time shipment">One-time shipment</option>
                      <option value="1–4 vehicles per month">1–4 vehicles per month</option>
                      <option value="5–10 vehicles per month">5–10 vehicles per month</option>
                      <option value="11–25 vehicles per month">11–25 vehicles per month</option>
                      <option value="26–50 vehicles per month">26–50 vehicles per month</option>
                      <option value="More than 50 vehicles per month">More than 50 vehicles per month</option>
                      <option value="Volume varies">Volume varies</option>
                      <option value="Not sure yet">Not sure yet</option>
                    </select>
                  </div>

                  {/* Route & Vehicle Details */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Pickup City & State</label>
                      <input
                        type="text"
                        name="pickupCityState"
                        value={formData.pickupCityState}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="Orlando, FL"
                      />
                    </div>
                    <div>
                      <label className="block text-text-primary mb-1 font-medium">Delivery City & State</label>
                      <input
                        type="text"
                        name="deliveryCityState"
                        value={formData.deliveryCityState}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                        placeholder="Atlanta, GA"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-text-primary mb-1 font-medium">
                      Describe Your Fleet or Multi-Vehicle Transport Needs (Optional)
                    </label>
                    <textarea
                      name="additionalDetails"
                      rows={3}
                      value={formData.additionalDetails}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-background-warm border border-[#172B3D]/15 px-3 py-2.5 text-text-primary focus:border-brand-redSoft outline-none"
                      placeholder="e.g., Moving 5 off-lease vehicles from Orlando to Atlanta, monthly volume, or custom lane requirements..."
                    />
                  </div>

                  {error && (
                    <p className="text-xs text-red-400 font-medium text-center sm:text-left">
                      {error}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-full bg-brand-red py-4 text-sm font-bold text-white shadow-lg hover:bg-brand-redSoft transition duration-300 disabled:opacity-50"
                  >
                    {loading ? "Submitting Inquiry..." : "Send business inquiry"}
                  </button>

                  <p className="text-[11px] text-text-muted italic leading-relaxed pt-1 text-center sm:text-left">
                    🔒 <strong>Your privacy:</strong> We’ll review your requirements and email you the next steps. We never resell leads, never spam, and never make unwanted sales calls.
                  </p>
                </form>
              )}
            </div>
          </div>
        </div>

        {/* Operational Disclaimers */}
        <div className="mt-16 pt-8 border-t border-[#172B3D]/10 text-xs text-text-muted space-y-2 font-light leading-relaxed max-w-5xl mx-auto">
          <p className="font-semibold text-text-primary">Legal & Operational Disclaimers:</p>
          <p>
            • Road America Auto Transport is an FMCSA-authorized auto transport broker (USDOT 3735540 · MC-1320367). Road America does not own or operate trucks directly, nor are motor carrier drivers employees of Road America.
          </p>
          <p>
            • Primary cargo and vehicle transit coverage is provided directly by the assigned motor carrier’s commercial policy and is subject to that carrier’s terms, conditions, deductibles, and limitations.
          </p>
          <p>
            • Pickup and delivery timelines provided during quotes are estimates and cannot be permanently guaranteed unless specifically agreed upon in writing. Weather, traffic, driver ELD hours, and market availability affect timelines.
          </p>
        </div>
      </div>
    </section>
  );
}

// Main Component Export
export default function BusinessAutoTransportPage() {
  return (
    <main className="bg-brand-dark min-h-screen text-text-primary">
      <SEO
        title="Business Auto Transport Solutions"
        tabTitle="Business Auto Transport Solutions | Road America Auto Transport"
        description="Vehicle transport that works with your business. Road America helps dealerships, fleets, auction buyers, and businesses move vehicles with clear coordination, online quotes and booking, and personal support. FMCSA Authorized Broker."
        canonical="/business-auto-transport"
        keywords={[
          "business auto transport",
          "dealership car shipping",
          "fleet vehicle relocation",
          "auction auto transport",
          "b2b vehicle logistics",
          "commercial car broker"
        ]}
      />

      <HeroSection />
      <WhoWeHelpSection />
      <HowItWorksSection />
      <BillingSection />
      <FounderApproachSection />
      <CommercialFAQSection />
      <CommercialInquiryFormSection />
    </main>
  );
}
