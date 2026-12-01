import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  trackShipmentByRefAndEmail,
  type TransportRequest,
  type TransportStatus,
} from "../services/shipmentsService";

import { Check } from "lucide-react";
import {
  FileText,
  Tag,
  Clock,
  Package,
  UserCheck,
  Truck,
  CheckCircle2,
  XCircle,
  AlertCircle,
  HelpCircle,
} from "lucide-react";
import LoadingState from "../components/LoadingState";

type TrackingFormState = {
  referenceId: string;
  email: string;
};

type TrackingStep = {
  id: TransportStatus;
  label: string;
  description: string;
};

// Local extension so TrackingPage can safely read eta if it exists
// (without forcing you to update the shared TransportRequest type right now)
type TransportRequestWithEta = TransportRequest & {
  eta?: string | null;
};

const STATUS_OPTIONS: TransportStatus[] = [
  "Request Submitted",
  "Quoted",
  "Pending Booking",
  "Preparing for Carrier Assignment",
  "Carrier Assigned",
  "In Transit",
  "Delivered",
  "Canceled",
  "Expired",
];

const STATUS_STEPS: TrackingStep[] = [
  {
    id: "Request Submitted",
    label: "Request Submitted",
    description: "We received your transport request.",
  },
  {
    id: "Quoted",
    label: "Quoted",
    description: "Your transport quote has been prepared.",
  },
  {
    id: "Pending Booking",
    label: "Pending Booking",
    description: "Awaiting booking confirmation and carrier assignment.",
  },
  {
    id: "Preparing for Carrier Assignment",
    label: "Preparing for Carrier Assignment",
    description: "Preparing your shipment details for carrier assignment.",
  },
  {
    id: "Carrier Assigned",
    label: "Carrier Assigned",
    description: "A vetted carrier has been assigned to your vehicle.",
  },
  {
    id: "In Transit",
    label: "In Transit",
    description: "Your vehicle is currently on the way to its destination.",
  },
  {
    id: "Delivered",
    label: "Delivered",
    description: "Your vehicle has been successfully delivered.",
  },
  {
    id: "Canceled",
    label: "Canceled",
    description: "This shipment was canceled.",
  },
  {
    id: "Expired",
    label: "Expired",
    description: "This quote or request has expired.",
  },
];

function normalizeStatus(s: string | null | undefined): TransportStatus {
  if (!s) return "Request Submitted";
  if (s === "Submitted") return "Request Submitted";
  if (s === "Driver Assigned") return "Carrier Assigned";
  if (s === "Cancelled") return "Canceled";
  return STATUS_OPTIONS.includes(s as TransportStatus)
    ? (s as TransportStatus)
    : "Request Submitted";
}

function getStepIndexForStatus(status: TransportStatus): number {
  const idx = STATUS_STEPS.findIndex((s) => s.id === status);
  return idx === -1 ? 0 : idx;
}

function getStepIcon(stepId: TransportStatus) {
  switch (stepId) {
    case "Request Submitted":
    case "Submitted":
      return FileText;
    case "Quoted":
      return Tag;
    case "Pending Booking":
      return Clock;
    case "Preparing for Carrier Assignment":
      return Package;
    case "Carrier Assigned":
    case "Driver Assigned":
      return UserCheck;
    case "In Transit":
      return Truck;
    case "Delivered":
      return CheckCircle2;
    case "Canceled":
    case "Cancelled":
      return XCircle;
    case "Expired":
      return AlertCircle;
    default:
      return HelpCircle;
  }
}

