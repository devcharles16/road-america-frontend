// src/components/HomeQuoteForm.tsx
//
// Homepage 4-step quote form (Route → Vehicle → Transport → Contact).
// Submission deliberately mirrors /quote (src/pages/QuotePage.tsx) so the backend, HubSpot,
// Central Dispatch inputs and notifications see exactly the same data:
//   - same createQuote() service, payload keys, values and defaults;
//   - reCAPTCHA v3 with action "submit_quote";
//   - the same best-effort new-quote notification AFTER the quote is created (a failure there
//     is logged only: no retry, no second quote, no prompt to resubmit);
//   - the same QuoteSuccessModal showing the returned reference.
// State dropdowns show full names but submit the same 2-letter codes (shared US_STATES list).
// Styling lives in src/pages/homepageRefresh.css (scoped to .ra-home).
import { useRef, useState } from "react";
import { US_STATES } from "../services/states";
import VehicleSelector from "./VehicleSelector";
import QuoteSuccessModal from "./QuoteSuccessModal";
import { API_BASE_URL } from "../config/api";
import {
  createQuote,
  type QuoteCreated,
  type RunningCondition,
  type TransportType,
} from "../services/shipmentsService";
import { trackQuoteLead } from "../lib/metaPixel";
import { applyRoutePrefill, routePrefillKey, type RoutePrefill } from "../lib/routePrefill";

type FormState = {
  pickupCity: string;
  pickupState: string;
  deliveryCity: string;
  deliveryState: string;
  vehicleYear: string;
  vehicleMake: string;
  vehicleModel: string;
  runningCondition: RunningCondition;
  vehicleHeightMod: "stock" | "lifted" | "lowered" | "not_sure";
  transportType: TransportType;
  preferredPickupWindow: "asap_1_3" | "this_week" | "next_1_2_weeks" | "flexible";
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
};
type Field = keyof FormState;

// Same defaults as /quote.
const DEFAULT_FORM: FormState = {
  pickupCity: "",
  pickupState: "",
  deliveryCity: "",
  deliveryState: "",
  vehicleYear: "",
  vehicleMake: "",
  vehicleModel: "",
  runningCondition: "running",
  vehicleHeightMod: "stock",
  transportType: "open",
  preferredPickupWindow: "asap_1_3",
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
};

const STEP_NAMES = ["Route", "Vehicle", "Transport", "Contact"] as const;
const STEP_FIELDS: Field[][] = [
  ["pickupCity", "pickupState", "deliveryCity", "deliveryState"],
  ["vehicleYear", "vehicleMake", "vehicleModel", "runningCondition", "vehicleHeightMod"],
  ["transportType", "preferredPickupWindow"],
  ["firstName", "lastName", "email", "phone"],
];

const REQUIRED_MESSAGES: Record<Field, string> = {
  pickupCity: "Enter the pickup city.",
  pickupState: "Choose the pickup state.",
  deliveryCity: "Enter the delivery city.",
  deliveryState: "Choose the delivery state.",
  vehicleYear: "Choose the vehicle year.",
  vehicleMake: "Enter the vehicle make.",
  vehicleModel: "Enter the vehicle model.",
  runningCondition: "Choose the running condition.",
  vehicleHeightMod: "Choose the vehicle height.",
  transportType: "Choose open or enclosed transport.",
  preferredPickupWindow: "Choose a pickup window.",
  firstName: "Enter your first name.",
  lastName: "Enter your last name.",
  email: "Enter your email address.",
  phone: "Enter your mobile phone number.",
};

// Where to send focus for each field (VehicleSelector inputs are found by their labels).
const FIELD_SELECTOR: Partial<Record<Field, string>> = {
  vehicleYear: 'select[aria-label="Vehicle year"]',
  vehicleMake: 'input[aria-label="Vehicle make"]',
  vehicleModel: 'input[aria-label="Vehicle model"]',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * U.S. and territory numbers share the North American Numbering Plan: 10 digits (optionally
 * preceded by 1), area code and exchange starting 2–9. Covers e.g. 340 (USVI), 787/939 (PR),
 * 671 (Guam), 670 (CNMI), 684 (American Samoa).
 */
function isValidPhone(value: string): boolean {
  let digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits);
}

function validateStep(step: number, form: FormState): Partial<Record<Field, string>> {
  const errors: Partial<Record<Field, string>> = {};
  for (const f of STEP_FIELDS[step]) {
    if (String(form[f] ?? "").trim() === "") errors[f] = REQUIRED_MESSAGES[f];
  }
  if (step === 3) {
    if (!errors.email && !EMAIL_RE.test(form.email.trim())) errors.email = "Enter a valid email address, like name@example.com.";
    if (!errors.phone && !isValidPhone(form.phone)) errors.phone = "Enter a valid 10-digit U.S. or U.S. territory phone number.";
  }
  return errors;
}

