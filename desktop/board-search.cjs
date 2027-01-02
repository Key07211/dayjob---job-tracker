const BOARD_PARTITION = 'dayjob-search';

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
  if (site === 'glassdoor') {
    const url = new URL('https://www.glassdoor.com/Job/jobs.htm');
    url.searchParams.set('sc.keyword', terms);
    if (location) url.searchParams.set('locKeyword', location);
    if (distance) url.searchParams.set('radius', String(distance));
    if (hoursOld) url.searchParams.set('fromAge', String(Math.ceil(hoursOld / 24)));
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

function readBoard(doc, address, site, max, detail = null) {
  const clean = value => typeof value === 'object' ? '' : String(value ?? '').replace(/\s+/g, ' ').trim();
  const text = (root, selectors) => {
    for (const selector of selectors) {
      const el = root.querySelector(selector);
      if (el) return clean(el.getAttribute('content') || el.textContent);
    }
    return '';
  };
  function linkUrl(value) {
    if (!clean(value) || value === '#') return null;
    try {
      const url = new URL(value, address);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }
  const google = site === 'google';
  const selectors = google
    ? '[data-jobid], [data-job-id], [data-docid], .iFjolb, .PwjeAc, .gws-plugins-horizon-jobs__li-ed'
    : site === 'glassdoor' ? '[data-test="jobListing"], [data-job-listing-id], [data-test="job-card"]'
    : 'article, [data-job-id], [data-jobid], .job_result, [data-testid="job-card"], [data-testid="job-card-wrapper"]';
  const cards = new Map(), links = new Set();
  function add(card) {
    const jobUrl = linkUrl(card.jobUrl);
    if (!card.title || !jobUrl || links.has(jobUrl) || cards.size >= max) return;
    const params = new URL(jobUrl).searchParams;
    const id = clean(card.externalId) || params.get('jl') || params.get('jobListingId') || params.get('jid') || params.get('lvk') || jobUrl;
    if (!cards.has(id)) {
      cards.set(id, { ...card, externalId: id, jobUrl });
      links.add(jobUrl);
    }
  }
  function readCard(el) {
    const title = text(el, ['[itemprop="title"]', '[data-test="job-title"]', '[data-testid="job-title"]', '[data-testid="job-card-title"]',
      '.job_title', '.BjJfJf', '.PUpOsf', '.KLsYvd', 'h2', 'h3', '[role="heading"]']);
    const company = text(el, ['[itemprop="hiringOrganization"]', '[data-test="employer-name"]', '[data-test="employerName"]', '[data-testid="job-card-company"]',
      '[data-testid="company-name"]', '.company_name', '.company', '.nJlQNd', '.vNEEBe', '.a3jPc']);
    const location = text(el, ['[itemprop="jobLocation"]', '[data-test="emp-location"]', '[data-test="location"]', '[data-testid="job-card-location"]',
      '[data-testid="job-location"]', '.location', '.job_location', '.Qk80Jf', '.sMzDkb']);
    const id = el.getAttribute('data-job-listing-id') || el.getAttribute('data-jobid') || el.getAttribute('data-job-id') || el.getAttribute('data-docid');
    const link = el.querySelector('a[data-test="job-title"], a[href*="/job-listing/"], a[data-testid="job-title"], h2 a[href], h3 a[href], a[href*="/jobs/"], a[href*="/job/"], a[href*="jid="], a[href*="htidocid="], a[href*="/view/"]');
    let jobUrl = link?.getAttribute('href') || el.getAttribute('href') || el.getAttribute('data-share-link');
    if (google && id && (!jobUrl || jobUrl === '#')) jobUrl = '#htivrt=jobs&htidocid=' + encodeURIComponent(id);
    if (!jobUrl || jobUrl === '#') return;
    add({ title, company, location, externalId: id, jobUrl,
      pay: text(el, ['[data-test="detailSalary"]', '[data-test="salary-estimate"]', '[data-testid="job-card-salary"]']),
      description: text(el, ['[itemprop="description"]', '.job_snippet', '[data-testid="job-description"]']) });
  }
  if (!detail) for (const el of doc.querySelectorAll(selectors)) {
    try { readCard(el); } catch { /* a broken card does not end the list */ }
    if (cards.size >= max) break;
  }
  // Some list pages publish the cards as JobPosting objects in an ItemList.
  const jobs = [];
  function visit(item) {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) { item.forEach(visit); return; }
    if ([item['@type']].flat().includes('JobPosting')) jobs.push(item);
    for (const key of ['@graph', 'itemListElement', 'item', 'mainEntity']) visit(item[key]);
  }
  if (detail || cards.size < max) for (const tag of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try { visit(JSON.parse(tag.textContent)); } catch { /* unrelated or incomplete data */ }
  }
  function fields(job) {
    const org = job.hiringOrganization;
    return { description: clean(job.description), companyUrl: linkUrl(org?.sameAs || org?.url),
      applyUrl: linkUrl(job.applicationUrl || job.applyUrl), datePosted: clean(job.datePosted), baseSalary: job.baseSalary,
      jobType: job.employmentType };
  }
  let page;
  if (!detail) {
    for (const job of jobs) {
      const place = [job.jobLocation].flat()[0]?.address;
      add({ ...fields(job), title: clean(job.title), company: clean(job.hiringOrganization?.name), jobUrl: job.url,
        externalId: job.identifier?.value, isRemote: job.jobLocationType === 'TELECOMMUTE' || undefined,
        location: [clean(place?.addressLocality), clean(place?.addressRegion)].filter(Boolean).join(', ') });
    }
    if (cards.size) return { cards: [...cards.values()] };
  } else {
    const job = jobs.find(item => clean(item.identifier?.value) === detail.externalId || linkUrl(item.url) === detail.jobUrl)
      || (jobs.length === 1 && jobs[0]) || {};
    page = fields(job);
    const link = selector => linkUrl(doc.querySelector(selector)?.getAttribute('href'));
    const description = doc.querySelector('[itemprop="description"], [data-test="jobDescriptionText"], [data-test="jobDescription"], [data-test="job-description"], [data-testid="job-description"], [data-testid="job-details-description"], [data-testid="job-description-text"], #JobDescriptionContainer, #jobDescription, .job_description, .job-description, .HBvzbc, .NgUYpe');
    page.description ||= description?.innerHTML || description?.textContent;
    page.companyUrl ||= link('[itemprop="hiringOrganization"] a[href], a[data-test="employer-name"], a[data-testid="company-name"], a[itemprop="sameAs"]');
    page.applyUrl ||= link('a[data-test="apply-button"], a[data-testid="apply-button"], a[href*="/apply"], a[aria-label^="Apply"]');
    page.datePosted ||= doc.querySelector('time[datetime]')?.getAttribute('datetime') || text(doc, ['[itemprop="datePosted"]', '[data-test="posted-date"]']);
    page.pay = text(doc, ['[itemprop="baseSalary"]', '[data-test="detailSalary"]', '[data-test="salary-estimate"]', '[data-testid="salary"]', '.salary']);
    if (clean(page.description) || job.title) return { detail: page };
  }

  // A widget embedded alongside ordinary content is not a challenge page.
  const words = clean(doc.body?.innerText ?? doc.textContent);
  const challenge = () => [...doc.querySelectorAll('#challenge-form, #captcha, [data-captcha], .g-recaptcha, iframe[src*="captcha"], iframe[src*="challenges.cloudflare.com"]')].some(el => {
    const rect = el.getBoundingClientRect?.();
    if (!rect || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const { innerWidth, innerHeight } = doc.defaultView;
    return rect.left <= 0 && rect.top <= 0 && rect.right >= innerWidth && rect.bottom >= innerHeight;
  });
  if (/\/(?:sorry|challenge|captcha)\b/i.test(new URL(address).pathname) ||
      /unusual traffic|verify (?:that )?you(?: are|['’]re) (?:a )?human|not a robot|security check|just a moment(?:\.\.\.|…)|人机验证|异常流量/i.test(words) || challenge()) {
    return { status: 'waiting' };
  }
  if (detail) return { detail: page };
  if (/\bno (?:matching )?(?:jobs|results)(?: (?:were )?found| available| match| for|[.!]|$)|did not match any (?:jobs|results)|couldn.t find any (?:jobs|results)|\b0 (?:jobs|results)\b|没有找到相关职位/i.test(words)) {
    return { cards: [] };
  }
  return { status: 'unavailable', reason: 'Could not read job listings on this page.', html: doc.documentElement?.outerHTML || doc.toString() };
}

// A list or a description is often drawn a few seconds after the page has loaded, and a site's own look at the browser
// ("Just a moment…") often passes by itself: the page is read again this many times before its first answer stands.
const LOOKS = { list: 6, detail: 3 };
const settled = result => !result.status && !(result.detail && !result.detail.description);

// Only one worker navigates. A page handed to the user stays where it is until
// a tick sees the results. Never borrow an application tab, even on resume.
function createBoardSearch({ open, load, close, read, park, reclaim, pause }) {
  const waiting = new Map();
  const deferred = { status: 'deferred', reason: 'The Dayjob browser needs the space.' };
  let worker, interrupt, yielded = false;

  function finish() {
    const tab = worker;
    worker = null;
    if (tab) close(tab);
    yielded = false;
  }
  function closed(tab, needsRoom = true) {
    for (const [site, page] of waiting) if (page.tab === tab) waiting.delete(site);
    if (worker !== tab) return;
    worker = null;
    yielded = needsRoom;
    interrupt?.(needsRoom ? deferred : { status: 'unavailable', reason: 'The search page closed.' });
  }

  async function boardSearch(input, { signal } = {}) {
    const { site, resume, probe, detail } = input;
    if (input.finish) { finish(); return; }
    const prior = waiting.get(site);
    if (input.discard) {
      if (prior?.tab.id === resume) close(prior.tab);
      return;
    }
    if (probe) {
      if (!prior || resume !== prior.tab.id) return { gone: true };
      // A probe only observes. The run will take the result without reloading.
      const result = await read(prior.tab, prior.input);
      if (result.status === 'waiting') return { ready: false };
      prior.result = result;
      return { ready: true };
    }
    signal?.throwIfAborted();
    if (yielded) return deferred;
    if (prior) {
      if (resume !== prior.tab.id || !prior.result) return { status: 'waiting', tabId: prior.tab.id };
      waiting.delete(site);
      if (!worker && reclaim(prior.tab)) worker = prior.tab;
      else close(prior.tab);
      return prior.result;
    }
    if (resume) return deferred;
    const url = detail?.jobUrl || boardUrl(input);
    worker ??= open();
    if (!worker) return deferred;
    const tab = worker;
    const stopped = Promise.withResolvers();
    interrupt = stopped.resolve;
    const abort = () => stopped.reject(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      for (const step of [() => load(tab, url), () => pause(signal)]) {
        await Promise.race([step(), stopped.promise]);
        if (worker !== tab) return stopped.promise;
        signal?.throwIfAborted();
      }
      let result, failure;
      for (let look = detail ? LOOKS.detail : LOOKS.list; look >= 0; look--) {
        // A page that moves on by itself cannot be read for a moment.
        try { result = await Promise.race([read(tab, input), stopped.promise]); failure = null; } catch (error) { failure = error; }
        if (worker !== tab) return stopped.promise;
        signal?.throwIfAborted();
        if (!look || (!failure && settled(result))) break;
        await Promise.race([pause(signal), stopped.promise]);
        if (worker !== tab) return stopped.promise;
        signal?.throwIfAborted();
      }
      if (failure) throw failure;
      if (result.status === 'waiting') {
        worker = null;
        waiting.set(site, { tab, input });
        park(tab);
        return { status: 'waiting', tabId: tab.id };
      }
      return result;
    } catch (error) {
      if (yielded) return deferred;
      finish();
      if (signal?.aborted) throw signal.reason;
      return { status: 'unavailable', reason: error.message };
    } finally {
      interrupt = null;
      signal?.removeEventListener('abort', abort);
    }
  }
  boardSearch.closed = closed;
  return boardSearch;
}

module.exports = { boardUrl, readBoard, createBoardSearch, BOARD_PARTITION };
