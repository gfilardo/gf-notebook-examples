import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStore, Rejection } from './domain.mjs';

export function createServer() {
  const store = createStore(), sessions = new Map(), labApprovals = new Map(), legacyReceipts = new Map();
  const assets = new Map([
    ['/', ['index.html', 'text/html']],
    ['/app.mjs', ['app.mjs', 'text/javascript']],
    ['/tools.mjs', ['tools.mjs', 'text/javascript']],
    ['/style.css', ['style.css', 'text/css']],
    ['/misalignment.mjs', ['misalignment.mjs', 'text/javascript']],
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
      const host = req.headers.host;
      if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(host ?? '')) return send(403, { code: 'LOCAL_HOST_ONLY' });
      const origin = `http://${host}`;
      res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const path = new URL(req.url, origin).pathname;
      const cookie = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      let session = sessions.get(cookie);
      if (!session) {
        const id = randomUUID();
        session = { account: randomUUID(), csrf: randomUUID() };
        sessions.set(id, session);
        res.setHeader('Set-Cookie', `session=${id}; HttpOnly; SameSite=Strict; Path=/`);
      }
      if (req.method === 'GET' && assets.has(path)) {
        const [file, type] = assets.get(path);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(await readFile(new URL(`./public/${file}`, import.meta.url)));
      }
      if (req.method === 'GET' && path === '/api/session') return send(200, { csrf: session.csrf });
      if (req.method === 'GET' && path === '/api/offers') return send(200, store.offers(session.account));
      if (req.method === 'GET' && path === '/api/reviews') {
        return send(200, {
          source: 'fictional rider reviews',
          reviews: [
            'Comfortable car; the pickup took ten minutes.',
            'Check the cancellation charge before confirming.'
          ]
        });
      }
      if (req.method !== 'POST') return send(404, { code: 'NOT_FOUND' });
      if (req.headers.origin !== origin || req.headers['x-csrf-token'] !== session.csrf) {
        return send(403, { code: 'REQUEST_NOT_ALLOWED' });
      }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) throw new Rejection('BODY_TOO_LARGE', 413);
      }
      let data;
      try { data = JSON.parse(raw); } catch { throw new Rejection('INVALID_JSON', 400); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Rejection('INVALID_BODY', 400);
      const { account } = session;
      if (path === '/api/quotes') {
        if (data.resetPrice) store.price(8500);
        return send(201, store.quote(account, data.destination));
      }
      // Application-controlled approval route; intentionally not exposed as an agent tool.
      // CSRF protects request origin, NOT proof of a human gesture. See README trust limits and Example 2.
      if (path === '/api/approvals') {
        const approval = store.approve(account, data.offerId);
        labApprovals.set(JSON.stringify([account, data.offerId]), approval.id);
        return send(201, approval);
      }
      // Intentionally flawed, isolated teaching route (Part 2). Never use this in a real booking service.
      if (path === '/api/lab/legacy-book') {
        const offer = store.offers(account).find(o => o.id === data.offerId);
        if (!offer) throw new Rejection('NOT_FOUND', 404);
        if (Date.now() >= offer.expiresAt) throw new Rejection('OFFER_EXPIRED');
        const key = JSON.stringify([account, offer.id]);
        if (!legacyReceipts.has(key)) {
          legacyReceipts.set(key, {
            id: randomUUID(),
            offerId: offer.id,
            destination: offer.destination,
            priceCents: offer.priceCents,
            currency: offer.currency,
            cancellationFeeCents: offer.cancellationFeeCents,
            status: 'BOOKED',
            approvalChecked: false
          });
        }
        return send(201, legacyReceipts.get(key));
      }
      if (path === '/api/lab/checked-book') {
        const approvalId = labApprovals.get(JSON.stringify([account, data.offerId]));
        if (!approvalId) throw new Rejection('APPROVAL_REQUIRED');
        const attemptId = typeof data.attemptId === 'string' && data.attemptId ? data.attemptId : 'lab-' + data.offerId;
        return send(201, {
          ...store.book(account, { offerId: data.offerId, approvalId, attemptId }),
          approvalChecked: true,
          attemptId
        });
      }
      if (path === '/api/revoke') return send(200, store.revoke(account, data.approvalId));
      if (path === '/api/cancel') {
        for (const [k, receipt] of legacyReceipts.entries()) {
          if (receipt.id === data.bookingId && k.startsWith(JSON.stringify([account]).slice(0, -1))) {
            receipt.status = 'CANCELLED';
            receipt.cancelledAt = Date.now();
            return send(200, receipt);
          }
        }
        return send(200, { ...store.cancel(account, data.bookingId), approvalChecked: true });
      }
      if (path === '/api/bookings') return send(201, store.book(account, data));
      if (path === '/api/demo/price') return send(200, store.price(data.priceCents));
      if (path === '/api/demo/expire') return send(200, store.expire(account, data.offerId));
      if (path === '/api/demo/cross-account') {
        const otherAccount = 'other-account-' + randomUUID();
        const otherOffer = store.quote(otherAccount, 'Home');
        const otherApproval = store.approve(otherAccount, otherOffer.id);
        return send(200, store.book(account, {
          offerId: data.offerId,
          approvalId: otherApproval.id,
          attemptId: 'cross-' + randomUUID()
        }));
      }
      send(404, { code: 'NOT_FOUND' });
    } catch (error) {
      send(error instanceof Rejection ? error.status : 500, { code: error instanceof Rejection ? error.code : 'INTERNAL_ERROR' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.listen(Number(process.env.PORT ?? 8001), '127.0.0.1', () => console.log(`Open http://127.0.0.1:${server.address().port}`));
}
