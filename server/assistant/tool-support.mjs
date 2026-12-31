import { AssistantError } from './prompt.mjs';

// No probe prompts. Remember an explicit refusal of function calling by
// this endpoint and model, without caching any response body or API key.
export function toolSupport(clock = Date.now) {
  let refusal;
  const reason = 'no-tool-calls';
  const detail = 'This service or model cannot call Dayjob functions.';
  const error = () => Object.assign(new AssistantError(reason, detail), { reason });
  function status(model, endpoint) {
    if (refusal?.model === model && refusal?.endpoint === endpoint && clock() < refusal.until)
      return { available: false, reason, detail };
  }
  function rejected(model, endpoint, response) {
    const message = String(response?.message ?? response ?? '');
    const code = String(response?.code || '');
    if (!/^(?:unsupported_tools|tool_use_not_supported|function_calling_not_supported)$/.test(code) &&
        !(/\b(?:tools?|tool calls?|tool calling|function calls?|function calling|functions?)\b/i.test(message) &&
          /\b(?:does not support|doesn't support|not supported|unsupported|cannot call|not capable of|not available for)\b/i.test(message) &&
          !/schema|parameter|tool_reference|defer_loading|tool_choice|additionalProperties|strict/i.test(message))) return;
    refusal = { model, endpoint, until: clock() + 60000 };
    return error();
  }
  return { status, rejected, error };
}
