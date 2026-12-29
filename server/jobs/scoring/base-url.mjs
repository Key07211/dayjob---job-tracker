// Store a normalized directory URL with each compatible key. Check it again
// just before sending. Queries, fragments and userinfo never belong here.
export function compatibleBase(value) {
  try {
    const raw = String(value).trim();
    const host = /^https?:\/\/([^/]+)/i.exec(raw)?.[1];
    if (!host || /[?#\\\s]/.test(raw) || host.includes('@')) return null;
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
    url.pathname = url.pathname.replace(/\/+$/, '') + '/';
    return url.href;
  } catch { return null; }
}
