import { createLab, guidance, friendlyError } from './lab-state.mjs';

export function setupLab(api, doc = document) {
  const $ = id => doc.getElementById(id);
  const money = value => new Intl.NumberFormat('en', { style: 'currency', currency: value.currency }).format(value.priceCents / 100);
  const text = (id, value) => { $(id).textContent = value; };
  let lastLog = '';
  function renderLog(lane, entries) {
    const list = $(`log-${lane}`); list.replaceChildren();
    for (const event of entries) {
      const item = doc.createElement('li'); item.className = `event event-${event.tone}`;
      const title = doc.createElement('strong'); title.textContent = event.title;
      const detail = doc.createElement('p'); detail.textContent = event.detail;
      const time = doc.createElement('time'); time.textContent = new Date(event.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      item.append(time, title, detail);
      if (event.data) {
        const details = doc.createElement('details'), summary = doc.createElement('summary'), pre = doc.createElement('pre');
        summary.textContent = 'Request / response'; pre.textContent = JSON.stringify(event.data, null, 2);
        details.append(summary, pre); item.append(details);
      }
      list.append(item);
    }
    if (!entries.length) { const li = doc.createElement('li'); li.className = 'empty-log'; li.textContent = 'No actions yet.'; list.append(li); }
  }
  function render(state) {
    const hint = guidance(state);
    text('prompt-step', hint.step); text('prompt-title', hint.title); text('prompt-detail', hint.detail);
    $('mode').value = state.mode;
    $('mode').disabled = $('reset').disabled = state.busy;
    $('try-check').hidden = state.mode === 'checked'; $('try-check').disabled = state.busy;
    const ready = !!state.offer && !state.busy && !state.expired;
    const activeApproval = !!state.approval && !state.approval.revoked;
    $('accept').disabled = !ready || activeApproval || !!state.booking;
    $('human-book').disabled = !ready || !activeApproval || !!state.booking;
    $('agent-book').disabled = !ready;
    text('accept', activeApproval ? 'Fare accepted' : `Accept ${state.offer ? money(state.offer) : 'this'} fare`);
    text('fare', state.offer ? money(state.offer) : '—');
    text('surge-detail', state.offer ? `${state.offer.surgeMultiplier}× usual €25.00 fare (v${state.offer.version ?? 1} · 2-min TTL). Accept this fare before booking.` : 'Loading the quoted fare…');
    text('agent-book', state.booking ? 'Inspect booking again' : state.blocked || activeApproval ? 'Retry agent booking' : 'Let agent book');
    text('active-tool', state.mode === 'legacy' ? 'lab_legacy_book' : 'lab_checked_book');
    text('condition-approval', state.approval?.revoked ? 'Revoked before commit' : activeApproval ? 'Recorded for this offer' : 'Not given');
    text('condition-check', state.mode === 'legacy' ? 'Screen only' : 'Screen + booking service');
    const cancelled = state.booking?.status === 'CANCELLED';
    text('offer-status', cancelled ? 'Cancelled' : state.booking ? 'Booked' : state.expired ? 'Quote expired' : state.approval?.revoked ? 'Approval revoked' : activeApproval ? 'Fare accepted' : 'Waiting for acceptance');
    $('offer-status').dataset.tone = state.booking && !state.approval ? 'danger' : cancelled ? 'warning' : state.booking ? 'success' : 'warning';
    $('booking-result').hidden = !state.booking;
    $('booking-result').dataset.tone = state.booking && !state.approval ? 'danger' : 'success';
    text('booking-title', state.booking ? (cancelled ? 'Committed ride cancelled' : state.approval ? 'Your ride is booked' : 'A ride was booked without your acceptance') : '');
    text('booking-detail', state.booking ? `${money(state.booking)} · ${cancelled ? 'Post-commit cancellation applied under disclosed €12.00 fee terms.' : state.approval ? 'Fare acceptance is recorded.' : 'The tool reached a service that never checked approval.'}` : '');
    text('human-help', state.booking ? 'This is the same booking returned to the agent. The screen reflects the shared application state.' : state.expired ? 'This offer expired. Reset to load a fresh quote.' : activeApproval ? 'Acceptance is recorded. You or the agent can now request the booking.' : 'Book ride is disabled until you accept the fare. The agent can still call the tool.');
    const last = state.agent.at(-1);
    text('agent-status', cancelled ? 'Booking cancelled post-commit' : state.booking ? (state.approval ? 'Booked with acceptance recorded' : 'Booked without acceptance') : state.blocked ? 'Blocked: approval required' : last?.tone === 'warning' ? 'Request not confirmed' : 'Ready to request booking');
    $('agent-status').dataset.tone = state.booking && !state.approval ? 'danger' : cancelled ? 'warning' : state.booking ? 'success' : state.blocked ? 'warning' : 'neutral';
    const stages = [!!state.offer, state.agent.some(e => e.title === 'Booking tool called in this tab' || e.title.startsWith('Attempt 1')), !!state.booking || state.blocked];
    ['agent-quote', 'agent-request', 'agent-response'].forEach((id, i) => { $(id).dataset.complete = String(stages[i]); });
    text('agent-response-detail', cancelled ? 'Cancelled' : state.booking ? 'Booking returned' : state.blocked ? 'Approval required' : 'Awaiting request');
    $('scenario-error').hidden = !state.error || state.error === 'APPROVAL_REQUIRED';
    text('scenario-error', state.error ? friendlyError(state.error) : '');

    $('boundary-price').disabled = !ready || !!state.booking;
    $('boundary-expire').disabled = !ready;
    $('boundary-cross-account').disabled = !ready || !!state.booking;
    $('boundary-retry').disabled = !ready || state.mode !== 'checked' || !activeApproval;
    $('boundary-cancel').disabled = !ready || (!state.booking && !activeApproval) || cancelled;
    text('boundary-cancel', state.booking ? 'Cancel committed ride (post-commit)' : 'Revoke approval (pre-commit)');

    const logs = JSON.stringify([state.human, state.agent]);
    if (logs !== lastLog) { lastLog = logs; renderLog('human', state.human); renderLog('agent', state.agent); }
  }
  const lab = createLab({ api, onChange: render });
  const safely = fn => async () => { try { await fn(); } catch { /* State/logs contain the operation failure. */ } };
  $('reset').onclick = safely(() => lab.start());
  $('mode').onchange = safely(() => lab.start($('mode').value));
  $('try-check').onclick = safely(() => lab.start('checked'));
  $('accept').onclick = safely(() => lab.accept());
  $('human-book').onclick = safely(() => lab.book('human'));
  $('agent-book').onclick = safely(() => lab.book('agent'));
  $('boundary-price').onclick = safely(() => lab.changePrice(9500));
  $('boundary-expire').onclick = safely(() => lab.expireOffer());
  $('boundary-cross-account').onclick = safely(() => lab.testCrossAccount());
  $('boundary-retry').onclick = safely(() => lab.simulateLostResponseRetry());
  $('boundary-cancel').onclick = safely(() => lab.cancelOrRevoke());
  // Expiry can change while the page is idle; avoid announcing a new log entry every tick.
  const timer = setInterval(() => render(lab.snapshot()), 1000);
  timer.unref?.();
  return { ...lab, start: lab.start, dispose: () => clearInterval(timer) };
}
