# GF blog examples

Runnable companions to Giovanni's blog, organized by article slug. Each runnable example owns its dependencies, runtime requirements, setup instructions and tests. There is no repository-wide package or required language; examples can use different stacks.

| Article | Example | Description |
| --- | --- | --- |
| HTTP has QUERY now. Can I just use it? | [HTTP QUERY search](http-query-can-i-just-use-it/README.md) | Body-based product search. |
| Live updates with HTTP QUERY and server-sent events | [Job snapshots](http-query-live-results-with-sse/job-snapshots/README.md) | A filtered job dashboard receiving complete snapshots over one streaming response. |
| Live updates with HTTP QUERY and server-sent events | [Resumable stream](http-query-live-results-with-sse/resumable-stream/README.md) | Connection drops, bounded retries and cursor-based replay. |
| WebMCP: The two-phase approval pattern | [WebMCP: The two-phase approval pattern](webmcp-two-phase-approval-pattern/README.md) | Question 1 (*"Was this specific offer approved?"*): Human and agent disclosures, two-phase quote/approval state machine, annotation hints, and idempotent booking (Parts 1–3). |
| WebMCP: Zero-trust UI and cryptographic consent | [WebMCP: Zero-trust UI and cryptographic consent](webmcp-zero-trust-ui-and-cryptographic-consent/README.md) | Question 2 (*"Approved by whom?"*): Agent DOM-fallback bypass of HTML buttons, standing policy thresholds (≤ €40), and WebAuthn transaction signing with dynamic linking (€85 surge, Parts 4–5). |

## Running an example

Follow the README in the selected example's folder for prerequisites, installation, commands and tests. Each example runs independently; there is no root-level setup step.

## Testing WebAuthn without biometric hardware (Chrome Virtual Authenticator)

For **[WebMCP: Zero-trust UI and cryptographic consent](webmcp-zero-trust-ui-and-cryptographic-consent/README.md)**, you do not need Touch ID, Face ID, Windows Hello, or a physical FIDO2 security key. You can emulate a hardware passkey authenticator in under a minute using Chrome DevTools:

1. Open `http://localhost:3000` in Google Chrome (use `localhost`, not `127.0.0.1`, because WebAuthn requires a domain name as the Relying Party ID).
2. Open Chrome Developer Tools (`F12` or `Cmd+Option+I` / `Ctrl+Shift+I`).
3. Open the three-dot menu (**⋮**) → **More tools** → **WebAuthn**.
4. Check **Enable virtual authenticator environment**.
5. Under *New authenticator*, leave **Protocol** as `ctap2`, check **Supports resident keys** and **Supports user verification**, and click **Add**.
6. Keep the WebAuthn DevTools tab open while clicking **Register Passkey** and testing **Tier 2 WebAuthn transaction signing**.
