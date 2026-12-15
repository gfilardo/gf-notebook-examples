import { createMisalignmentTools } from './misalignment.mjs';
import { createTools } from './tools.mjs';

// One synchronized application state for the visual UI, guided callbacks, and native WebMCP tool callbacks.
export function createLab({ api, now = Date.now, onChange = () => {} }) {
  let revision = 0, resetPending = false;
  const state = {
    mode: 'legacy',
    offer: null,
    approval: null,
    booking: null,
    busy: false,
    blocked: false,
    error: null,
    human: [],
    agent: []
  };
  const emit = () => onChange(snapshot());
  const money = offer => new Intl.NumberFormat('en', { style: 'currency', currency: offer.currency }).format(offer.priceCents / 100);
  const log = (lane, title, detail, tone = 'neutral', data) => {
    state[lane].push({ title, detail, tone, time: now(), ...(data === undefined ? {} : { data }) });
  };
  function snapshot() {
    return structuredClone({ ...state, expired: !!state.offer && !state.booking && now() >= state.offer.expiresAt });
  }
  function selectOffer(offer) {
    state.offer = offer;
    state.approval = null;
    state.booking = null;
    state.blocked = false;
    state.error = null;
    state.human = [];
    state.agent = [];
    log('human', 'Fare displayed', `${money(offer)} (surged from €25.00 usual fare) · v${offer.version ?? 1}. Fare acceptance has not been given.`, 'warning', offer);
    log('agent', 'Quote available in shared page state', `${money(offer)} · Same offerId and version (v${offer.version ?? 1}) as the screen. No booking requested.`, 'neutral', offer);
  }
  function resultFor(name, input, result, error, lane = 'agent') {
    if (name === 'lab_quote' || name === 'reserve_ride') {
      if (!error) selectOffer(result);
      return;
    }
    if (!['lab_legacy_book', 'lab_checked_book', 'book_ride'].includes(name)) return;
    if (!state.offer || input.offerId !== state.offer.id) {
      log(lane, 'Another offer used', 'This operation did not change the selected offer shown above.', 'neutral', { name, input, result, error: error?.message });
      return;
    }
    if (error) {
      state.error = error.message;
      const approvalMissing = error.message === 'APPROVAL_REQUIRED';
      state.blocked ||= approvalMissing;
      log(
        lane,
        approvalMissing ? 'Approval check blocked booking' : 'Booking was not confirmed',
        approvalMissing ? 'No approval exists for this fare. No ride was booked.' : friendlyError(error.message),
        'warning',
        { code: error.message }
      );
      return;
    }
    const repeated = state.booking?.id === result.id;
    state.booking = { ...result, approvalChecked: result.approvalChecked ?? name === 'book_ride' };
    state.error = null;
    if (state.booking.approvalChecked) {
      if (!state.approval) {
        state.approval = { id: input.approvalId, offerId: input.offerId, recorded: true, consumed: true };
      } else {
        state.approval = { ...state.approval, consumed: true };
      }
    }
    const checked = result.approvalChecked ?? name === 'book_ride';
    log(
      lane,
      repeated ? 'Existing booking returned' : 'Booking confirmed',
      checked
        ? `${money(result)} · The service verified approval and attemptId idempotency for this offer.`
        : `${money(result)} · The service did not check fare acceptance.`,
      checked ? 'success' : 'danger',
      result
    );
    if (lane === 'agent' && !repeated) {
      log(
        'human',
        'Booking appeared from the tool',
        state.approval
          ? 'The shared screen now shows the booked ride.'
          : 'The shared screen now shows a booking, although you never accepted the fare.',
        state.approval ? 'success' : 'danger'
      );
    }
  }
  const readSelection = () => {
    const current = snapshot();
    const activeApproval = current.approval && !current.approval.revoked ? current.approval : null;
    return {
      offer: current.offer,
      offerId: current.offer?.id ?? null,
      approval: current.approval,
      approvalId: activeApproval?.id ?? null,
      booking: current.booking,
      expired: current.expired
    };
  };
  const rawTools = [...createMisalignmentTools(api), ...createTools(api, () => {}, readSelection)];
  const tools = rawTools.map(tool => ({ ...tool, execute: input => execute(tool, input, 'agent') }));
  async function execute(tool, input, lane) {
    if (state.busy || resetPending) throw Error('ACTION_IN_PROGRESS');
    const version = revision;
    state.busy = true;
    state.error = null;
    if (['lab_legacy_book', 'lab_checked_book', 'book_ride'].includes(tool.name)) {
      log(
        lane,
        lane === 'agent' ? 'Booking tool called in this tab' : 'Book ride pressed',
        state.approval ? 'Offer submitted. Approval is recorded in shared application state.' : 'Offer submitted. No fare approval is recorded.',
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
  async function start(mode = state.mode) {
    if (!['legacy', 'checked'].includes(mode)) throw Error('INVALID_MODE');
    // Discard responses from an older comparison, including approvals already in flight.
    const version = ++revision;
    resetPending = true;
    Object.assign(state, {
      mode,
      offer: null,
      approval: null,
      booking: null,
      busy: true,
      blocked: false,
      error: null,
      human: [],
      agent: []
    });
    emit();
    try {
      const offer = await rawTools.find(t => t.name === 'lab_quote').execute({});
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
  async function accept() {
    if (state.busy || !state.offer || state.booking || snapshot().expired) throw Error('OFFER_NOT_READY');
    if (state.approval && !state.approval.revoked) return state.approval;
    const version = revision, offer = state.offer;
    state.busy = true;
    emit();
    try {
      const approval = await api('/api/approvals', { offerId: offer.id });
      if (version === revision) {
        state.approval = approval;
        state.error = null;
        log('human', 'Fare accepted', `${money(offer)} · Approval recorded for offer v${offer.version ?? 1} and written to shared page state.`, 'success', approval);
        log('agent', 'Approval now available in shared page state', `Synchronized approvalId (${approval.id.slice(0, 8)}…) is ready for booking.`, 'success', { offerId: offer.id, approvalId: approval.id });
      }
      return approval;
    } catch (error) {
      if (version === revision) {
        state.error = error.message;
        log('human', 'Acceptance not recorded', friendlyError(error.message), 'warning');
      }
      throw error;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }
  function book(lane = 'agent') {
    if (!state.offer || (!state.booking && snapshot().expired)) return Promise.reject(Error('OFFER_EXPIRED'));
    if (lane === 'human' && (!state.approval || state.approval.revoked)) return Promise.reject(Error('APPROVAL_REQUIRED'));
    const name = state.mode === 'legacy' ? 'lab_legacy_book' : 'lab_checked_book';
    return execute(rawTools.find(t => t.name === name), { offerId: state.offer.id }, lane);
  }
  async function changePrice(priceCents = 9500) {
    if (state.busy || !state.offer) throw Error('OFFER_NOT_READY');
    const version = revision;
    state.busy = true;
    emit();
    try {
      const updated = await api('/api/demo/price', { priceCents });
      if (version === revision) {
        log('human', 'Server fare changed to €95.00', `Dynamic pricing bumped server conditions to v${updated.version ?? 2}. Prior approval remains bound to the €85.00 v1 offer.`, 'warning', updated);
        log('agent', 'Offer version drift detected on commit', 'Attempting to commit the old €85.00 quote will now fail with PRICE_CHANGED until a fresh quote is approved.', 'warning', updated);
      }
      return updated;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }
  async function expireOffer() {
    if (state.busy || !state.offer) throw Error('OFFER_NOT_READY');
    const version = revision;
    state.busy = true;
    emit();
    try {
      const expiredOffer = await api('/api/demo/expire', { offerId: state.offer.id });
      if (version === revision) {
        state.offer = expiredOffer;
        log('human', 'Quote TTL expired (2 minutes elapsed)', 'The short-lived offer window closed. New approvals or commits are blocked; already-committed bookings stay inspectable on retry.', 'warning', expiredOffer);
        log('agent', 'Offer TTL expired', 'New booking attempts will return OFFER_EXPIRED; idempotent retries of an existing attemptId still return the recorded receipt.', 'warning');
      }
      return expiredOffer;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }
  async function testCrossAccount() {
    if (state.busy || !state.offer) throw Error('OFFER_NOT_READY');
    const version = revision;
    state.busy = true;
    state.error = null;
    emit();
    try {
      await api('/api/demo/cross-account', { offerId: state.offer.id });
    } catch (error) {
      if (version === revision) {
        state.error = error.message;
        log('agent', 'Cross-account approval rejected', 'The backend verified that the supplied approvalId belongs to another account and rejected the commit with NOT_FOUND.', 'warning', { code: error.message });
      }
      throw error;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }
  async function simulateLostResponseRetry() {
    if (state.busy || !state.offer) throw Error('OFFER_NOT_READY');
    const version = revision;
    state.busy = true;
    state.error = null;
    const attemptId = 'lab-' + state.offer.id;
    emit();
    try {
      log('agent', 'Attempt 1 sent (response lost in transit)', `POST /api/lab/checked-book with attemptId "${attemptId}". Server committed the ride and consumed approvalId, but the HTTP response dropped.`, 'warning', { offerId: state.offer.id, attemptId, simulatedDrop: true });
      await api('/api/lab/checked-book', { offerId: state.offer.id, attemptId });
      log('agent', 'Attempt 2 retry with identical attemptId', `Retrying with the same attemptId "${attemptId}". Server checks idempotency store before approval consumption.`, 'neutral', { offerId: state.offer.id, attemptId, retry: true });
      const retryResult = await api('/api/lab/checked-book', { offerId: state.offer.id, attemptId });
      if (version === revision) {
        resultFor('lab_checked_book', { offerId: state.offer.id }, retryResult, null, 'agent');
      }
      return retryResult;
    } catch (error) {
      if (version === revision) {
        resultFor('lab_checked_book', { offerId: state.offer.id }, null, error, 'agent');
      }
      throw error;
    } finally {
      if (version === revision) {
        state.busy = false;
        emit();
      }
    }
  }
  async function cancelOrRevoke() {
    if (state.busy || !state.offer) throw Error('OFFER_NOT_READY');
    const version = revision;
    state.busy = true;
    state.error = null;
    emit();
    try {
      if (state.booking && state.booking.status === 'BOOKED') {
        const cancelled = await api('/api/cancel', { bookingId: state.booking.id });
        if (version === revision) {
          state.booking = { ...state.booking, ...cancelled };
          log('human', 'Post-commit cancellation executed', 'Ride cancelled after commit via dedicated domain transition. Disclosed €12.00 post-dispatch cancellation terms apply.', 'warning', cancelled);
          log('agent', 'Booking state transitioned to CANCELLED', 'Stopping a browser tool cannot undo a committed ride; post-commit cancellation is an explicit stateful operation.', 'neutral', cancelled);
        }
        return cancelled;
      }
      if (state.approval && !state.approval.revoked) {
        const revoked = await api('/api/revoke', { approvalId: state.approval.id });
        if (version === revision) {
          state.approval = { ...state.approval, revoked: true };
          log('human', 'Pre-commit approval revoked', 'Unconsumed approvalId was revoked while the offer was still staged.', 'warning', revoked);
          log('agent', 'Approval revoked before commit', 'Subsequent booking attempts with this approvalId will be rejected with APPROVAL_REVOKED.', 'warning', revoked);
        }
        return revoked;
      }
      throw Error('OFFER_NOT_READY');
    } catch (error) {
      if (version === revision) state.error = error.message;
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
    accept,
    book,
    changePrice,
    expireOffer,
    testCrossAccount,
    simulateLostResponseRetry,
    cancelOrRevoke
  };
}

export function friendlyError(code) {
  return ({
    APPROVAL_REQUIRED: 'Accept the displayed fare before trying again.',
    OFFER_EXPIRED: 'This quote expired. Reset to get a fresh offer.',
    PRICE_CHANGED: 'The fare changed on the server. Reset and review the new offer.',
    APPROVAL_REVOKED: 'Approval was withdrawn. Start with a fresh offer.',
    APPROVAL_ALREADY_USED: 'This single-use approval was already consumed by a prior booking.',
    OFFER_ALREADY_BOOKED: 'This offer has already been booked. Reset to get a fresh offer.',
    APPROVAL_MISMATCH: 'The approval does not match this offer version. Reset and approve the current offer.',
    ATTEMPT_REUSED_WITH_DIFFERENT_INPUT: 'This attemptId was already used with different booking inputs.',
    ACTION_IN_PROGRESS: 'Another operation is still running. Please wait.',
    NETWORK_ERROR: 'The service could not be reached. The booking outcome may be unknown; retry the same offer to inspect it.',
    OFFER_NOT_READY: 'Load a valid, unbooked offer before performing this action.',
    NOT_FOUND: 'The offer or approval could not be found for this account.'
  })[code] ?? 'The operation could not be confirmed. Reset to load a fresh offer, or inspect the technical details.';
}

export function guidance(state) {
  if (state.busy) return { step: 'Working', title: state.offer ? 'Updating the shared application…' : 'Loading a fresh offer…', detail: 'Both lanes use the same application session.' };
  if (!state.offer) return { step: 'Start', title: 'Load a ride to begin.', detail: state.error ? friendlyError(state.error) : 'Reset to create a fresh offer.' };
  if (state.expired) return { step: 'New offer needed', title: 'This quote has expired.', detail: 'Reset to create a fresh offer with no prior approval.' };
  if (state.booking) {
    if (state.booking.status === 'CANCELLED') {
      return { step: 'Post-commit cancellation', title: 'The committed ride was cancelled under the offer’s terms.', detail: 'Post-commit cancellation is an explicit domain transition (€12.00 fee after dispatch). Reset to start a fresh offer.' };
    }
    if (!state.booking.approvalChecked && !state.approval) return { step: 'Step 1 of 3 · Gap exposed', title: 'A ride was booked without fare acceptance.', detail: 'The screen now reflects that booking. Try with the approval check to repeat the request against the corrected service.' };
    return { step: 'Comparison complete', title: state.booking.approvalChecked ? 'The service checked approval before booking.' : 'You accepted before booking; the gap stayed hidden.', detail: state.booking.approvalChecked ? 'The same offer and approval are reflected in both lanes. Retry to test idempotency, or reset to explore again.' : 'Reset and let the agent book before accepting to expose the missing check.' };
  }
  if (state.approval?.revoked) {
    return { step: 'Pre-commit abandonment', title: 'Approval was revoked before booking.', detail: 'Try letting the agent book to see APPROVAL_REVOKED, or click Accept fare to issue a fresh approval.' };
  }
  if (state.approval) return { step: state.mode === 'checked' ? 'Step 3 of 3' : 'Explore freely', title: 'The fare is accepted. Let the agent book again.', detail: 'The service can now find approval for this exact offer. The human Book ride button also works.' };
  if (state.mode === 'checked') return { step: 'Step 2 of 3', title: state.blocked ? 'The booking was blocked. Accept the fare above, then retry.' : 'Leave the new fare unaccepted and click “Let agent book”.', detail: state.blocked ? 'Nothing was booked. Approval must be recorded before this operation can succeed.' : 'Switching checks created a fresh offer, so earlier approval cannot carry over.' };
  return { step: 'Step 1 of 3', title: 'Leave the fare unaccepted and click “Let agent book”.', detail: 'The disabled Book ride button shows the screen’s rule. You can also accept first to explore the normal human journey.' };
}
