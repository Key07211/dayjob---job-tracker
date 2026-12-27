// Only the user's ordinary open and a single read-only jobs call use these
// helpers. No cross-run URLs, response bodies or credentials in diagnostics.
const enabled = process.env.DAYJOB_NAVIGATION !== 'off';
function ordinary(value) {
  if (!enabled || !value) return false;
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  const action = /(?:^|[^a-z])(?:auth\w*|oauth\w*|sso|login|sign[-_]?in|register|verify|verification|activate|reset|forgot|confirm|unsubscribe|token|code|state|ticket|session|exchange|password|magic|callback|saml\w*|signature|nonce|submit|upload)(?:[^a-z]|$)/i;
  try {
    return !action.test(decodeURIComponent(url.hostname + url.pathname + url.hash))
      && [...url.searchParams.keys()].every(key => !action.test(key) && !/token|signature|secret|password/i.test(key));
  } catch { return false; }
}

function openOrdinary(tab, target) {
  const marker = ordinary(target) ? { target, started: false } : null;
  tab.pendingOpen = marker;
  const clear = () => { if (tab.pendingOpen === marker) tab.pendingOpen = null; };
  try {
    const loading = tab.view.webContents.loadURL(target);
    loading.then(clear, clear);
    return loading;
  } catch (error) { clear(); throw error; }
}

function started(tab, url) {
  const marker = tab.pendingOpen;
  if (!marker || marker.started || marker.target !== url) tab.pendingOpen = null;
  else marker.started = true;
}

// A turn already serializes load + extraction. Measure actual overlap through
// loadURL settlement (including after a caller timeout), without a second lock.
function navigationBudget() {
  let active = 0, peak = 0, visits = 0, reused = 0, revision = 0;
  const changed = () => { revision++; };
  function batch() {
    const results = new Map();
    return {
      revision: () => revision,
      get(url) {
        const hit = results.get(url);
        if (!hit || hit.revision !== revision) return null;
        reused++;
        return { ...hit.result };
      },
      keep(url, result, before, status) {
        if (before === revision && status >= 200 && status < 300 && ordinary(url) && result?.url === url
          && result.structured === true && result.title && result.description && !result.challenge && !result.gate && !result.error && !result.here) {
          results.set(url, { result, revision });
        }
      },
    };
  }
  return { batch, changed, stats: () => ({ active, peak, visits, reused }),
    observe(loading) {
      visits++;
      peak = Math.max(peak, ++active);
      const done = () => { active--; };
      loading.then(done, done);
    } };
}

async function within(work, ms) {
  let timer;
  try { return await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, ms, 'timeout'); })]); }
  finally { clearTimeout(timer); }
}

module.exports = { ordinary, openOrdinary, started, navigationBudget, within };
