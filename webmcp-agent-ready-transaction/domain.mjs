import { randomUUID } from 'node:crypto';

export class Rejection extends Error {
  constructor(code, status = 409) { super(code); this.code = code; this.status = status; }
}

export function createStore({ now = Date.now } = {}) {
  const offers = new Map(), 
    approvals = new Map(), 
    bookings = new Map(), 
    attempts = new Map();

  let priceCents = 8500;
  const fail = (code, status) => { 
    throw new Rejection(code, status); 
  };
  const owned = (map, id, account) => {
    const value = map.get(id);
    if (!value || value.account !== account) fail('NOT_FOUND', 404);
    return value;
  };

  const current = (offer) => {
    if (now() >= offer.expiresAt) fail('OFFER_EXPIRED');
    if (offer.priceCents !== priceCents) fail('PRICE_CHANGED');
  };

  return {
    quote(account, destination) {
      if (typeof destination !== 'string' || !destination.trim() || destination.length > 120) fail('INVALID_DESTINATION', 400);
      const offer = { id: randomUUID(), account, destination: destination.trim(), priceCents, currency: 'EUR',
        surgeMultiplier: 3, cancellationFeeCents: 1200, expiresAt: now() + 120000, version: 1 };
      offers.set(offer.id, offer);
      return structuredClone(offer);
    },
    offers(account) { return [...offers.values()].filter(o => o.account === account).map(o => structuredClone(o)); },
    approve(account, offerId) {
      const offer = owned(offers, offerId, account); current(offer);
      const approval = { id: randomUUID(), account, offerId, version: offer.version, approvedAt: now(), revoked: false, consumed: false };
      approvals.set(approval.id, approval);
      return structuredClone(approval);
    },
    revoke(account, id) { owned(approvals, id, account).revoked = true; return { status: 'REVOKED' }; },
    book(account, { offerId, approvalId, attemptId }) {
      if (typeof attemptId !== 'string' || !attemptId || attemptId.length > 100) fail('INVALID_ATTEMPT', 400);
      const key = JSON.stringify([account, attemptId]);
      const fingerprint = JSON.stringify([offerId, approvalId]);
      const prior = attempts.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail('ATTEMPT_REUSED_WITH_DIFFERENT_INPUT');
        return structuredClone(bookings.get(prior.bookingId));
      }
      const offer = owned(offers, offerId, account);
      const approval = owned(approvals, approvalId, account);
      current(offer);
      if (approval.offerId !== offerId || approval.version !== offer.version) fail('APPROVAL_MISMATCH');
      if (approval.revoked) fail('APPROVAL_REVOKED');
      if (approval.consumed) fail('APPROVAL_ALREADY_USED');
      // No await between validation and commit: atomic within this single-process simulation.
      const booking = { id: randomUUID(), offerId, destination: offer.destination, priceCents: offer.priceCents, currency: offer.currency, status: 'BOOKED' };
      approval.consumed = true;
      bookings.set(booking.id, booking);
      attempts.set(key, { fingerprint, bookingId: booking.id });
      return structuredClone(booking);
    },
    price(cents) {
      if (!Number.isSafeInteger(cents) || cents < 100 || cents > 100000) fail('INVALID_PRICE', 400);
      priceCents = cents;
      return { priceCents };
    }
  };

}
