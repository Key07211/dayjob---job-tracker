// Shorter things to look for when a list's own search finds nothing under a whole answer. A list finds what is
// typed only as it writes it itself: "University of Northfield, Lakeside" finds nothing in a list that has
// "University of Northfield - Lakeside", while "University of Northfield" or "Lakeside" finds it at once. So: what
// stands before the answer's first comma, bracket or spaced dash, then the most telling word of the rest (the longest that is
// not a word half the rows share). The row is still picked by the whole answer (page-pick.cjs).
const COMMON = /^(the|and|for|of|in|at|de|la|le|der|university|universität|université|universidad|college|institute|school|academy|degree|bachelor'?s?|master'?s?|doctor|doctorate|science|sciences|arts|engineering|technology|state|city|united|states|international|national)$/i;

function searchTerms(option) {
  const whole = String(option ?? '').replace(/\s+/g, ' ').trim();
  const lead = whole.split(/\s*[,;(（，；|]\s*|\s+[-–—]\s+/)[0].trim();
  const words = whole.split(/[\s,;/()（），；|]+/).map(word => word.replace(/^[-–—'"“”]+|[-–—'"“”.]+$/g, '')).filter(word => word.length >= 3 && !COMMON.test(word));
  const same = term => term.toLowerCase() === whole.toLowerCase();
  // A word of the leading part finds no more than the leading part did.
  const first = same(lead) ? '' : lead;
  const fresh = words.filter(word => !first.toLowerCase().includes(word.toLowerCase()));
  const telling = [...fresh].sort((a, b) => b.length - a.length)[0] || '';
  return [...new Set([first, telling].filter(term => term.length >= 2 && !same(term)))];
}

module.exports = { searchTerms };
