// What a call costs, from the list prices the services publish: US dollars for a million tokens.
// Read on 2026-11-13 from https://platform.claude.com/docs/en/about-claude/pricing and
// https://developers.openai.com/api/docs/pricing (standard tier). Claude Opus 5.6 and Sonnet 5.6 added 2026-12-22 (same prices as 5.5). Prices change; PRICES_AS_OF is shown beside every sum.
//
//   input   ordinary input, excluding reported cache reads and writes
//   read    input read from a cache
//   write   reported cache writes (write12h for extended retention)
//   output  everything the model wrote, its thinking included
//   long    the prices of a call whose whole prompt is over `over` tokens
// OpenAI standard tier and Gemini paid tier, including the announced January changes.
export const PRICES_AS_OF = '2026-12-28';

// The engines that bill a key for every token. Claude Code and Codex run on a subscription instead: what their calls
// would have cost is worked out the same way, but it is shown as a reference, never counted as money spent.
export const KEY_SERVICE = { 'anthropic-api': 'anthropic', 'openai-api': 'openai', 'gemini-api': 'gemini', 'compatible-api': 'compatible' };
export const METERED = Object.keys(KEY_SERVICE);

const claude = (input, output, read) => ({ input, output, read, write: input * 1.25 });
const gpt = (input, output, read, long) => ({ input, output, read, write: 0, long: long ? { over: 272000, write: 0, ...long } : undefined });
const standard = (input, output, read) => ({ input, output, read, write: input * 1.25, write12h: input * 2.5 });
const gpt6 = (input, output, read) => ({ ...standard(input, output, read), long: { over: 272000, ...standard(input * 2, output * 1.5, read * 2) } });
const gemini = (input, read, output) => ({ input, read, output, write: 0 });
const PRICES = {
  'claude-fable-5-2': claude(8, 40, 0.2),
  'claude-fable-5-1': claude(10, 50, 0.25),
  'claude-fable-5': claude(10, 50, 1),
  'claude-opus-5-6': claude(4, 20, 0.2),
  'claude-opus-5-5': claude(4, 20, 0.2),
  'claude-opus-5': claude(5, 25, 0.5),
  'claude-opus-4-8': claude(5, 25, 0.5),
  'claude-opus-4-7': claude(5, 25, 0.5),
  'claude-opus-4-6': claude(5, 25, 0.5),
  'claude-opus-4-5': claude(5, 25, 0.5),
  'claude-sonnet-5-6': claude(2, 10, 0.1),
  'claude-sonnet-5-5': claude(2, 10, 0.1),
  'claude-sonnet-5': claude(2, 10, 0.2),
  'claude-sonnet-4-6': claude(3, 15, 0.3),
  'claude-sonnet-4-5': claude(3, 15, 0.3),
  'claude-haiku-5-5': { ...claude(0.1, 0.5, 0.01), long: { over: 100000, ...claude(0.5, 2.5, 0.05) } },
  'claude-haiku-4-5': claude(1, 5, 0.1),
  'gemini-4-carbon': gemini(4, 0.2, 20),
  'gemini-4-neon': gemini(3, 0.15, 15),
  'gemini-helium': gemini(1.5, 0.075, 7.5),
  'gemini-4-hydrogen': gemini(1.5, 0.075, 7.5),
  'gemini-3.8-flash': gemini(0.75, 0.075, 3.75),
  'gemini-3.5-flash-lite': gemini(0.3, 0.03, 2.5),
  'gpt-6.3-astra': gpt6(8, 40, 0.4),
  'gpt-6.2-astra': gpt6(8, 40, 0.4),
  'gpt-6.2-sol': gpt6(2, 10, 0.1),
  'gpt-6.1-sol': gpt6(2, 10, 0.1),
  'gpt-6.1-terra': gpt6(1, 5, 0.05),
  'gpt-6-astra': gpt6(10, 50, 1),
  'gpt-6-sol': gpt(2, 10, 0.2, { input: 4, output: 15, read: 0.4 }),
  'gpt-6-luna': gpt6(0.1, 0.5, 0.01),
  'gpt-5.6-sol': gpt(4, 20, 0.4, { input: 8, output: 30, read: 0.8 }),
  'gpt-5.6-terra': gpt(2, 12, 0.2, { input: 4, output: 18, read: 0.4 }),
  'gpt-5.6-luna': gpt(0.2, 1.2, 0.02, { input: 0.4, output: 1.8, read: 0.04 }),
  'gpt-5.5': gpt(5, 30, 0.5, { input: 10, output: 45, read: 1 }),
  'gpt-5-mini': gpt(0.25, 2, 0.025),
};
const IDS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

// The price list entry for a model as an engine names it: a dated snapshot ("claude-haiku-4-5-20251001") and
// Claude Code's "[1m]" mark count as the model they are; the longest id that fits wins.
export function priceOf(model, at = new Date(), provider) {
  if (provider === 'compatible-api' || provider === 'antigravity-cli') return null;
  const name = String(model || '').trim().toLowerCase().replace(/\[[^\]]*\]$/, '');
  if (!name) return null;
  const id = IDS.find(known => name === known || (name.startsWith(known + '-') && /^\d{4}-?\d{2}-?\d{2}$/.test(name.slice(known.length + 1))));
  if (!id) return null;
  const day = (at instanceof Date ? at.toISOString() : String(at)).slice(0, 10);
  if (id === 'gemini-3.8-flash' && day >= '2027-01-01') return gemini(1.5, 0.15, 7.5);
  const price = PRICES[id];
  const gemini4 = id.startsWith('gemini-4-') || id === 'gemini-helium';
  if (gemini4 && day >= '2027-01-12') return { ...price, write: price.input * 1.25 };
  return price;
}

// Dollars for one logged call, or null when the model has no known price or the call did not report tokens.
// A call of several turns is priced by the size of its average prompt.
export function costOf(model, usage, turns = 1, date, provider) {
  const price = priceOf(model, date, provider);
  if (!price || !usage) return null;
  const n = key => Math.max(0, Number(usage[key]) || 0);
  const prompt = (n('inputTokens') + n('cacheReadTokens') + n('cacheWriteTokens')) / Math.max(1, Number(turns) || 1);
  const at = price.long && prompt > price.long.over ? price.long : price;
  const extended = Math.min(n('cacheWriteTokens'), n('cacheWrite12hTokens'));
  return (n('inputTokens') * at.input + n('cacheReadTokens') * at.read + n('cacheWriteTokens') * at.write
    + extended * ((at.write12h ?? at.write) - at.write) + n('outputTokens') * at.output) / 1e6;
}
