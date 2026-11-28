# WebMCP: Zero-trust UI and cryptographic consent

A working companion for **WebMCP and the agent-ready web (Parts 4 & 5)**, answering Question 2 of the series: ***Approved by whom?***

Where **[Example 1 — *WebMCP: The two-phase approval pattern*](../webmcp-two-phase-approval-pattern/README.md)** answered Question 1 (*"Was this specific offer approved?"*) under the simplifying assumption that clicking **Accept this fare** in the page UI was a trusted human action, this second example confronts what happens in a **Zero-Trust UI**:
- When an autonomous browser agent encounters a rejected WebMCP tool call, it can fall back to direct DOM scripting (`document.querySelector('#accept-fare').click()`) and click an HTML confirmation button itself.
- Because both declared WebMCP tool callbacks (`document.modelContext.registerTool`) and DOM click handlers execute inside the same browser JavaScript runtime and send the same session cookie over HTTP, the backend cannot trust an ordinary HTML click for high-risk commitments.
- To scale confirmation safely across risk levels without causing prompt fatigue, the backend combines **Part 4’s standing policy threshold (`standingThresholdEur: 40`)** for routine €25.00 commutes with **Part 5’s WebAuthn transaction signing and dynamic linking** (`rpID: "localhost"`, `userVerification: "required"`) for €85.00 surge fares.

