import { useEffect, useState } from 'react';

export const desktopReview = () => globalThis.window?.dayjobDesktop?.applicationSettings;
export const announceReview = () => globalThis.window?.dispatchEvent?.(new Event('dayjob-review-refresh'));
export { reasonText } from '../server-text.js';
export function useControl(active = true) {
  const [data, setData] = useState(null);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState('');
  const [step, refresh] = useState(0);
  const api = desktopReview();
  useEffect(() => {
    if (!api || !active) return;
    let alive = true;
    const update = () => refresh(v => v + 1);
    const unsub = window.dayjobDesktop.onApplicationState?.(update);
    window.addEventListener('dayjob-review-refresh', update);
    api({ type: 'view' }).then(
      r => {
        if (alive) setData(r);
      },
      err => {
        if (alive) setFailure(String(err.message));
      }
    );
    return () => {
      alive = false;
      unsub?.();
      window.removeEventListener('dayjob-review-refresh', update);
    };
  }, [active, api, step]);
  useEffect(() => {
    if (!active || !data?.local?.busy || !api) return;
    let ended = false;
    let timer;
    async function poll() {
      try {
        const local = await api({ type: 'status' });
        if (ended) return;
        setData(latest => ({ ...latest, local }));
        if (local.busy) timer = setTimeout(poll, 400);
        else announceReview();
      } catch (error) {
        if (!ended) setFailure(error.message);
      }
    }
    timer = setTimeout(poll, 400);
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [active, api, data?.local?.busy]);
  async function act(change) {
    if (!data || !api || working) return null;
    setWorking(true);
    setFailure('');
    try {
      // Several changes go one after the other, each against the state the last one left.
      let result = data;
      for (const item of [change].flat()) {
        result = await api({
          baseRevision: result.profile.revision,
          nonce: result.nonce,
          changeId: crypto.randomUUID(),
          ...item,
        });
        setData(result);
        if (!['preview', 'models'].includes(item.type)) announceReview();
      }
      return result;
    } catch (e) {
      setFailure(e.message);
      refresh(i => i + 1);
      return null;
    } finally {
      setWorking(false);
    }
  }
  return { data, working, act, failure, refresh: () => refresh(i => i + 1) };
}
