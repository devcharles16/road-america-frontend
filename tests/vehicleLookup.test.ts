// Vehicle make/model lookup tests. All NHTSA requests are mocked; no network is used.
// Run: npm run test:vehicles
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rankSuggestions } from "../src/services/vehicleSearch.ts";
import {
  getCatalogMakes,
  fetchNhtsaMakes,
  lookupModels,
  fetchNhtsaModels,
  clearVehicleLookupCache,
} from "../src/services/nhtsaService.ts";
import { US_MAKES, isKnownMakeOrAlias } from "../src/services/vehicleCatalog.ts";

type Row = { Make_ID: number; Make_Name: string; Model_ID: number; Model_Name: string };
const row = (Make_ID: number, Make_Name: string, Model_Name: string): Row => ({ Make_ID, Make_Name, Model_ID: 1, Model_Name });

/** Mock fetch: responses keyed by "makeId/year/type"; records every URL requested. */
function mockFetch(data: Record<string, Row[]>, opts: { fail?: "network" | "http" | "shape" } = {}) {
  const urls: string[] = [];
  const impl = async (url: string) => {
    urls.push(url);
    if (opts.fail === "network") throw new TypeError("Failed to fetch");
    if (opts.fail === "http") return { ok: false, status: 503, json: async () => ({}) };
    if (opts.fail === "shape") return { ok: true, status: 200, json: async () => ({ Message: "error" }) };
    const m = url.match(/makeId\/(\d+)\/modelyear\/(\d{4})\/vehicletype\/(\w+)/);
    assert.ok(m, `unexpected URL ${url}`);
    return { ok: true, status: 200, json: async () => ({ Results: data[`${m[1]}/${m[2]}/${m[3]}`] ?? [] }) };
  };
  return { impl, urls };
}

beforeEach(() => clearVehicleLookupCache());
const names = getCatalogMakes().map((m) => m.name);

// --- Search filtering -------------------------------------------------------------------

test('"f" shows only makes starting with F (screenshot bug)', () => {
  const result = rankSuggestions(getCatalogMakes(), "f");
  assert.deepEqual(result, ["FERRARI", "FIAT", "FISKER", "FORD"]);
  // Previously, substring matching showed ALFA ROMEO, AMERICAN LAFRANCE, ... for "f".
  assert.ok(!result.includes("ALFA ROMEO"));
});

test("search matches word starts and ignores punctuation, never mid-word", () => {
  const all = getCatalogMakes();
  assert.deepEqual(rankSuggestions(all, "rov"), ["LAND ROVER"]);
  assert.deepEqual(rankSuggestions(all, "benz"), ["MERCEDES-BENZ"]);
  assert.deepEqual(rankSuggestions(all, "o"), ["OLDSMOBILE"]); // not "LAND ROVER", "VOLVO", ...
  assert.deepEqual(rankSuggestions(all, "chevy"), ["CHEVROLET"]); // alias
  assert.deepEqual(rankSuggestions(all, "vw"), ["VOLKSWAGEN"]);
  assert.deepEqual(rankSuggestions(["F-150", "F-250", "ESCAPE", "EDGE"], "f150"), ["F-150"]);
  assert.deepEqual(rankSuggestions(["F-150", "TRANSIT", "TRANSIT CONNECT"], "connect"), ["TRANSIT CONNECT"]);
});

test("whole-name prefix ranks before word prefix; empty query lists everything", () => {
  assert.deepEqual(rankSuggestions(["GRAND CHEROKEE", "CHEROKEE", "COMPASS"], "che"), ["CHEROKEE", "GRAND CHEROKEE"]);
  assert.equal(rankSuggestions(["A", "B"], "  ").length, 2);
});

// --- Curated make suggestions (not restricted by year) ---------------------------------

test("representative current U.S. makes are offered; non-passenger builders are not", () => {
  for (const m of ["FORD", "CHEVROLET", "TOYOTA", "HONDA", "RAM", "TESLA", "JEEP", "GMC", "SUBARU", "HYUNDAI", "KIA", "RIVIAN"]) {
    assert.ok(names.includes(m), m);
  }
  // Trailer, bus and specialty truck builders from the old vPIC list are gone.
  for (const m of ["AMERICAN LAFRANCE", "AFFORDABLE TRAILERS", "BRADFORD BUILT", "PETERBILT"]) {
    assert.ok(!names.includes(m), m);
  }
  assert.ok(names.length < 80, `expected a short list, got ${names.length}`);
});