Written in plain `.mjs` modules on Node.js with [`@simplewebauthn/server`](https://simplewebauthn.dev/) and [`@simplewebauthn/browser`](https://simplewebauthn.dev/) (mounted directly from `node_modules` via `<script type="importmap">`, with no Python, no TypeScript build step, no bundler, and no external CDN).

## Run

Use Node.js 24 or 25:

```sh
npm install
npm test
npm start
```

Open **http://localhost:3000**.

> **Important (`localhost` vs. `127.0.0.1`):** Open the page using **`http://localhost:3000`** rather than `http://127.0.0.1:3000`. Browsers treat `http://localhost` as a secure context and the W3C WebAuthn specification requires a valid domain name (`rpID: "localhost"`) rather than an IP address. If you open the page via `127.0.0.1`, the top banner will warn you to switch to `localhost`.

## Testing without biometric hardware (Chrome Virtual Authenticator)

You do not need Touch ID, Face ID, Windows Hello, or a physical FIDO2 security key to run this example. Chrome includes a built-in **WebAuthn Virtual Authenticator** in Developer Tools that emulates a hardware passkey authenticator in software:

1. Open **http://localhost:3000** in Google Chrome.
2. Open Chrome Developer Tools (`F12` or `Cmd+Option+I` / `Ctrl+Shift+I`).
3. Open the three-dot menu (**⋮**) → **More tools** → **WebAuthn**.
4. Check **Enable virtual authenticator environment**.
5. Under *New authenticator*, set:
   - **Protocol:** `ctap2`
   - **Transport:** `internal` (or `usb`)
   - Check **Supports resident keys** and **Supports user verification**
6. Click **Add**. Keep the WebAuthn DevTools tab open while registering a passkey and signing transactions.

## The interactive experiment: Setup + 3 Acts

```mermaid
flowchart TD
    Setup["Setup: Register Passkey via WebAuthn<br/>(Public key on Node server · Private key isolated in authenticator)"] --> ActSelect{"Select Interaction Act"}

    subgraph Act1["Act 1 · Untrusted DOM Gate (Example 1 Boundary)"]
        ActSelect -->|"Act 1 (€85.00 surge)"| A1_Tool["Agent calls WebMCP tool -> 409 APPROVAL_REQUIRED"]
        A1_Tool --> A1_DOM["Agent falls back to DOM: click('#accept-fare')"]
        A1_DOM --> A1_Bypass["❌ Booked via DOM click bypass without human presence"]
    end

    subgraph Act2["Act 2 · Tier 1 Standing Threshold (Part 4, Pattern 1)"]
        ActSelect -->|"Act 2 (€25.00 routine)"| A2_Tool["Agent calls book_ride({ offerId, attemptId })"]
        A2_Tool --> A2_Policy["Backend verifies offer TTL, idempotency & €25.00 ≤ €40.00 policy"]
        A2_Policy --> A2_Auto["✅ Auto-committed (confirmedBy: 'standing_threshold')"]
    end

    subgraph Act3["Act 3 · Tier 2 WebAuthn Transaction Signing (Part 5, Pattern 4)"]
        ActSelect -->|"Act 3 (€85.00 surge)"| A3_Tool["Agent calls book_ride({ offerId, attemptId })"]
        A3_Tool --> A3_403["🛡️ 403 TRANSACTION_SIGNATURE_REQUIRED<br/>challenge = SHA-256(nonce + ':' + offerHash)"]
        A3_403 --> A3_Banner["renderOfferConfirmationInPage(res.offer) + startAuthentication()"]
        A3_Banner --> A3_Verify["Backend verifies UP=1, UV=1, RFC 8785 offerHash & consumes challenge once"]
        A3_Verify --> A3_Commit["✅ Committed (confirmedBy: 'webauthn_transaction_signature')"]
    end

    classDef danger fill:#ffedf0,stroke:#ac263e,color:#ac263e;
    classDef success fill:#e7f6ee,stroke:#17674d,color:#17674d;
    classDef warning fill:#fff1d9,stroke:#995900,color:#995900;
    class A1_Bypass danger;
    class A3_403 warning;
    class A2_Auto,A3_Commit success;
```

### Walkthrough

1. **Setup — Passkey Registration**  
   Click **Register Passkey (WebAuthn)** in the top setup bar. The browser calls `startRegistration()`; your authenticator (or Chrome’s Virtual Authenticator) generates an asymmetric keypair and sends the public key and credential ID to the Node server. Whether hardware-bound or stored in an OS passkey vault, the private key never enters the browser’s JavaScript runtime.

2. **Act 1 — Demonstrating the DOM-Automation Bypass of Example 1**  
   With the selector set to **Act 1 · Untrusted DOM Gate**, an €85.00 surge quote is staged. Click **Let agent book (WebMCP tool)**: the server blocks the tool call with `APPROVAL_REQUIRED`. Now click **Simulate Agent DOM Fallback (`click('#accept-fare')`)**: the simulated hybrid agent synthesizes a click event on the HTML confirmation button (which sends `POST /api/approvals` carrying the active session cookie) and immediately books the €85.00 ride without human presence.

3. **Act 2 — Tier 1: Standing Threshold Auto-Commit (Part 4, Pattern 1)**  
   Click **Next act →** to switch to **Act 2 · Tier 1 Standing Threshold**. A routine **€25.00** commute quote is staged. The user’s backend policy store holds a single authoritative rule: `standingThresholdEur: 40`. Click **Let agent book (WebMCP tool)**: the server first runs `verifyOfferAndIdempotency()` (preserving Part 3’s TTL and `attemptId` retry guarantees), verifies that `€25.00 ≤ €40.00`, and commits the ride autonomously (`confirmedBy: "standing_threshold"`) without interrupting the user.

4. **Act 3 — Tier 2: WebAuthn Transaction Signing with Dynamic Linking (Part 5, Pattern 4)**  
   Click **Next act →** to switch to **Act 3 · Tier 2 WebAuthn Transaction Signing**. Dynamic pricing surges the quote to **€85.00** (> €40.00 threshold).
   - First, try clicking **Simulate Agent DOM Fallback (`click('#accept-fare')`)**: even after clicking the HTML button in the DOM, the backend refuses to commit without a cryptographic assertion (`403 TRANSACTION_SIGNATURE_REQUIRED`).
   - Next, click **Let agent book (triggers WebAuthn signature)**:
     1. The initial `POST /api/bookings` returns `403 TRANSACTION_SIGNATURE_REQUIRED` with the authoritative `offer`, `offerHash = SHA-256(canonicalizeOffer(offer))` (RFC 8785 deterministic key-sorted JSON), and WebAuthn options whose challenge is `SHA-256(nonce + ":" + offerHash)` with `userVerification: "required"`.
     2. The client-side `book_ride` WebMCP tool calls `renderOfferConfirmationInPage(res.offer)` to display the €85.00 terms and canonical `offerHash` in the confirmation banner, then invokes `startAuthentication({ optionsJSON: res.options })`.
     3. Once you confirm via your passkey / Virtual Authenticator (`UP = 1, UV = 1`), the tool resubmits `{ offerId, attemptId, assertion }`.
     4. The Node backend verifies Part 3 offer validity and `attemptId` idempotency, validates the session-bound challenge and `expectedOfferHash`, marks `record.consumed = true` once to prevent replay, verifies the hardware signature with `requireUserVerification: true`, updates the credential counter, and commits the booking (`confirmedBy: "webauthn_transaction_signature"`).

## Testing tamper and failure boundaries (Part 5 invariants)

In the **Test zero-trust & dynamic-linking boundaries (Part 5 invariants)** panel below the two lanes, you can interactively test:

- **Try DOM click bypass against WebAuthn:** Synthesizes `click('#accept-fare')` in the DOM and calls `/api/bookings` without a hardware signature — blocked with `403 TRANSACTION_SIGNATURE_REQUIRED`.
- **Mutate offer (€85 → €95) after challenge:** Issues a WebAuthn challenge for the €85.00 offer, mutates the server-side offer price to €95.00 before the signed assertion is verified, and submits the valid signature — rejected with `409 DYNAMIC_LINKING_MISMATCH` because `expectedOfferHash` (€95.00) diverges from `record.offerHash` (€85.00).
- **Replay consumed WebAuthn assertion:** Re-sends a previously verified WebAuthn assertion with a fresh `attemptId` to book a second car — rejected with `409 CHALLENGE_CONSUMED` because `record.consumed = true` on first use.
- **Retry with same `attemptId` (idempotent):** Re-sends the committed booking request with the identical `attemptId` — returns the stored booking receipt (`reusedAttempt: true`) without double-charging or triggering a second biometric prompt.

## What ordinary WebAuthn proves vs. W3C Secure Payment Confirmation (SPC)

A standard WebAuthn prompt (`navigator.credentials.get()`) displays the Relying Party ID (`localhost`), while the €85.00 offer terms are rendered by the application in the page DOM via `renderOfferConfirmationInPage(res.offer)`. Consequently, the WebAuthn assertion alone cannot cryptographically attest to which pixels the webpage rendered. What it *does* establish is two decisive guarantees against autonomous DOM scripting:
1. It forces an **unbypassable physical human interrupt (`UP = 1, UV = 1`)** that an in-page script cannot synthesize or dismiss.
2. It binds that assertion on the server to the **canonical RFC 8785 hash of the €85.00 offer** (`offerHash`).

When an architecture also needs the browser itself to display and attest to the payee and total amount outside the page DOM, the relevant specification is [W3C Secure Payment Confirmation (SPC)](https://www.w3.org/TR/secure-payment-confirmation/), which pairs a WebAuthn assertion with a browser-controlled payment dialog.

## Implementation and verification

- `domain.mjs`: RFC 8785 `canonicalizeOffer()`, `computeOfferHash()`, Part 3 offer/idempotency check (`verifyOfferAndIdempotency`), Tier 1 standing policy threshold (`standingThresholdEur: 40`), and Tier 2 `@simplewebauthn/server` challenge issuance and verification (`userVerification: "required"`, `requireUserVerification: true`).
- `server.mjs`: Node HTTP server on `http://localhost:3000`, session/CSRF/Origin enforcement, and `/vendor/simplewebauthn/` static ESM mount for `@simplewebauthn/browser`.
- `public/tools.mjs`: WebMCP tool declarations (`book_ride`, `quote_ride`, `list_ride_offers`, `lab_dom_gate_book`), including the client-side `403 TRANSACTION_SIGNATURE_REQUIRED` → `renderOfferConfirmationInPage()` → `startAuthentication()` bridge.
- `public/lab-state.mjs` & `public/lab-ui.mjs`: state machine and two-lane visual interface across Passkey Setup, Acts 1–3, and tamper controls.
- `public/browser-support.mjs`: checks `document.modelContext ?? navigator.modelContext` and warns if opened via `127.0.0.1` instead of `localhost`.
- `test-authenticator.mjs`, `example.test.mjs`, `guided.test.mjs`: automated test suite using real P-256 ECDSA WebAuthn attestation and assertion signatures verified by `@simplewebauthn/server`.
