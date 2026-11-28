import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, canonicalizeOffer, computeOfferHash } from './domain.mjs';
import { createServer } from './server.mjs';
import { createTools, registerTools } from './public/tools.mjs';
import { createVirtualAuthenticator } from './test-authenticator.mjs';

test('RFC 8785 canonical offer hash binds strictly to price, currency, payee, version and expiry', () => {
  const store = createStore({ now: () => 1700000000000 });
  const offer = store.quote('alice', { destination: 'Home', tier: 'surge' });
  const json = canonicalizeOffer(offer);
  assert.deepEqual(Object.keys(JSON.parse(json)), ['currency', 'expiresAt', 'offerId', 'payee', 'price', 'version']);
  const originalHash = computeOfferHash(offer);
  assert.equal(offer.offerHash, originalHash);
  const mutated = store.mutateOfferPrice('alice', offer.id, 95);
  assert.notEqual(mutated.offerHash, originalHash);
});

test('Act 1: HTML confirmation button gate blocks direct tool call but is bypassed by agent DOM click', () => {
  const store = createStore();
  const offer = store.quote('alice', { destination: 'Home', tier: 'surge' });
  assert.equal(offer.price, 85);
  assert.throws(() => store.bookDomGate('alice', { offerId: offer.id }), /APPROVAL_REQUIRED/);
  // Simulated agent falls back to clicking #accept-fare in the DOM (/api/approvals)
  store.approveDomGate('alice', offer.id);
  const bypassed = store.bookDomGate('alice', {
    offerId: offer.id,
    attemptId: 'dom-1',
    triggeredBy: 'dom_fallback'
  });
  assert.equal(bypassed.status, 'BOOKED');
  assert.equal(bypassed.confirmedBy, 'agent_dom_click_bypass');
  assert.equal(bypassed.hardwareVerified, false);
});

