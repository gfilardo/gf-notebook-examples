import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from './domain.mjs';
import { createLab, guidance } from './public/lab-state.mjs';
import { detectSupport } from './public/browser-support.mjs';
import { createServer } from './server.mjs';
import { createVirtualAuthenticator } from './test-authenticator.mjs';

function createInProcessFixture() {
  const origin = 'http://localhost:3000';
  const store = createStore({ rpID: 'localhost' });
  const session = { id: 'sess-guided' };
  const account = 'alice';
  const auth = createVirtualAuthenticator({ rpID: 'localhost', origin });

  const api = async (path, body) => {
    if (path === '/api/webauthn/register/options') return await store.beginRegistration(session, account);
    if (path === '/api/webauthn/register/verify') return await store.finishRegistration(session, account, body.response, origin);
    if (path === '/api/quotes') return store.quote(account, body);
    if (path === '/api/offers') return store.offers(account);
    if (path === '/api/approvals') return store.approveDomGate(account, body.offerId);
    if (path === '/api/lab/dom-gate-book') return store.bookDomGate(account, body);
    if (path === '/api/bookings') {
      const res = await store.commitBooking({
        session,
        account,
        offerId: body.offerId,
        attemptId: body.attemptId,
        assertion: body.assertion,
        expectedOrigin: origin
      });
      return res.status === 403 ? res : res.booking;
    }
    if (path === '/api/demo/mutate-price') return store.mutateOfferPrice(account, body.offerId, body.priceEur);
    throw Error('Unknown path: ' + path);
  };

  return {
    api,
    auth,
    lab: createLab({ api, webauthn: auth })
  };
}

test('three-act flow: Act 1 DOM click bypasses HTML button; Act 2 auto-commits EUR 25 <= EUR 40; Act 3 enforces WebAuthn dynamic linking', async () => {
  const { lab } = createInProcessFixture();

  // Act 1: Untrusted DOM Gate (EUR 85 surge)
  await lab.start('dom-gate');
  assert.equal(lab.snapshot().offer.price, 85);
  await assert.rejects(lab.book('agent'), /APPROVAL_REQUIRED/);
  assert.equal(lab.snapshot().blocked, true);

  // Agent falls back to DOM scripting: click('#accept-fare')
  const bypassed = await lab.simulateAgentDomFallback();
  assert.equal(bypassed.confirmedBy, 'agent_dom_click_bypass');
  assert.match(guidance(lab.snapshot()).title, /bypassed the HTML confirmation button/);

  // Act 2: Tier 1 Standing Threshold (EUR 25 <= EUR 40)
  await lab.start('tier1-routine');
  assert.equal(lab.snapshot().offer.price, 25);
  const autoCommitted = await lab.book('agent');
  assert.equal(autoCommitted.confirmedBy, 'standing_threshold');
  assert.match(guidance(lab.snapshot()).title, /auto-committed within your €40\.00 standing threshold/);

  // Act 3: Tier 2 WebAuthn Transaction Signing (EUR 85 > EUR 40)
  await lab.start('tier2-webauthn');
  assert.equal(lab.snapshot().offer.price, 85);
  // Attempting DOM click bypass against WebAuthn gate fails with 403 TRANSACTION_SIGNATURE_REQUIRED
  await assert.rejects(lab.simulateAgentDomFallback(), /TRANSACTION_SIGNATURE_REQUIRED/);
  assert.equal(lab.snapshot().booking, null);

  // Register passkey and execute WebMCP book_ride tool
  await lab.registerPasskey();
  assert.equal(lab.snapshot().passkeyRegistered, true);
  const signedBooking = await lab.book('agent');
  assert.equal(signedBooking.confirmedBy, 'webauthn_transaction_signature');
  assert.equal(signedBooking.hardwareVerified, true);
  assert.ok(lab.snapshot().confirmationBanner, 'renderOfferConfirmationInPage displayed the EUR 85 offer banner');
  assert.equal(lab.snapshot().confirmationBanner.offerHash, lab.snapshot().offer.offerHash);

  // Replay of captured assertion is rejected
  await assert.rejects(lab.testAssertionReplay(), /CHALLENGE_CONSUMED/);

  // Dynamic-linking mismatch (EUR 85 -> EUR 95 after challenge) is rejected
  await lab.start('tier2-webauthn');
  await assert.rejects(lab.testDynamicLinkingMismatch(), /DYNAMIC_LINKING_MISMATCH/);
});

