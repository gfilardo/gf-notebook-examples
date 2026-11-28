// Checks both native WebMCP registration (document.modelContext ?? navigator.modelContext)
// and WebAuthn Relying Party ID requirements (http://localhost rather than 127.0.0.1).
export function getModelContext(doc = globalThis.document, nav = doc?.defaultView?.navigator) {
  return doc?.modelContext ?? nav?.modelContext ?? (doc === globalThis.document ? globalThis.navigator?.modelContext : undefined);
}

export async function detectSupport({ doc, nav, hostname = 'localhost', secure, register, tools }) {
  if (hostname === '127.0.0.1') {
    return {
      kind: 'warning',
      title: 'Switch from 127.0.0.1 to http://localhost for WebAuthn passkeys',
      detail: 'The W3C WebAuthn specification forbids IP addresses as a Relying Party ID (rpID: "localhost"). Reopen this page at http://localhost:3000 so passkey registration and transaction signing can run.'
    };
  }
  if (!secure) {
    return {
      kind: 'warning',
      title: 'WebAuthn and native WebMCP require a secure context',
      detail: 'Open this local example at http://localhost:3000, or use HTTPS. The guided demonstration uses local callbacks.'
    };
  }
  const modelContext = getModelContext(doc, nav);
  if (typeof modelContext?.registerTool !== 'function') {
    return {
      kind: 'warning',
      title: 'WebAuthn is ready on localhost · Native WebMCP flag is not enabled',
      detail: 'WebAuthn passkey registration and transaction signing work normally in this tab. The WebMCP tool calls use the local in-page callbacks; enable chrome://flags/#enable-webmcp-testing to also expose them natively to browser agents.'
    };
  }
  try {
    await register(modelContext, tools);
    return {
      kind: 'success',
      title: 'WebMCP tools registered & WebAuthn rpID="localhost" ready',
      detail: 'A compatible browser agent can discover the tools via document.modelContext, and high-risk commits require a hardware-signed WebAuthn assertion.'
    };
  } catch (error) {
    return {
      kind: 'warning',
      title: 'Native WebMCP registration did not complete',
      detail: 'The local callbacks and WebAuthn transaction signing remain available.',
      error: error.message
    };
  }
}
