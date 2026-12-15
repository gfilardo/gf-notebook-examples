import { randomUUID } from 'node:crypto';

export class Rejection extends Error {
  constructor(code, status = 409) { super(code); this.code = code; this.status = status; }
}

export function createStore({ now = Date.now } = {}) {
  const offers = new Map(),
    approvals = new Map(),
    latestApprovals = new Map(),
    bookings = new Map(),
    bookingsByOffer = new Map(),
    attempts = new Map();

  const basePriceCents = 2500;
  let priceCents = 8500;
  let currentVersion = 1;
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
    if (offer.priceCents !== priceCents || offer.version !== currentVersion) fail('PRICE_CHANGED');
  };

  const commit = (account, { offerId, attemptId, fingerprint, resolveApproval }) => {
    if (typeof attemptId !== 'string' || !attemptId || attemptId.length > 100) fail('INVALID_ATTEMPT', 400);
    const key = JSON.stringify([account, attemptId]);
    const prior = attempts.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail('ATTEMPT_REUSED_WITH_DIFFERENT_INPUT');
      return structuredClone(bookings.get(prior.bookingId));
    }
    const approvalId = resolveApproval();
    const offer = owned(offers, offerId, account);
    const approval = owned(approvals, approvalId, account);
    current(offer);
    if (approval.offerId !== offerId || approval.version !== offer.version) fail('APPROVAL_MISMATCH');
    if (approval.revoked) fail('APPROVAL_REVOKED');
    if (approval.consumed) fail('APPROVAL_ALREADY_USED');
    if (bookingsByOffer.has(offerId)) fail('OFFER_ALREADY_BOOKED');
    // No await between validation and commit: atomic within this single-process simulation.
    const booking = {
      id: randomUUID(),
      account,
      offerId,
      version: offer.version,
      destination: offer.destination,
      priceCents: offer.priceCents,
      currency: offer.currency,
      cancellationFeeCents: offer.cancellationFeeCents,
      status: 'BOOKED'
    };
    approval.consumed = true;
    bookings.set(booking.id, booking);
    bookingsByOffer.set(offerId, booking.id);
    attempts.set(key, { fingerprint, bookingId: booking.id });
    return structuredClone(booking);
  };

  return {
    quote(account, destination) {
      if (typeof destination !== 'string' || !destination.trim() || destination.length > 120) fail('INVALID_DESTINATION', 400);
      const id = randomUUID();
      const offer = {
        id,
        offerId: id,
        account,
        destination: destination.trim(),
        service: 'Standard ride',
        basePriceCents,
        priceCents,
        currency: 'EUR',
        surgeMultiplier: Number((priceCents / basePriceCents).toFixed(1)),
        cancellationFeeCents: 1200,
        cancellationConditions: '€12.00 fee after dispatch; free before commit',
        expiresAt: now() + 120000,
        version: currentVersion
      };
      offers.set(offer.id, offer);
      return structuredClone(offer);
    },
    offers(account) { return [...offers.values()].filter(o => o.account === account).map(o => structuredClone(o)); },
    approve(account, offerId) {
      const offer = owned(offers, offerId, account); current(offer);
      const id = randomUUID();
      const approval = {
        id,
        approvalId: id,
        account,
        offerId,
        version: offer.version,
        approvedAt: now(),
        expiresAt: offer.expiresAt,
        revoked: false,
        consumed: false
      };
      approvals.set(approval.id, approval);
      latestApprovals.set(JSON.stringify([account, offerId]), approval.id);
      return structuredClone(approval);
    },
    revoke(account, id) {
      owned(approvals, id, account).revoked = true;
      return { status: 'REVOKED', approvalId: id };
    },
    expire(account, offerId) {
      const offer = owned(offers, offerId, account);
      offer.expiresAt = now() - 1;
      return structuredClone(offer);
    },
    cancel(account, bookingId) {
      const booking = owned(bookings, bookingId, account);
      booking.status = 'CANCELLED';
      booking.cancelledAt = now();
      return structuredClone(booking);
    },
    book(account, { offerId, approvalId, attemptId }) {
      return commit(account, {
        offerId,
        attemptId,
        fingerprint: JSON.stringify(['explicit', offerId, approvalId]),
        resolveApproval: () => approvalId
      });
    },
    bookChecked(account, { offerId, attemptId }) {
      return commit(account, {
        offerId,
        attemptId,
        fingerprint: JSON.stringify(['session-lookup', offerId]),
        resolveApproval: () => {
          const approvalId = latestApprovals.get(JSON.stringify([account, offerId]));
          if (!approvalId) fail('APPROVAL_REQUIRED');
          return approvalId;
        }
      });
    },
    price(cents) {
      if (!Number.isSafeInteger(cents) || cents < 100 || cents > 100000) fail('INVALID_PRICE', 400);
      if (cents !== priceCents) {
        priceCents = cents;
        currentVersion += 1;
      }
      return { priceCents, version: currentVersion };
    }
  };
}
