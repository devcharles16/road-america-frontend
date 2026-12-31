// POST /api/journey/events
//
// Analytics beacons from the quote confirmation screen. Body (JSON, sent as
// text/plain by navigator.sendBeacon so no CORS preflight is needed):
//   { statusToken, events: [{ event, id, detail }] }   (at most 10 events)
//
// Authorized by the same status token as the screen's status checks, so a
// browser can only add events to its own quote's journey. Only browser
// events from the catalogue (utils/journeyEvents.js) are accepted, with
// allow-listed details. Always answers 204: analytics never produces an
// error the customer could see, and the response reveals nothing.
import express from 'express';
import { verifyStatusToken } from '../utils/quoteStatusToken.js';
import { BROWSER_EVENTS, deviceClass, recordJourneyEvent } from '../utils/journeyEvents.js';
import { journeyEventLimiter } from '../middleware/rateLimit.js';

const router = express.Router();
const MAX_EVENTS = 10;
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

function parseBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string' && req.body.length <= 8192) {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  return null;
}

router.post('/events', journeyEventLimiter, express.text({ type: ['text/plain', 'application/json'], limit: '8kb' }), (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const body = parseBody(req);
    const token = verifyStatusToken(body?.statusToken);
    // An expired token still identifies the browser's own quote (its signature
    // is valid); late "page closed" beacons after two hours are still kept.
    const referenceId = token.valid || token.reason === 'expired' ? token.referenceId : null;
    if (!referenceId || !Array.isArray(body?.events)) return res.status(204).end();

    const device = deviceClass(req.get('user-agent'));
    for (const e of body.events.slice(0, MAX_EVENTS)) {
      if (!e || !BROWSER_EVENTS.includes(e.event) || !ID_RE.test(String(e.id || ''))) continue;
      const pkg = e.detail?.package;
      void recordJourneyEvent(referenceId, e.event, {
        source: 'browser',
        channel: e.event === 'book_clicked' || e.event === 'continue_clicked' ? 'web' : null,
        pkg,
        device,
        detail: e.detail,
        dedupeSuffix: e.id,
      });
    }
  } catch (err) {
    console.warn('[journey] beacon ignored:', String(err?.message || err).slice(0, 120));
  }
  return res.status(204).end();
});

export default router;
