// These errors take precedence over a generic rate limit or schema retry.
// Only the locally selected service and model can appear in the message.
export function checkModelAndCredit(status, code, service, model) {
  const reason = typeof code === 'string' ? code.toLowerCase() : '';
  if (status === 402 || reason === 'insufficient_quota') {
    throw new Error(`You are out of credit for ${service}. Add credit or switch keys.`);
  }
  if (status === 404 || reason === 'model_not_found' || reason === 'model-not-found') {
    throw new Error(`The model ${model} was not found at ${service}.`);
  }
}
