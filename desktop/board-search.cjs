// One read-only search page. Run the same reader in Chromium's isolated world and in fixtures.
function boardUrl({ site, keywords, location, isRemote, distance, jobType, hoursOld }) {
  const terms = [keywords, isRemote && 'remote', jobType].filter(Boolean).join(' ');
  if (site === 'google') {
    const url = new URL('https://www.google.com/search');
    url.searchParams.set('q', [terms, 'jobs', location].filter(Boolean).join(' '));
    url.searchParams.set('udm', '8');
    if (hoursOld) url.searchParams.set('tbs', 'qdr:h' + hoursOld);
    return url.href;
  }
  if (site !== 'zip_recruiter') throw new Error('Unknown browser source.');
  const url = new URL('https://www.ziprecruiter.com/jobs-search');
  url.searchParams.set('search', terms);
  if (location) url.searchParams.set('location', location);
  if (distance) url.searchParams.set('radius', String(distance));
  if (hoursOld) url.searchParams.set('days', String(Math.ceil(hoursOld / 24)));
  return url.href;
}

function readBoard(doc, address, site, max) {
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const text = (root, selectors) => {
    for (const selector of selectors) {
      const el = root.querySelector(selector);
      if (el) return clean(el.textContent).slice(0, 500);
    }
    return '';
  };
  const words = clean(doc.body?.innerText || doc.body?.textContent || doc.textContent);
  if (/\/sorry\/|\/challenge\b|\/captcha\b/i.test(address) ||
      /unusual traffic|verify (?:that )?you (?:are|are a) human|verify you're human|not a robot|security check|just a moment\.\.\.|人机验证|异常流量/i.test(words.slice(0, 3000)) ||
      doc.querySelector('iframe[src*="captcha"], iframe[src*="challenges.cloudflare.com"], #captcha, #challenge-form, .g-recaptcha, input[type="password"]')) {
    return { status: 'waiting', reason: 'Please complete the check in the Dayjob browser.' };
  }
  const google = site === 'google';
  const selectors = google
    ? '[data-jobid], [data-job-id], [data-docid], .iFjolb, .PwjeAc, .gws-plugins-horizon-jobs__li-ed'
    : 'article, [data-job-id], [data-jobid], .job_result, [data-testid="job-card"], [data-testid="job-card-wrapper"]';
  const cards = new Map();
  function add(card) {
    if (!card.title || !card.company || !card.jobUrl || cards.size >= max) return;
    let url;
    try { url = new URL(card.jobUrl, address); } catch { return; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    const id = card.externalId || url.searchParams.get('jid') || url.searchParams.get('lvk') || url.href;
    cards.set(id, { ...card, externalId: id, jobUrl: url.href });
  }
  for (const el of doc.querySelectorAll(selectors)) {
    const title = text(el, ['[itemprop="title"]', '[data-testid="job-title"]', '[data-testid="job-card-title"]',
      '.job_title', '.BjJfJf', '.PUpOsf', '.KLsYvd', 'h2', 'h3', '[role="heading"]']);
    const company = text(el, ['[itemprop="hiringOrganization"]', '[data-testid="job-card-company"]',
      '[data-testid="company-name"]', '.company_name', '.company', '.nJlQNd', '.vNEEBe', '.a3jPc']);
    const location = text(el, ['[itemprop="jobLocation"]', '[data-testid="job-card-location"]',
      '[data-testid="job-location"]', '.location', '.job_location', '.Qk80Jf', '.sMzDkb']);
    const id = el.getAttribute('data-jobid') || el.getAttribute('data-job-id') || el.getAttribute('data-docid');
    const link = el.querySelector('a[data-testid="job-title"], h2 a[href], h3 a[href], a[href*="/jobs/"], a[href*="/job/"], a[href*="jid="], a[href*="htidocid="], a[href*="/view/"]');
    let jobUrl = link?.getAttribute('href') || el.getAttribute('href') || el.getAttribute('data-share-link');
    if (google && id && (!jobUrl || jobUrl === '#')) jobUrl = '#htivrt=jobs&htidocid=' + encodeURIComponent(id);
    if (!jobUrl || jobUrl === '#') continue;
    add({ title, company, location, externalId: id, jobUrl,
      description: text(el, ['[itemprop="description"]', '.job_snippet', '[data-testid="job-description"]']) });
    if (cards.size >= max) break;
  }
  // Some list pages publish the cards as JobPosting objects in an ItemList.
  function visit(item) {
    if (!item || typeof item !== 'object' || cards.size >= max) return;
    if (Array.isArray(item)) { item.forEach(visit); return; }
    if (item['@type'] === 'JobPosting') {
      const address = item.jobLocation?.address;
      add({ title: clean(item.title), company: clean(item.hiringOrganization?.name), jobUrl: item.url,
        externalId: item.identifier?.value, datePosted: item.datePosted,
        location: [address?.addressLocality, address?.addressRegion].filter(Boolean).join(', ') });
    }
    for (const key of ['@graph', 'itemListElement', 'item']) visit(item[key]);
  }
  if (!cards.size) for (const tag of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try { visit(JSON.parse(tag.textContent)); } catch { /* unrelated or incomplete data */ }
  }
  if (cards.size || /no (?:matching )?(?:jobs|results) (?:were )?found|did not match any (?:jobs|results)|couldn.t find any jobs|0 jobs found|没有找到相关职位/i.test(words)) {
    return { cards: [...cards.values()] };
  }
  return { status: 'unavailable', reason: 'Could not read job listings on this page.' };
}

// A challenge tab belongs to the user until it shows results. Never reuse an unrelated
// tab after a restart, even if its numeric id happens to be the same.
function createBoardSearch({ open, close, read, exists, pause, stopped, free }) {
  const waiting = new Map();
  return async function boardSearch(input, context) {
    const { site, resume, probe } = input;
    const url = boardUrl(input);
    const prior = waiting.get(site);
    const reuse = prior && exists(prior.tab) && prior.tab.id === resume && prior.url === url;
    if (probe && !reuse) return { ready: false };
    if (prior && !exists(prior.tab)) waiting.delete(site);
    let tab = reuse ? prior.tab : null;
    let keep = Boolean(reuse);
    const check = () => {
      if (stopped(context) || (tab && !exists(tab))) throw new Error('Browser search stopped.');
    };
    try {
      check();
      if (!tab) {
        const opened = open(url);
        tab = opened.tab;
        await opened.loading;
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        if (!probe) await pause(context);
        check();
        const result = await read(tab, site, input.resultsWanted);
        check();
        if (probe) return { ready: Boolean(result.cards) };
        if (result.status === 'waiting') {
          keep = true;
          waiting.set(site, { tab, url });
          return { ...result, tabId: tab.id };
        }
        if (result.cards || attempt === 3) {
          if (reuse && result.cards) { keep = false; waiting.delete(site); }
          return result;
        }
      }
    } finally {
      if (tab) {
        free(tab);
        if (!keep && exists(tab)) close(tab);
      }
    }
  };
}

module.exports = { boardUrl, readBoard, createBoardSearch };