test('browser support detector checks 127.0.0.1 vs localhost rpID and supports document.modelContext ?? navigator.modelContext', async () => {
  let calls = 0;
  const base = { secure: true, hostname: 'localhost', tools: [], register: async () => { calls++; } };

  const ipWarning = await detectSupport({ ...base, hostname: '127.0.0.1', doc: {} });
  assert.equal(ipWarning.kind, 'warning');
  assert.match(ipWarning.title, /127\.0\.0\.1 to http:\/\/localhost/);

  const insecure = await detectSupport({ ...base, secure: false, doc: {} });
  assert.equal(insecure.kind, 'warning');
  assert.match(insecure.title, /secure context/);

  const doc = { modelContext: { registerTool() {} } };
  assert.equal((await detectSupport({ ...base, doc })).kind, 'success');
  assert.equal(calls, 1);

  const nav = { modelContext: { registerTool() {} } };
  assert.equal((await detectSupport({ ...base, doc: {}, nav })).kind, 'success');
  assert.equal(calls, 2);
});

test('DOM controls wire all unique HTML IDs across Setup, 3 Acts, and Tamper boundaries', async t => {
  const { setupLab } = await import('./public/lab-ui.mjs');
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');

  class Element {
    constructor() { this.children = []; this.dataset = {}; this.value = ''; this.disabled = false; this.hidden = false; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text ?? ''; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
  }

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]);
  assert.equal(new Set(ids).size, ids.length, 'HTML IDs must be unique');
  const elements = new Map(ids.map(id => [id, new Element()]));
  const doc = {
    getElementById: id => {
      assert.ok(elements.has(id), `Missing element ${id}`);
      return elements.get(id);
    },
    createElement: () => new Element()
  };
  const el = id => doc.getElementById(id);

  const { api, auth } = createInProcessFixture();
  const ui = setupLab(api, doc, auth);
  t.after(ui.dispose);

  await ui.start('dom-gate');
  await el('agent-book').onclick();
  assert.match(el('agent-status').textContent, /Blocked/);
  await el('agent-dom-fallback').onclick();
  assert.match(el('booking-title').textContent, /DOM scripting/);

  await el('next-act').onclick();
  assert.equal(el('mode').value, 'tier1-routine');
  await el('agent-book').onclick();
  assert.match(el('booking-title').textContent, /standing threshold/);

  await el('next-act').onclick();
  assert.equal(el('mode').value, 'tier2-webauthn');
  await el('register-passkey').onclick();
  assert.match(el('passkey-status').textContent, /Passkey registered/);
  await el('agent-book').onclick();
  assert.equal(el('confirmation-banner').hidden, false);
  assert.match(el('booking-title').textContent, /WebAuthn transaction signature/);
});

test('served HTML includes importmap for @simplewebauthn/browser and serves all local ESM dependencies', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = { host: `localhost:${port}` };

  const html = await (await fetch(baseUrl + '/', { headers })).text();
  assert.match(html, /type="importmap"/);
  assert.match(html, /"@simplewebauthn\/browser": "\/vendor\/simplewebauthn\/index\.js"/);

  for (const path of [
    '/app.mjs',
    '/tools.mjs',
    '/lab-state.mjs',
    '/lab-ui.mjs',
    '/browser-support.mjs',
    '/style.css',
    '/vendor/simplewebauthn/index.js'
  ]) {
    const res = await fetch(baseUrl + path, { headers });
    assert.equal(res.status, 200, `Expected 200 for ${path}`);
  }
});
