// Customer-journey analytics beacons from the quote confirmation screen to
// POST /api/journey/events (server/routes/journeyRouter.js).
//
// - Never throws and never waits: uses navigator.sendBeacon (or a keepalive
//   fetch), so events still arrive when the page is closing, and nothing the
//   customer does depends on them.
// - Sent as text/plain so the browser makes a simple cross-origin request.
// - Authorized by the quote's status token; the server derives the
//   pseudonymous journey id. No personal information is sent.
// - At most MAX_EVENTS per screen, so toggling tabs can't flood the endpoint.
export type JourneyEvent = {
  event: string;
  detail?: Record<string, string | number | boolean | undefined>;
};

const MAX_EVENTS = 40;

function newId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID().replace(/-/g, "");
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** `endpoint` is the full URL of POST /api/journey/events. */
export function createJourneyClient(statusToken: string | null | undefined, { endpoint }: { endpoint: string }) {
  let sent = 0;
  const onceSent = new Set<string>();

  function send(events: JourneyEvent[]) {
    if (!statusToken || events.length === 0) return;
    try {
      const body = JSON.stringify({ statusToken, events: events.map((e) => ({ event: e.event, id: newId(), detail: e.detail ?? {} })) });
      const nav = typeof navigator !== "undefined" ? navigator : undefined;
      if (nav && typeof nav.sendBeacon === "function") {
        const ok = nav.sendBeacon(endpoint, new Blob([body], { type: "text/plain;charset=UTF-8" }));
        if (ok) return;
      }
      if (typeof fetch === "function") {
        void fetch(endpoint, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain;charset=UTF-8" } }).catch(() => {});
      }
    } catch {
      /* analytics must never affect the page */
    }
  }

  return {
    /** Sends an event. `once` sends it at most once per screen (per `onceKey`, default the event name). */
    track(event: string, detail?: JourneyEvent["detail"], { once = false, onceKey }: { once?: boolean; onceKey?: string } = {}) {
      if (once) {
        const key = onceKey ?? event;
        if (onceSent.has(key)) return;
        onceSent.add(key);
      }
      if (sent >= MAX_EVENTS) return;
      sent += 1;
      send([{ event, detail }]);
    },
  };
}
