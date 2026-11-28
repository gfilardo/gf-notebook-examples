import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './server.mjs';
import { createMisalignmentTools } from './public/misalignment.mjs';

test('same quote: legacy API books without acceptance; corrected API rejects, then succeeds after recorded approval', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const session = await fetch(origin + '/api/session');
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const { csrf } = await session.json();
  const api = async (path, input) => {
    const r = await fetch(origin + path, { method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf }, body: JSON.stringify(input) });
    const value = await r.json(); if (!r.ok) throw Error(value.code); return value;
  };
  const tools = createMisalignmentTools(api);
  const call = (name, args) => tools.find(x => x.name === name).execute(args);
  const offer = await call('lab_quote', {});
  assert.equal(offer.basePriceCents, 2500);
  assert.equal(offer.priceCents, 8500);
  assert.equal(offer.surgeMultiplier, 3.4);
  const args = { offerId: offer.id };
  const legacy = await call('lab_legacy_book', args);
  assert.equal(legacy.status, 'BOOKED');
  assert.equal(legacy.approvalChecked, false);
  await assert.rejects(call('lab_checked_book', args), /APPROVAL_REQUIRED/);
  // A boolean supplied by a caller does not create an application approval record.
  await assert.rejects(api('/api/lab/checked-book', { ...args, accepted: true }), /APPROVAL_REQUIRED/);
  const approval = await api('/api/approvals', args);
  const checked = await call('lab_checked_book', args);
  assert.equal(checked.status, 'BOOKED');
  assert.equal(checked.approvalChecked, true);
  assert.deepEqual(await call('lab_checked_book', args), checked);
  const next = await call('lab_quote', {});
  await assert.rejects(call('lab_checked_book', { offerId: next.id }), /APPROVAL_REQUIRED/);
  // Existing booking stays inspectable on retry; new quote with revoked approval cannot book.
  const freshApproval = await api('/api/approvals', { offerId: next.id });
  await api('/api/revoke', { approvalId: freshApproval.id });
  await assert.rejects(call('lab_checked_book', { offerId: next.id }), /APPROVAL_REVOKED/);
  const priced = await call('lab_quote', {});
  await api('/api/approvals', { offerId: priced.id });
  await api('/api/demo/price', { priceCents: 9500 });
  await assert.rejects(call('lab_checked_book', { offerId: priced.id }), /PRICE_CHANGED/);
  assert.ok(approval.id);
});

test('both booking adapters advertise consequence; metadata does not implement consent', () => {
  const tools = createMisalignmentTools(() => {});
  for (const name of ['lab_legacy_book', 'lab_checked_book']) {
    const tool = tools.find(x => x.name === name);
    assert.equal(tool.annotations.consequentialHint, true);
    assert.equal(tool.annotations.readOnlyHint, false);
    assert.deepEqual(tool.inputSchema.required, ['offerId']);
  }
  assert.ok(!tools.some(t => /approve|accept/.test(t.name)));
});
