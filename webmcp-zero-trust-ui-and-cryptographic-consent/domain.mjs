import crypto, { randomUUID } from 'node:crypto';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} from '@simplewebauthn/server';

export class Rejection extends Error {
  constructor(code, status = 409, details = {}) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function canonicalizeOffer(offer) {
  // Deterministic key-sorted JSON serialization (RFC 8785)
  return JSON.stringify({
    currency: offer.currency,
    expiresAt: offer.expiresAt,
    offerId: offer.offerId,
    payee: offer.payee,
    price: offer.price,
    version: offer.version
  });
}

export function computeOfferHash(offer) {
  return crypto.createHash('sha256')
    .update(canonicalizeOffer(offer), 'utf8')
    .digest('hex');
}

export function createStore({
  now = Date.now,
  rpID = 'localhost',
  rpName = 'WebMCP Zero-Trust Ride Demo'
} = {}) {
  const users = new Map(),
    offers = new Map(),
    domApprovals = new Map(),
    bookings = new Map(),
    attempts = new Map(),
    registrationChallenges = new Map(),
    challengeStore = new Map();

  const fail = (code, status = 409, details = {}) => {
    throw new Rejection(code, status, details);
  };

  function getUser(account) {
    let user = users.get(account);
    if (!user) {
      user = {
        id: account,
        name: 'rider@localhost',
        policy: { standingThresholdEur: 40 },
        credentials: []
      };
      users.set(account, user);
    }
    return user;
  }

  function ownedOffer(offerId, account) {
    const offer = offers.get(offerId);
    if (!offer || offer.account !== account) fail('NOT_FOUND', 404);
    return offer;
  }

  async function verifyOfferAndIdempotency({ user, offer, attemptId }) {
    if (typeof attemptId !== 'string' || !attemptId || attemptId.length > 100) {
      fail('INVALID_ATTEMPT', 400);
    }
    const key = JSON.stringify([user.id, attemptId]);
    const fingerprint = JSON.stringify([offer.offerId, offer.version, offer.price]);
    const prior = attempts.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail('ATTEMPT_REUSED_WITH_DIFFERENT_INPUT', 409);
      return { existingBooking: structuredClone(bookings.get(prior.bookingId)) };
    }
    if (now() >= offer.expiresAt) fail('OFFER_EXPIRED', 409);
    return { existingBooking: null, key, fingerprint };
  }

  function executeBooking(user, offer, attemptId, meta = {}) {
    const key = JSON.stringify([user.id, attemptId]);
    const fingerprint = JSON.stringify([offer.offerId, offer.version, offer.price]);
    const booking = {
      id: randomUUID(),
      account: user.id,
      offerId: offer.offerId,
      version: offer.version,
      destination: offer.destination,
      payee: offer.payee,
      price: offer.price,
      priceCents: offer.priceCents,
      currency: offer.currency,
      cancellationFeeCents: offer.cancellationFeeCents,
      status: 'BOOKED',
      attemptId,
      ...meta
    };
    bookings.set(booking.id, booking);
    attempts.set(key, { fingerprint, bookingId: booking.id });
    return structuredClone(booking);
  }

  async function issueTransactionChallenge({ session, user, offer }) {
    const offerHash = computeOfferHash(offer);
    const nonce = crypto.randomBytes(32).toString('hex');
    const challengeBytes = crypto.createHash('sha256')
      .update(`${nonce}:${offerHash}`, 'utf8')
      .digest();

    const options = await generateAuthenticationOptions({
      rpID,
      challenge: challengeBytes,
      allowCredentials: user.credentials.map(c => ({ id: c.id })),
      userVerification: 'required'
    });

    // Store single-use challenge server-side, bound to session and offerHash
    challengeStore.set(session.id, {
      challenge: options.challenge,
      userId: user.id,
      offerId: offer.offerId,
      offerHash,
      expiresAt: now() + 120_000,
      consumed: false
    });

    return {
      status: 403,
      code: 'TRANSACTION_SIGNATURE_REQUIRED',
      error: 'TRANSACTION_SIGNATURE_REQUIRED',
      offer: structuredClone(offer),
      offerHash,
      passkeyRegistered: user.credentials.length > 0,
      options
    };
  }

