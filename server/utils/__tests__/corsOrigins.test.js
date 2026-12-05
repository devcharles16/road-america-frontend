// CORS allow-list: CORS_PREVIEW_ORIGIN accepts exactly one HTTPS origin, never widens
// access otherwise, and leaves production origins and FRONTEND_URL untouched.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cors from 'cors';
import {
  BASE_ALLOWED_ORIGINS,
  parsePreviewOrigin,
  buildAllowedOrigins,
  createCorsOptions,
} from '../corsOrigins.js';

const PREVIEW = 'https://deploy-preview-7--newroadamerica.netlify.app';
const PROD = ['https://roadamericatransport.com', 'https://www.roadamericatransport.com'];
const silent = { warn() {}, info() {} };
const recorder = () => {
  const lines = [];
  return { lines, warn: (m) => lines.push(['warn', m]), info: (m) => lines.push(['info', m]) };
};

describe('parsePreviewOrigin', () => {
  test('unset or blank means no preview origin and no error', () => {
    for (const v of [undefined, null, '', '   ']) {
      assert.deepEqual(parsePreviewOrigin(v), { origin: null, error: null });
    }
  });

  test('accepts one exact https origin (surrounding whitespace trimmed)', () => {
    assert.equal(parsePreviewOrigin(PREVIEW).origin, PREVIEW);
    assert.equal(parsePreviewOrigin(`  ${PREVIEW}\n`).origin, PREVIEW);
    assert.equal(parsePreviewOrigin('https://preview.example.com:8443').origin, 'https://preview.example.com:8443');
  });

  const rejected = {
    'comma list': `${PREVIEW},https://evil.example.com`,
    'comma list with space': `${PREVIEW}, https://evil.example.com`,
    'space-separated list': `${PREVIEW} https://evil.example.com`,
    'semicolon list': `${PREVIEW};https://evil.example.com`,
    'wildcard subdomain': 'https://*.netlify.app',
    'bare wildcard': '*',
    'wildcard in label': 'https://deploy-preview-*--newroadamerica.netlify.app',
    'http scheme': 'http://deploy-preview-7--newroadamerica.netlify.app',
    'no scheme': 'deploy-preview-7--newroadamerica.netlify.app',
    'other scheme': 'ftp://deploy-preview-7--newroadamerica.netlify.app',
    'trailing slash': `${PREVIEW}/`,
    'path': `${PREVIEW}/quote`,
    'query string': `${PREVIEW}?x=1`,
    'fragment': `${PREVIEW}#x`,
    'credentials': 'https://user:pass@deploy-preview-7--newroadamerica.netlify.app',
    'upper-case host': 'https://Deploy-Preview-7--NewRoadAmerica.netlify.app',
    'explicit default port': `${PREVIEW}:443`,
    'not a URL': 'not a url',
    'null origin string': 'null',
  };
  for (const [name, value] of Object.entries(rejected)) {
    test(`rejects ${name}`, () => {
      const r = parsePreviewOrigin(value);
      assert.equal(r.origin, null);
      assert.equal(typeof r.error, 'string');
    });
  }
});

