import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from './domain.mjs';
import { createServer } from './server.mjs';
import { createTools, registerTools } from './public/tools.mjs';

const setup = () => {
  let time = 0;
  const store = createStore({ now: () => time });
  const offer = store.quote('alice', 'Home');
  const approval = store.approve('alice', offer.id);
  return { store, offer, approval, input: { offerId: offer.id, approvalId: approval.id, attemptId: 'one' }, advance: () => { time = 120001; } };
};

test('booking commits once, including concurrent callback retries and retries after expiry', async () => {
  const x = setup();
  const results = await Promise.all(Array.from({ length: 10 }, () => Promise.resolve().then(() => x.store.book('alice', x.input))));
  assert.equal(new Set(results.map(r => r.id)).size, 1);
  x.advance();
  assert.equal(x.store.book('alice', x.input).id, results[0].id);
  assert.throws(() => x.store.book('alice', { ...x.input, offerId: 'different' }), /ATTEMPT_REUSED/);
  assert.throws(() => x.store.book('alice', { ...x.input, attemptId: 'second' }), /OFFER_EXPIRED/);
});

test('server rejects fabricated approval, cross-account use, changed price, expiry, revocation and mismatched offer', () => {
  let x = setup();
  assert.throws(() => x.store.book('alice', { ...x.input, approvalId: 'true', consent: true }), /NOT_FOUND/);
  assert.throws(() => x.store.book('bob', x.input), /NOT_FOUND/);
  x.store.price(9500); assert.throws(() => x.store.book('alice', x.input), /PRICE_CHANGED/);
  x = setup(); x.advance(); assert.throws(() => x.store.book('alice', x.input), /OFFER_EXPIRED/);
  x = setup(); x.store.revoke('alice', x.approval.id); assert.throws(() => x.store.book('alice', x.input), /APPROVAL_REVOKED/);
  x = setup(); const other = x.store.quote('alice', 'Office');
  assert.throws(() => x.store.book('alice', { ...x.input, offerId: other.id }), /APPROVAL_MISMATCH/);
});

test('approval cannot authorize a second distinct booking; pre-commit revocation and post-commit cancellation work cleanly', () => {
  const x = setup();
  const booking = x.store.book('alice', x.input);
  assert.throws(() => x.store.book('alice', { ...x.input, attemptId: 'two' }), /APPROVAL_ALREADY_USED/);
  const cancelled = x.store.cancel('alice', booking.id);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.cancellationFeeCents, 1200);
  const y = setup();
  y.store.expire('alice', y.offer.id);
  assert.throws(() => y.store.book('alice', { ...y.input, attemptId: 'after-expire' }), /OFFER_EXPIRED/);
});

test('quotes are copied and cannot be altered by callers', () => {
  const x = setup(); x.offer.priceCents = 1;
  assert.equal(x.store.book('alice', x.input).priceCents, 8500);
});

test('native registration and local harness use the same callbacks with honest annotations', async () => {
  const calls = [], registered = [];
  const tools = createTools(async (...args) => { calls.push(args); return { ok: true }; });
  assert.equal(await registerTools(undefined, tools), false);
  assert.equal(await registerTools({ registerTool: t => registered.push(t) }, tools), true);
  assert.equal(registered.length, 4);
  const quote = registered.find(t => t.name === 'quote_ride');
  assert.equal(quote.annotations.readOnlyHint, false);
  assert.equal(registered.find(t => t.name === 'book_ride').annotations.consequentialHint, true);
  assert.equal(registered.find(t => t.name === 'read_rider_reviews').annotations.untrustedContentHint, true);
  assert.equal(registered.find(t => t.name === 'list_ride_offers').annotations.readOnlyHint, true);
  assert.ok(!registered.some(t => /approve/.test(t.name)));
  await quote.execute({ destination: 'Home' });
  assert.deepEqual(calls[0], ['/api/quotes', { destination: 'Home' }]);
});

test('HTTP flow checks sessions and request origin; booking does not accept consent boolean', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const session = await fetch(origin + '/api/session');
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const { csrf } = await session.json();
  const post = (path, data, headers = {}) => fetch(origin + path, { method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf, ...headers }, body: JSON.stringify(data) });
  assert.equal((await post('/api/quotes', { destination: 'Home' }, { origin: 'http://evil.example' })).status, 403);
  const offer = await (await post('/api/quotes', { destination: 'Home' })).json();
  assert.equal(offer.cancellationFeeCents, 1200);
  const denied = await post('/api/bookings', { offerId: offer.id, consent: true, attemptId: 'fake' });
  assert.equal(denied.status, 404);
  const approval = await (await post('/api/approvals', { offerId: offer.id })).json();
  const input = { offerId: offer.id, approvalId: approval.id, attemptId: 'http-one' };
  const booking = await (await post('/api/bookings', input)).json();
  assert.equal(booking.status, 'BOOKED');
  assert.deepEqual(await (await post('/api/bookings', input)).json(), booking);
  const freshSession = await fetch(origin + '/api/session');
  const otherCookie = freshSession.headers.get('set-cookie').split(';')[0];
  const otherCsrf = (await freshSession.json()).csrf;
  assert.equal((await post('/api/bookings', input, { cookie: otherCookie, 'x-csrf-token': otherCsrf })).status, 404);
  for (const path of ['/', '/app.mjs', '/tools.mjs', '/style.css', '/misalignment.mjs', '/lab-ui.mjs']) assert.equal((await fetch(origin + path)).status, 200);
});
