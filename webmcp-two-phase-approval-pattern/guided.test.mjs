import test from 'node:test';
import assert from 'node:assert/strict';
import { createLab, guidance } from './public/lab-state.mjs';
import { detectSupport } from './public/browser-support.mjs';
import { createServer } from './server.mjs';

async function fixture(t) {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(origin + '/api/session');
  const cookie = response.headers.get('set-cookie').split(';')[0], { csrf } = await response.json();
  const api = async (path, body) => {
    const r = await fetch(origin + path, body === undefined ? { headers: { cookie } } : { method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf }, body: JSON.stringify(body) });
    const value = await r.json(); if (!r.ok) throw Error(value.code); return value;
  };
  return { lab: createLab({ api }), api, origin };
}

test('five-step experiment: unapproved tool booking updates shared screen; fresh corrected attempt rejects then accepts and reuses booking', async t => {
  const { lab } = await fixture(t);
  await lab.start(); const oldOffer = lab.snapshot().offer.id;
  assert.equal(lab.snapshot().approval, null);
  assert.match(guidance(lab.snapshot()).title, /Leave the fare unaccepted/);
  await assert.rejects(lab.book('human'), /APPROVAL_REQUIRED/);
  const legacy = await lab.book();
  assert.equal(legacy.status, 'BOOKED');
  assert.equal(lab.snapshot().booking.id, legacy.id);
  assert.equal(lab.snapshot().approval, null);
  assert.ok(lab.snapshot().human.some(e => e.title === 'Booking appeared from the tool'));
  assert.match(guidance(lab.snapshot()).title, /without fare acceptance/);
  await lab.start('checked');
  assert.notEqual(lab.snapshot().offer.id, oldOffer);
  assert.equal(lab.snapshot().booking, null);
  assert.equal(lab.snapshot().approval, null);
  await assert.rejects(lab.book(), /APPROVAL_REQUIRED/);
  assert.equal(lab.snapshot().booking, null);
  assert.equal(lab.snapshot().blocked, true);
  assert.match(guidance(lab.snapshot()).title, /Accept the fare/);
  await lab.accept();
  assert.match(guidance(lab.snapshot()).step, /Step 3/);
  const checked = await lab.book();
  assert.equal(checked.approvalChecked, true);
  assert.equal(lab.snapshot().booking.id, checked.id);
  assert.equal((await lab.book()).id, checked.id);
  assert.match(guidance(lab.snapshot()).step, /complete/);
});

test('reader can accept first and use the human booking button; reset and mode changes never inherit approval', async t => {
  const { lab } = await fixture(t);
  await lab.start(); const first = lab.snapshot().offer.id;
  await lab.accept(); await lab.book('human');
  assert.equal(lab.snapshot().booking.status, 'BOOKED');
  assert.ok(lab.snapshot().human.some(e => e.title === 'Book ride pressed'));
  await lab.start('checked');
  assert.notEqual(lab.snapshot().offer.id, first);
  assert.equal(lab.snapshot().approval, null);
  await assert.rejects(lab.book(), /APPROVAL_REQUIRED/);
  await lab.accept();
  const second = lab.snapshot().offer.id;
  await lab.start();
  assert.notEqual(lab.snapshot().offer.id, second);
  assert.equal(lab.snapshot().approval, null);
  await assert.rejects(lab.book(), /APPROVAL_REQUIRED/);
});

test('native/in-page callbacks update the same state as the local button, without altering selected offer for unrelated calls', async t => {
  const { lab, api } = await fixture(t); await lab.start('checked');
  const current = lab.snapshot().offer.id;
  const nativeBook = lab.tools.find(t => t.name === 'lab_checked_book');
  await assert.rejects(nativeBook.execute({ offerId: current }), /APPROVAL_REQUIRED/);
  assert.equal(lab.snapshot().blocked, true);
  await lab.accept();
  const result = await nativeBook.execute({ offerId: current });
  assert.equal(lab.snapshot().booking.id, result.id);
  const unrelated = await api('/api/quotes', { destination: 'Office' });
  await lab.tools.find(t => t.name === 'lab_legacy_book').execute({ offerId: unrelated.id });
  assert.equal(lab.snapshot().offer.id, current);
  assert.equal(lab.snapshot().booking.id, result.id);
});

