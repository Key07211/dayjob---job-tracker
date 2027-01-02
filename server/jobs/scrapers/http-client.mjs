import { requestBudget } from './request-budget.mjs';
export class ScrapeError extends Error {
  constructor(message, { status = null, blocked = false, retryAfterMs } = {}) {
    super(message);
    this.status = status;
    this.blocked = blocked;
    if (retryAfterMs) this.retryAfterMs = retryAfterMs;
  }
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const jitter = ([low, high]) => Math.round((low + Math.random() * (high - low)) * 1000);

// One place for timeouts, polite retries and the "blocked" hint, shared by
// every board. Tests pass their own fetch and sleep.
export function createHttp({ fetch: fetchImpl = globalThis.fetch, sleep: wait = sleep, timeoutMs = 20000, retries = 2, now = Date.now, shutdown } = {}) {
  const budget = requestBudget({ now, enabled: process.env.DAYJOB_PUBLIC_BUDGET !== 'off' });
  const combined = signal => !shutdown ? signal : !signal || signal === shutdown ? shutdown : AbortSignal.any([signal, shutdown]);
  async function pause(ms, signal) {
    if (!signal) return wait(ms);
    signal.throwIfAborted();
    let cancel, timer;
    const aborted = new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      await Promise.race([aborted, wait === sleep ? new Promise(resolve => { timer = setTimeout(resolve, ms); }) : wait(ms)]);
    } finally { signal.removeEventListener('abort', cancel); clearTimeout(timer); }
  }
  async function request(url, { method = 'GET', headers = {}, body, expect = 'text', allowStatus = [], signal, readOnly = false, autoRetry = true } = {}) {
    signal = combined(signal);
    const origin = new URL(url).origin;
    const limit = autoRetry && (method === 'GET' || readOnly) ? retries : 0;
    for (let attempt = 0; ; attempt++) {
      const ticket = budget.acquire(origin, signal);
      const release = typeof ticket === 'function' ? ticket : await ticket;
      let backoff;
      try {
        signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(timeoutMs);
        let response;
        try {
          response = await fetchImpl(url, { method, headers, body, redirect: 'follow',
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        } catch (error) {
          signal?.throwIfAborted();
          if (attempt >= limit) throw new ScrapeError(`Network error: ${error.message}`);
          backoff = 1500 * (attempt + 1);
        }
        if (response) {
          const { status } = response;
          const retry = (status === 429 || (status >= 500 && status < 600)) && attempt < limit;
          if (retry || (!response.ok && !allowStatus.includes(status))) {
            backoff = 4000 * (attempt + 1);
            if ([403, 429, 999].includes(status)) {
              const value = response.headers?.get('retry-after')?.trim();
              const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now();
              if (Number.isFinite(ms)) backoff = Math.max(backoff, ms);
              if (status === 429) budget.cool(origin, backoff);
            }
            await response.body?.cancel?.().catch(() => {});
            signal?.throwIfAborted();
            if (!retry || backoff > 60000) {
              const blocked = [403, 429, 999].includes(status);
              throw new ScrapeError(`HTTP ${status}${blocked ? ' (the site is limiting requests; try again later)' : ''}`, { status, blocked, retryAfterMs: blocked ? backoff : undefined });
            }
          } else {
            const payload = expect === 'json' ? await response.json().catch(() => {
              signal?.throwIfAborted();
              throw new ScrapeError('The site returned something that is not JSON.');
            }) : await response.text();
            signal?.throwIfAborted();
            return { status, url: response.url || url, body: payload };
          }
        }
      } finally { release(); }
      await pause(backoff, signal);
    }
  }
  return { request, sleep: (ms, signal) => pause(ms, combined(signal)), stats: budget.stats };
}
