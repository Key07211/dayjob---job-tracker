// Only stable, public categories cross the status boundary. Never include
// probe errors, command lines, account details or server response bodies.
const reasons = new Set(['not-installed', 'cli-missing', 'signed-out', 'update', 'managed',
  'no-key', 'unsafe-tools', 'no-tool-calls', 'rate-limit', 'unavailable', 'other']);

export function reasonFor(state) {
  if (reasons.has(state?.reason)) return state.reason;
  if (state?.signedOut) return 'signed-out';
  if (state?.update) return 'update';
  if (state?.supportsToolCalls === false) return 'no-tool-calls';
  return 'other';
}

export async function serviceStatus(service, ...args) {
  try {
    const state = await service?.status(...args);
    if (state?.available && state.supportsToolCalls !== false) return state;
    if (state) return { ...state, available: false, reason: reasonFor(state) };
  } catch { /* An unsuccessful probe never selects a different service. */ }
  return { available: false, reason: 'other', detail: 'The selected service is unavailable.' };
}

export function unavailable(state) {
  return Object.assign(new Error(state.detail || 'The selected service is unavailable.'), {
    status: 409, reason: reasonFor(state), ...(state.signedOut ? { signedOut: true } : {}),
  });
}
