// src/pages/TruthAboutAutoTransportPage.tsx
//
// Customer education: how auto transport works (brokers and carriers), what affects price and
// timing, how to read a written quote, privacy, and what customers can expect from Road America.
import { Link } from "react-router-dom";
import {
  ShieldCheck,
  CheckCircle2,
  Truck,
  UserCheck,
  Clock,
  DollarSign,
  MapPin,
  FileCheck,
  Building2,
  Users,
  Award,
  Lock,
  ArrowRight,
  ChevronRight,
  HeartHandshake,
  Sparkles,
  Phone,
  MessageCircle,
  Car,
  Fuel,
  Layers,
  CalendarDays,
} from "lucide-react";
import SEO from "../components/SEO";

// Section 1: Hero
function HeroSection() {
  const checklist = [
    "Who is arranging your transport, and who is the carrier",
    "What your price includes",
    "What you pay, when, and to whom",
    "How pickup and delivery windows work",
    "What happens if you need to cancel",
  ];

  return (
    <section className="relative overflow-hidden bg-white py-16 md:py-24 border-b border-[#172B3D]/10">
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-7xl h-[500px] opacity-25 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-brand-redSoft via-brand-red/20 to-transparent pointer-events-none" />

      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-brand-red/40 bg-brand-red/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-widest text-brand-redSoft backdrop-blur-md">
              <Sparkles className="w-3.5 h-3.5" />
              Customer Guide
            </div>

            <h1 className="font-display text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl md:text-5xl lg:text-6xl leading-[1.15]">
              Auto Transport Shouldn’t Feel Like a{" "}
              <span className="bg-gradient-to-r from-brand-redSoft via-red-400 to-amber-300 bg-clip-text text-transparent">
                Gamble.
              </span>
            </h1>

            <p className="text-base sm:text-lg text-text-primary leading-relaxed max-w-2xl font-light">
              Shipping a vehicle can feel unfamiliar. This guide explains how auto transport works, what affects your
              price and timing, and what to look for in a written quote, so you can ship with confidence.
            </p>

            <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
              <Link
                to="/quote"
                className="inline-flex items-center justify-center rounded-full bg-brand-red px-8 py-4 text-sm font-bold text-white shadow-lg shadow-brand-red/30 transition-all duration-300 hover:bg-brand-redSoft hover:shadow-brand-red/50 hover:-translate-y-0.5 active:translate-y-0 text-center"
              >
                Get a Free Quote
                <ArrowRight className="ml-2 w-4 h-4" />
              </Link>
              <a
                href="#industry-truth"
                className="inline-flex items-center justify-center rounded-full border border-[#172B3D]/20 bg-[#172B3D]/5 backdrop-blur-sm px-7 py-4 text-sm font-semibold text-text-primary transition-all duration-300 hover:bg-[#172B3D]/10 hover:border-[#172B3D]/40 hover:-translate-y-0.5 text-center"
              >
                See How Auto Transport Works
              </a>
            </div>

            <div className="pt-4 grid grid-cols-3 gap-4 border-t border-[#172B3D]/10 text-xs sm:text-sm text-text-primary">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                <span>FMCSA-Authorized Broker</span>
              </div>
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                <span>We Never Sell Your Information</span>
              </div>
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                <span>25+ Yrs Fleet Expertise</span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-3xl border border-[#172B3D]/15 bg-white/90 p-6 shadow-2xl backdrop-blur-xl">
              <div className="pb-4 border-b border-[#172B3D]/10 mb-5">
                <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Before you book, make sure you know
                </span>
              </div>
              <ul className="space-y-3">
                {checklist.map((item) => (
                  <li key={item} className="flex items-start gap-3 text-sm text-text-primary">
                    <CheckCircle2 className="w-5 h-5 text-brand-redSoft flex-shrink-0 mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-5 pt-4 border-t border-[#172B3D]/10 text-xs text-text-muted">
                Your Road America quote and booking page answer each of these before you confirm.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 2: Brokers and carriers
function TrustSection() {
  return (
    <section id="industry-truth" className="py-16 md:py-24 bg-background-warm border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-16">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            Brokers and Carriers
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            Who Actually Moves Your Vehicle?
          </h2>
          <p className="mt-4 text-sm sm:text-base text-text-primary leading-relaxed font-light">
            Many people assume the company they hire owns the truck. Often, that company is a broker that arranges your
            transport with an independent carrier.
          </p>
        </div>

        <div className="grid gap-8 lg:grid-cols-3 mb-16">
          <div className="rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-6 backdrop-blur-sm hover:border-[#172B3D]/20 transition">
            <div className="h-10 w-10 rounded-xl bg-brand-red/20 flex items-center justify-center text-brand-redSoft mb-4">
              <Truck className="w-5 h-5" />
            </div>
            <h3 className="text-lg font-semibold text-text-primary mb-2">Brokers and Carriers</h3>
            <p className="text-sm text-text-primary leading-relaxed">
              A carrier owns and operates the truck. A broker, like Road America, arranges your transport with an
              independent, licensed carrier and is your point of contact along the way.
            </p>
          </div>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-6 backdrop-blur-sm hover:border-[#172B3D]/20 transition">
            <div className="h-10 w-10 rounded-xl bg-brand-red/20 flex items-center justify-center text-brand-redSoft mb-4">
              <Layers className="w-5 h-5" />
            </div>
            <h3 className="text-lg font-semibold text-text-primary mb-2">What a Good Broker Does</h3>
            <p className="text-sm text-text-primary leading-relaxed">
              Understands your shipment, explains your price, arranges your transport, keeps you informed, and helps if
              something changes.
            </p>
          </div>

          <div className="rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-6 backdrop-blur-sm hover:border-[#172B3D]/20 transition">
            <div className="h-10 w-10 rounded-xl bg-emerald-500/20 flex items-center justify-center text-emerald-400 mb-4">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <h3 className="text-lg font-semibold text-text-primary mb-2">What to Look For</h3>
            <p className="text-sm text-text-primary leading-relaxed">
              A written quote, clear answers to your questions, and a real person you can reach when you need help.
            </p>
          </div>
        </div>

        <div className="rounded-3xl border border-[#172B3D]/10 bg-white p-6 md:p-10 shadow-2xl">
          <h3 className="text-center text-xs uppercase tracking-widest font-bold text-text-muted mb-8">
            How Your Shipment Comes Together
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-4 items-center">
            <div className="flex flex-col items-center text-center p-4 rounded-2xl bg-[#172B3D]/5 border border-[#172B3D]/10">
              <div className="h-12 w-12 rounded-full bg-brand-red/20 flex items-center justify-center text-brand-redSoft font-bold mb-3 border border-brand-red/30">
                1
              </div>
              <h4 className="text-sm font-bold text-text-primary">You</h4>
              <p className="text-xs text-text-muted mt-1">Request a quote and book</p>
            </div>

            <div className="hidden md:flex justify-center text-brand-redSoft">
              <ChevronRight className="w-6 h-6" />
            </div>

            <div className="flex flex-col items-center text-center p-4 rounded-2xl bg-brand-red/20 border border-brand-red/40">
              <div className="h-12 w-12 rounded-full bg-brand-red flex items-center justify-center text-white font-bold mb-3 shadow-lg shadow-brand-red/50">
                2
              </div>
              <h4 className="text-sm font-bold text-text-primary">Road America</h4>
              <p className="text-xs text-text-primary mt-1">Coordinates your shipment</p>
            </div>

            <div className="hidden md:flex justify-center text-brand-redSoft">
              <ChevronRight className="w-6 h-6" />
            </div>

            <div className="flex flex-col items-center text-center p-4 rounded-2xl bg-[#172B3D]/5 border border-[#172B3D]/10">
              <div className="h-12 w-12 rounded-full bg-[#172B3D]/10 flex items-center justify-center text-text-primary font-bold mb-3 border border-[#172B3D]/20">
                3
              </div>
              <h4 className="text-sm font-bold text-text-primary">Licensed Carrier</h4>
              <p className="text-xs text-text-muted mt-1">Transports your vehicle</p>
            </div>
          </div>

          <div className="mt-8 pt-6 border-t border-[#172B3D]/10 text-center">
            <span className="inline-flex items-center gap-2 text-xs text-emerald-700 font-medium">
              <CheckCircle2 className="w-4 h-4" />
              One point of contact, with updates from booking through delivery.
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 3: What happens after you request a quote
function QuoteProcessSection() {
  const steps = [
    { num: "01", title: "Tell us about your move", desc: "Share your route, vehicle, and timing online or by phone. No credit card is needed." },
    { num: "02", title: "Review your quote", desc: "Your written quote shows your price and options. Choose Gold or Silver and book online when you’re ready." },
    { num: "03", title: "We coordinate your transport", desc: "We arrange your transport with a licensed carrier, confirm the details with you, and keep you updated." },
    { num: "04", title: "Pickup and delivery", desc: "Inspect your vehicle with the driver at pickup and again at delivery. We’re here if you need us." },
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-16">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            From Quote to Keys
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            What Happens After You Request a Quote?
          </h2>
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {steps.map((step) => (
            <div
              key={step.num}
              className="relative rounded-2xl border border-[#172B3D]/10 bg-white p-6 transition-all duration-300 hover:border-brand-red/40 hover:-translate-y-1 group"
            >
              <div className="flex items-center justify-between mb-4">
                <span className="font-mono text-2xl font-bold text-brand-redSoft group-hover:text-red-400 transition-colors">
                  {step.num}
                </span>
                <div className="h-2 w-2 rounded-full bg-brand-redSoft" />
              </div>
              <h3 className="text-base font-semibold text-text-primary mb-2">{step.title}</h3>
              <p className="text-xs sm:text-sm text-text-muted leading-relaxed">{step.desc}</p>
            </div>
          ))}
        </div>

        <p className="mt-10 text-center text-sm text-text-primary">
          New to car shipping?{" "}
          <Link to="/first-car-shipment" className="font-semibold text-brand-redSoft underline">
            Read: Your First Car Shipment, Explained
          </Link>
        </p>
      </div>
    </section>
  );
}

// Section 4: What affects price and timing
function PriceFactorsSection() {
  const factors = [
    { icon: MapPin, title: "Distance and route", desc: "How far your vehicle travels and between which areas." },
    { icon: Truck, title: "Pickup and delivery access", desc: "Large carriers need room to load and unload safely." },
    { icon: Car, title: "Vehicle size and condition", desc: "Larger, modified, or non-running vehicles need more space or equipment." },
    { icon: ShieldCheck, title: "Open or enclosed transport", desc: "Enclosed transport adds protection and usually costs more." },
    { icon: CalendarDays, title: "Your timing", desc: "Flexible dates can help. Tight windows may cost more." },
    { icon: Fuel, title: "Season and fuel costs", desc: "Seasonal demand and fuel prices affect transport costs." },
  ];

  return (
    <section className="py-16 md:py-24 bg-background-warm border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-12">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            Price and Timing
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            What Affects Your Price and Timing?
          </h2>
          <p className="mt-4 text-sm sm:text-base text-text-primary leading-relaxed font-light">
            Every shipment is different. These are the main things that shape your price and when your vehicle can be
            picked up and delivered.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {factors.map((f) => (
            <div key={f.title} className="flex items-start gap-3 p-5 rounded-2xl bg-[#172B3D]/5 border border-[#172B3D]/10">
              <f.icon className="w-5 h-5 text-brand-redSoft mt-0.5 flex-shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-text-primary">{f.title}</h3>
                <p className="text-xs sm:text-sm text-text-muted mt-1">{f.desc}</p>
              </div>
            </div>
          ))}
        </div>

        <p className="mt-10 text-center text-sm text-text-primary max-w-3xl mx-auto">
          Pickup and delivery dates are estimates. Carrier availability, weather, traffic, and mechanical issues can all
          affect timing. If plans change, we’ll tell you.
        </p>
      </div>
    </section>
  );
}

// Section 5: Understanding a written quote
function WrittenQuoteSection() {
  const questions = [
    "Is this the total price, and is the broker fee included?",
    "What do I pay, when, and to whom?",
    "Can the price change, and when would I be asked to approve it?",
    "What happens if I need to cancel?",
    "Are the pickup and delivery dates estimates?",
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-12">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            Know Before You Book
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            How to Read a Written Quote
          </h2>
          <p className="mt-4 text-sm sm:text-base text-text-primary leading-relaxed font-light">
            The lowest number isn’t always the lowest final price. Compare quotes by what they include and what they
            commit to, not just the headline amount.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <div className="rounded-3xl border border-[#172B3D]/10 bg-white p-6 md:p-8">
            <h3 className="text-lg font-semibold text-text-primary mb-4">Questions worth asking</h3>
            <ul className="space-y-3">
              {questions.map((q) => (
                <li key={q} className="flex items-start gap-3 text-sm text-text-primary">
                  <CheckCircle2 className="w-4 h-4 text-brand-redSoft flex-shrink-0 mt-0.5" />
                  <span>{q}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-3xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-6 md:p-8">
            <h3 className="text-lg font-semibold text-text-primary mb-4">How Road America handles it</h3>
            <ul className="space-y-3 text-sm text-text-primary leading-relaxed">
              <li>Your written quote shows your total price and payment terms. Our broker fee is included, not added on top.</li>
              <li>
                <strong>Gold</strong> is one all-inclusive payment, and we pay the carrier. Your booked Gold price stays
                the same unless you approve a change.
              </li>
              <li>
                <strong>Silver</strong> shows the amount you pay Road America and the separate balance you pay the carrier
                at delivery.
              </li>
              <li>If your shipment details change, we explain any price change before you approve it.</li>
              <li>
                Cancellation terms are explained before you book and in our{" "}
                <Link to="/terms" className="underline">Terms &amp; Conditions</Link>.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 6: Privacy
function PrivacySection() {
  return (
    <section className="py-16 md:py-24 bg-white border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8 text-center space-y-6">
        <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
          Your Privacy
        </span>
        <h2 className="font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
          One Quote Request Should Not Trigger Twenty Phone Calls.
        </h2>
        <p className="text-sm sm:text-base text-text-primary leading-relaxed font-light">
          Some quote websites pass your details to several companies, which can lead to a flood of calls and emails.
          Before you share your information, check how a company will use it.
        </p>

        <div className="p-6 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-left">
          <h3 className="text-base font-bold flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            The Road America Privacy Promise
          </h3>
          <p className="text-xs sm:text-sm text-emerald-800 mt-2">
            We never sell your information, and we never spam. When you request a quote, you hear from us about your
            shipment. We share only what’s needed to arrange your transport, as explained in our{" "}
            <Link to="/privacy" className="underline">Privacy Policy</Link>.
          </p>
        </div>
      </div>
    </section>
  );
}

// Section 7: Service standard
function ServiceStandardSection() {
  const standards = [
    { title: "Honest Pricing", desc: "We explain what affects your price before you book.", icon: DollarSign },
    { title: "Personal Support", desc: "A real person to talk to before, during, and after your shipment.", icon: Users },
    { title: "Licensed Carriers", desc: "We check that your carrier has active operating authority and insurance on file.", icon: ShieldCheck },
    { title: "Updates Through Delivery", desc: "We stay involved and keep you informed until your vehicle is delivered.", icon: Clock },
    { title: "Privacy First", desc: "We never sell your information, and we never spam.", icon: Lock },
    { title: "No Credit Card for a Quote", desc: "Review your price and options before you share any payment details.", icon: FileCheck },
  ];

  return (
    <section className="py-16 md:py-24 bg-background-warm border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-16">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            Our Commitment
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            The Road America Service Standard
          </h2>
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {standards.map((s) => (
            <div key={s.title} className="rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5 p-6 backdrop-blur-sm hover:border-brand-red/40 transition">
              <div className="h-10 w-10 rounded-xl bg-brand-red/20 flex items-center justify-center text-brand-redSoft mb-4">
                <s.icon className="w-5 h-5" />
              </div>
              <h3 className="text-base font-bold text-text-primary mb-2">{s.title}</h3>
              <p className="text-xs sm:text-sm text-text-primary leading-relaxed font-light">{s.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// Section 8: Founder story
function FounderStorySection() {
  return (
    <section className="py-16 md:py-24 bg-white border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl border border-[#172B3D]/10 bg-founder-bg p-8 sm:p-12 shadow-2xl relative overflow-hidden">
          <div className="grid gap-8 lg:grid-cols-12 items-center">
            <div className="lg:col-span-4 flex flex-col items-center text-center">
              <div className="relative mb-4">
                <div className="h-32 w-32 sm:h-40 sm:w-40 rounded-full border-4 border-brand-red/40 bg-[#172B3D]/10 flex items-center justify-center overflow-hidden shadow-2xl">
                  <img
                    src="/amilcar-charles.jpg"
                    alt="Amilcar Charles, Founder, Road America Auto Transport"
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
              <p className="text-xs text-text-muted mt-1">ASE Master Certified • Fleet Specialist</p>
            </div>

            <div className="lg:col-span-8 space-y-6">
              <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
                Leadership & Experience
              </span>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-text-primary">
                Built on More Than 25 Years of Fleet and Automotive Experience.
              </h2>

              <p className="text-sm text-text-primary leading-relaxed font-light">
                Road America Auto Transport was founded by Amilcar Charles, an automotive and fleet management professional with more than 25 years of experience.
              </p>
              <p className="text-sm text-text-primary leading-relaxed font-light">
                Throughout his career, Amilcar worked in vehicle maintenance, fleet operations, customer experience, vendor management, process improvement, and enterprise fleet support. He has supported large commercial fleets and worked with organizations responsible for hundreds of thousands of vehicles across North America.
              </p>
              <p className="text-sm text-text-primary leading-relaxed font-light">
                Road America was created to bring the communication, accountability, and customer care of large corporate fleets to individuals, families, dealerships, and businesses shipping vehicles.
              </p>

              <blockquote className="p-6 rounded-2xl border-l-4 border-brand-redSoft bg-[#172B3D]/5 italic text-sm text-text-primary">
                “Customers should not need to understand the entire transportation industry to receive honest service. Our job is to guide them, protect their interests, and keep them informed.”
                <span className="block mt-2 not-italic font-bold text-xs text-brand-redSoft">
                  Amilcar Charles
                </span>
              </blockquote>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 9: Every shipment has a story
function ShipmentStorySection() {
  const stories = [
    { title: "Family Relocation", desc: "Moving to a new state with peace of mind." },
    { title: "College Students", desc: "Safely sending cars off to campus." },
    { title: "Military Moves (PCS)", desc: "Relocating active duty service members." },
    { title: "Online Vehicle Purchases", desc: "Shipping cars bought across state lines." },
    { title: "Dealership Transfers", desc: "Dealer-to-dealer inventory transport." },
    { title: "Corporate Fleet Moves", desc: "Moving company vehicles efficiently." },
    { title: "Classic & Collector Shipping", desc: "Enclosed transport for high-value cars." },
    { title: "Caribbean & Island Transport", desc: "Port coordination for island shipments." },
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-16">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
            More Than Metal & Wheels
          </span>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl md:text-4xl font-bold text-text-primary">
            We Know It Is More Than Just a Vehicle.
          </h2>
          <p className="mt-4 text-sm sm:text-base text-text-primary leading-relaxed font-light">
            Every shipment represents a move, a purchase, an opportunity, a memory, or an important life event. That is why communication and accountability matter.
          </p>
        </div>

        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {stories.map((s) => (
            <div key={s.title} className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-6 hover:border-brand-red/40 transition">
              <div className="h-8 w-8 rounded-lg bg-brand-red/20 text-brand-redSoft flex items-center justify-center mb-3">
                <Car className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-bold text-text-primary mb-1">{s.title}</h3>
              <p className="text-xs text-text-muted leading-relaxed">{s.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// Section 10: Business and dealer transport (arranged separately from the single-vehicle quote form)
function BusinessServicesSection() {
  const b2bServices = [
    "Dealership vehicle transfers",
    "Auction purchases",
    "Fleet relocations & employee moves",
    "Seasonal fleet transportation",
    "Recurring business transport",
  ];

  return (
    <section className="py-16 md:py-24 bg-white border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl border border-[#172B3D]/10 bg-white p-8 sm:p-12">
          <div className="grid gap-8 lg:grid-cols-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <span className="text-xs font-bold uppercase tracking-widest text-brand-redSoft">
                Business & Dealer Transport
              </span>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-text-primary">
                Transportation for Dealers, Fleets, and Businesses
              </h2>
              <p className="text-sm text-text-primary leading-relaxed font-light">
                Moving vehicles for your business? We coordinate business transport with responsive communication and a
                consistent point of contact.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-text-primary">
                {b2bServices.map((service) => (
                  <div key={service} className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-brand-redSoft flex-shrink-0" />
                    <span>{service}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 text-center p-6 rounded-2xl bg-background-warm border border-[#172B3D]/10 space-y-4">
              <Building2 className="w-10 h-10 text-brand-redSoft mx-auto" />
              <h3 className="text-lg font-bold text-text-primary">Shipping for a Business?</h3>
              <p className="text-xs text-text-muted">
                Tell us about your business transport needs and we’ll follow up to arrange them with you.
              </p>
              <Link
                to="/business-auto-transport"
                className="inline-block w-full rounded-full bg-brand-red px-6 py-3 text-xs font-bold text-white shadow-lg hover:bg-brand-redSoft transition"
              >
                Explore Business Transport
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 11: Our promise
function PromiseSection() {
  const promises = [
    "We will quote honestly and explain what affects your price.",
    "We will not sell your personal information.",
    "We will not disappear after your shipment is booked.",
    "We will check your carrier’s operating authority and insurance before your shipment is assigned.",
    "We will communicate honestly, even when the news is not perfect.",
    "We will treat your vehicle with the same level of care we expect for our own families.",
  ];

  return (
    <section className="py-16 md:py-24 bg-brand-dark border-b border-[#172B3D]/10">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl border-2 border-brand-red/40 bg-white p-8 sm:p-14 text-center shadow-2xl relative">
          <div className="inline-flex items-center gap-2 rounded-full border border-brand-red/40 bg-brand-red/10 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-brand-redSoft mb-6">
            <Award className="w-4 h-4" />
            Our Promise
          </div>

          <h2 className="font-display text-3xl sm:text-4xl font-extrabold text-text-primary mb-8">
            The Road America Promise
          </h2>

          <div className="grid gap-4 md:grid-cols-2 text-left mb-10">
            {promises.map((p) => (
              <div key={p} className="flex items-start gap-3 p-4 rounded-xl bg-[#172B3D]/5 border border-[#172B3D]/5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 mt-0.5 flex-shrink-0" />
                <span className="text-xs sm:text-sm text-text-primary leading-relaxed">{p}</span>
              </div>
            ))}
          </div>

          <div className="pt-6 border-t border-[#172B3D]/10 flex flex-col items-center">
            <p className="text-sm font-bold text-text-primary">Trust is earned, not sold.</p>
            <p className="mt-2 text-sm font-bold text-text-primary">Amilcar Charles</p>
            <p className="text-xs text-brand-redSoft font-semibold">Founder, Road America Auto Transport</p>
          </div>
        </div>
      </div>
    </section>
  );
}

// Section 12: Final call to action and disclosures
function FinalCTASection() {
  return (
    <section className="py-16 md:py-24 bg-background-warm text-text-primary">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-12 space-y-6">
          <h2 className="font-display text-3xl sm:text-4xl md:text-5xl font-extrabold text-text-primary">
            Ship With Confidence.
          </h2>
          <p className="text-sm sm:text-base text-text-primary leading-relaxed font-light">
            Whether you are moving one vehicle or planning business transport, Road America is ready to help you
            understand your options and plan your shipment.
          </p>

          <div className="pt-4 flex flex-col sm:flex-row items-center justify-center gap-4">
            <Link
              to="/quote"
              className="w-full sm:w-auto inline-flex items-center justify-center rounded-full bg-brand-red px-8 py-4 text-sm font-bold text-white shadow-xl hover:bg-brand-redSoft transition-all hover:-translate-y-0.5"
            >
              Get a Free Quote
            </Link>
            <a
              href="tel:17546005772"
              className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-[#172B3D]/20 bg-[#172B3D]/5 px-7 py-4 text-sm font-semibold text-text-primary hover:bg-[#172B3D]/10 transition-all hover:-translate-y-0.5"
            >
              <Phone className="w-4 h-4 mr-2" />
              Call Road America
            </a>
            <a
              href="https://wa.me/17546005772"
              target="_blank"
              rel="noopener noreferrer"
              className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-emerald-600/40 bg-white px-7 py-4 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 transition-all hover:-translate-y-0.5"
            >
              <MessageCircle className="w-4 h-4 mr-2" />
              Message Us on WhatsApp
            </a>
          </div>
        </div>

        <div className="mt-16 pt-8 border-t border-[#172B3D]/10 text-xs text-text-muted space-y-3 font-light leading-relaxed max-w-5xl mx-auto">
          <p className="font-semibold text-text-primary">Good to know:</p>
          <p>
            • Road America Auto Transport is an FMCSA-authorized auto transport broker. Road America does not own or operate the trucks, and motor carrier drivers are not employees of Road America.
          </p>
          <p>
            • Vehicle transit coverage is provided by the assigned motor carrier’s commercial insurance policy and is subject to that carrier’s policy terms, conditions, and deductibles.
          </p>
          <p>
            • Pickup and delivery dates are estimates unless explicitly agreed in writing. Weather, traffic, mechanical issues, and road conditions may affect timing.
          </p>
          <p>
            • Your price may need to be updated if vehicle condition, route details, transport type, or timing change from your original request. We explain any change before you approve it.
          </p>
        </div>
      </div>
    </section>
  );
}

export default function TruthAboutAutoTransportPage() {
  return (
    <main className="bg-brand-dark min-h-screen text-text-primary">
      <SEO
        title="The Truth About Auto Transport"
        tabTitle="The Truth About Auto Transport | Road America"
        description="Learn how auto transport works: brokers and carriers, what affects price and timing, how to read a written quote, and how Road America supports you from quote to delivery."
        canonical="/the-truth-about-auto-transport"
        keywords={[
          "auto transport guide",
          "how car shipping works",
          "auto transport broker vs carrier",
          "car shipping price factors",
          "road america auto transport",
          "car shipping quote questions"
        ]}
      />

      <HeroSection />
      <TrustSection />
      <QuoteProcessSection />
      <PriceFactorsSection />
      <WrittenQuoteSection />
      <PrivacySection />
      <ServiceStandardSection />
      <FounderStorySection />
      <ShipmentStorySection />
      <BusinessServicesSection />
      <PromiseSection />
      <FinalCTASection />
    </main>
  );
}
