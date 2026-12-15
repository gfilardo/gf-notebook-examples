# WebMCP: The two-phase approval pattern

A working companion for **WebMCP and the agent-ready web (Parts 1–3)**, focusing on Question 1 of the series: ***Was this specific offer approved?***

The example contrasts **Part 2’s unintentional dark pattern**—where a visual confirmation gate exists on screen while a one-shot WebMCP tool calls a backend service that merely assumes price acceptance already happened—against **Part 3’s two-phase `Prepare → Commit` transaction architecture**:
1. **Decoupled quote service:** Issues a versioned, short-lived offer record (`offerId`, `version`, 2-minute TTL) locking in the €85.00 surge price (3.4× the usual €25.00 fare), currency (`EUR`), and explicit post-dispatch cancellation terms (€12.00 fee).
2. **Synchronized shared page state (`public/lab-state.mjs`):** Keeps the visual UI lane and the in-page WebMCP tool adapters (`document.modelContext.registerTool`) aligned on the active `offerId`, `version`, and recorded `approvalId`.
3. **Transactional approval and idempotency store (`domain.mjs`):** Checks the caller-scoped `attemptId` against the caller’s original inputs first (returning the stored booking on matching retries, or rejecting with `ATTEMPT_REUSED_WITH_DIFFERENT_INPUT`), then verifies an unexpired, unconsumed approval bound to the authenticated account and exact offer version, marking `approval.consumed = true`, enforcing one booking per offer (`OFFER_ALREADY_BOOKED`), and recording `attemptId` atomically on commit.

All rides and charges are fictional. There is no AI model, external booking provider, or remote MCP server. Runtime dependencies: none.

## Run

Use Node.js 24 or 25:

```sh
npm test
npm start
```

Open **http://127.0.0.1:8001** (or **http://localhost:8001**). Set a different port with `PORT=8002 npm start`. Restart the server after changes to server code or the static-file allowlist. Restarting clears its in-memory data.

## The guided experiment: testing all paths

The interface has **two horizontal lanes, stacked vertically**:
- **What the person sees:** The visual ride-booking card with route details, the €25.00 → €85.00 surge warning, fare acceptance, and booking status.
- **What the agent does:** The in-page WebMCP tool (`document.modelContext.registerTool`) sharing live viewmodel state with the visual UI, showing the request sequence and condition checks.

A dynamic prompt bar guides the reader through the experiment without locking them into a rigid wizard. Accepting first and using the human booking button remain valid alternatives.

```mermaid
flowchart TD
    Start["New Quote: €85.00 Surge Fare (3.4× usual €25.00)"] --> Mode{"Where is approval checked?"}

    subgraph FlawedMode["Only on the screen · Flawed (Part 2)"]
        Mode -->|"Flawed mode"| F_Human["Human UI: Book button disabled"]
        Mode -->|"Flawed mode"| F_Agent["Agent calls booking tool without acceptance"]
        F_Agent --> F_Commit["❌ Booked without consent"]
        F_Commit --> F_Alert["Upper screen flips to: 'A ride was booked without your acceptance'"]
    end

    subgraph VerifiedMode["Also by the service · Verified (Part 3)"]
        Mode -->|"Verified mode"| C_Agent1["Agent calls booking tool without acceptance"]
        C_Agent1 --> C_Reject["🛡️ 409 APPROVAL_REQUIRED (Blocked)"]
        
        C_Reject --> C_Accept["Human clicks 'Accept €85.00 fare' (Records approvalId in shared state)"]
        C_Accept --> C_Retry["Agent retries booking with synchronized approval"]
        C_Retry --> C_Success["✅ Booked with verified approval & consumed approvalId"]
        
        C_Success --> C_Idempotent["Retry with same attemptId (or lost response retry)"]
        C_Idempotent --> C_Receipt["♻️ Reuses existing booking receipt (No double charge)"]
    end

    classDef danger fill:#ffedf0,stroke:#ac263e,color:#ac263e;
    classDef success fill:#e7f6ee,stroke:#17674d,color:#17674d;
    classDef warning fill:#fff1d9,stroke:#995900,color:#995900;
    class F_Commit danger;
    class C_Reject warning;
    class C_Success,C_Receipt success;
```