const TrackingPage = () => {
  const [searchParams] = useSearchParams();
  const [form, setForm] = useState<TrackingFormState>({
    referenceId: searchParams.get("referenceId") || "",
    email: searchParams.get("email") || "",
  });
  const [loading, setLoading] = useState(false);
  const [shipment, setShipment] = useState<TransportRequestWithEta | null>(null);
  const [error, setError] = useState<string | null>(null);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setShipment(null);

    try {
      const result = await trackShipmentByRefAndEmail(
        form.referenceId,
        form.email
      );

      if (!result) {
        setError(
          "We couldn't find a shipment with that Reference ID and email. Please double-check your details."
        );
      } else {
        setShipment(result as TransportRequestWithEta);
      }
    } catch (err) {
      console.error(err);
      setError("Something went wrong while fetching tracking details.");
    } finally {
      setLoading(false);
    }
  }

  const activeStepIndex =
    shipment != null
      ? getStepIndexForStatus(normalizeStatus(shipment.status))
      : 0;

  const currentStatus = shipment ? normalizeStatus(shipment.status) : "Request Submitted";

  // Canceled/Expired are alternative outcomes, not steps reached after
  // Delivered — rendering them in the same linear checklist as the
  // others would show every earlier step (including Delivered) as
  // "completed" on the way to a shipment that was never actually
  // delivered. normalizeStatus() already folds the legacy alias
  // ("Cancelled") into the canonical "Canceled" before this check runs.
  const outcomeStep =
    currentStatus === "Canceled" || currentStatus === "Expired"
      ? STATUS_STEPS.find((s) => s.id === currentStatus) ?? null
      : null;
  const OutcomeIcon = outcomeStep ? getStepIcon(outcomeStep.id) : null;

  return (
    <section className="bg-tracking-bg py-12 text-text-primary">
      <div className="mx-auto max-w-5xl px-4">
        <div className="mb-8">
          <p className="text-xs uppercase tracking-[0.2em] text-brand-redSoft">
            Track Shipment
          </p>
          <h1 className="mt-2 font-display text-3xl font-semibold">
            Track Your Vehicle Transport
          </h1>
          <p className="mt-2 text-sm text-text-primary">
            Enter your Road America Auto Transport reference ID and the email
            used on your quote so we can display the latest status of your
            shipment.
          </p>
        </div>

        <div className="grid gap-8 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          {/* Left: form */}
          <form
            onSubmit={handleSubmit}
            className="space-y-4 rounded-2xl bg-background-warm p-5 shadow-soft-card border border-[#172B3D]/10"
          >
            <div>
              <label className="block text-xs text-text-primary mb-1">
                Reference ID
              </label>
              <input
                type="text"
                name="referenceId"
                value={form.referenceId}
                onChange={handleChange}
                placeholder="e.g. RA-10234"
                className="w-full rounded-xl border border-[#172B3D]/15 bg-background-warm px-3 py-2 text-sm text-text-primary outline-none focus:border-brand-redSoft"
                required
              />
            </div>

            <div>
              <label className="block text-xs text-text-primary mb-1">Email</label>
              <input
                type="email"
                name="email"
                value={form.email}
                onChange={handleChange}
                placeholder="Email used with your quote request"
                className="w-full rounded-xl border border-[#172B3D]/15 bg-background-warm px-3 py-2 text-sm text-text-primary outline-none focus:border-brand-redSoft"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="mt-2 inline-flex items-center justify-center rounded-full bg-brand-red px-6 py-3 text-sm font-semibold text-white shadow-soft-card hover:bg-brand-redSoft disabled:opacity-60"
            >
              {loading ? "Checking..." : "Check Status"}
            </button>

            <p className="text-[11px] text-text-muted mt-2">
              Don’t see your status? Check that your reference ID and email match
              your quote email, or contact our team for help.
            </p>

            {error && <p className="mt-2 text-[11px] text-red-400">{error}</p>}
          </form>

          {/* Right: timeline */}
          <div className="rounded-2xl bg-background-warm p-5 shadow-soft-card border border-[#172B3D]/10">
            <h2 className="text-sm font-semibold mb-4">Shipment Status</h2>

            {!shipment && !loading && !error && (
              <p className="text-xs text-text-muted">
                Enter your reference ID and email to view your shipment’s
                progress from quote to delivery.
              </p>
            )}

            {loading && (
              <LoadingState message="Looking up your shipment..." />
            )}

            {shipment && (
              <>
                <div className="mb-4 flex items-center justify-between text-xs text-text-muted">
                  <div>
                    <p className="text-[11px] uppercase text-text-muted">
                      Current Status
                    </p>
                    <p className="text-sm font-semibold text-brand-redSoft">
                      {currentStatus}
                    </p>

                    {shipment.eta ? (
                      <p className="mt-1 text-[11px] text-text-muted">
                        ETA: {shipment.eta}
                      </p>
                    ) : null}
                  </div>

                  <div className="text-right">
                    <p className="text-[11px] uppercase text-text-muted">
                      Reference
                    </p>
                    <p className="text-xs font-mono">{shipment.referenceId}</p>
                    <p className="mt-1 text-[11px] text-text-muted">
                      {shipment.pickupCity}, {shipment.pickupState} →{" "}
                      {shipment.deliveryCity}, {shipment.deliveryState}
                    </p>
                  </div>
                </div>

                {outcomeStep && OutcomeIcon ? (
                  <div className="mt-4 flex items-start gap-4 rounded-xl border border-brand-red/30 bg-brand-red/5 p-4">
                    <span
                      className="relative z-10 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-brand-red/40 bg-brand-red/10 text-brand-redSoft"
                      aria-hidden="true"
                    >
                      <OutcomeIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-brand-redSoft">
                        {outcomeStep.label}
                      </p>
                      <p className="mt-1 text-[11px] text-text-muted">
                        {outcomeStep.description}
                      </p>
                    </div>
                  </div>
                ) : (
                  <ol
                    className="relative mt-4 space-y-5 pl-0
                      before:absolute before:left-[14px] before:top-0 before:bottom-0
                      before:w-px before:bg-[#172B3D]/15"
                  >
                    {/* Filled progress line */}
                    <span
                      className="absolute left-[14px] top-0 w-px bg-brand-red/40"
                      style={{
                        height: `${Math.max(activeStepIndex, 0) * 48 + 14}px`,
                      }}
                      aria-hidden="true"
                    />

                    {STATUS_STEPS.map((step, index) => {
                      const isActive = index === activeStepIndex;
                      const isCompleted = index < activeStepIndex;

                      const StepIcon = getStepIcon(step.id);

                      const bubbleClasses = [
                        "relative z-10 flex h-7 w-7 items-center justify-center rounded-full border",
                        isActive
                          ? "border-brand-red/60 bg-brand-red/20 text-brand-redSoft shadow-[0_0_18px_rgba(255,0,0,0.22)]"
                          : isCompleted
                            ? "border-brand-red/40 bg-brand-red/10 text-text-primary"
                            : "border-[#172B3D]/25 bg-brand-dark text-text-muted",
                      ].join(" ");

                      return (
                        <li key={step.id} className="flex items-start gap-4">
                          <span className={bubbleClasses} aria-hidden="true">
                            {isCompleted ? (
                              <Check className="h-4 w-4" />
                            ) : (
                              <StepIcon className="h-4 w-4" />
                            )}
                          </span>

                          <div className="min-w-0 pt-[1px]">
                            <p
                              className={[
                                "text-xs font-semibold",
                                isActive
                                  ? "text-brand-redSoft"
                                  : "text-text-primary",
                              ].join(" ")}
                            >
                              {step.label}
                            </p>
                            <p className="mt-1 text-[11px] text-text-muted">
                              {step.description}
                            </p>

                            {isActive && (
                              <span className="mt-2 inline-flex items-center rounded-full border border-brand-red/30 bg-brand-red/10 px-2 py-0.5 text-[10px] font-semibold text-brand-redSoft">
                                Current
                              </span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

export default TrackingPage;
