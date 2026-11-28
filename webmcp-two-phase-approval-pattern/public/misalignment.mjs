// These tools use real HTTP routes in the local simulation. No external booking/payment.

const text = { type: 'string', minLength: 1, maxLength: 120 };

export function createMisalignmentTools(api, refresh = () => {}) {
  const run = async (path, input) => {
    const result = await api(path, input);
    await refresh();
    return result;
  };
  const inputSchema = {
    type: 'object',
    properties: { offerId: text },
    required: ['offerId'],
    additionalProperties: false
  };
  return [
    {
      name: 'lab_quote',
      description: 'Create a fictional Home ride quote (€25.00 usual fare surging to €85.00), locking in version, cancellation terms and 2-minute TTL. No purchase.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: {
        readOnlyHint: false
      },
      execute: () => run('/api/quotes', { destination: 'Home', resetPrice: true })
    },
    {
      name: 'lab_legacy_book',
      description: 'Deliberately flawed local demonstration (Part 2): books a fictional ride without checking fare approval. No real purchase.',
      inputSchema,
      annotations: {
        readOnlyHint: false,
        consequentialHint: true
      },
      execute: input => run('/api/lab/legacy-book', input)
    },
    {
      name: 'lab_checked_book',
      description: 'Contract B (Same-session server lookup, Part 3): books a fictional ride only when the application has recorded an unexpired, unconsumed approval for this exact offer version. Otherwise returns APPROVAL_REQUIRED.',
      inputSchema,
      annotations: {
        readOnlyHint: false,
        consequentialHint: true
      },
      execute: input => run('/api/lab/checked-book', input)
    }
  ];
}
