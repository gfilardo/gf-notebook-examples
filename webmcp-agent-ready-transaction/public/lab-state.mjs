import { createMisalignmentTools } from './misalignment.mjs';
import { createTools } from './tools.mjs';

// One application state for the screen, guided callbacks and native tool callbacks.
export function createLab({ api, now = Date.now, onChange = () => {} }) {
  let revision = 0, resetPending = false;
  const state = { mode: 'legacy', offer: null, approval: null, booking: null,
    busy: false, blocked: false, error: null, human: [], agent: [] };
  const emit = () => onChange(snapshot());
  const money = offer => new Intl.NumberFormat('en', { style: 'currency', currency: offer.currency }).format(offer.priceCents / 100);
  const log = (lane, title, detail, tone = 'neutral', data) => {
    state[lane].push({ title, detail, tone, time: now(), ...(data === undefined ? {} : { data }) });
  };
  function snapshot() {
    return structuredClone({ ...state, expired: !!state.offer && !state.booking && now() >= state.offer.expiresAt });
  }
  function selectOffer(offer) {
    state.offer = offer; state.approval = null; state.booking = null;
    state.blocked = false; state.error = null; state.human = []; state.agent = [];
    log('human', 'Fare displayed', `${money(offer)} · Surge pricing. Fare acceptance has not been given.`, 'warning', offer);
    log('agent', 'Quote available in this tab', `${money(offer)} · Same offer as the screen. No booking requested.`, 'neutral', offer);
  }
  function resultFor(name, input, result, error, lane = 'agent') {
    if (name === 'lab_quote' || name === 'quote_ride') {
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
      log(lane, approvalMissing ? 'Approval check blocked booking' : 'Booking was not confirmed',
        approvalMissing ? 'No approval exists for this fare. No ride was booked.' : friendlyError(error.message), 'warning', { code: error.message });
      return;
    }
    const repeated = state.booking?.id === result.id;
    state.booking = { ...result, approvalChecked: result.approvalChecked ?? name === 'book_ride' }; state.error = null;
    if (state.booking.approvalChecked && !state.approval) state.approval = { id: input.approvalId, offerId: input.offerId, recorded: true };
    const checked = result.approvalChecked ?? name === 'book_ride';
    log(lane, repeated ? 'Existing booking returned' : 'Booking confirmed',
      checked ? `${money(result)} · The service verified approval for this offer.` : `${money(result)} · The service did not check fare acceptance.`,
      checked ? 'success' : 'danger', result);
    if (lane === 'agent' && !repeated) {
      log('human', 'Booking appeared from the tool',
        state.approval ? 'The shared screen now shows the booked ride.' : 'The shared screen now shows a booking, although you never accepted the fare.',
        state.approval ? 'success' : 'danger');
    }
  }
  const rawTools = [...createMisalignmentTools(api), ...createTools(api)];
  const tools = rawTools.map(tool => ({ ...tool, execute: input => execute(tool, input, 'agent') }));
  async function execute(tool, input, lane) {
    if (state.busy || resetPending) throw Error('ACTION_IN_PROGRESS');
    const version = revision;
    state.busy = true; state.error = null;
    if (['lab_legacy_book', 'lab_checked_book', 'book_ride'].includes(tool.name)) {
      log(lane, lane === 'agent' ? 'Booking tool called in this tab' : 'Book ride pressed',
        state.approval ? 'Offer submitted. Approval is recorded in the application.' : 'Offer submitted. No fare approval is recorded.',
        'neutral', { tool: tool.name, input });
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
      if (version === revision) { state.busy = false; emit(); }
    }
  }
  async function start(mode = state.mode) {
    if (!['legacy', 'checked'].includes(mode)) throw Error('INVALID_MODE');
    // Discard responses from an older comparison, including approvals already in flight.
    const version = ++revision;
    resetPending = true;
    Object.assign(state, { mode, offer: null, approval: null, booking: null, busy: true,
      blocked: false, error: null, human: [], agent: [] });
    emit();
    try {
      const offer = await rawTools.find(t => t.name === 'lab_quote').execute({});
      if (version === revision) selectOffer(offer);
      return offer;
    } catch (error) {
      if (version === revision) { state.error = error.message; log('human', 'Could not load a fare', friendlyError(error.message), 'danger'); }
      throw error;
    } finally {
      if (version === revision) { resetPending = false; state.busy = false; emit(); }
    }
  }
  async function accept() {
    if (state.busy || !state.offer || state.booking || snapshot().expired) throw Error('OFFER_NOT_READY');
    if (state.approval) return state.approval;
    const version = revision, offer = state.offer;
    state.busy = true; emit();
    try {
      const approval = await api('/api/approvals', { offerId: offer.id });
      if (version === revision) {
        state.approval = approval; state.error = null;
        log('human', 'Fare accepted', `${money(offer)} · Approval recorded for this exact offer.`, 'success', approval);
        log('agent', 'Approval now available', 'The person accepted the fare. A retry can use the recorded approval.', 'success');
      }
      return approval;
    } catch (error) {
      if (version === revision) { state.error = error.message; log('human', 'Acceptance not recorded', friendlyError(error.message), 'warning'); }
      throw error;
    } finally {
      if (version === revision) { state.busy = false; emit(); }
    }
  }
  function book(lane = 'agent') {
    if (!state.offer || snapshot().expired) return Promise.reject(Error('OFFER_EXPIRED'));
    if (lane === 'human' && !state.approval) return Promise.reject(Error('APPROVAL_REQUIRED'));
    const name = state.mode === 'legacy' ? 'lab_legacy_book' : 'lab_checked_book';
    return execute(rawTools.find(t => t.name === name), { offerId: state.offer.id }, lane);
  }
  return { snapshot, tools, start, accept, book };
}
export function friendlyError(code) {
  return ({ APPROVAL_REQUIRED: 'Accept the displayed fare before trying again.',
    OFFER_EXPIRED: 'This quote expired. Reset to get a fresh offer.',
    PRICE_CHANGED: 'The fare changed. Reset and review the new offer.',
    APPROVAL_REVOKED: 'Approval was withdrawn. Start with a fresh offer.',
    ACTION_IN_PROGRESS: 'Another operation is still running. Please wait.',
    NETWORK_ERROR: 'The service could not be reached. The booking outcome may be unknown; retry the same offer to inspect it.',
    OFFER_NOT_READY: 'Load a valid, unbooked offer before accepting.',
    NOT_FOUND: 'The offer or approval could not be found. Reset to try again.' })[code] ?? 'The operation could not be confirmed. Reset to load a fresh offer, or inspect the technical details.';
}
export function guidance(state) {
  if (state.busy) return { step: 'Working', title: state.offer ? 'Updating the shared application…' : 'Loading a fresh offer…', detail: 'Both lanes use the same application session.' };
  if (!state.offer) return { step: 'Start', title: 'Load a ride to begin.', detail: state.error ? friendlyError(state.error) : 'Reset to create a fresh offer.' };
  if (state.expired) return { step: 'New offer needed', title: 'This quote has expired.', detail: 'Reset to create a fresh offer with no prior approval.' };
  if (state.booking) {
    if (!state.booking.approvalChecked && !state.approval) return { step: 'Step 1 of 3 · Gap exposed', title: 'A ride was booked without fare acceptance.', detail: 'The screen now reflects that booking. Try with the approval check to repeat the request against the corrected service.' };
    return { step: 'Comparison complete', title: state.booking.approvalChecked ? 'The service checked approval before booking.' : 'You accepted before booking; the gap stayed hidden.', detail: state.booking.approvalChecked ? 'The same offer and approval are reflected in both lanes. Reset to explore again.' : 'Reset and let the agent book before accepting to expose the missing check.' };
  }
  if (state.approval) return { step: state.mode === 'checked' ? 'Step 3 of 3' : 'Explore freely', title: 'The fare is accepted. Let the agent book again.', detail: 'The service can now find approval for this exact offer. The human Book ride button also works.' };
  if (state.mode === 'checked') return { step: 'Step 2 of 3', title: state.blocked ? 'The booking was blocked. Accept the fare above, then retry.' : 'Leave the new fare unaccepted and click “Let agent book”.', detail: state.blocked ? 'Nothing was booked. Approval must be recorded before this operation can succeed.' : 'Switching checks created a fresh offer, so earlier approval cannot carry over.' };
  return { step: 'Step 1 of 3', title: 'Leave the fare unaccepted and click “Let agent book”.', detail: 'The disabled Book ride button shows the screen’s rule. You can also accept first to explore the normal human journey.' };
}
