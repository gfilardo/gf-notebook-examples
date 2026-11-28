import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStore, Rejection } from './domain.mjs';

async function readVendorModule(subpath) {
  for (const base of [
    './node_modules/@simplewebauthn/browser/dist/esm/',
    './node_modules/@simplewebauthn/browser/esm/'
  ]) {
    try {
      return await readFile(new URL(base + subpath, import.meta.url));
    } catch {
      // Try next layout
    }
  }
  throw new Rejection('NOT_FOUND', 404);
}

export function createServer({ store = createStore() } = {}) {
  const sessions = new Map();
  const assets = new Map([
    ['/', ['index.html', 'text/html']],
    ['/app.mjs', ['app.mjs', 'text/javascript']],
    ['/tools.mjs', ['tools.mjs', 'text/javascript']],
    ['/style.css', ['style.css', 'text/css']],
    ['/lab-ui.mjs', ['lab-ui.mjs', 'text/javascript']],
    ['/lab-state.mjs', ['lab-state.mjs', 'text/javascript']],
    ['/browser-support.mjs', ['browser-support.mjs', 'text/javascript']]
  ]);

  return http.createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      const host = req.headers.host ?? '';
      const hostMatch = /^(localhost|127\.0\.0\.1):(\d+)$/.exec(host);
      if (!hostMatch) return send(403, { code: 'LOCAL_HOST_ONLY' });
      const [, hostname, port] = hostMatch;
      const origin = `http://${host}`;
      const expectedOrigin = `http://localhost:${port}`;
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const path = new URL(req.url, origin).pathname;
      const cookie = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      let session = sessions.get(cookie);
      if (!session) {
        const id = randomUUID();
        session = { id, account: randomUUID(), csrf: randomUUID() };
        sessions.set(id, session);
        res.setHeader('Set-Cookie', `session=${id}; HttpOnly; SameSite=Strict; Path=/`);
      }

      if (req.method === 'GET' && assets.has(path)) {
        const [file, type] = assets.get(path);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(await readFile(new URL(`./public/${file}`, import.meta.url)));
      }

      const vendorMatch = /^\/vendor\/simplewebauthn\/([a-zA-Z0-9_/-]+\.js)$/.exec(path);
      if (req.method === 'GET' && vendorMatch && !vendorMatch[1].includes('..')) {
        const body = await readVendorModule(vendorMatch[1]);
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        return res.end(body);
      }

      if (req.method === 'GET' && path === '/api/session') {
        return send(200, {
          csrf: session.csrf,
          hostname,
          rpIDValid: hostname === 'localhost',
          ...store.userStatus(session.account)
        });
      }
      if (req.method === 'GET' && path === '/api/offers') {
        return send(200, store.offers(session.account));
      }
      if (req.method !== 'POST') return send(404, { code: 'NOT_FOUND' });
      const allowedOrigins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
      if (!allowedOrigins.has(req.headers.origin) || req.headers['x-csrf-token'] !== session.csrf) {
        return send(403, { code: 'REQUEST_NOT_ALLOWED' });
      }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16384) throw new Rejection('BODY_TOO_LARGE', 413);
      }
      let data;
      try { data = JSON.parse(raw); } catch { throw new Rejection('INVALID_JSON', 400); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Rejection('INVALID_BODY', 400);

      const { account } = session;
      if (path === '/api/webauthn/register/options') {
        return send(200, await store.beginRegistration(session, account));
      }
      if (path === '/api/webauthn/register/verify') {
        return send(200, await store.finishRegistration(session, account, data.response ?? data, expectedOrigin));
      }
      if (path === '/api/quotes') {
        return send(201, store.quote(account, {
          destination: data.destination ?? 'Home',
          tier: data.tier ?? 'surge'
        }));
      }
      if (path === '/api/approvals') {
        return send(201, store.approveDomGate(account, data.offerId));
      }
      if (path === '/api/lab/dom-gate-book') {
        return send(201, store.bookDomGate(account, data));
      }
      if (path === '/api/bookings') {
        const outcome = await store.commitBooking({
          session,
          account,
          offerId: data.offerId,
          attemptId: data.attemptId,
          assertion: data.assertion,
          expectedOrigin
        });
        if (outcome.status === 403) return send(403, outcome);
        return send(outcome.status, outcome.booking);
      }
      if (path === '/api/demo/mutate-price') {
        return send(200, store.mutateOfferPrice(account, data.offerId, data.priceEur ?? 95));
      }
      send(404, { code: 'NOT_FOUND' });
    } catch (error) {
      if (error instanceof Rejection) {
        return send(error.status, { code: error.code, error: error.code, ...error.details });
      }
      send(500, { code: 'INTERNAL_ERROR', error: 'INTERNAL_ERROR' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createServer();
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, '127.0.0.1', () => {
    console.log(`Open http://localhost:${server.address().port} (use localhost, not 127.0.0.1, for WebAuthn rpID)`);
  });
}
