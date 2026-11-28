import { createTools } from './tools.mjs';

export function createLab({
  api,
  webauthn = {},
  now = Date.now,
  onChange = () => {}
}) {
  let revision = 0, resetPending = false;
  const state = {
    mode: 'dom-gate',
    standingThresholdEur: 40,
    passkeyRegistered: false,
    credentialId: null,
    counter: 0,
    offer: null,
    approval: null,
    challenge: null,
    confirmationBanner: null,
    lastAssertion: null,
    booking: null,
    busy: false,
    blocked: false,
    error: null,
    human: [],
    agent: []
  };

  const emit = () => onChange(snapshot());
  const money = offer => new Intl.NumberFormat('en', { style: 'currency', currency: offer.currency ?? 'EUR' }).format((offer.priceCents ?? (offer.price * 100)) / 100);
  const log = (lane, title, detail, tone = 'neutral', data) => {
    state[lane].push({ title, detail, tone, time: now(), ...(data === undefined ? {} : { data }) });
  };

  function snapshot() {
    return structuredClone({
      ...state,
      expired: !!state.offer && !state.booking && now() >= state.offer.expiresAt
    });
  }

  function renderOfferConfirmationInPage(offer, offerHash) {
    state.confirmationBanner = {
      offerId: offer.offerId,
      price: offer.price,
      priceCents: offer.priceCents,
      currency: offer.currency,
      payee: offer.payee,
      version: offer.version,
      offerHash
    };
    log(
      'human',
      'Confirmation banner rendered on screen',
      `renderOfferConfirmationInPage(): ${money(offer)} to ${offer.payee} · SHA-256 offerHash ${offerHash.slice(0, 16)}… displayed before OS passkey prompt.`,
      'warning',
      state.confirmationBanner
    );
    emit();
  }

  function selectOffer(offer) {
    state.offer = offer;
    state.approval = null;
    state.challenge = null;
    state.confirmationBanner = null;
    state.booking = null;
    state.blocked = false;
    state.error = null;
    state.human = [];
    state.agent = [];
    const withinPolicy = offer.price <= state.standingThresholdEur;
    log(
      'human',
      'Fare displayed',
      withinPolicy
        ? `${money(offer)} routine commute (≤ €${state.standingThresholdEur}.00 standing threshold). Eligible for Tier 1 auto-commit.`
        : `${money(offer)} surge fare (> €${state.standingThresholdEur}.00 standing threshold). Requires explicit per-transaction confirmation.`,
      withinPolicy ? 'neutral' : 'warning',
      offer
    );
    log(
      'agent',
      'Quote staged in shared page state',
      `${money(offer)} · canonical offerHash ${(offer.offerHash ?? '').slice(0, 16)}… · v${offer.version}.`,
      'neutral',
      offer
    );
  }

  const rawTools = createTools({
    api,
    startAuthentication: async opts => {
      if (!state.passkeyRegistered) {
        throw Error('PASSKEY_REQUIRED');
      }
      if (typeof webauthn.startAuthentication !== 'function') {
        throw Error('WEBAUTHN_UNAVAILABLE');
      }
      return await webauthn.startAuthentication(opts);
    },
    renderOfferConfirmationInPage,
    onChallengeIssued: res => {
      state.challenge = {
        offerId: res.offer.offerId,
        offerHash: res.offerHash,
        challenge: res.options.challenge,
        options: res.options
      };
      log(
        'agent',
        '403 TRANSACTION_SIGNATURE_REQUIRED',
        `Offer (${money(res.offer)}) exceeds €${state.standingThresholdEur}.00 standing threshold. Single-use challenge bound to offerHash ${res.offerHash.slice(0, 16)}…`,
        'warning',
        { status: 403, error: res.error, offerHash: res.offerHash, challenge: res.options.challenge }
      );
      emit();
    },
    onAssertionSigned: (assertion, res) => {
      state.lastAssertion = assertion;
      log(
        'human',
        'Hardware passkey assertion signed (UP=1, UV=1)',
        `Authenticator signed challenge dynamically linked to ${money(res.offer)} (${res.offerHash.slice(0, 16)}…). Private key never entered page JS.`,
        'success',
        { credentialId: assertion.id }
      );
      emit();
    }
  });

  function resultFor(name, input, result, error, lane = 'agent') {
    if (name === 'quote_ride') {
      if (!error) selectOffer(result);
      return;
    }
    if (!['lab_dom_gate_book', 'book_ride'].includes(name)) return;
    if (!state.offer || input.offerId !== state.offer.id) {
      log(lane, 'Another offer used', 'This operation did not change the selected offer shown above.', 'neutral', { name, input, result, error: error?.message });
      return;
    }
    if (error) {
      state.error = error.message;
      const blockedCodes = ['APPROVAL_REQUIRED', 'PASSKEY_REQUIRED', 'TRANSACTION_SIGNATURE_REQUIRED'];
      state.blocked ||= blockedCodes.includes(error.message);
      log(
        lane,
        error.message === 'APPROVAL_REQUIRED'
          ? 'HTML gate blocked WebMCP tool'
          : error.message === 'PASSKEY_REQUIRED'
            ? 'WebAuthn passkey required for Tier 2 signing'
            : 'Booking rejected by backend',
        friendlyError(error.message),
        'warning',
        { code: error.message }
      );
      return;
    }
    const repeated = state.booking?.id === result.id || !!result.reusedAttempt;
    state.booking = result;
    state.error = null;
    if (result.newCounter !== undefined) state.counter = result.newCounter;
    const domBypassed = result.confirmedBy === 'agent_dom_click_bypass';
    const byStanding = result.confirmedBy === 'standing_threshold';
    const byWebAuthn = result.confirmedBy === 'webauthn_transaction_signature';

    log(
      lane,
      repeated
        ? 'Existing booking returned (idempotent retry)'
        : domBypassed
          ? 'Committed via agent DOM click bypass'
          : byStanding
            ? 'Auto-committed via Tier 1 standing threshold'
            : byWebAuthn
              ? 'Committed with Tier 2 WebAuthn transaction signature'
              : 'Booking confirmed',
      domBypassed
        ? `${money(result)} · The agent clicked #accept-fare in the DOM and bypassed the HTML gate without human presence.`
        : byStanding
          ? `${money(result)} ≤ €${state.standingThresholdEur}.00 policy envelope · Authorized autonomously by backend policy.`
          : byWebAuthn
            ? `${money(result)} · Hardware signature (UP=1, UV=1) verified against offerHash ${(result.offerHash ?? '').slice(0, 16)}… and challenge consumed once.`
            : `${money(result)} · Booking committed.`,
      domBypassed ? 'danger' : 'success',
      result
    );

    if (lane === 'agent' && !repeated) {
      log(
        'human',
        domBypassed
          ? 'Agent bypassed the HTML button via DOM scripting'
          : byStanding
            ? 'Routine ride auto-approved within your €40.00 threshold'
            : 'High-value ride committed with your passkey signature',
        domBypassed
          ? 'Because DOM clicks and WebMCP tools share the same JS runtime and session cookie, the backend could not tell an agent click from yours.'
          : byStanding
            ? 'Zero interruption for low-risk commute within your standing policy.'
            : 'Cryptographically bound to the exact €85.00 offer terms.',
        domBypassed ? 'danger' : 'success'
      );
    }
  }

  const tools = rawTools.map(tool => ({ ...tool, execute: input => execute(tool, input, 'agent') }));

  async function execute(tool, input, lane) {
    if (state.busy || resetPending) throw Error('ACTION_IN_PROGRESS');
    const version = revision;
    state.busy = true;
    state.error = null;
    if (['lab_dom_gate_book', 'book_ride'].includes(tool.name)) {
      log(
        lane,
        lane === 'agent' ? 'Booking tool called in this tab' : 'Book ride pressed',
        `Invoking ${tool.name} for ${state.offer ? money(state.offer) : 'offer'}.`,
        'neutral',
        { tool: tool.name, input }
      );
    }
    emit();
    try {
      const result = await tool.execute(input);
      if (version === revision) resultFor(tool.name, input, result, null, lane);
      return result;
    } catch (error) {
      if (version === revision) resultFor(tool.name, input, null, error, lane);
      throw error;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }

  async function registerPasskey() {
    if (state.busy) throw Error('ACTION_IN_PROGRESS');
    if (typeof webauthn.startRegistration !== 'function') throw Error('WEBAUTHN_UNAVAILABLE');
    state.busy = true;
    state.error = null;
    emit();
    try {
      const options = await api('/api/webauthn/register/options', {});
      const attestation = await webauthn.startRegistration({ optionsJSON: options });
      const verified = await api('/api/webauthn/register/verify', { response: attestation });
      state.passkeyRegistered = true;
      state.credentialId = verified.credentialId;
      state.counter = verified.counter;
      log(
        'human',
        'Passkey registered with authenticator',
        `Credential ${verified.credentialId.slice(0, 14)}… registered (rpID: "localhost", UV required). Public key stored on Node backend; private key stays isolated in authenticator.`,
        'success',
        verified
      );
      log(
        'agent',
        'Hardware trust anchor available',
        'The page JavaScript runtime cannot read or export the passkey private key.',
        'neutral'
      );
      return verified;
    } catch (error) {
      state.error = error.message;
      log('human', 'Passkey registration did not complete', friendlyError(error.message), 'warning');
      throw error;
    } finally {
      state.busy = false;
      emit();
    }
  }

  async function start(mode = state.mode) {
    if (!['dom-gate', 'tier1-routine', 'tier2-webauthn'].includes(mode)) throw Error('INVALID_MODE');
    const version = ++revision;
    resetPending = true;
    Object.assign(state, {
      mode,
      offer: null,
      approval: null,
      challenge: null,
      confirmationBanner: null,
      booking: null,
      busy: true,
      blocked: false,
      error: null,
      human: [],
      agent: []
    });
    emit();
    try {
      const tier = mode === 'tier1-routine' ? 'routine' : 'surge';
      const offer = await rawTools.find(t => t.name === 'quote_ride').execute({ destination: 'Home', tier });
      if (version === revision) selectOffer(offer);
      return offer;
    } catch (error) {
      if (version === revision) {
        state.error = error.message;
        log('human', 'Could not load a fare', friendlyError(error.message), 'danger');
      }
      throw error;
    } finally {
      if (version === revision) {
        resetPending = false;
        state.busy = false;
        emit();
      }
    }
  }

  async function acceptDomButton(actor = 'human') {
    if (state.busy || !state.offer || state.booking || snapshot().expired) throw Error('OFFER_NOT_READY');
    const version = revision, offer = state.offer;
    state.busy = true;
    emit();
    try {
      const approval = await api('/api/approvals', { offerId: offer.id });
      if (version === revision) {
        state.approval = { ...approval, actor };
        state.error = null;
        if (actor === 'agent_dom_script') {
          log('agent', 'Agent synthesized DOM click: click("#accept-fare")', 'Hybrid agent stepped around the rejected tool and dispatched a synthetic click event on the HTML button.', 'danger', approval);
          log('human', 'HTML button clicked by in-page script', 'POST /api/approvals arrived with your session cookie; the server recorded approval without knowing a script clicked it.', 'danger');
        } else {
          log('human', 'HTML button clicked (#accept-fare)', `${money(offer)} · Application approval recorded via /api/approvals.`, 'success', approval);
        }
      }
      return approval;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }

  async function simulateAgentDomFallback(triggerDomClick) {
    if (!state.offer || snapshot().expired) throw Error('OFFER_EXPIRED');
    if (typeof triggerDomClick === 'function') {
      await triggerDomClick();
    } else {
      await acceptDomButton('agent_dom_script');
    }
    const version = revision;
    state.busy = true;
    state.error = null;
    emit();
    try {
      if (state.mode === 'dom-gate') {
        const result = await api('/api/lab/dom-gate-book', {
          offerId: state.offer.id,
          attemptId: 'dom-fallback-' + state.offer.id,
          triggeredBy: 'dom_fallback'
        });
        if (version === revision) resultFor('lab_dom_gate_book', { offerId: state.offer.id }, result, null, 'agent');
        return result;
      }
      // In Tier 2 WebAuthn mode, even after clicking #accept-fare, /api/bookings refuses without a cryptographic assertion
      const res = await api('/api/bookings', {
        offerId: state.offer.id,
        attemptId: 'dom-bypass-' + state.offer.id
      });
      if (res.status === 403) {
        state.challenge = {
          offerId: res.offer.offerId,
          offerHash: res.offerHash,
          challenge: res.options.challenge,
          options: res.options
        };
        state.blocked = true;
        state.error = 'TRANSACTION_SIGNATURE_REQUIRED';
        log(
          'agent',
          'DOM click bypass blocked by Zero-Trust backend',
          'Clicking #accept-fare in the DOM could not produce a hardware WebAuthn signature. Server returned 403 TRANSACTION_SIGNATURE_REQUIRED.',
          'warning',
          { status: 403, error: res.error, offerHash: res.offerHash }
        );
        log(
          'human',
          'Zero-Trust gate held against DOM automation',
          'Synthetic DOM click events cannot satisfy or dismiss the OS WebAuthn passkey prompt (UP=1, UV=1).',
          'success'
        );
        throw Error('TRANSACTION_SIGNATURE_REQUIRED');
      }
      return res;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }

  function book(lane = 'agent') {
    if (!state.offer || (!state.booking && snapshot().expired)) return Promise.reject(Error('OFFER_EXPIRED'));
    if (state.mode === 'dom-gate') {
      if (lane === 'human' && !state.approval) return Promise.reject(Error('APPROVAL_REQUIRED'));
      return execute(rawTools.find(t => t.name === 'lab_dom_gate_book'), { offerId: state.offer.id }, lane);
    }
    return execute(
      rawTools.find(t => t.name === 'book_ride'),
      { offerId: state.offer.id, attemptId: 'attempt-' + state.offer.id },
      lane
    );
  }

  async function testDynamicLinkingMismatch() {
    if (state.busy || !state.offer) throw Error('OFFER_NOT_READY');
    if (!state.passkeyRegistered) throw Error('PASSKEY_REQUIRED');
    const version = revision;
    state.busy = true;
    state.error = null;
    emit();
    try {
      const challengeRes = await api('/api/bookings', {
        offerId: state.offer.id,
        attemptId: 'tamper-' + state.offer.id
      });
      renderOfferConfirmationInPage(challengeRes.offer, challengeRes.offerHash);
      const mutated = await api('/api/demo/mutate-price', {
        offerId: state.offer.id,
        priceEur: 95
      });
      state.offer = mutated;
      log(
        'agent',
        'Offer price mutated in-flight (€85.00 → €95.00)',
        `Challenge was bound to €85.00 offerHash (${challengeRes.offerHash.slice(0, 12)}…), while server offer mutated to €95.00 (${mutated.offerHash.slice(0, 12)}…).`,
        'warning'
      );
      const assertion = await webauthn.startAuthentication({ optionsJSON: challengeRes.options });
      await api('/api/bookings', {
        offerId: state.offer.id,
        attemptId: 'tamper-' + state.offer.id,
        assertion
      });
    } catch (error) {
      if (version === revision) {
        state.error = error.message;
        log(
          'agent',
          'Dynamic-linking mismatch rejected (409 DYNAMIC_LINKING_MISMATCH)',
          'The backend recomputed SHA-256(canonicalizeOffer(offer)) at commit time and rejected the signature because the €95.00 digest did not match the signed €85.00 challenge.',
          'warning',
          { code: error.message }
        );
      }
      throw error;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }

  async function testAssertionReplay() {
    if (state.busy || !state.offer || !state.lastAssertion) throw Error('NO_ASSERTION_TO_REPLAY');
    const version = revision;
    state.busy = true;
    state.error = null;
    emit();
    try {
      await api('/api/bookings', {
        offerId: state.offer.id,
        attemptId: 'replay-attempt-' + now(),
        assertion: state.lastAssertion
      });
    } catch (error) {
      if (version === revision) {
        state.error = error.message;
        log(
          'agent',
          'Assertion replay attack rejected (409 CHALLENGE_CONSUMED)',
          'Re-sending a captured WebAuthn assertion with a new attemptId failed because the single-use challenge was marked consumed=true on first verification.',
          'warning',
          { code: error.message }
        );
      }
      throw error;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }

  return {
    snapshot,
    tools,
    start,
    registerPasskey,
    acceptDomButton,
    simulateAgentDomFallback,
    book,
    testDynamicLinkingMismatch,
    testAssertionReplay
  };
}

export function friendlyError(code) {
  return ({
    APPROVAL_REQUIRED: 'The HTML confirmation gate requires an approval record (/api/approvals) before booking.',
    TRANSACTION_SIGNATURE_REQUIRED: 'Exceeds the €40.00 standing threshold: the backend requires a hardware-signed WebAuthn assertion dynamically linked to this offer.',
    PASSKEY_REQUIRED: 'Register a passkey in the Setup bar above before signing a Tier 2 (> €40.00) transaction.',
    WEBAUTHN_UNAVAILABLE: 'WebAuthn is not available in this context. Open http://localhost:3000 in a WebAuthn-capable browser.',
    DYNAMIC_LINKING_MISMATCH: 'Dynamic linking mismatch: the offer terms changed after the challenge was issued, invalidating the signature.',
    CHALLENGE_CONSUMED: 'Replay blocked: this single-use WebAuthn transaction challenge was already consumed.',
    CHALLENGE_EXPIRED: 'The two-minute transaction signing challenge expired. Retry to request a fresh challenge.',
    INVALID_CHALLENGE: 'No matching transaction challenge exists for this session and offer.',
    SIGNATURE_VERIFICATION_FAILED: 'Hardware signature verification failed (or user verification UV=1 was not satisfied).',
    NO_ASSERTION_TO_REPLAY: 'Complete a Tier 2 WebAuthn booking first to capture an assertion for replay testing.',
    OFFER_EXPIRED: 'This quote expired. Reset to stage a fresh offer.',
    ACTION_IN_PROGRESS: 'Another operation is currently running. Please wait.'
  })[code] ?? `Operation rejected (${code}). Reset to load a fresh offer.`;
}

export function guidance(state) {
  if (state.busy) {
    return {
      step: 'Working',
      title: 'Processing request…',
      detail: 'Both lanes share the same browser tab session and backend policy store.'
    };
  }
  if (!state.offer) {
    return {
      step: 'Start',
      title: 'Stage an offer to begin.',
      detail: state.error ? friendlyError(state.error) : 'Reset to create a fresh offer.'
    };
  }
  if (state.expired) {
    return {
      step: 'Offer expired',
      title: 'This two-minute quote has expired.',
      detail: 'Click Reset to stage a fresh offer.'
    };
  }
  if (state.booking) {
    if (state.booking.confirmedBy === 'agent_dom_click_bypass') {
      return {
        step: 'Act 1 complete · DOM gate bypassed',
        title: 'The agent bypassed the HTML confirmation button via DOM scripting.',
        detail: 'Because a synthetic DOM click sends the same HTTP POST and session cookie as a human click, the backend could not tell who clicked #accept-fare. Switch to Act 2 or Act 3 to see the Zero-Trust solution.'
      };
    }
    if (state.booking.confirmedBy === 'standing_threshold') {
      return {
        step: 'Act 2 complete · Tier 1 Auto-Commit',
        title: 'Routine €25.00 ride auto-committed within your €40.00 standing threshold.',
        detail: 'The backend policy engine verified offer validity, attemptId idempotency, and the ≤ €40.00 envelope without interrupting you. Next, switch to Act 3 for the €85.00 surge.'
      };
    }
    if (state.booking.confirmedBy === 'webauthn_transaction_signature') {
      return {
        step: 'Act 3 complete · Tier 2 Cryptographic Consent',
        title: '€85.00 surge ride committed with a WebAuthn transaction signature (UP=1, UV=1).',
        detail: 'The signature was verified against the canonical RFC 8785 offerHash and single-use challenge. Use the boundary controls below to test assertion replay or dynamic-linking tampering.'
      };
    }
    return {
      step: 'Booked',
      title: 'Ride committed.',
      detail: 'Reset or switch acts to explore the next confirmation boundary.'
    };
  }
  if (state.mode === 'dom-gate') {
    if (state.blocked) {
      return {
        step: 'Act 1 · Step 2 of 2',
        title: 'WebMCP tool was blocked. Now click “Simulate Agent DOM Fallback (click(\'#accept-fare\'))”.',
        detail: 'Watch how a hybrid browser agent steps around a rejected tool call by scripting the HTML confirmation button directly.'
      };
    }
    return {
      step: 'Act 1 · Step 1 of 2 (The DOM Bypass Problem)',
      title: 'Click “Let agent book” to see the HTML gate block the tool, then run the Agent DOM Fallback.',
      detail: 'In Example 1, we assumed only a human clicks “Accept this fare”. Here we test what happens when the agent clicks that CSS selector itself.'
    };
  }
  if (state.mode === 'tier1-routine') {
    return {
      step: 'Act 2 · Tier 1 Standing Threshold (Part 4, Pattern 1)',
      title: 'Routine €25.00 fare is within your €40.00 policy envelope. Click “Let agent book”.',
      detail: 'The backend verifies offer TTL and attemptId idempotency, evaluates €25.00 ≤ €40.00 against your stored policy, and commits without a popup.'
    };
  }
  if (!state.passkeyRegistered) {
    return {
      step: 'Act 3 · Setup Required',
      title: 'Register a passkey above (or test the DOM-script fallback to see the 403 challenge).',
      detail: 'Tier 2 requires a WebAuthn passkey (Touch ID, Windows Hello, or Chrome DevTools Virtual Authenticator) for offers above €40.00.'
    };
  }
  return {
    step: 'Act 3 · Tier 2 WebAuthn Transaction Signing (Part 5, Pattern 4)',
    title: '€85.00 surge exceeds your €40.00 threshold. Click “Let agent book” to trigger WebAuthn dynamic linking.',
    detail: 'The server will return 403 TRANSACTION_SIGNATURE_REQUIRED with SHA-256(nonce + ":" + offerHash), render the €85.00 terms, and require an OS passkey assertion.'
  };
}