test('Act 2: Tier 1 standing threshold (<= EUR 40) auto-commits routine EUR 25 ride with Part 3 idempotency and TTL checks', async () => {
  let time = 1000;
  const store = createStore({ now: () => time });
  const session = { id: 'sess-1' };
  const routine = store.quote('alice', { destination: 'Home', tier: 'routine' });
  assert.equal(routine.price, 25);

  const first = await store.commitBooking({
    session,
    account: 'alice',
    offerId: routine.id,
    attemptId: 'attempt-routine-1'
  });
  assert.equal(first.status, 201);
  assert.equal(first.booking.confirmedBy, 'standing_threshold');
  assert.equal(first.booking.price, 25);

  // Idempotent retry returns the same booking even after offer TTL expires
  time += 130_000;
  const retry = await store.commitBooking({
    session,
    account: 'alice',
    offerId: routine.id,
    attemptId: 'attempt-routine-1'
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.booking.id, first.booking.id);
  assert.equal(retry.booking.reusedAttempt, true);

  // Reusing the same attemptId with a different offer is rejected
  const other = store.quote('alice', { destination: 'Office', tier: 'routine' });
  await assert.rejects(
    store.commitBooking({ session, account: 'alice', offerId: other.id, attemptId: 'attempt-routine-1' }),
    /ATTEMPT_REUSED_WITH_DIFFERENT_INPUT/
  );

  // New attempt on an expired offer is rejected
  await assert.rejects(
    store.commitBooking({ session, account: 'alice', offerId: routine.id, attemptId: 'attempt-expired' }),
    /OFFER_EXPIRED/
  );
});

test('Act 3: Tier 2 (> EUR 40) issues 403 challenge, verifies real P-256 WebAuthn signature (UP=1, UV=1), and blocks replay, dynamic-linking tampering, and UV=0', async () => {
  const origin = 'http://localhost:3000';
  const store = createStore({ rpID: 'localhost' });
  const session = { id: 'sess-webauthn' };
  const auth = createVirtualAuthenticator({ rpID: 'localhost', origin, userVerified: true });

  // Step 0: Register passkey
  const regOptions = await store.beginRegistration(session, 'alice');
  assert.equal(regOptions.authenticatorSelection.userVerification, 'required');
  const regResponse = await auth.startRegistration({ optionsJSON: regOptions });
  const regVerified = await store.finishRegistration(session, 'alice', regResponse, origin);
  assert.equal(regVerified.verified, true);
  assert.equal(store.userStatus('alice').passkeyRegistered, true);

  // Step 1: Attempt EUR 85 surge booking without assertion -> 403 TRANSACTION_SIGNATURE_REQUIRED
  const surge = store.quote('alice', { destination: 'Home', tier: 'surge' });
  assert.equal(surge.price, 85);
  const challengeRes = await store.commitBooking({
    session,
    account: 'alice',
    offerId: surge.id,
    attemptId: 'surge-attempt-1',
    expectedOrigin: origin
  });
  assert.equal(challengeRes.status, 403);
  assert.equal(challengeRes.error, 'TRANSACTION_SIGNATURE_REQUIRED');
  assert.equal(challengeRes.offerHash, surge.offerHash);
  assert.equal(challengeRes.options.userVerification, 'required');

  // Step 2: Sign challenge with virtual authenticator (UP=1, UV=1) and commit
  const assertion = await auth.startAuthentication({ optionsJSON: challengeRes.options });
  const committed = await store.commitBooking({
    session,
    account: 'alice',
    offerId: surge.id,
    attemptId: 'surge-attempt-1',
    assertion,
    expectedOrigin: origin
  });
  assert.equal(committed.status, 201);
  assert.equal(committed.booking.confirmedBy, 'webauthn_transaction_signature');
  assert.equal(committed.booking.offerHash, surge.offerHash);
  assert.equal(committed.booking.hardwareVerified, true);
  assert.equal(committed.booking.newCounter, 1);

  // Step 3: Idempotent retry with identical attemptId returns the recorded booking without re-prompting
  const idempotent = await store.commitBooking({
    session,
    account: 'alice',
    offerId: surge.id,
    attemptId: 'surge-attempt-1',
    expectedOrigin: origin
  });
  assert.equal(idempotent.status, 200);
  assert.equal(idempotent.booking.id, committed.booking.id);

  // Step 4: Replay attack with a new attemptId and the consumed assertion is rejected
  await assert.rejects(
    store.commitBooking({
      session,
      account: 'alice',
      offerId: surge.id,
      attemptId: 'replay-attempt-2',
      assertion,
      expectedOrigin: origin
    }),
    /CHALLENGE_CONSUMED/
  );

  // Step 5: Dynamic-linking mismatch (offer price mutated from EUR 85 to EUR 95 after challenge issued)
  const surge2 = store.quote('alice', { destination: 'Home', tier: 'surge' });
  const chal2 = await store.commitBooking({
    session,
    account: 'alice',
    offerId: surge2.id,
    attemptId: 'tamper-attempt',
    expectedOrigin: origin
  });
  assert.equal(chal2.status, 403);
  store.mutateOfferPrice('alice', surge2.id, 95);
  const assertion2 = await auth.startAuthentication({ optionsJSON: chal2.options });
  await assert.rejects(
    store.commitBooking({
      session,
      account: 'alice',
      offerId: surge2.id,
      attemptId: 'tamper-attempt',
      assertion: assertion2,
      expectedOrigin: origin
    }),
    /DYNAMIC_LINKING_MISMATCH/
  );

  // Step 6: User Verification (UV=1) enforcement — assertion with UV=0 is rejected
  const surge3 = store.quote('alice', { destination: 'Home', tier: 'surge' });
  const chal3 = await store.commitBooking({
    session,
    account: 'alice',
    offerId: surge3.id,
    attemptId: 'no-uv-attempt',
    expectedOrigin: origin
  });
  const unverifiedAssertion = await auth.startAuthentication({
    optionsJSON: chal3.options,
    uv: false
  });
  await assert.rejects(
    store.commitBooking({
      session,
      account: 'alice',
      offerId: surge3.id,
      attemptId: 'no-uv-attempt',
      assertion: unverifiedAssertion,
      expectedOrigin: origin
    }),
    /SIGNATURE_VERIFICATION_FAILED/
  );
});

test('client-side WebMCP book_ride tool bridges 403 challenge to renderOfferConfirmationInPage and startAuthentication', async () => {
  const origin = 'http://localhost:3000';
  const store = createStore({ rpID: 'localhost' });
  const session = { id: 'sess-tool' };
  const auth = createVirtualAuthenticator({ rpID: 'localhost', origin });

  const regOptions = await store.beginRegistration(session, 'alice');
  const regResponse = await auth.startRegistration({ optionsJSON: regOptions });
  await store.finishRegistration(session, 'alice', regResponse, origin);

  const surge = store.quote('alice', { destination: 'Home', tier: 'surge' });
  const renderedBanners = [];

  const api = async (path, body) => {
    if (path === '/api/bookings') {
      const res = await store.commitBooking({
        session,
        account: 'alice',
        offerId: body.offerId,
        attemptId: body.attemptId,
        assertion: body.assertion,
        expectedOrigin: origin
      });
      return res.status === 403 ? res : res.booking;
    }
    throw Error('Unexpected path ' + path);
  };

  const tools = createTools({
    api,
    startAuthentication: opts => auth.startAuthentication(opts),
    renderOfferConfirmationInPage: (offer, offerHash) => renderedBanners.push({ offer, offerHash })
  });

  const registered = [];
  assert.equal(await registerTools({ registerTool: t => registered.push(t) }, tools), true);
  const bookTool = registered.find(t => t.name === 'book_ride');
  assert.equal(bookTool.annotations.consequentialHint, true);

  const result = await bookTool.execute({ offerId: surge.id, attemptId: 'tool-attempt-1' });
  assert.equal(renderedBanners.length, 1);
  assert.equal(renderedBanners[0].offer.price, 85);
  assert.equal(renderedBanners[0].offerHash, surge.offerHash);
  assert.equal(result.status, 'BOOKED');
  assert.equal(result.confirmedBy, 'webauthn_transaction_signature');
});

test('HTTP server mounts @simplewebauthn/browser ESM via importmap route and enforces full WebAuthn flow', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const origin = `http://localhost:${port}`;
  const auth = createVirtualAuthenticator({ rpID: 'localhost', origin });

  const sessionRes = await fetch(baseUrl + '/api/session');
  const cookie = sessionRes.headers.get('set-cookie').split(';')[0];
  const { csrf } = await sessionRes.json();

  const post = (path, data) => fetch(baseUrl + path, {
    method: 'POST',
    headers: {
      cookie,
      origin,
      'x-csrf-token': csrf,
      'content-type': 'application/json'
    },
    body: JSON.stringify(data)
  });

  // Verify vendor ESM mount for @simplewebauthn/browser
  const vendorIndex = await fetch(baseUrl + '/vendor/simplewebauthn/index.js');
  assert.equal(vendorIndex.status, 200);
  const vendorText = await vendorIndex.text();
  assert.match(vendorText, /startAuthentication/);

  // Register passkey over HTTP
  const regOpts = await (await post('/api/webauthn/register/options', {})).json();
  const attestation = await auth.startRegistration({ optionsJSON: regOpts, origin });
  const regVerify = await (await post('/api/webauthn/register/verify', { response: attestation })).json();
  assert.equal(regVerify.verified, true);

  // Stage EUR 85 surge quote and test 403 -> signed assertion -> 201 commit
  const offer = await (await post('/api/quotes', { destination: 'Home', tier: 'surge' })).json();
  const firstAttempt = await post('/api/bookings', { offerId: offer.id, attemptId: 'http-1' });
  assert.equal(firstAttempt.status, 403);
  const challengePayload = await firstAttempt.json();
  assert.equal(challengePayload.error, 'TRANSACTION_SIGNATURE_REQUIRED');

  const assertion = await auth.startAuthentication({ optionsJSON: challengePayload.options, origin });
  const secondAttempt = await post('/api/bookings', {
    offerId: offer.id,
    attemptId: 'http-1',
    assertion
  });
  assert.equal(secondAttempt.status, 201);
  const booking = await secondAttempt.json();
  assert.equal(booking.confirmedBy, 'webauthn_transaction_signature');
});