test("discontinued makes and Isuzu are offered (no year-based hiding)", () => {
  for (const m of ["PONTIAC", "SATURN", "OLDSMOBILE", "PLYMOUTH", "GEO", "HUMMER", "DATSUN", "DELOREAN", "MERCURY", "SCION", "ISUZU"]) {
    assert.ok(names.includes(m), m);
  }
  assert.equal(rankSuggestions(getCatalogMakes(), "pon")[0], "PONTIAC");
});

test("fetchNhtsaMakes stays compatible: full curated list", async () => {
  assert.deepEqual(await fetchNhtsaMakes(), names);
  assert.equal(names.length, US_MAKES.length);
});

test("catalog integrity: unique uppercase names, IDs and aliases", () => {
  const seen = new Set<string>();
  for (const m of US_MAKES) {
    assert.ok(!seen.has(m.name), `duplicate ${m.name}`);
    seen.add(m.name);
    assert.equal(m.name, m.name.toUpperCase());
    assert.ok(Number.isInteger(m.makeId) && m.makeId > 0, m.name);
    for (const a of m.aliases ?? []) assert.equal(a, a.toUpperCase(), `${m.name} alias ${a}`);
  }
});

test("exact brand/alias match (used to hide /quote-ab manual option)", () => {
  for (const t of ["CHEVROLET", "chevrolet", "  Chevy ", "vw", "AMC", "Mercedes-Benz", " isuzu"]) {
    assert.equal(isKnownMakeOrAlias(t), true, t);
  }
  for (const t of ["", "   ", "chev", "Shelby", "Mercedes Benz", "Freightliner"]) {
    assert.equal(isKnownMakeOrAlias(t), false, t);
  }
});

// --- Models by exact make ID and year --------------------------------------------------

test("models use exact make ID + year + car/truck/mpv, and drop other makes", async () => {
  const { impl, urls } = mockFetch({
    "460/2020/car": [row(460, "FORD", "Mustang"), row(460, "FORD", "Fusion")],
    "460/2020/truck": [row(460, "FORD", "F-150"), row(460, "FORD", "Ranger"), row(9999, "AFFORDABLE TRAILERS", "Hauler")],
    "460/2020/mpv": [row(460, "FORD", "Explorer"), row(460, "FORD", "Escape"), row(460, "FORD", "F-150")],
  });
  const r = await lookupModels("2020", "FORD", impl);
  assert.equal(r.status, "ok");
  assert.deepEqual(r.models, ["ESCAPE", "EXPLORER", "F-150", "FUSION", "MUSTANG", "RANGER"]);
  assert.equal(urls.length, 3);
  for (const u of urls) {
    assert.match(u, /^https:\/\/vpic\.nhtsa\.dot\.gov\/api\/vehicles\/GetModelsForMakeIdYear\/makeId\/460\/modelyear\/2020\/vehicletype\/(car|truck|mpv)\?format=json$/);
  }
});

test("commercial models returned by NHTSA are kept (Isuzu after 2008, Ford, Ram)", async () => {
  const { impl, urls } = mockFetch({
    "542/2020/truck": [row(542, "ISUZU", "NPR"), row(542, "ISUZU", "NQR"), row(542, "ISUZU", "FTR")],
    "460/2020/truck": [row(460, "FORD", "F-450"), row(460, "FORD", "F-550")],
    "496/2020/truck": [row(496, "RAM", "4500"), row(496, "RAM", "5500")],
  });
  assert.deepEqual((await lookupModels("2020", "ISUZU", impl)).models, ["FTR", "NPR", "NQR"]);
  assert.ok(urls.every((u) => u.includes("/makeId/542/modelyear/2020/")));
  assert.deepEqual((await lookupModels("2020", "FORD", impl)).models, ["F-450", "F-550"]);
  assert.deepEqual((await lookupModels("2020", "RAM", impl)).models, ["4500", "5500"]);
});

