// What one AI call used, in one shape for every provider:
// { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }.
// inputTokens is the input that was not read from a cache, so the whole input
// is the sum of the three input numbers. null means the provider did not say.
const known = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const count = value => (known(value) && Number(value) > 0 ? Math.round(Number(value)) : 0);

export function anthropicUsage(usage) {
  if (!usage || !known(usage.input_tokens)) return null;
  return { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens),
    cacheReadTokens: count(usage.cache_read_input_tokens), cacheWriteTokens: count(usage.cache_creation_input_tokens) };
}

// Claude Code's result envelope. modelUsage lists every model the call used
// (camelCase keys); usage, in the API's own shape, is the fallback.
export function claudeCodeUsage(envelope) {
  const models = Object.values(envelope?.modelUsage || {}).filter(item => item && typeof item === 'object' && known(item.inputTokens));
  if (!models.length) return anthropicUsage(envelope?.usage);
  const sum = key => models.reduce((total, item) => total + count(item[key]), 0);
  return { inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cacheReadTokens: sum('cacheReadInputTokens'), cacheWriteTokens: sum('cacheCreationInputTokens') };
}

// Responses and Chat Completions report a total prompt count. Cache writes
// are a subset of that input, and only counted when explicitly reported.
export function openAiUsage(usage) {
  const input = usage?.input_tokens ?? usage?.prompt_tokens;
  if (!known(input)) return null;
  const details = usage.input_tokens_details ?? usage.prompt_tokens_details ?? {};
  const cached = Math.min(count(input), count(details.cached_tokens));
  const writes = details.cache_write_tokens ?? usage.cache_write_tokens ?? details.cache_creation_tokens;
  const byDuration = suffix => count(details[`cache_write_${suffix}_tokens`] ?? usage[`cache_write_${suffix}_tokens`]
    ?? writes?.[suffix] ?? details[`cache_write_tokens_${suffix}`] ?? usage[`cache_write_tokens_${suffix}`]);
  const long = byDuration('12h');
  const short = byDuration('30m');
  const written = Math.min(count(input) - cached, Math.max(short + long, count(writes ?? usage.cache_creation_input_tokens)));
  return { inputTokens: count(input) - cached - written, outputTokens: count(usage.output_tokens ?? usage.completion_tokens),
    cacheReadTokens: cached, cacheWriteTokens: written, ...(long ? { cacheWrite12hTokens: Math.min(long, written) } : {}) };
}
