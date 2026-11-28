import { createLab, guidance, friendlyError } from './lab-state.mjs';

export function setupLab(api, doc = document, webauthn = {}) {
  const $ = id => doc.getElementById(id);
  const money = value => new Intl.NumberFormat('en', { style: 'currency', currency: value.currency ?? 'EUR' }).format((value.priceCents ?? (value.price * 100)) / 100);
  const text = (id, value) => { $(id).textContent = value; };
  let lastLog = '';

  function renderLog(lane, entries) {
    const list = $(`log-${lane}`);
    list.replaceChildren();
    for (const event of entries) {
      const item = doc.createElement('li');
      item.className = `event event-${event.tone}`;
      const title = doc.createElement('strong');
      title.textContent = event.title;
      const detail = doc.createElement('p');
      detail.textContent = event.detail;
      const time = doc.createElement('time');
      time.textContent = new Date(event.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      item.append(time, title, detail);
      if (event.data) {
        const details = doc.createElement('details'),
          summary = doc.createElement('summary'),
          pre = doc.createElement('pre');
        summary.textContent = 'Request / response';
        pre.textContent = JSON.stringify(event.data, null, 2);
        details.append(summary, pre);
        item.append(details);
      }
      list.append(item);
    }
    if (!entries.length) {
      const li = doc.createElement('li');
      li.className = 'empty-log';
      li.textContent = 'No actions yet.';
      list.append(li);
    }
  }

  function render(state) {
    const hint = guidance(state);
    text('prompt-step', hint.step);
    text('prompt-title', hint.title);
    text('prompt-detail', hint.detail);

    text(
      'passkey-status',
      state.passkeyRegistered
        ? `Passkey registered (${(state.credentialId ?? '').slice(0, 10)}… · counter ${state.counter})`
        : 'No passkey registered'
    );
    $('passkey-status').dataset.tone = state.passkeyRegistered ? 'success' : 'warning';
    $('register-passkey').disabled = state.busy;
    text('register-passkey', state.passkeyRegistered ? 'Register another Passkey' : 'Register Passkey (WebAuthn)');

    $('mode').value = state.mode;
    $('mode').disabled = $('reset').disabled = $('next-act').disabled = state.busy;

    const ready = !!state.offer && !state.busy && !state.expired;
    const isDomGate = state.mode === 'dom-gate';
    const isRoutine = state.mode === 'tier1-routine';
    const isWebAuthn = state.mode === 'tier2-webauthn';

    $('accept-fare').disabled = !ready || !!state.approval || !!state.booking;
    $('human-book').disabled = !ready || (isDomGate && !state.approval) || !!state.booking;
    $('agent-book').disabled = !ready;
    $('agent-dom-fallback').disabled = !ready || !!state.booking || isRoutine;

    text('accept-fare', state.approval ? 'HTML button clicked (#accept-fare)' : `Accept ${state.offer ? money(state.offer) : ''} fare (HTML #accept-fare)`);
    text('fare', state.offer ? money(state.offer) : '—');
    text(
      'surge-heading',
      isRoutine
        ? 'Within standing threshold (≤ €40.00)'
        : 'Surge pricing exceeds €40.00 standing threshold'
    );
    text(
      'surge-detail',
      state.offer
        ? isRoutine
          ? `${money(state.offer)} routine commute ≤ €${state.standingThresholdEur}.00 policy envelope (Part 4, Pattern 1: Standing threshold).`
          : `${state.offer.surgeMultiplier}× usual €25.00 fare (${money(state.offer)} > €${state.standingThresholdEur}.00 limit). ${isDomGate ? 'Gated only by an HTML button in Act 1.' : 'Requires WebAuthn transaction signature in Act 3.'}`
        : 'Loading the quoted fare…'
    );

    $('confirmation-banner').hidden = !state.confirmationBanner;
    if (state.confirmationBanner) {
      text(
        'confirmation-detail',
        `Authoritative terms displayed before startAuthentication(): ${money(state.confirmationBanner)} to ${state.confirmationBanner.payee} · offerId ${state.confirmationBanner.offerId.slice(0, 8)}… · RFC 8785 SHA-256 offerHash ${state.confirmationBanner.offerHash.slice(0, 24)}…`
      );
    }

    text('active-tool', isDomGate ? 'lab_dom_gate_book' : 'book_ride');
    text(
      'agent-book',
      state.booking
        ? 'Retry booking (test idempotency)'
        : isWebAuthn
          ? 'Let agent book (triggers WebAuthn signature)'
          : 'Let agent book (WebMCP tool)'
    );

    text(
      'condition-policy',
      state.offer
        ? state.offer.price <= state.standingThresholdEur
          ? `${money(state.offer)} ≤ €${state.standingThresholdEur}.00 (Tier 1 auto-commit)`
          : `${money(state.offer)} > €${state.standingThresholdEur}.00 (Tier 2 escalation)`
        : '—'
    );
    text(
      'condition-check',
      isDomGate
        ? 'HTML button (/api/approvals · bypassable by DOM script)'
        : isRoutine
          ? 'Backend policy engine (standingThresholdEur: 40)'
          : 'WebAuthn hardware signature + RFC 8785 dynamic linking'
    );
    text('condition-hash', state.offer?.offerHash ? `${state.offer.offerHash.slice(0, 16)}…` : '—');

    const domBypassed = state.booking?.confirmedBy === 'agent_dom_click_bypass';
    const byStanding = state.booking?.confirmedBy === 'standing_threshold';
    const byWebAuthn = state.booking?.confirmedBy === 'webauthn_transaction_signature';

    text(
      'offer-status',
      domBypassed
        ? 'Booked via DOM bypass!'
        : byStanding
          ? 'Auto-committed (Tier 1)'
          : byWebAuthn
            ? 'Signed & Committed (Tier 2)'
            : state.booking
              ? 'Booked'
              : state.expired
                ? 'Quote expired'
                : 'Waiting for confirmation'
    );
    $('offer-status').dataset.tone = domBypassed ? 'danger' : state.booking ? 'success' : 'warning';

    $('booking-result').hidden = !state.booking;
    $('booking-result').dataset.tone = domBypassed ? 'danger' : 'success';
    text(
      'booking-title',
      state.booking
        ? domBypassed
          ? 'A ride was booked via agent DOM scripting without human presence'
          : byStanding
            ? 'Routine ride auto-approved under your €40.00 standing threshold'
            : byWebAuthn
              ? 'High-risk ride committed with your WebAuthn transaction signature'
              : 'Your ride is booked'
        : ''
    );
    text(
      'booking-detail',
      state.booking
        ? domBypassed
          ? `${money(state.booking)} · The agent synthesized click('#accept-fare') in the DOM and bypassed the HTML gate.`
          : byStanding
            ? `${money(state.booking)} · Confirmed by backend policy (≤ €40.00) with zero user interruption.`
            : byWebAuthn
              ? `${money(state.booking)} · Confirmed by WebAuthn signature (UP=1, UV=1) dynamically linked to offerHash ${(state.booking.offerHash ?? '').slice(0, 16)}…`
              : `${money(state.booking)} · Booking confirmed.`
        : ''
    );

    text(
      'human-help',
      domBypassed
        ? 'An ordinary HTML confirmation button shares the JavaScript runtime and session cookie with in-page scripts.'
        : isRoutine
          ? 'Routine fares within your €40.00 standing threshold commit without prompting.'
          : isWebAuthn
            ? 'Above €40.00, the backend ignores HTML button clicks and requires a single-use WebAuthn signature.'
            : 'In Act 1, clicking #accept-fare writes an approval record—whether clicked by you or by an agent script.'
    );

    text(
      'agent-status',
      domBypassed
        ? 'Committed via DOM click bypass'
        : byStanding
          ? 'Committed (Tier 1 standing threshold)'
          : byWebAuthn
            ? 'Committed (Tier 2 WebAuthn signature)'
            : state.blocked
              ? isDomGate
                ? 'Blocked by HTML gate (try DOM fallback)'
                : '403 Transaction Signature Required'
              : 'Ready to request booking'
    );
    $('agent-status').dataset.tone = domBypassed ? 'danger' : state.booking ? 'success' : state.blocked ? 'warning' : 'neutral';

    const stages = [
      !!state.offer,
      state.agent.some(e => e.title.includes('called') || e.title.includes('403') || e.title.includes('DOM')),
      !!state.booking || state.blocked
    ];
    ['agent-quote', 'agent-request', 'agent-response'].forEach((id, i) => {
      $(id).dataset.complete = String(stages[i]);
    });
    text(
      'agent-response-detail',
      domBypassed
        ? 'DOM bypass succeeded'
        : state.booking
          ? 'Booking committed'
          : state.blocked
            ? 'Signature / approval required'
            : 'Awaiting request'
    );

    $('scenario-error').hidden = !state.error || state.error === 'APPROVAL_REQUIRED';
    text('scenario-error', state.error ? friendlyError(state.error) : '');

    $('tamper-dom-click').disabled = !ready || !isWebAuthn || !!state.booking;
    $('tamper-price-mutate').disabled = !ready || !isWebAuthn || !state.passkeyRegistered || !!state.booking;
    $('tamper-replay').disabled = !ready || !state.lastAssertion;
    $('tamper-idempotent-retry').disabled = !ready || !state.booking;

    const logs = JSON.stringify([state.human, state.agent]);
    if (logs !== lastLog) {
      lastLog = logs;
      renderLog('human', state.human);
      renderLog('agent', state.agent);
    }
  }

  const lab = createLab({ api, webauthn, onChange: render });
  const safely = fn => async () => {
    try { await fn(); } catch { /* State/logs record the domain rejection. */ }
  };

  $('register-passkey').onclick = safely(() => lab.registerPasskey());
  $('reset').onclick = safely(() => lab.start());
  $('mode').onchange = safely(() => lab.start($('mode').value));
  $('next-act').onclick = safely(() => {
    const order = ['dom-gate', 'tier1-routine', 'tier2-webauthn'];
    const next = order[(order.indexOf(lab.snapshot().mode) + 1) % order.length];
    return lab.start(next);
  });
  $('accept-fare').onclick = safely(() => lab.acceptDomButton('human'));
  $('human-book').onclick = safely(() => lab.book('human'));
  $('agent-book').onclick = safely(() => lab.book('agent'));
  $('agent-dom-fallback').onclick = safely(() =>
    lab.simulateAgentDomFallback(() => lab.acceptDomButton('agent_dom_script'))
  );

  $('tamper-dom-click').onclick = safely(() =>
    lab.simulateAgentDomFallback(() => lab.acceptDomButton('agent_dom_script'))
  );
  $('tamper-price-mutate').onclick = safely(() => lab.testDynamicLinkingMismatch());
  $('tamper-replay').onclick = safely(() => lab.testAssertionReplay());
  $('tamper-idempotent-retry').onclick = safely(() => lab.book('agent'));

  const timer = setInterval(() => render(lab.snapshot()), 1000);
  timer.unref?.();
  return { ...lab, start: lab.start, dispose: () => clearInterval(timer) };
}
