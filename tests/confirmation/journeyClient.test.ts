// Attribution capture and the journey beacon client. Run: npm run test:confirmation
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildAttribution } from "../../src/lib/attribution.ts";
import { createJourneyClient } from "../../src/lib/journey.ts";

test("attribution: UTM, landing path without query, external referrer host, click network name only", () => {
  const a = buildAttribution(
    "https://www.roadamericatransport.com/car-shipping-routes/florida?utm_source=google&utm_medium=cpc&utm_campaign=winter&gclid=SECRET123&email=a@b.c",
    "https://www.google.com/search?q=car+shipping",
    1000,
  );
  assert.deepEqual(a, {
    captured_at: 1000, utm_source: "google", utm_medium: "cpc", utm_campaign: "winter", click_id: "google",
    landing_path: "/car-shipping-routes/florida", referrer_host: "google.com",
  });
  assert.equal(JSON.stringify(a).includes("SECRET123"), false);
  assert.equal(JSON.stringify(a).includes("a@b.c"), false);
});

test("attribution: own-site referrer and direct visits have no referrer host", () => {
  assert.equal(buildAttribution("https://www.roadamericatransport.com/quote", "https://www.roadamericatransport.com/").referrer_host, undefined);
  const direct = buildAttribution("https://www.roadamericatransport.com/", "");
  assert.equal(direct.referrer_host, undefined);
  assert.equal(direct.landing_path, "/");
  assert.equal(buildAttribution("https://x.test/?fbclid=1", "").click_id, "meta");
  assert.equal(buildAttribution("https://x.test/?msclkid=1", "").click_id, "microsoft");
  assert.doesNotThrow(() => buildAttribution("not a url", "also not"));
});

type Sent = { url: string; body: string; type: string };
let sent: Sent[] = [];
beforeEach(() => {
  sent = [];
  Object.defineProperty(globalThis, "navigator", {
    value: {
      sendBeacon: (url: string, blob: Blob) => {
        void blob.text().then((body) => sent.push({ url, body, type: blob.type }));
        return true;
      },
    },
    configurable: true,
  });
});
const flush = () => new Promise((r) => setTimeout(r, 10));

test("beacons: text/plain to the journey endpoint with the status token and a unique id per event", async () => {
  const c = createJourneyClient("qs1.tok.sig", { endpoint: "https://api.test/api/journey/events" });
  c.track("page_left", { state: "in_progress", wait_bucket: "1-2m" });
  c.track("page_left", { state: "in_progress", wait_bucket: "2-3m" });
  await flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, "https://api.test/api/journey/events");
  assert.match(sent[0].type, /^text\/plain/);
  const [a, b] = sent.map((s) => JSON.parse(s.body));
  assert.equal(a.statusToken, "qs1.tok.sig");
  assert.equal(a.events[0].event, "page_left");
  assert.match(a.events[0].id, /^[A-Za-z0-9_-]{6,64}$/);
  assert.notEqual(a.events[0].id, b.events[0].id);
});

test("once events are sent once; a screen sends at most 40 events; no token sends nothing", async () => {
  const c = createJourneyClient("qs1.tok.sig", { endpoint: "https://api.test/e" });
  c.track("prices_viewed", {}, { once: true });
  c.track("prices_viewed", {}, { once: true });
  for (let i = 0; i < 60; i++) c.track("page_left");
  await flush();
  assert.equal(sent.filter((s) => s.body.includes("prices_viewed")).length, 1);
  assert.equal(sent.length, 40);
  sent = [];
  createJourneyClient(null, { endpoint: "https://api.test/e" }).track("page_left");
  await flush();
  assert.equal(sent.length, 0);
});

test("never throws, even when the browser's beacon API fails", () => {
  Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: () => { throw new Error("blocked"); } }, configurable: true });
  const c = createJourneyClient("qs1.tok.sig", { endpoint: "https://api.test/e" });
  assert.doesNotThrow(() => c.track("page_left"));
});
