# Same ride. Two paths.

A working companion for **WebMCP and the agent-ready web**. The example shows how a price-acceptance step can exist on screen while a page-side tool reaches a booking service that assumes acceptance already happened.

All rides and charges are fictional. There is no AI model, external booking provider or remote MCP server. Runtime dependencies: none.

## Run

Use Node.js 24 or 25:

```sh
npm test
npm start
```

Open **http://127.0.0.1:8001**. Use that address rather than `localhost`: the local server validates its host. Set a different port with `PORT=8002 npm start`. Restart the server after changes to server code or the static-file allowlist. Restarting clears its in-memory data.

## The guided experiment: testing all paths

The interface has **two horizontal lanes, stacked vertically**:
- **What the person sees:** The visual ride screen with route details, surge pricing, fare acceptance, and booking status.
- **What the agent does:** The in-page tool (`document.modelContext.registerTool`) with direct execution, request sequence, and condition checks.

A dynamic prompt bar guides the reader through the experiment, without locking them into a rigid wizard. Accepting first and using the human booking button remain valid alternatives.

```mermaid
flowchart TD
    Start["New Quote: €85 Surge Fare"] --> Mode{"Where is approval checked?"}

    subgraph FlawedMode["Only on the screen · Flawed API"]
        Mode -->|"Flawed mode"| F_Human["Human UI: Book button disabled"]
        Mode -->|"Flawed mode"| F_Agent["Agent calls book_ride without acceptance"]
        F_Agent --> F_Commit["❌ Booked without consent"]
        F_Commit --> F_Alert["Upper screen flips to: 'Booked without your acceptance'"]
    end

    subgraph CorrectedMode["Also by the service · Corrected API"]
        Mode -->|"Corrected mode"| C_Agent1["Agent calls book_ride without acceptance"]
        C_Agent1 --> C_Reject["🛡️ 403 APPROVAL_REQUIRED (Blocked)"]
        
        C_Reject --> C_Accept["Human clicks 'Accept €85 fare' (Records approval)"]
        C_Accept --> C_Retry["Agent retries book_ride with approval"]
        C_Retry --> C_Success["✅ Booked with verified approval"]
        
        C_Success --> C_Idempotent["Retry same request again"]
        C_Idempotent --> C_Receipt["♻️ Reuses existing receipt (No double charge)"]
    end

    classDef danger fill:#ffedf0,stroke:#ac263e,color:#ac263e;
    classDef success fill:#e7f6ee,stroke:#17674d,color:#17674d;
    classDef warning fill:#fff1d9,stroke:#995900,color:#995900;
    class F_Commit danger;
    class C_Reject warning;
    class C_Success,C_Receipt success;
```

### Walkthrough of the paths

**1. Exposing the unapproved shortcut (Flawed mode)**  
With *Where is approval checked?* set to **Only on the screen · flawed**, leave the fare unaccepted. The human *Book ride* button remains disabled. Click **Let agent book**: the agent executes the in-page tool directly, commits the €85 charge without recorded approval, and the upper screen immediately flashes red: *“A ride was booked without your acceptance.”* This demonstrates the unintentional dark pattern.

**2. Enforcing approval and coordinating the booking (Corrected mode)**  
Click **Try with the approval check →** to load a fresh offer under **Also by the service · corrected**. Click **Let agent book** without accepting: the service rejects the request with `APPROVAL_REQUIRED`, leaving no booking. Next, click **Accept €85 fare** on the human card to establish approval in `/api/approvals`, then click **Let agent book** again: the service finds the recorded approval token and confirms the ride.

**3. Testing idempotency and transaction boundaries**  
With the ride booked, click **Let agent book** once more: the service recognizes the attempt key and safely reuses the recorded booking rather than charging twice. In the expandable technical details below, you can test boundary invariants: changing the server fare triggers `PRICE_CHANGED`, while letting the two-minute timer expire blocks stale commitments.

The selector lets readers move between modes freely; every mode change creates a fresh offer. Reset does the same within the selected mode. Older server records are isolated by offer identity. Responses from an older comparison, including approvals still in flight, cannot overwrite the newly selected one.

Quotes expire after two minutes; the interface offers reset when a quote expires. A completed booking remains inspectable on retry even after the original offer expires.

## Why this resembles an accidental dark pattern

The screen requires acceptance of a specific fare. The naive booking service assumes anyone calling it has already passed through that screen. A WebMCP adapter reuses the service directly, so a broad ride request can become an €85 commitment without requiring the application’s normal acceptance step.

This is an illustrative product failure without malicious intent. No hidden cancellation charge or agent assumption about missing data is needed. API enforcement was good practice before agents; the second interface exposes the omission. An actual agent host might independently ask for confirmation, but the application should enforce its own rule.

## Visible in-page WebMCP identity

The lower lane shows **THIS PAGE · SAME TAB SESSION** and the registration pattern:

```javascript
document.modelContext.registerTool({ name: "lab_checked_book", /* … */ });
```

The badge reflects the selected adapter name (`lab_legacy_book` or `lab_checked_book`). It does not suggest that the page is talking to an unrelated cloud agent. The tool callback runs in this page’s context and sends the normal same-origin HTTP request to the local booking service.

Native registrations and the “Let agent book” button use the same wrapped callbacks, so native calls also update the selected offer’s activity and result. Calls about another offer are logged as such rather than replacing the selected booking.

## Native browser support and flags

The page checks support separately from the guided demonstration:

