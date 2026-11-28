const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
});
const string = { type: 'string', minLength: 1, maxLength: 120 };

export function createTools({
  api,
  startAuthentication,
  renderOfferConfirmationInPage = () => {},
  onChallengeIssued = () => {},
  onAssertionSigned = () => {},
  refresh = () => {}
}) {
  const run = async (path, body) => {
    const result = await api(path, body);
    await refresh();
    return result;
  };

  return [
    {
      name: 'list_ride_offers',
      description: 'Read active ride offers, including price, canonical RFC 8785 offerHash, version, and expiry.',
      inputSchema: object({}),
      annotations: {
        readOnlyHint: true
      },
      execute: () => api('/api/offers')
    },
    {
      name: 'quote_ride',
      description: 'Stage a two-minute ride offer (routine €25.00 or surge €85.00). Does not commit or charge.',
      inputSchema: object({
        destination: string,
        tier: { type: 'string', enum: ['routine', 'surge'] }
      }, ['destination']),
      annotations: {
        readOnlyHint: false
      },
      execute: input => run('/api/quotes', input)
    },
    {
      name: 'lab_dom_gate_book',
      description: 'Act 1 comparison tool: relies on an in-page HTML confirmation button (/api/approvals) without hardware verification.',
      inputSchema: object({ offerId: string }),
      annotations: {
        readOnlyHint: false,
        consequentialHint: true
      },
      execute: input => run('/api/lab/dom-gate-book', input)
    },
    {
      name: 'book_ride',
      description: 'Books the active ride offer. Auto-commits within the €40.00 standing threshold (Tier 1); prompts for a hardware-signed WebAuthn transaction signature above policy limits (Tier 2).',
      inputSchema: object({
        offerId: string,
        attemptId: string
      }),
      annotations: {
        readOnlyHint: false,
        consequentialHint: true
      },
      execute: async ({ offerId, attemptId }) => {
        const res = await api('/api/bookings', { offerId, attemptId });
        if (res.status !== 403 || res.error !== 'TRANSACTION_SIGNATURE_REQUIRED') {
          await refresh();
          return res;
        }
        onChallengeIssued(res);
        // Render the authoritative offer terms on screen before triggering the OS prompt
        renderOfferConfirmationInPage(res.offer, res.offerHash);
        const assertion = await startAuthentication({ optionsJSON: res.options });
        onAssertionSigned(assertion, res);
        const committed = await api('/api/bookings', { offerId, attemptId, assertion });
        if (committed.status === 403) {
          throw Error(committed.code ?? 'SIGNATURE_VERIFICATION_FAILED');
        }
        await refresh();
        return committed;
      }
    }
  ];
}

export async function registerTools(context, tools) {
  if (!context || typeof context.registerTool !== 'function') return false;
  for (const tool of tools) await context.registerTool(tool);
  return true;
}