test("make value is matched case-insensitively (A/B page saves 'Toyota')", async () => {
  const { impl, urls } = mockFetch({ "448/2015/car": [row(448, "TOYOTA", "Camry"), row(448, "TOYOTA", "Scion tC")] });
  const r = await lookupModels("2015", "Toyota", impl);
  assert.deepEqual(r.models, ["CAMRY"]); // Scion models offered under SCION, not Toyota
  assert.ok(urls[0].includes("makeId/448/"));
});

test("Scion models come from Toyota's make ID, prefix removed", async () => {
  const { impl } = mockFetch({
    "448/2015/car": [row(448, "TOYOTA", "Camry"), row(448, "TOYOTA", "Scion tC"), row(448, "TOYOTA", "Scion FR-S")],
    "448/2015/mpv": [row(448, "TOYOTA", "Scion xB")],
  });
  assert.deepEqual((await lookupModels("2015", "SCION", impl)).models, ["FR-S", "TC", "XB"]);
});

test("older and discontinued makes return their models", async () => {
  const { impl, urls } = mockFetch({
    "536/2005/car": [row(536, "PONTIAC", "G6"), row(536, "PONTIAC", "GTO")],
    "536/2005/mpv": [row(536, "PONTIAC", "Aztek")],
    "13022/1982/car": [row(13022, "DELOREAN", "DMC-12")],
  });
  assert.deepEqual((await lookupModels("2005", "PONTIAC", impl)).models, ["AZTEK", "G6", "GTO"]);
  assert.deepEqual((await lookupModels("1982", "DELOREAN", impl)).models, ["DMC-12"]);
  assert.ok(urls.some((u) => u.includes("makeId/13022/modelyear/1982")));
});

test("year or make change requests the new combination (results cached per make+year)", async () => {
  const { impl, urls } = mockFetch({
    "474/2020/car": [row(474, "HONDA", "Civic")],
    "474/2010/car": [row(474, "HONDA", "Element")],
    "460/2010/truck": [row(460, "FORD", "F-150")],
  });
  assert.deepEqual((await lookupModels("2020", "HONDA", impl)).models, ["CIVIC"]);
  assert.deepEqual((await lookupModels("2010", "HONDA", impl)).models, ["ELEMENT"]);
  assert.deepEqual((await lookupModels("2010", "FORD", impl)).models, ["F-150"]);
  assert.equal(urls.length, 9);
  await lookupModels("2020", "HONDA", impl); // cached
  assert.equal(urls.length, 9);
});

test("manual make (not in catalog) makes no request and reports unknown_make", async () => {
  const { impl, urls } = mockFetch({});
  assert.deepEqual(await lookupModels("1967", "SHELBY", impl), { status: "unknown_make", models: [] });
  assert.deepEqual(await lookupModels("", "FORD", impl), { status: "empty", models: [] });
  assert.equal(urls.length, 0);
});

test("no models listed for that year reports empty", async () => {
  const { impl } = mockFetch({});
  assert.deepEqual(await lookupModels("2020", "FORD", impl), { status: "empty", models: [] });
});

// --- Lookup failures -------------------------------------------------------------------

for (const fail of ["network", "http", "shape"] as const) {
  test(`lookup failure (${fail}) reports error, is not cached, and recovers`, async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const bad = mockFetch({}, { fail });
      assert.deepEqual(await lookupModels("2020", "FORD", bad.impl), { status: "error", models: [] });
      const good = mockFetch({ "460/2020/truck": [row(460, "FORD", "F-150")] });
      assert.deepEqual(await lookupModels("2020", "FORD", good.impl), { status: "ok", models: ["F-150"] });
    } finally {
      console.error = origError;
    }
  });
}

test("fetchNhtsaModels (legacy API) uses global fetch and returns [] on failure", async () => {
  const origFetch = globalThis.fetch;
  const origError = console.error;
  console.error = () => {};
  try {
    globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
    assert.deepEqual(await fetchNhtsaModels("2020", "FORD"), []);
    const { impl } = mockFetch({ "460/2020/car": [row(460, "FORD", "Mustang")] });
    globalThis.fetch = impl as unknown as typeof fetch;
    assert.deepEqual(await fetchNhtsaModels("2020", "FORD"), ["MUSTANG"]);
  } finally {
    globalThis.fetch = origFetch;
    console.error = origError;
  }
});
