// RA-01 Phase 2C: getCardHoldStatusesForQuoteNumbers (utils/hubspotTickets.js), the HubSpot batch
// search used by authorization reconciliation, against simulated HTTP responses. No network:
// fetch is replaced by a stub that records each request and replays scripted pages; the HubSpot
// token is a placeholder.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getCardHoldStatusesForQuoteNumbers, normalizeQuoteNumberForSearch } from '../hubspotTickets.js';

const realFetch = globalThis.fetch;
let requests = [];
let pages = []; // scripted responses, consumed in order: { status, body }
const ticket = (id, quoteNumber, hold = 'Authorized') => ({ id, properties: { quote_number: quoteNumber, customer_card_hold_status: hold } });
const page = (results, after) => ({ status: 200, body: { results, ...(after ? { paging: { next: { after } } } : {}) } });

beforeEach(() => {
  process.env.HUBSPOT_PRIVATE_APP_TOKEN = 'placeholder-token-test-only';
  requests = []; pages = [];
  globalThis.fetch = async (url, opts = {}) => {
    requests.push({ url: String(url), method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
    const next = pages.shift() || page([]);
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json' } });
  };
});
afterEach(() => { globalThis.fetch = realFetch; delete process.env.HUBSPOT_PRIVATE_APP_TOKEN; });

const searchedValues = () => requests.flatMap((r) => r.body.filterGroups[0].filters[0].values);

describe('getCardHoldStatusesForQuoteNumbers (HubSpot batch search)', () => {
  test('Road America references are sent lowercase with IN; results are keyed by the original reference', async () => {
    pages = [page([ticket('901', 'RA-100400')])];
    const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400', 'RA-100401']);
    assert.equal(requests.length, 1);
    const filter = requests[0].body.filterGroups[0].filters[0];
    assert.equal(filter.operator, 'IN');
    assert.equal(filter.propertyName, 'quote_number');
    assert.deepEqual(filter.values, ['ra-100400', 'ra-100401']);
    assert.deepEqual([...result.keys()], ['RA-100400', 'RA-100401'], 'original format preserved');
    assert.deepEqual(result.get('RA-100400'), [{ ticketId: '901', cardHoldStatus: 'Authorized' }]);
    assert.deepEqual(result.get('RA-100401'), [], 'missing ticket -> empty list');
  });

  for (const [name, returned] of [['uppercase', 'RA-100400'], ['lowercase', 'ra-100400'], ['mixed-case', 'Ra-100400'], ['surrounding spaces', ' RA-100400 ']]) {
    test(`${name} returned Quote Number matches the requested reference`, async () => {
      pages = [page([ticket('902', returned, 'Not Authorized')])];
      const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400']);
      assert.deepEqual(result.get('RA-100400'), [{ ticketId: '902', cardHoldStatus: 'Not Authorized' }]);
    });
  }

  test('two tickets differing only in capitalization are two tickets (exactly-one rule then refuses)', async () => {
    pages = [page([ticket('903', 'RA-100400'), ticket('904', 'ra-100400')])];
    const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400']);
    assert.deepEqual(result.get('RA-100400').map((t) => t.ticketId), ['903', '904']);
  });

  test('duplicates on separate result pages are both counted; the next page is requested with "after"', async () => {
    pages = [page([ticket('905', 'RA-100400')], 'cursor-2'), page([ticket('906', 'Ra-100400')])];
    const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400']);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.after, 'cursor-2');
    assert.deepEqual(result.get('RA-100400').map((t) => t.ticketId), ['905', '906']);
  });

  test('the same ticket repeated on a later page is counted once', async () => {
    pages = [page([ticket('907', 'RA-100400')], 'cursor-2'), page([ticket('907', 'RA-100400')])];
    const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400']);
    assert.deepEqual(result.get('RA-100400').map((t) => t.ticketId), ['907']);
  });

  test('tickets for references that were not requested are ignored', async () => {
    pages = [page([ticket('908', 'RA-999999'), ticket('909', ''), { id: '910', properties: {} }])];
    const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400']);
    assert.deepEqual(result.get('RA-100400'), []);
    assert.equal(result.size, 1);
  });

  test('ambiguous references (differing only in case or spaces) are not searched and map to null', async () => {
    pages = [page([ticket('911', 'ra-100400'), ticket('912', 'RA-100500')])];
    const result = await getCardHoldStatusesForQuoteNumbers(['RA-100400', 'ra-100400', ' RA-100400', 'RA-100500']);
    assert.deepEqual(searchedValues(), ['ra-100500'], 'only the unambiguous reference is searched');
    assert.equal(result.get('RA-100400'), null);
    assert.equal(result.get('ra-100400'), null);
    assert.equal(result.get(' RA-100400'), null);
    assert.deepEqual(result.get('RA-100500').map((t) => t.ticketId), ['912']);
  });

  test('a blank reference is ambiguous (null), never searched', async () => {
    const result = await getCardHoldStatusesForQuoteNumbers(['   ']);
    assert.equal(requests.length, 0);
    assert.equal(result.get('   '), null);
  });

  test('more than 50 references are searched in chunks, each lowercase', async () => {
    const refs = Array.from({ length: 51 }, (_, i) => `RA-${String(200000 + i)}`);
    const result = await getCardHoldStatusesForQuoteNumbers(refs);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].body.filterGroups[0].filters[0].values.length, 50);
    assert.ok(searchedValues().every((v) => v === v.toLowerCase()));
    assert.equal(result.size, 51);
  });

  for (const status of [429, 500, 503]) {
    test(`HubSpot API failure (HTTP ${status}) throws, so the caller changes nothing`, async () => {
      pages = [{ status, body: { message: 'error' } }];
      await assert.rejects(getCardHoldStatusesForQuoteNumbers(['RA-100400']), new RegExp(`HTTP ${status}`));
    });
  }

  test('a failure on a later page also throws (no partial result is returned)', async () => {
    pages = [page([ticket('913', 'RA-100400')], 'cursor-2'), { status: 502, body: {} }];
    await assert.rejects(getCardHoldStatusesForQuoteNumbers(['RA-100400']), /HTTP 502/);
  });

  test('normalizeQuoteNumberForSearch trims and lowercases only', () => {
    assert.equal(normalizeQuoteNumberForSearch(' RA-900317 '), 'ra-900317');
    assert.equal(normalizeQuoteNumberForSearch(null), '');
  });
});
