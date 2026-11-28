// Missing exposure can mean a disabled flag, an unsupported browser or a policy restriction.
// Do not claim to detect the precise browser setting from absence of an API.
export function getModelContext(doc = globalThis.document, nav = doc?.defaultView?.navigator) {
  return doc?.modelContext ?? nav?.modelContext ?? (doc === globalThis.document ? globalThis.navigator?.modelContext : undefined);
}

export async function detectSupport({ doc, nav, secure, register, tools }) {
  if (!secure) {
    return {
      kind: 'warning',
      title: 'Native WebMCP needs a secure page',
      detail: 'Open this local example at http://127.0.0.1:8001 (or http://localhost:8001), or use HTTPS. The guided demonstration remains local callbacks.'
    };
  }
  const modelContext = getModelContext(doc, nav);
  if (typeof modelContext?.registerTool !== 'function') {
    return {
      kind: 'warning',
      title: 'Native WebMCP is not enabled or not supported here',
      detail: 'The guided example still works using the same local callbacks. This is not native agent execution. Enable WebMCP for testing in a compatible Chrome build and relaunch to register the tools.'
    };
  }
  try {
    await register(modelContext, tools);
    return {
      kind: 'success',
      title: 'WebMCP tools registered in this tab',
      detail: 'A compatible browser agent or inspector can discover them. The “Let agent book” button still runs a scripted local callback, not an AI model.'
    };
  } catch (error) {
    return {
      kind: 'warning',
      title: 'Native WebMCP registration did not complete',
      detail: 'The local demonstration remains available. Your browser may expose a different experimental API version.',
      error: error.message
    };
  }
}
