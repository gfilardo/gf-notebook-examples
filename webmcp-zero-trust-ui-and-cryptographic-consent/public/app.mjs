import { startRegistration, startAuthentication } from '@simplewebauthn/browser';
import { setupLab } from './lab-ui.mjs';
import { registerTools } from './tools.mjs';
import { detectSupport } from './browser-support.mjs';

const $ = id => document.getElementById(id);
let session;

async function api(path, body) {
  try {
    if (!session) {
      const response = await fetch('/api/session');
      if (!response.ok) throw Error('NETWORK_ERROR');
      session = await response.json();
    }
    const response = await fetch(path, body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
      body: JSON.stringify(body)
    });
    const result = await response.json();
    if (response.status === 403 && result.error === 'TRANSACTION_SIGNATURE_REQUIRED') {
      return result;
    }
    if (!response.ok) throw Error(result.code ?? result.error ?? 'NETWORK_ERROR');
    return result;
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError) throw Error('NETWORK_ERROR');
    throw error;
  }
}

const lab = setupLab(api, document, { startRegistration, startAuthentication });
const output = value => { $('result').textContent = JSON.stringify(value, null, 2); };

for (const tool of lab.tools) {
  const option = document.createElement('option');
  option.value = option.textContent = tool.name;
  $('tool').append(option);
  const pre = document.createElement('pre');
  pre.textContent = JSON.stringify({
    name: tool.name,
    description: tool.description,
    annotations: tool.annotations,
    inputSchema: tool.inputSchema
  }, null, 2);
  $('annotations').append(pre);
}

$('tool').onchange = () => {
  const { offer } = lab.snapshot();
  const name = $('tool').value;
  const payload = name === 'book_ride'
    ? { offerId: offer?.id ?? '', attemptId: offer ? `attempt-${offer.id}` : 'attempt-1' }
    : name === 'lab_dom_gate_book'
      ? { offerId: offer?.id ?? '' }
      : name === 'quote_ride'
        ? { destination: 'Home', tier: 'surge' }
        : {};
  $('input').value = JSON.stringify(payload, null, 2);
};

$('execute').onclick = async () => {
  try {
    output(await lab.tools.find(t => t.name === $('tool').value).execute(JSON.parse($('input').value)));
  } catch (error) {
    output({ error: error.message });
  }
};

let nativeRegistered = false;
async function checkSupport() {
  $('support-retry').disabled = true;
  try {
    const status = await detectSupport({
      doc: document,
      nav: window.navigator,
      hostname: window.location.hostname,
      secure: window.isSecureContext,
      tools: lab.tools,
      register: async (context, tools) => {
        if (!nativeRegistered) {
          await registerTools(context, tools);
          nativeRegistered = true;
        }
      }
    });
    $('browser-notice').dataset.kind = status.kind;
    $('support-title').textContent = status.title;
    $('support-detail').textContent = status.detail;
    $('support-setup').open = status.kind !== 'success';
    $('support-error').hidden = !status.error;
    $('support-error').textContent = status.error ?? '';
  } finally {
    $('support-retry').disabled = false;
  }
}

$('support-retry').onclick = checkSupport;
window.addEventListener('pagehide', () => lab.dispose(), { once: true });
await Promise.all([checkSupport(), lab.start().catch(() => {})]);