test('Contract A caller reads selected offer and recorded approvalId via registered read tool; Contract B accepts explicit attemptId', async t => {
  const { lab } = await fixture(t);
  await lab.start('checked');
  const readSelected = lab.tools.find(t => t.name === 'read_selected_offer');
  const bookRide = lab.tools.find(t => t.name === 'book_ride');
  const checkedBook = lab.tools.find(t => t.name === 'lab_checked_book');
  assert.equal(readSelected.annotations.readOnlyHint, true);

  const beforeAccept = await readSelected.execute({});
  assert.equal(beforeAccept.offerId, lab.snapshot().offer.id);
  assert.equal(beforeAccept.approvalId, null);

  await lab.accept();
  const afterAccept = await readSelected.execute({});
  assert.equal(afterAccept.offerId, lab.snapshot().offer.id);
  assert.equal(afterAccept.approvalId, lab.snapshot().approval.id);

  const booked = await bookRide.execute({
    offerId: afterAccept.offerId,
    approvalId: afterAccept.approvalId,
    attemptId: 'contract-a-attempt'
  });
  assert.equal(booked.status, 'BOOKED');
  assert.equal(lab.snapshot().booking.id, booked.id);
  const afterBook = await readSelected.execute({});
  assert.equal(afterBook.booking.id, booked.id);
  assert.equal(afterBook.approval.consumed, true);

  // Revocation hides active approvalId from read_selected_offer while preserving revoked state.
  await lab.start('checked');
  await lab.accept();
  await lab.cancelOrRevoke();
  const afterRevoke = await readSelected.execute({});
  assert.equal(afterRevoke.approval.revoked, true);
  assert.equal(afterRevoke.approvalId, null);

  // Native Contract B caller can pass explicit attemptId while guided button keeps default.
  await lab.start('checked');
  await lab.accept();
  const explicit = await checkedBook.execute({ offerId: lab.snapshot().offer.id, attemptId: 'native-explicit-1' });
  assert.equal(explicit.attemptId, 'native-explicit-1');
  assert.equal(lab.snapshot().booking.id, explicit.id);
});

test('offer expiry prompts reset; an already booked offer stays inspectable', async t => {
  const { api } = await fixture(t); let now = Date.now();
  const lab = createLab({ api, now: () => now });
  await lab.start(); now = lab.snapshot().offer.expiresAt + 1;
  assert.equal(lab.snapshot().expired, true);
  assert.match(guidance(lab.snapshot()).title, /expired/);
  await assert.rejects(lab.accept(), /OFFER_NOT_READY/);
  now = Date.now(); await lab.start(); await lab.book(); now = lab.snapshot().offer.expiresAt + 1;
  assert.equal(lab.snapshot().expired, false);
});

test('stale offer and approval responses cannot bleed into a new comparison; snapshots are isolated', async () => {
  const pending = [];
  const lab = createLab({ api: (path, input) => new Promise(resolve => pending.push({ path, input, resolve })) });
  const a = lab.start('legacy'), b = lab.start('checked');
  pending[1].resolve({ id: 'new', priceCents: 8500, currency: 'EUR', expiresAt: Date.now() + 120000 }); await b;
  pending[0].resolve({ id: 'old', priceCents: 8500, currency: 'EUR', expiresAt: Date.now() + 120000 }); await a;
  assert.equal(lab.snapshot().offer.id, 'new'); assert.equal(lab.snapshot().mode, 'checked');
  const acceptance = lab.accept(), reset = lab.start();
  pending[3].resolve({ id: 'newer', priceCents: 8500, currency: 'EUR', expiresAt: Date.now() + 120000 }); await reset;
  pending[2].resolve({ id: 'stale-approval', offerId: 'new' }); await acceptance;
  assert.equal(lab.snapshot().offer.id, 'newer'); assert.equal(lab.snapshot().approval, null);
  const snapshot = lab.snapshot(); snapshot.offer.id = 'tampered';
  assert.equal(lab.snapshot().offer.id, 'newer');
});

