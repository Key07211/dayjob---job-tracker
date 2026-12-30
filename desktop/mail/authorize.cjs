const http = require('node:http');
const { randomBytes, randomInt, createHash } = require('node:crypto');

const gmail = 'https://www.googleapis.com/auth/gmail.readonly';
const microsoft = 'https://login.microsoftonline.com/common/oauth2/v2.0/';
const providers = {
  gmail: {
    start: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: gmail,
    valid: /^[\w-]{3,220}\.apps\.googleusercontent\.com$/,
  },
  outlook: {
    start: microsoft + 'authorize',
    token: microsoft + 'token',
    scope: 'offline_access https://graph.microsoft.com/Mail.Read',
    valid: /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i,
  },
};
function failure(code) {
  return Object.assign(new Error('Mailbox request failed.'), { mailError: code });
}

function configuration({ source, clientId, clientSecret = '' }) {
  if (
    !Object.hasOwn(providers, source) ||
    typeof clientId !== 'string' ||
    !providers[source].valid.test(clientId) ||
    typeof clientSecret !== 'string' ||
    clientSecret.length > 512 ||
    /[\s\0]/.test(clientSecret) ||
    (source !== 'gmail' && clientSecret)
  )
    throw failure('config');
  return { source, clientId, clientSecret };
}

async function json(response, max = 1024 * 1024) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw failure([401, 403].includes(response.status) ? 'login' : 'service');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > max) throw failure('large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function granted(source, scope) {
  // A refresh can omit scope when it has not changed.
  if (scope == null) return true;
  const values = String(scope).split(/\s+/).filter(Boolean);
  if (source === 'gmail') return values.length === 1 && values[0] === gmail;
  const scopes = values.map(value => value.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, ''));
  return (
    scopes.includes('mail.read') &&
    scopes.every(value => ['mail.read', 'offline_access', 'openid', 'profile', 'email'].includes(value))
  );
}

const tokenValue = s => typeof s === 'string' && s.length > 0 && s.length <= 32768 && !/[\s\0]/.test(s);

async function exchange(account, grant, { request = fetch, now = Date.now, signal }) {
  const config = configuration(account);
  const provider = providers[config.source];
  const body = new URLSearchParams({ client_id: config.clientId, ...grant });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);
  if (config.source === 'outlook') body.set('scope', provider.scope);
  const deadline = AbortSignal.timeout(15000);
  const response = await request(provider.token, {
    method: 'POST',
    body,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (response.status === 400) {
    await response.body?.cancel().catch(() => {});
    throw failure(grant.refresh_token ? 'login' : 'config');
  }
  const token = await json(response, 96 * 1024);
  const refresh = token.refresh_token ?? grant.refresh_token;
  const seconds = Number(token.expires_in);
  if (
    !tokenValue(token.access_token) ||
    !tokenValue(refresh) ||
    !(seconds > 30) ||
    !/^bearer$/i.test(token.token_type) ||
    !granted(config.source, token.scope)
  )
    throw failure('permission');
  return { ...config, access: token.access_token, refresh, expires: now() + Math.min(seconds, 86400) * 1000 };
}

async function authorize(input, { open, request, signal, timeoutMs = 180000, now }) {
  const config = configuration(input);
  const provider = providers[config.source];
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const deadline = AbortSignal.timeout(timeoutMs);
  const abort = signal ? AbortSignal.any([deadline, signal]) : deadline;
  abort.throwIfAborted();
  let redirect,
    accepted = false;
  const receipt = Promise.withResolvers();
  const listener = http.createServer({ maxHeaderSize: 8192, requestTimeout: 6000 }, (req, res) => {
    const send = (code, message) => {
      res.writeHead(code, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'close',
        'Content-Security-Policy': "default-src 'none'",
        'Referrer-Policy': 'no-referrer',
      });
      res.end(message);
    };
    if (
      accepted ||
      !redirect ||
      req.method !== 'GET' ||
      req.headers.host !== redirect.host ||
      !req.url.startsWith('/?') ||
      req.url.length > 8192
    )
      return send(400, 'Invalid request.');
    const q = new URLSearchParams(req.url.slice(2));
    if (q.getAll('state').length !== 1 || q.get('state') !== state) return send(400, 'Invalid request.');
    accepted = true;
    const code = q.get('code');
    if (q.has('error') || !code || code.length > 6000 || q.getAll('code').length !== 1) {
      send(400, 'Authorization cancelled. Return to Dayjob. / 授权已取消，请返回 Dayjob。');
      receipt.reject(failure('cancelled'));
      return;
    }
    send(200, 'Return to Dayjob to check the connection. / 请返回 Dayjob 查看连接结果。');
    receipt.resolve(code);
  });
  const cancel = () => receipt.reject(failure(signal?.aborted ? 'cancelled' : 'timeout'));
  abort.addEventListener('abort', cancel, { once: true });
  // Some Windows port pools include ports that browsers refuse (e.g. 1720).
  // Bind directly in the dynamic range. Never close and re-bind a chosen port.
  let attempts = 0;
  const listen = () => {
    attempts++;
    listener.listen(randomInt(49152, 65536), '127.0.0.1');
  };
  listener.on('error', error => {
    if (!redirect && !abort.aborted && attempts < 12 && ['EADDRINUSE', 'EACCES'].includes(error.code)) {
      listen();
    } else receipt.reject(failure('listener'));
  });
  listener.once('listening', () => {
    if (abort.aborted) return;
    const host = config.source === 'gmail' ? '127.0.0.1' : 'localhost';
    redirect = new URL('http://' + host + ':' + listener.address().port + '/');
    const url = new URL(provider.start);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      response_type: 'code',
      redirect_uri: redirect.href,
      scope: provider.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      ...(config.source === 'gmail'
        ? { access_type: 'offline', prompt: 'consent' }
        : { prompt: 'select_account', response_mode: 'query' }),
    });
    Promise.resolve()
      .then(() => open(url.href))
      .catch(() => receipt.reject(failure('listener')));
  });
  let code;
  try {
    listen();
    code = await receipt.promise;
  } finally {
    abort.removeEventListener('abort', cancel);
    listener.close();
    listener.closeIdleConnections();
  }
  abort.throwIfAborted();
  return exchange(
    config,
    { grant_type: 'authorization_code', redirect_uri: redirect.href, code, code_verifier: verifier },
    { request, now, signal: abort }
  );
}

function renew(account, options) {
  if (!tokenValue(account.refresh)) throw failure('login');
  return exchange(account, { grant_type: 'refresh_token', refresh_token: account.refresh }, options);
}

module.exports = { authorize, renew, json, failure, configuration };
