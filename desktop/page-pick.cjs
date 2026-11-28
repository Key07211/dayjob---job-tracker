// Which row of a list is meant by some words. This runs inside web pages: the page script of browser-page.cjs
// carries its source, so it stands alone.
//
// The rows of a dropdown seldom read exactly as they are asked for: a country is listed as "+1 United States", a
// place as "Menlo Park, CA, United States". So the closest row wins: the one that reads just so, else the shortest
// one that starts with the words, else the shortest one that holds them, else the shortest one that holds every
// word. Among rows that read the same, the first.
// ranked: the rows are what a search for the words found, best first as the site sees it (a search for "San
// Francisco" lists the one in California before the one in Argentina): of the rows that start with the words, the
// first then wins, not the shortest.
function pickOption(names, wanted, ranked = false) {
  const plain = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const want = plain(wanted);
  if (!want) return -1;
  const rows = names.map(plain);
  const shortest = fits => {
    let best = -1;
    rows.forEach((row, index) => { if (row && fits(row) && (best < 0 || row.length < rows[best].length)) best = index; });
    return best;
  };
  const words = want.split(/[\s,;/()]+/).filter(Boolean);
  const tiers = [row => row === want, row => row.startsWith(want), row => row.includes(want), row => words.length > 1 && words.every(word => row.includes(word))];
  for (const [tier, fits] of tiers.entries()) {
    const index = ranked && tier === 1 ? rows.findIndex(row => row && fits(row)) : shortest(fits);
    if (index >= 0) return index;
  }
  return -1;
}

module.exports = { pickOption, PICK_SOURCE: pickOption.toString() };