function capitalizeFirst(value: string) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

type HomeQuoteFormProps = {
  /**
   * Optional route (already validated, see src/lib/routePrefill.ts), e.g. from a
   * /quote?pickup_city=… link. Only the route values change: the fields stay editable and
   * the payload, reCAPTCHA, notification and success flow are exactly the same.
   */
  initialRoute?: RoutePrefill;
};

export default function HomeQuoteForm({ initialRoute }: HomeQuoteFormProps = {}) {
  const incomingKey = routePrefillKey(initialRoute);
  // The last explicit route selection applied; a sent quote restarts on it.
  const [applied, setApplied] = useState<{ key: string; route: RoutePrefill }>(() => ({ key: incomingKey, route: initialRoute ?? {} }));
  const [form, setForm] = useState<FormState>(() => ({ ...DEFAULT_FORM, ...initialRoute }));
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdQuote, setCreatedQuote] = useState<QuoteCreated | null>(null);
  const [showSuccess, setShowSuccess] = useState(false);

  // Same-tab navigation to a /quote link with a DIFFERENT route while the form is mounted:
  // that explicit selection replaces the route ends it names (applyRoutePrefill) and shows the
  // Route step so the change is visible. Vehicle, transport and contact entries are kept.
  // A plain /quote link (no route) or the same route again never touches what the customer
  // has typed. Adjusted during render (React's pattern for props-driven state), not in an effect.
  if (incomingKey && incomingKey !== applied.key && initialRoute) {
    setApplied({ key: incomingKey, route: initialRoute });
    setForm((prev) => applyRoutePrefill(prev, initialRoute));
    setStep(0);
    setErrors({});
    setSubmitError(null);
  }
  const submittingRef = useRef(false); // synchronous lock against double clicks
  const cardRef = useRef<HTMLElement>(null);

  const set = (field: Field, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  };
  const onInput = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(e.target.name as Field, e.target.value);
  const capitalizeOnBlur = (field: Field) => (e: React.FocusEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [field]: capitalizeFirst(e.target.value.trim()) }));

  const focusField = (field: Field) => {
    const sel = FIELD_SELECTOR[field] ?? `[name="${field}"]`;
    // Wait for React to show the step / error before moving focus.
    requestAnimationFrame(() => cardRef.current?.querySelector<HTMLElement>(sel)?.focus());
  };
  const focusStepStart = (n: number) =>
    requestAnimationFrame(() =>
      cardRef.current?.querySelector<HTMLElement>(`[data-step="${n}"] input, [data-step="${n}"] select`)?.focus()
    );

  const checkStep = (n: number) => {
    const errs = validateStep(n, form);
    setErrors(errs);
    const first = STEP_FIELDS[n].find((f) => errs[f]);
    if (first) focusField(first);
    return !first;
  };

  const next = () => {
    if (!checkStep(step)) return;
    setSubmitError(null);
    setStep(step + 1);
    focusStepStart(step + 1);
  };
  const back = () => {
    setErrors({});
    setSubmitError(null);
    setStep(step - 1);
    focusStepStart(step - 1);
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (step < 3) { next(); return; }
    if (submittingRef.current) return;
    if (!checkStep(3)) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);

    try {
      // Same reCAPTCHA sequence as /quote.
      const siteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined;
      if (!siteKey) throw new Error("Missing VITE_RECAPTCHA_SITE_KEY");
      if (!window.grecaptcha) throw new Error("Captcha not ready. Please refresh and try again.");
      const captchaToken: string = await new Promise((resolve, reject) => {
        window.grecaptcha!.ready(async () => {
          try {
            resolve(await window.grecaptcha!.execute(siteKey, { action: "submit_quote" }));
          } catch (err) {
            reject(err);
          }
        });
      });

      const normalizedYear = /^\d{4}$/.test(form.vehicleYear) ? form.vehicleYear : undefined;

      // Same payload as /quote. /quote's VIN field is hidden (SHOW_VIN = false), so it never sends vin either.
      const created = await createQuote({
        firstName: form.firstName,
        lastName: form.lastName,
        customerEmail: form.email,
        customerPhone: form.phone || undefined,
        pickupCity: form.pickupCity,
        pickupState: form.pickupState,
        deliveryCity: form.deliveryCity,
        deliveryState: form.deliveryState,
        vehicleYear: normalizedYear,
        vehicleMake: form.vehicleMake || undefined,
        vehicleModel: form.vehicleModel || undefined,
        runningCondition: form.runningCondition,
        transportType: form.transportType,
        preferredPickupWindow: form.preferredPickupWindow,
        vehicleHeightMod: form.vehicleHeightMod,
        captchaToken,
      });

      setCreatedQuote(created);
      setShowSuccess(true);
      // Meta Lead: only after the backend saved the quote; never throws.
      trackQuoteLead(created.referenceId);

      // Best-effort notification, exactly as /quote: logged on failure, never retried, and the
      // customer is not asked to resubmit (the quote already exists).
      fetch(`${API_BASE_URL}/api/notifications/new-quote`, {
        method: "POST",
        // Sent even if the customer closes the page right after submitting.
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: form.firstName,
          lastName: form.lastName,
          email: form.email,
          phone: form.phone,
          pickup: `${form.pickupCity}, ${form.pickupState}`,
          dropoff: `${form.deliveryCity}, ${form.deliveryState}`,
          vehicleYear: normalizedYear,
          vehicleMake: form.vehicleMake || undefined,
          vehicleModel: form.vehicleModel || undefined,
          transportType: form.transportType,
          runningCondition: form.runningCondition,
          vehicleHeightMod: form.vehicleHeightMod,
          preferredPickupWindow: form.preferredPickupWindow,
          referenceId: created.referenceId,
        }),
      }).catch((notifyErr) => {
        console.error("Failed to send new quote notification:", notifyErr);
      });
      // Stays locked until the success modal is closed, so the same quote can't be sent twice.
    } catch (err) {
      console.error(err);
      setSubmitError(
        "We couldn’t send your quote request. Your details are still here, so please try again in a moment, or call us at (754) 600-5772."
      );
      submittingRef.current = false;
    } finally {
      setSubmitting(false);
    }
  }

  function handleSuccessClose() {
    // Same as /quote: close, reset the form, return to the start (the prefilled route, if any).
    setShowSuccess(false);
    setCreatedQuote(null);
    setForm({ ...DEFAULT_FORM, ...applied.route });
    setStep(0);
    setErrors({});
    submittingRef.current = false;
  }

  const errorList = STEP_FIELDS[step].filter((f) => errors[f]);
  const fieldProps = (field: Field) => ({
    id: `hq-${field}`,
    name: field,
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? `hq-${field}-error` : undefined,
  });
  const fieldError = (field: Field) =>
    errors[field] ? <p className="field-error" id={`hq-${field}-error`}>{errors[field]}</p> : null;

  return (
    <aside className="quote-card" id="quick-quote" aria-labelledby="quickTitle" ref={cardRef}>
      <div className="eyebrow">DIRECT TO ROAD AMERICA · NEVER RESOLD</div>
      <h2 id="quickTitle">Let’s get your car moving.</h2>
      <p>Start with your route. Your personalized quote arrives by email, typically within minutes.</p>

      <div className="progress">
        <div className="progress-label" aria-live="polite">
          <span>Step {step + 1} of 4 · <b>{STEP_NAMES[step]}</b></span>
          <span aria-hidden="true">{Math.round(((step + 1) / 4) * 100)}%</span>
        </div>
        <div className="progress-bar" aria-hidden="true">
          {STEP_NAMES.map((n, i) => <i key={n} className={i <= step ? "done" : ""} />)}
        </div>
      </div>

      <form onSubmit={handleSubmit} noValidate aria-describedby={errorList.length ? "hq-error-summary" : undefined}>
        {errorList.length > 0 && (
          <div className="error-summary" id="hq-error-summary" role="alert">
            Please fix {errorList.length === 1 ? "this" : `these ${errorList.length}`} before continuing:
            <ul>{errorList.map((f) => <li key={f}>{errors[f]}</li>)}</ul>
          </div>
        )}

        {/* All steps stay mounted (inactive ones hidden) so Back never loses entered values. */}
        <div data-step="0" hidden={step !== 0}>
          <div className="route-fields">
            <div className="route-row">
              <span>PICKUP</span>
              <div className="route-inputs">
                <input {...fieldProps("pickupCity")} aria-label="Pickup city" placeholder="City" maxLength={100}
                  value={form.pickupCity} onChange={onInput} onBlur={capitalizeOnBlur("pickupCity")} autoComplete="address-level2" />
                <select {...fieldProps("pickupState")} aria-label="Pickup state" value={form.pickupState} onChange={onInput}>
                  <option value="">State</option>
                  {US_STATES.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                </select>
              </div>
            </div>
            <div className="route-row">
              <span>DELIVERY</span>
              <div className="route-inputs">
                <input {...fieldProps("deliveryCity")} aria-label="Delivery city" placeholder="City" maxLength={100}
                  value={form.deliveryCity} onChange={onInput} onBlur={capitalizeOnBlur("deliveryCity")} autoComplete="off" />
                <select {...fieldProps("deliveryState")} aria-label="Delivery state" value={form.deliveryState} onChange={onInput}>
                  <option value="">State</option>
                  {US_STATES.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                </select>
              </div>
            </div>
          </div>
          {fieldError("pickupCity")}{fieldError("pickupState")}
          {fieldError("deliveryCity")}{fieldError("deliveryState")}
        </div>

        <div data-step="1" hidden={step !== 1}>
          <div className="vs">
            <VehicleSelector
              year={form.vehicleYear}
              make={form.vehicleMake}
              model={form.vehicleModel}
              onChange={(field, value) => set(field, value)}
            />
          </div>
          {fieldError("vehicleYear")}{fieldError("vehicleMake")}{fieldError("vehicleModel")}
          <div className="pair">
            <label htmlFor="hq-runningCondition">Running condition
              <select {...fieldProps("runningCondition")} value={form.runningCondition} onChange={onInput}>
                <option value="">Select</option>
                <option value="running">Running</option>
                <option value="non-running">Non-Running</option>
              </select>
              {fieldError("runningCondition")}
            </label>
            <label htmlFor="hq-vehicleHeightMod">Height / modifications
              <select {...fieldProps("vehicleHeightMod")} value={form.vehicleHeightMod} onChange={onInput}>
                <option value="">Select</option>
                <option value="stock">Stock (no lift or lowering)</option>
                <option value="lifted">Lifted</option>
                <option value="lowered">Lowered</option>
                <option value="not_sure">Not sure</option>
              </select>
              {fieldError("vehicleHeightMod")}
            </label>
          </div>
        </div>

        <div data-step="2" hidden={step !== 2}>
          <div className="pair">
            <label htmlFor="hq-transportType">Transport type
              <select {...fieldProps("transportType")} value={form.transportType} onChange={onInput}>
                <option value="">Select</option>
                <option value="open">Open Carrier</option>
                <option value="enclosed">Enclosed Carrier</option>
              </select>
              {fieldError("transportType")}
            </label>
            <label htmlFor="hq-preferredPickupWindow">Pickup window
              <select {...fieldProps("preferredPickupWindow")} value={form.preferredPickupWindow} onChange={onInput}>
                <option value="">Select</option>
                <option value="asap_1_3">ASAP (1-3 days)</option>
                <option value="this_week">This week</option>
                <option value="next_1_2_weeks">Next 1-2 weeks</option>
                <option value="flexible">Flexible / No rush</option>
              </select>
              {fieldError("preferredPickupWindow")}
            </label>
          </div>
        </div>

        <div data-step="3" hidden={step !== 3}>
          <div className="pair">
            <label htmlFor="hq-firstName">First name
              <input {...fieldProps("firstName")} autoComplete="given-name" value={form.firstName} onChange={onInput} onBlur={capitalizeOnBlur("firstName")} />
              {fieldError("firstName")}
            </label>
            <label htmlFor="hq-lastName">Last name
              <input {...fieldProps("lastName")} autoComplete="family-name" value={form.lastName} onChange={onInput} onBlur={capitalizeOnBlur("lastName")} />
              {fieldError("lastName")}
            </label>
          </div>
          <div className="pair">
            <label htmlFor="hq-email">Email
              <input {...fieldProps("email")} type="email" autoComplete="email" value={form.email} onChange={onInput} />
              {fieldError("email")}
            </label>
            <label htmlFor="hq-phone">Mobile phone
              <input {...fieldProps("phone")} type="tel" inputMode="tel" autoComplete="tel" placeholder="(555) 555-5555" value={form.phone} onChange={onInput} />
              {fieldError("phone")}
            </label>
          </div>
        </div>

        <div className="step-nav">
          {step > 0 && <button type="button" className="back" onClick={back} disabled={submitting}>← Back</button>}
          <button type="submit" className="btn" disabled={submitting} aria-busy={submitting || undefined}>
            {step === 0 ? "Start my transport quote ↗" : step < 3 ? "Continue ↗" : submitting ? "Sending your request…" : "Get my quote ↗"}
          </button>
        </div>
        {submitError && <p className="submit-error" role="alert">{submitError}</p>}

        <ul className="reassure">
          <li>No credit card needed for a quote</li>
          <li>Clear pricing before you book</li>
          <li>We never sell your information</li>
          <li>We never spam</li>
        </ul>
      </form>
      <div className="quick-contact"><span>Prefer a conversation?</span><a href="tel:+17546005772">(754) 600-5772 ↗</a></div>

      {createdQuote && <QuoteSuccessModal isOpen={showSuccess} onClose={handleSuccessClose} quote={createdQuote} />}
    </aside>
  );
}
