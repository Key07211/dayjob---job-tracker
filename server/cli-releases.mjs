const HOUR = 60 * 60 * 1000;
const LIMIT = 64 * 1024;
const stable = /^\d+\.\d+\.\d+$/;

// Only the fixed npm package name goes on the wire. Never send the local
// version, executable path, settings or credentials.
async function readTag(pkg, fetch, signal) {
  const url = `https://registry.npmjs.org/-/package/${pkg.replace('/', '%2F')}/dist-tags`;
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
    headers: { 'User-Agent': 'node', Accept: 'application/json' },
  });
  if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > LIMIT)
    throw new Error('Cannot read npm dist-tags.');

  // Bound the decoded stream too, even for compressed or chunked responses.
  const data = Buffer.alloc(LIMIT);
  let size = 0;
  for await (const chunk of response.body) {
    if (size + chunk.byteLength > LIMIT) throw new Error('Oversized npm dist-tags.');
    data.set(chunk, size);
    size += chunk.byteLength;
  }
  const { latest } = JSON.parse(data.toString('utf8', 0, size));
  if (typeof latest !== 'string') throw new Error('Missing npm latest tag.');
  if (/^\d+\.\d+\.\d+-[\w.-]+$/.test(latest)) return '';
  if (!stable.test(latest)) throw new Error('Invalid npm latest tag.');
  return latest;
}

function higher(latest, installed) {
  const a = latest.split('.'), b = installed.split('.');
  for (let i = 0; i < 3; i++) {
    const difference = BigInt(a[i]) - BigInt(b[i]);
    if (difference) return difference > 0n;
  }
  return false;
}

// In memory for the life of this backend. Cache the tag, not the comparison:
// a local refresh after an update can change the answer without another GET.
export function createCliReleases({ fetch = globalThis.fetch, clock = Date.now, signal: shutdown } = {}) {
  const cache = new Map();

  async function refresh(pkg, entry) {
    entry.pending = true;
    const controller = new AbortController();
    const signal = shutdown ? AbortSignal.any([shutdown, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), 5000);
    timer.unref?.();
    try {
      const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      entry.latest = await Promise.race([readTag(pkg, fetch, signal), stopped]);
      entry.next = clock() + 24 * HOUR;
    } catch {
      controller.abort();
      entry.latest = '';
      entry.next = clock() + HOUR;
    } finally {
      clearTimeout(timer);
      entry.pending = false;
    }
  }

  return function release(pkg, version, method) {
    if (!fetch || shutdown?.aborted || !pkg || method === 'desktop' || method === 'unknown' || !stable.test(version)) {
      return { newer: '', current: false };
    }
    if (!cache.has(pkg)) cache.set(pkg, { latest: '', next: 0, pending: false });
    const entry = cache.get(pkg);
    if (!entry.pending && clock() >= entry.next) void refresh(pkg, entry);
    const newer = entry.latest && higher(entry.latest, version) ? entry.latest : '';
    return { newer, current: Boolean(entry.latest) && !newer };
  };
}