- **Native API absent:** a visible notice explains that WebMCP may be disabled, unsupported or restricted. The local callback demonstration remains available, but is explicitly not native agent execution.
- **Insecure page:** the notice explains the secure-context requirement. Loopback `http://127.0.0.1` is suitable for this local example.
- **Registration failure:** the notice reports that registration did not complete and exposes the diagnostic separately. It does not claim success merely because an API property exists.
- **Registered:** the notice confirms registration in this tab and explains that a compatible agent or inspector is still required. The on-page button remains a scripted callback, not an AI model.

For local Chrome testing:

1. Open `chrome://flags/#enable-webmcp-testing` in a compatible Chrome build.
2. Set **WebMCP for testing** to Enabled and relaunch Chrome.
3. Reopen the example and check the notice. If the flag does not exist, the build does not offer that testing configuration. Browser policy and experimental API versions may also affect availability.

The page cannot inspect the browser’s flag setting directly, so absence of the API is not reported as proof of a particular disabled flag. No polyfill pretends native support exists. The **Check support again** control retries detection without re-registering successfully installed tools.

See [Chrome’s setup guidance](https://developer.chrome.com/docs/ai/webmcp#local_webmcp) and the [WebMCP specification](https://webmachinelearning.github.io/webmcp/). No origin-trial token is included. WebMCP remains a Community Group draft; native browser-agent interoperability must be tested on a compatible build.

## Technical details and annotation examples

The expandable panel beneath the lanes contains the tool declarations and a direct callback inspector. It keeps raw JSON and implementation details out of the main experiment.

| Tool | Annotations | Role |
| --- | --- | --- |
| `lab_quote` | `readOnlyHint: false` | Creates the server-side offer shared by both lanes. |
| `lab_legacy_book` | `readOnlyHint: false`, `consequentialHint: true` | Demonstrates the deliberately flawed service, which does not check approval. |
| `lab_checked_book` | `readOnlyHint: false`, `consequentialHint: true` | Looks up recorded approval for the account and exact offer before booking. |
| `list_ride_offers` | `readOnlyHint: true` | Reads existing offers. Read-only does not mean public or non-sensitive. |
| `quote_ride` | `readOnlyHint: false` | Creates an offer for a supplied destination; creating a record is a mutation. |
| `read_rider_reviews` | `readOnlyHint: true`, `untrustedContentHint: true` | Returns fictional user text that is data, not authority. |
| `book_ride` | `readOnlyHint: false`, `consequentialHint: true` | Expanded contract with explicit `offerId`, `approvalId` and `attemptId`. |

Hints belong under `annotations`. Both flawed and corrected adapters carry the same consequence hint; it neither creates consent nor guarantees a browser confirmation. The draft also has `debugging` for developer tools; none of these user-facing operations is mislabeled just to exercise that field.

The simplified adapter looks up approval by account and offer. The expanded `book_ride` contract takes the reference explicitly. Both corrected paths validate the record; a supplied `accepted: true` flag grants nothing. To exercise the expanded contract, copy the selected offer and approval identifiers from the expandable activity-log entries and provide a stable attempt identifier for retries.

[Chrome tool security](https://developer.chrome.com/docs/ai/webmcp/secure-tools) and the [draft annotation definitions](https://webmachinelearning.github.io/webmcp/#dictdef-toolannotations) explain the signals and their limits. Documentation checked 31 October 2026. No cross-origin tool exposure is configured.

## Approval trust boundary

The domain service validates ownership, exact offer/version, expiry, current fare, revocation and prior consumption. Idempotency is scoped to the authenticated demo account and rejects changed inputs. The synchronous validation/commit section is atomic only within this single-process simulation.

**An application approval record is not proof of human presence.** An agent or script with page privileges could call the same-origin approval endpoint or operate the UI. Origin/CSRF checks address unrelated origins; withholding an approval tool is not a security boundary. Stronger deployments need a separately trusted approval or delegated-authority mechanism. This demo assumes its approval flow is used as intended.

The cookie creates an isolated demo account, not production authentication. Offers, approvals and receipts are in memory. The legacy teaching route must never be used for real purchases. Its receipts and the corrected domain receipts are separate; resetting between modes avoids mixing the comparison records. Production would require durable state, provider-guaranteed quote binding, durable idempotency/reconciliation and appropriate authentication.

## Implementation and verification

- `domain.mjs`: offer, approval and booking invariants.
- `server.mjs`: loopback HTTP adapter, isolated demo sessions, Origin/CSRF checks and explicit static asset allowlist.
- `public/lab-state.mjs`: one application state for guided and native callbacks, stale-response protection and contextual prompts.
- `public/lab-ui.mjs`: upper/lower lane rendering, readable logs, controls and expiry display.
- `public/browser-support.mjs`: truthful support detection and registration outcomes.
- `public/misalignment.mjs`: flawed/corrected HTTP tool adapters.
- `public/tools.mjs`: the expanded contract and annotation examples.
- `guided.test.mjs`: the five-point flow through real local HTTP requests, native-callback state synchronization, fresh offers, race handling, expiry, support detection and DOM event wiring.
- `example.test.mjs` / `misalignment.test.mjs`: domain invariants, HTTP session isolation, retries and contrasting enforcement.

`npm test` checks application behavior and page wiring. DOM wiring is tested with a small adapter against the actual HTML IDs; it is not a browser rendering engine. Automated checks do not establish visual layout quality, native agent compatibility or whether an LLM follows a hint. Those require a separate real-browser check.