  return {
    userStatus(account) {
      const user = getUser(account);
      return {
        account: user.id,
        standingThresholdEur: user.policy.standingThresholdEur,
        passkeyRegistered: user.credentials.length > 0,
        credentials: user.credentials.map(c => ({ id: c.id, counter: c.counter }))
      };
    },
    async beginRegistration(session, account) {
      const user = getUser(account);
      const options = await generateRegistrationOptions({
        rpName,
        rpID,
        userID: new Uint8Array(Buffer.from(user.id, 'utf8')),
        userName: user.name,
        userDisplayName: 'Demo Rider',
        attestationType: 'none',
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'required'
        },
        excludeCredentials: user.credentials.map(c => ({ id: c.id }))
      });
      registrationChallenges.set(session.id, {
        challenge: options.challenge,
        userId: user.id,
        expiresAt: now() + 120_000
      });
      return options;
    },
    async finishRegistration(session, account, response, expectedOrigin = 'http://localhost:3000') {
      const user = getUser(account);
      const record = registrationChallenges.get(session.id);
      if (!record || record.userId !== user.id || now() > record.expiresAt) {
        fail('INVALID_REGISTRATION_CHALLENGE', 400);
      }
      registrationChallenges.delete(session.id);
      let verification;
      try {
        verification = await verifyRegistrationResponse({
          response,
          expectedChallenge: record.challenge,
          expectedOrigin,
          expectedRPID: rpID,
          requireUserPresence: true,
          requireUserVerification: true
        });
      } catch (error) {
        fail('REGISTRATION_VERIFICATION_FAILED', 400, { reason: error.message });
      }
      if (!verification.verified || !verification.registrationInfo) {
        fail('REGISTRATION_VERIFICATION_FAILED', 400);
      }
      const { credential } = verification.registrationInfo;
      const existing = user.credentials.findIndex(c => c.id === credential.id);
      const stored = {
        id: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter
      };
      if (existing >= 0) user.credentials[existing] = stored;
      else user.credentials.push(stored);
      return {
        verified: true,
        credentialId: stored.id,
        counter: stored.counter,
        passkeyRegistered: true
      };
    },
    quote(account, { destination = 'Home', tier = 'surge' } = {}) {
      if (typeof destination !== 'string' || !destination.trim() || destination.length > 120) {
        fail('INVALID_DESTINATION', 400);
      }
      const isRoutine = tier === 'routine';
      const price = isRoutine ? 25 : 85;
      const priceCents = price * 100;
      const id = randomUUID();
      const offer = {
        id,
        offerId: id,
        account,
        destination: destination.trim(),
        payee: 'Metro Ride Co.',
        service: 'Standard ride',
        tier: isRoutine ? 'routine' : 'surge',
        basePriceCents: 2500,
        price,
        priceCents,
        currency: 'EUR',
        surgeMultiplier: isRoutine ? 1 : 3.4,
        cancellationFeeCents: isRoutine ? 0 : 1200,
        cancellationConditions: isRoutine
          ? 'Free cancellation before pickup'
          : '€12.00 fee after dispatch; free before commit',
        expiresAt: now() + 120_000,
        version: 1
      };
      offer.offerHash = computeOfferHash(offer);
      offers.set(offer.id, offer);
      return structuredClone(offer);
    },
    offers(account) {
      return [...offers.values()]
        .filter(o => o.account === account)
        .map(o => structuredClone(o));
    },
    // Act 1 helper: Example 1's HTML button approval route (vulnerable to DOM click scripting)
    approveDomGate(account, offerId) {
      const offer = ownedOffer(offerId, account);
      if (now() >= offer.expiresAt) fail('OFFER_EXPIRED', 409);
      const approval = {
        id: randomUUID(),
        account,
        offerId: offer.offerId,
        version: offer.version,
        approvedAt: now(),
        consumed: false
      };
      domApprovals.set(JSON.stringify([account, offer.offerId]), approval);
      return structuredClone(approval);
    },
    bookDomGate(account, { offerId, attemptId, triggeredBy = 'agent_tool' }) {
      const user = getUser(account);
      const offer = ownedOffer(offerId, account);
      if (now() >= offer.expiresAt) fail('OFFER_EXPIRED', 409);
      const approval = domApprovals.get(JSON.stringify([account, offer.offerId]));
      if (!approval) fail('APPROVAL_REQUIRED', 409);
      const effAttemptId = typeof attemptId === 'string' && attemptId ? attemptId : `dom-${offer.offerId}`;
      const key = JSON.stringify([user.id, effAttemptId]);
      const prior = attempts.get(key);
      if (prior) return structuredClone(bookings.get(prior.bookingId));
      approval.consumed = true;
      return executeBooking(user, offer, effAttemptId, {
        confirmedBy: triggeredBy === 'dom_fallback' ? 'agent_dom_click_bypass' : 'html_button_approval',
        approvalChecked: true,
        hardwareVerified: false
      });
    },
    // Acts 2 & 3: Two-tier enforcement (Tier 1 standing threshold <= EUR 40, Tier 2 WebAuthn transaction signing > EUR 40)
    async commitBooking({ session, account, offerId, attemptId, assertion, expectedOrigin = 'http://localhost:3000' }) {
      const user = getUser(account);
      const offer = ownedOffer(offerId, account);

      // Enforce Part 3 offer validity (TTL/version) and caller-scoped idempotency first
      const { existingBooking } = await verifyOfferAndIdempotency({ user, offer, attemptId });
      if (existingBooking) {
        return { status: 200, booking: { ...existingBooking, reusedAttempt: true } };
      }

      // Tier 1: Standing threshold stored in one place (backend user policy: EUR 40)
      if (offer.price <= user.policy.standingThresholdEur) {
        const booking = executeBooking(user, offer, attemptId, {
          confirmedBy: 'standing_threshold',
          policyThresholdEur: user.policy.standingThresholdEur,
          hardwareVerified: false
        });
        return { status: 201, booking };
      }

      // Tier 2: Above EUR 40 threshold -> require WebAuthn transaction signature
      if (!assertion) {
        return await issueTransactionChallenge({ session, user, offer });
      }

      const expectedOfferHash = computeOfferHash(offer);
      const record = challengeStore.get(session.id);
      if (!record || record.userId !== user.id || record.offerId !== offer.offerId) {
        fail('INVALID_CHALLENGE', 409);
      }
      if (record.consumed) {
        fail('CHALLENGE_CONSUMED', 409);
      }
      if (now() > record.expiresAt) {
        fail('CHALLENGE_EXPIRED', 409);
      }
      if (record.offerHash !== expectedOfferHash) {
        fail('DYNAMIC_LINKING_MISMATCH', 409, {
          signedOfferHash: record.offerHash,
          currentOfferHash: expectedOfferHash
        });
      }

      // Consume once before verification to prevent replay
      record.consumed = true;

      const credential = user.credentials.find(c => c.id === assertion.id);
      if (!credential) {
        fail('CREDENTIAL_NOT_FOUND', 404);
      }

      let verification;
      try {
        verification = await verifyAuthenticationResponse({
          response: assertion,
          expectedChallenge: record.challenge,
          expectedOrigin,
          expectedRPID: rpID,
          requireUserVerification: true,
          credential: {
            id: credential.id,
            publicKey: credential.publicKey,
            counter: credential.counter
          }
        });
      } catch (error) {
        fail('SIGNATURE_VERIFICATION_FAILED', 403, { reason: error.message });
      }

      if (!verification.verified) {
        fail('SIGNATURE_VERIFICATION_FAILED', 403);
      }

      credential.counter = verification.authenticationInfo.newCounter;
      const booking = executeBooking(user, offer, attemptId, {
        confirmedBy: 'webauthn_transaction_signature',
        offerHash: expectedOfferHash,
        credentialId: credential.id,
        newCounter: credential.counter,
        hardwareVerified: true
      });
      return { status: 201, booking };
    },
    mutateOfferPrice(account, offerId, newPriceEur = 95) {
      const offer = ownedOffer(offerId, account);
      offer.price = newPriceEur;
      offer.priceCents = newPriceEur * 100;
      offer.surgeMultiplier = Number((offer.priceCents / offer.basePriceCents).toFixed(1));
      offer.offerHash = computeOfferHash(offer);
      return structuredClone(offer);
    }
  };
}
