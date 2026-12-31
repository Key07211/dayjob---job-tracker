export const COOLDOWN_MS = 15 * 60000;
const clients = new WeakMap();

// Keep independent employers on a shared recruiting portal out of one another's streak.
export function siteKey(address) {
  let url;
  try { url = new URL(address); } catch { return ''; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const first = url.pathname.split('/').filter(Boolean)[0] || '';
  let tenant = '';
  if (/(^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|workable\.com|jobvite\.com)$/.test(host)) {
    tenant = first === 'embed' ? url.searchParams.get('for') : first;
  } else if (/(^|\.)(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu|cn)|portal\.localhost)$/.test(host)) {
    tenant = [...url.searchParams].find(([key]) => key.toLowerCase() === 'company')?.[1];
  } else if (/(^|\.)adp\.com$/.test(host)) {
    tenant = url.searchParams.get('cid');
  }
  return host + ':' + url.port + '/' + (/^[a-z0-9._~-]{1,100}$/i.test(tenant || '') ? tenant.toLowerCase() : '');
}

// A retry is one observation, never two. Share only the streak across runs,
// never tabs, navigation promises, signals or an applicant's browser state.
export function siteChecks(repo, now = () => new Date()) {
  if (clients.has(repo)) return clients.get(repo);
  const sites = new Map();
  const listeners = new Set();
  const current = key => {
    const site = sites.get(key);
    if (site?.until > +now()) return site;
    sites.delete(key);
    return null;
  };
  function missing(key, id) {
    const site = current(key) || { jobs: new Map(), blocked: false };
    if (site.blocked) return { reviewIds: [] };
    site.until = +now() + COOLDOWN_MS;
    sites.delete(key);
    sites.set(key, site);
    if (sites.size > 512) sites.delete(sites.keys().next().value);
    if (!site.jobs.has(id)) site.jobs.set(id, []);
    if (site.jobs.size < 3) return { history: site.jobs.get(id) };
    site.blocked = true;
    const reviewIds = [];
    for (const rows of site.jobs.values()) for (const row of rows) {
      // Undo only the specific HTTP closure. An intervening application,
      // manual reopening, changed URL or newer check always wins.
      if (repo.holdPosting(row.id, row).changed) reviewIds.push(row.id);
    }
    site.jobs.clear();
    if (reviewIds.length) for (const fn of listeners) fn(reviewIds);
    return { reviewIds };
  }
  const checks = {
    onHold(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    missing,
    blocked: key => Boolean(current(key)?.blocked),
    healthy(key) { if (!current(key)?.blocked) sites.delete(key); },
  };
  clients.set(repo, checks);
  return checks;
}