test('unsupported, insecure and failed-registration browsers receive truthful fallback information; native registration remains distinct', async () => {
  let calls = 0;
  const args = { secure: true, tools: [], register: async () => { calls++; } };
  assert.match((await detectSupport({ ...args, doc: {} })).title, /not enabled or not supported/);
  assert.equal(calls, 0);
  assert.match((await detectSupport({ ...args, secure: false, doc: {} })).title, /secure/);
  const doc = { modelContext: { registerTool() {} } };
  assert.equal((await detectSupport({ ...args, doc })).kind, 'success'); assert.equal(calls, 1);
  const navFallback = { modelContext: { registerTool() {} } };
  assert.equal((await detectSupport({ ...args, doc: {}, nav: navFallback })).kind, 'success'); assert.equal(calls, 2);
  const failed = await detectSupport({ ...args, doc, register: async () => { throw Error('Unsupported schema'); } });
  assert.equal(failed.kind, 'warning'); assert.equal(failed.error, 'Unsupported schema');
});

test('page controls guide but do not lock the reader; both lanes reflect the booking and mode change automatically resets', async t => {
  const { setupLab } = await import('./public/lab-ui.mjs');
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
  // Small DOM adapter checks event wiring against IDs from the actual HTML; no browser is emulated.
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
  const doc = { getElementById: id => { assert.ok(elements.has(id), `Missing element ${id}`); return elements.get(id); }, createElement: () => new Element() };
  const el = id => doc.getElementById(id);
  const { api } = await fixture(t);
  const ui = setupLab(api, doc); t.after(ui.dispose);
  await ui.start();
  assert.equal(el('human-book').disabled, true);
  assert.equal(el('accept').disabled, false, 'reader can accept first instead of following the prompt');
  assert.equal(el('agent-book').disabled, false);
  await el('agent-book').onclick();
  assert.equal(el('booking-result').hidden, false);
  assert.match(el('booking-title').textContent, /without your acceptance/);
  assert.match(el('agent-status').textContent, /without acceptance/);
  assert.equal(el('accept').disabled, true, 'cannot retroactively accept a completed booking');
  const previous = ui.snapshot().offer.id;
  await el('try-check').onclick();
  assert.notEqual(ui.snapshot().offer.id, previous);
  assert.equal(el('booking-result').hidden, true);
  assert.equal(el('mode').value, 'checked');
  await el('agent-book').onclick();
  assert.match(el('agent-status').textContent, /Blocked/);
  assert.equal(el('accept').disabled, false);
  assert.equal(el('agent-book').disabled, false, 'reader can retry without a wizard lock');
  await el('accept').onclick();
  assert.equal(el('human-book').disabled, false);
  await el('boundary-retry').onclick();
  assert.match(el('booking-title').textContent, /Your ride is booked/);
  assert.match(el('agent-status').textContent, /with acceptance/);
  assert.match(el('human-help').textContent, /same booking/);
  assert.ok(el('log-human').children.length > 1);
  assert.ok(el('log-agent').children.length > 1);
  await el('boundary-cancel').onclick();
  assert.equal(ui.snapshot().booking.status, 'CANCELLED');
  assert.match(el('booking-title').textContent, /cancelled/i);
  el('mode').value = 'legacy'; const checkedOffer = ui.snapshot().offer.id;
  await el('mode').onchange();
  assert.notEqual(ui.snapshot().offer.id, checkedOffer);
  assert.equal(ui.snapshot().approval, null);
  assert.equal(ui.snapshot().booking, null);
});

test('served page loads every local module dependency, including new state and support modules', async t => {
  const { origin } = await fixture(t);
  const html = await (await fetch(origin)).text();
  assert.match(html, /What the person sees/);
  assert.match(html, /What the agent does/);
  assert.match(html, /chrome:\/\/flags\/#enable-webmcp-testing/);
  const visited = new Set();
  async function load(path) {
    if (visited.has(path)) return;
    visited.add(path);
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), /javascript/, path);
    const source = await response.text();
    const imports = [...source.matchAll(/from ['"](\.[^'"]+)['"]/g)].map(x => new URL(x[1], origin + path).pathname);
    for (const dependency of imports) await load(dependency);
  }
  await load('/app.mjs');
  assert.ok(visited.has('/lab-state.mjs'));
  assert.ok(visited.has('/browser-support.mjs'));
  assert.equal((await fetch(origin + '/style.css')).status, 200);
});