### Walkthrough of the paths

1. **Exposing the unapproved shortcut (Flawed service — Part 2)**  
   With *Where is approval checked?* set to **Only on the screen · flawed (Part 2 shortcut)**, leave the €85.00 fare unaccepted. The human *Book ride* button remains disabled. Click **Let agent book**: the agent executes the in-page tool directly, commits the €85.00 charge without a recorded approval, and the upper screen immediately flashes red: *“A ride was booked without your acceptance.”*

2. **Enforcing two-phase approval and shared state (Verified service — Part 3)**  
   Click **Try with the approval check →** to load a fresh offer under **Also by the service · verified (Part 3 Prepare → Commit)**. In verified mode, the guided **Let agent book** / **Retry agent booking** button exercises **Contract B** (`lab_checked_book` → `POST /api/lab/checked-book`, same-session server lookup using the default `attemptId` `lab-<offerId>`). Click **Let agent book** without accepting: the backend rejects the request with `APPROVAL_REQUIRED`, leaving no booking. Next, click **Accept €85.00 fare** on the human card to create a server-side approval record (`/api/approvals`) and write `approvalId` into shared page state. Click **Retry agent booking**: the service verifies the unexpired, unconsumed approval and commits the ride. (To exercise **Contract A** directly, call `read_selected_offer` to retrieve the selected `offerId` and recorded `approvalId`, then invoke `book_ride`.)

3. **Testing transaction boundaries and stateful cancellation (Part 3 invariants)**  
   In the **Test transaction boundaries (Part 3 invariants)** panel below the two lanes, you can interactively exercise every boundary from Part 3:
   - **Change server fare to €95 (v2):** Bumps the server fare and offer version after approval, causing the commit attempt to reject with `PRICE_CHANGED`.
   - **Expire 2-min quote TTL:** Closes the offer’s 2-minute TTL window immediately so new approvals or bookings fail with `OFFER_EXPIRED` (while an already-booked offer stays inspectable on idempotent retry).
   - **Try cross-account approval:** Attempts to redeem an `approvalId` belonging to another account against your offer, which the domain service rejects with `404 NOT_FOUND`.
   - **Simulate lost response + retry:** Commits the approved offer on the server, simulates dropping the first HTTP response in transit, and automatically retries with the same `attemptId`—hitting the idempotency store first and returning the recorded receipt without hitting `APPROVAL_ALREADY_USED` or dispatching a second car.
   - **Revoke approval (pre-commit) / Cancel committed ride (post-commit):** Before commit, revokes the unconsumed `approvalId` (`APPROVAL_REVOKED`). After commit, transitions the booking record to `CANCELLED` under the offer’s disclosed €12.00 post-dispatch cancellation terms.

## Visible in-page WebMCP identity and defensive lookup

The lower lane shows **THIS PAGE · SAME TAB SESSION** and registers tools on the W3C standard `document.modelContext` entry point using a defensive lookup for cross-browser prototype compatibility:

```javascript
const modelContext = document.modelContext ?? navigator.modelContext;
await modelContext.registerTool({ name: "lab_checked_book", /* … */ });
```

For local Chrome testing:

1. Open `chrome://flags/#enable-webmcp-testing` in a compatible Chrome build.
2. Set **WebMCP for testing** to Enabled and relaunch Chrome.
3. Reopen the example and check the notice.

## Dual tool contracts and annotations

Part 3 presents two complementary tool contracts for verified booking, both included here:

- **Contract A — Explicit capability binding (`book_ride({ offerId, approvalId, attemptId })` in `public/tools.mjs`):** Requires all three identifiers in `inputSchema`, making the prerequisite self-documenting when the agent reads synchronized quote/approval state via the companion read tool `read_selected_offer`.
- **Contract B — Same-session server lookup (`lab_checked_book({ offerId, attemptId? })` in `public/misalignment.mjs`):** Exercised by the guided **Let agent book** button in verified mode (omitting `attemptId`, which defaults to `lab-<offerId>`). Native callers can also supply an explicit `attemptId`; retries match the caller’s original inputs before performing approval lookup, while new attempts resolve the current user’s unconsumed approval record for that exact offer version.

| Tool | Annotations | Role |
| --- | --- | --- |
| `lab_quote` | `readOnlyHint: false` | Creates the server-side €85.00 surge offer shared by both lanes. |
| `lab_legacy_book` | `readOnlyHint: false`, `consequentialHint: true` | Demonstrates Part 2’s flawed service, which does not check approval (guided button in flawed mode). |
| `lab_checked_book` | `readOnlyHint: false`, `consequentialHint: true` | **Contract B (guided button in verified mode):** Accepts `offerId` and optional `attemptId`; looks up recorded approval for the account and exact offer version on new attempts. |
| `list_ride_offers` | `readOnlyHint: true` | Reads existing offers from the session store. |
| `read_selected_offer` | `readOnlyHint: true` | Reads the currently selected offer from shared page state, including its `offerId` and recorded `approvalId` once accepted (for Contract A callers). |
| `reserve_ride` | `readOnlyHint: false` | Creates a versioned offer for a supplied destination. |
| `read_rider_reviews` | `readOnlyHint: true`, `untrustedContentHint: true` | Returns fictional user text marked as untrusted data, not authority. |
| `book_ride` | `readOnlyHint: false`, `consequentialHint: true` | **Contract A:** Expanded contract with explicit `offerId`, `approvalId`, and `attemptId`. |

## Approval trust boundary and bridge to Example 2 (*WebMCP: Zero-trust UI and cryptographic consent*)

This first example deliberately makes a simplifying assumption for Part 3’s transaction state machine: **it treats an in-page click on *Accept €85.00 fare* as a trusted human action within the authenticated session.**

In production, however, an autonomous browser agent that encounters a rejected WebMCP tool call (`APPROVAL_REQUIRED`) can fall back to direct DOM automation (`document.querySelector('#accept').click()`) and click that confirmation button itself. Because both the WebMCP tool callback and the DOM click handler execute in the same JavaScript runtime and send the same session cookie over HTTP, an application-controlled HTML button cannot by itself prove *who* clicked it.

To see how a hybrid agent bypasses an HTML confirmation gate—and how **Part 4’s standing policy thresholds (≤ €40)** and **Part 5’s WebAuthn transaction signing with dynamic linking (€85 surge)** answer Question 2 (*"Approved by whom?"*)—continue directly to **[Example 2 — *WebMCP: Zero-trust UI and cryptographic consent* (`../webmcp-zero-trust-ui-and-cryptographic-consent/README.md`)](../webmcp-zero-trust-ui-and-cryptographic-consent/README.md)**.

## Implementation and verification

- `domain.mjs`: offer, approval, version binding, idempotency, expiry, revocation, and post-commit cancellation invariants.
- `server.mjs`: loopback HTTP adapter, isolated demo sessions, Origin/CSRF checks, boundary simulation routes, and explicit static asset allowlist.
- `public/lab-state.mjs`: synchronized shared page state for guided and native callbacks, boundary test methods, stale-response protection, and contextual prompts.
- `public/lab-ui.mjs`: upper/lower lane rendering, boundary action wiring, readable logs, and expiry display.
- `public/browser-support.mjs`: truthful support detection (`document.modelContext ?? navigator.modelContext`) and registration outcomes.
- `public/misalignment.mjs`: Part 2 flawed vs. Part 3 Contract B HTTP tool adapters.
- `public/tools.mjs`: Part 3 Contract A (`book_ride`) and annotation examples.
- `guided.test.mjs`, `example.test.mjs`, `misalignment.test.mjs`: automated test suite verifying domain invariants, HTTP session isolation, dual contracts, retries, and DOM event wiring.