describe('buildAllowedOrigins', () => {
  test('unset: identical to the previous list (base origins + FRONTEND_URL)', () => {
    assert.deepEqual(buildAllowedOrigins({}, silent), [...BASE_ALLOWED_ORIGINS]);
    assert.deepEqual(
      buildAllowedOrigins({ FRONTEND_URL: 'https://roadamericatransport.com' }, silent),
      [...BASE_ALLOWED_ORIGINS, 'https://roadamericatransport.com'],
    );
    assert.deepEqual(BASE_ALLOWED_ORIGINS, [
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:4173',
      ...PROD,
    ]);
  });

  test('FRONTEND_URL is kept exactly as before, alongside a valid preview', () => {
    const r = buildAllowedOrigins({ FRONTEND_URL: 'https://custom.example.com', CORS_PREVIEW_ORIGIN: PREVIEW }, silent);
    assert.deepEqual(r, [...BASE_ALLOWED_ORIGINS, 'https://custom.example.com', PREVIEW]);
  });

  test('invalid preview value is ignored with a warning and adds nothing', () => {
    const log = recorder();
    const r = buildAllowedOrigins({ CORS_PREVIEW_ORIGIN: 'https://*.netlify.app' }, log);
    assert.deepEqual(r, [...BASE_ALLOWED_ORIGINS]);
    assert.equal(log.lines.length, 1);
    assert.equal(log.lines[0][0], 'warn');
    assert.match(log.lines[0][1], /Ignoring CORS_PREVIEW_ORIGIN/);
  });

  test('valid preview is logged once at startup', () => {
    const log = recorder();
    buildAllowedOrigins({ CORS_PREVIEW_ORIGIN: PREVIEW }, log);
    assert.deepEqual(log.lines, [['info', `[CORS] Preview origin allowed: ${PREVIEW}`]]);
  });
});

// Real HTTP: the same `cors` middleware wiring as index.js, so preflight and response
// headers are what a browser would see.
async function startApp(env) {
  const app = express();
  const corsOptions = createCorsOptions(env, silent);
  app.use(cors(corsOptions));
  app.options(/.*/, cors(corsOptions));
  app.use(express.json());
  app.post('/api/quotes', (req, res) => res.status(201).json({ ok: true }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

const preflight = (base, origin) =>
  fetch(`${base}/api/quotes`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
const post = (base, origin) =>
  fetch(`${base}/api/quotes`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });

for (const [label, env] of [
  ['CORS_PREVIEW_ORIGIN unset', {}],
  ['CORS_PREVIEW_ORIGIN set to the preview', { CORS_PREVIEW_ORIGIN: PREVIEW }],
  ['CORS_PREVIEW_ORIGIN invalid (wildcard)', { CORS_PREVIEW_ORIGIN: 'https://*.netlify.app' }],
]) {
  describe(`HTTP CORS with ${label}`, () => {
    let ctx;
    before(async () => { ctx = await startApp({ FRONTEND_URL: 'https://roadamericatransport.com', ...env }); });
    after(() => new Promise((r) => ctx.server.close(r)));

    for (const origin of PROD) {
      test(`production origin allowed: ${origin}`, async () => {
        const p = await preflight(ctx.base, origin);
        assert.equal(p.status, 204);
        assert.equal(p.headers.get('access-control-allow-origin'), origin);
        assert.match(p.headers.get('access-control-allow-methods'), /POST/);
        const r = await post(ctx.base, origin);
        assert.equal(r.status, 201);
        assert.equal(r.headers.get('access-control-allow-origin'), origin);
      });
    }

    const previewAllowed = env.CORS_PREVIEW_ORIGIN === PREVIEW;
    test(`configured preview ${previewAllowed ? 'allowed' : 'rejected'}`, async () => {
      const p = await preflight(ctx.base, PREVIEW);
      assert.equal(p.headers.get('access-control-allow-origin'), previewAllowed ? PREVIEW : null);
    });

    const unrelated = [
      'https://evil.example.com',
      'https://deploy-preview-8--newroadamerica.netlify.app',
      'https://newroadamerica.netlify.app',
      'http://deploy-preview-7--newroadamerica.netlify.app',
      'https://deploy-preview-7--newroadamerica.netlify.app.evil.com',
      'https://evil.roadamericatransport.com',
      'null',
    ];
    for (const origin of unrelated) {
      test(`unrelated origin rejected: ${origin}`, async () => {
        const p = await preflight(ctx.base, origin);
        assert.equal(p.headers.get('access-control-allow-origin'), null);
        const r = await post(ctx.base, origin);
        assert.equal(r.headers.get('access-control-allow-origin'), null);
      });
    }
  });
}
