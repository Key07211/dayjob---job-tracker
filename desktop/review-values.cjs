// Shared by desktop fact checks, service readback and send receipts. Only
// compare complete dates. Do not let the host locale choose a day for 3/4.
const months = 'january february march april may june july august september october november december'.split(' ');
function calendarDay(text) {
  const day = (y, m, d) => {
    const date = new Date(Date.UTC(+y, m - 1, +d));
    if (date.getUTCFullYear() === +y && date.getUTCMonth() === m - 1 && date.getUTCDate() === +d)
      return date.toISOString().slice(0, 10);
  };
  let match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text);
  if (match) return day(match[1], match[2], match[3]);
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (match) {
    const [, a, b, year] = match;
    if (+a > 12) return day(year, b, a);
    if (+b > 12 || +a === +b) return day(year, a, b);
    return;
  }
  const parts = text.replace(/[.,\s-]+/g, ' ').trim().split(' ');
  if (parts.length !== 3 || !/^\d{4}$/.test(parts[2])) return;
  const [name, number] = /^\d/.test(parts[0]) ? [parts[1], parts[0]] : parts;
  const month = months.findIndex(m => m === name || m.slice(0, 3) === name);
  if (month >= 0 && /^\d{1,2}$/.test(number)) return day(parts[2], month + 1, number);
}

// Use decimal strings so rounding cannot make distinct amounts equal.
function decimal(value) {
  const [whole, fraction = ''] = value.replace(/[, ]/g, '').split('.');
  const rest = fraction.replace(/0+$/, '');
  return whole.replace(/^0+(?=\d)/, '') + (rest ? '.' + rest : '');
}

function answerKey(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  const text = String(value).normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  const date = calendarDay(text);
  if (date) return 'date:' + date;
  // Only a single amount may lose a dollar sign or USD annotation. Never
  // collapse a range, a percentage or an amount in another currency.
  const amount = /^(?:usd *)?\$? *([+−-]?)(\d{1,3}(?:[, ]\d{3})+|\d+)(\.\d+)?(?: *usd)?$/.exec(text);
  if (amount) {
    const sign = amount[1] && amount[1] !== '+' ? '-' : '';
    return 'number:' + sign + decimal(amount[2] + (amount[3] || ''));
  }
  const tokens = text.replace(/['’]/g, '').match(/[\p{L}\p{M}]+|\d+(?:\.\d+)?|[%+<>=\p{Sc}]/gu);
  // Keep numeric boundaries even when the surrounding words are respaced.
  return 'text:' + (tokens ? tokens.map(t => /^\d/.test(t) ? '#' + decimal(t) + '#' : t).join('') : text);
}

function sameAnswer(a, b) {
  return answerKey(a) === answerKey(b);
}

// Also installed in the isolated page for automatic cover-letter checks.
// A suggestion can add words, but it must keep every original word in order.
function keepsWords(typed, kept) {
  const words = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/['’]/g, '')
    .match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const wanted = words(typed);
  if (!wanted.length) return typed === kept;
  let at = 0;
  for (const word of words(kept)) {
    if (word === wanted[at]) at++;
    if (at === wanted.length) return true;
  }
  return false;
}

module.exports = { answerKey, sameAnswer, keepsWords };
