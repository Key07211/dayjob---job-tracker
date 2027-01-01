import { affects, writeTopic } from './requests/topics.js';
import { readQueue } from './requests/read-queue.js';
import { tr } from './i18n.jsx';
import { serverText } from './dayjob/server-text.js';

// Let other windows re-read from the local service. Only a signal crosses
// windows, never a settings object or the contents of a request.
export const settingsChannel = typeof window !== 'undefined' && window.BroadcastChannel
  ? new window.BroadcastChannel('dayjob-settings') : null;

let token = null;
let connection = new AbortController();
let connecting = false;

// The same port can belong to a new backend. Reject the old generation's
// readers, streams and writes, and allow only bootstrap until a new token.
export function backendChanged(state) {
  connecting = true;
  token = null;
  connection.abort();
  reads.dispose();
  if (state === 'recovered' || state === 'fallback') connection = new AbortController();
}

function sessionSignal(signal, bootstrap = false) {
  if (connecting && (!bootstrap || connection.signal.aborted)) {
    throw new ApiError(503, tr('正在恢复本地服务，请稍后再试。', 'Reconnecting to Dayjob. Please wait.'));
  }
  return signal ? AbortSignal.any([signal, connection.signal]) : connection.signal;
}

const reads = readQueue();
const share = /^\/api\/(?:bootstrap|status|postings(?:\/[^/?]+)?|dashboard|goals|skills(?:\/(?:top|model\/progress))?|schedules|assistant(?:\/(?:runs|check))?)$/;

export function invalidateReads(topic) {
  reads.invalidate(key => affects(topic, key));
}

export function setToken(value) {
  if (token && token !== value) reads.dispose();
  if (connection.signal.aborted) return;
  token = value;
  if (value) connecting = false;
}

// detail: the whole answer the server gave with the error, for a caller that has to tell one refusal from another.
export class ApiError extends Error {
  constructor(status, message, detail = null) { super(message); this.status = status; this.detail = detail; }
}

// Every write carries the per-launch token that /api/bootstrap hands out.
export async function api(path, { method = 'GET', body, signal, low = false } = {}) {
  const [route, search] = path.split('?');
  if (method === 'GET' && share.test(route) && !new URLSearchParams(search).has('refresh') && !new URLSearchParams(search).has('savedScore')
      && import.meta.env?.VITE_DAYJOB_READS !== 'off') {
    return reads.read(path, shared => request(path, method, body, shared), { signal, low });
  }
  const value = await request(path, method, body, signal);
  if (method !== 'GET') {
    invalidateReads(writeTopic(path));
    if (route === '/api/settings' || route === '/api/assistant/settings' || route.startsWith('/api/applicant/') || route.startsWith('/api/assistant/memory')
        || route.startsWith('/api/schedules') || (route.startsWith('/api/keys') && !route.endsWith('/reveal'))) {
      settingsChannel?.postMessage(route === '/api/settings' && body?.language ? 'language' : 'changed');
    }
  }
  return value;
}

async function request(path, method, body, signal) {
  const write = method !== 'GET';
  signal = sessionSignal(signal, !write && path === '/api/bootstrap');
  let response;
  try {
    response = await fetch(path, {
      method, signal,
      headers: { Accept: 'application/json', ...(write ? { 'Content-Type': 'application/json', 'X-Dayjob-Token': token || '' } : {}) },
      body: write ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    signal?.throwIfAborted();
    throw new ApiError(0, tr('无法连接本地 Dayjob 服务。请确认 Dayjob 正在运行。', 'Cannot reach the local Dayjob service. Make sure Dayjob is running.'));
  }
  let value = null;
  try { value = await response.json(); } catch { /* handled below */ }
  signal?.throwIfAborted();
  if (!response.ok) throw new ApiError(response.status, value?.error ? serverText(value.error) : tr(`请求失败（HTTP ${response.status}）`, `Request failed (HTTP ${response.status})`), value);
  return value;
}

// A reply written as lines of JSON while it is being made (the assistant): onEvent gets each line as it arrives.
// Aborting the signal ends the reply on the server too.
export async function apiLines(path, { body, signal, onEvent }) {
  signal = sessionSignal(signal);
  let response;
  try {
    response = await fetch(path, { method: 'POST', headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json', 'X-Dayjob-Token': token || '' },
      body: JSON.stringify(body ?? {}), signal });
  } catch (failure) {
    if (failure.name === 'AbortError') throw failure;
    throw new ApiError(0, tr('无法连接本地 Dayjob 服务。请确认 Dayjob 正在运行。', 'Cannot reach the local Dayjob service. Make sure Dayjob is running.'));
  }
  if (!response.ok) {
    let value = null;
    try { value = await response.json(); } catch { /* handled below */ }
    throw new ApiError(response.status, value?.error ? serverText(value.error) : tr(`请求失败（HTTP ${response.status}）`, `Request failed (HTTP ${response.status})`));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let event = null;
        try { event = JSON.parse(line); } catch { /* a broken line is skipped */ }
        if (event) onEvent(event);
      }
    }
  } finally { reader.releaseLock(); }
}

export function query(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    params.set(key, value === true ? '1' : String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}
