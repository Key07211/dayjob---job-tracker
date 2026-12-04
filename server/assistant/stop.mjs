// 停止: a promise raced with the user's stop. What `promise` gives, or `stopped` as soon as the signal is aborted;
// what the promise brings after that is dropped (its failure too).
export function untilStopped(promise, signal, stopped) {
  if (!signal) return promise;
  if (signal.aborted) { promise.catch(() => {}); return Promise.resolve(stopped); }
  let leave;
  const halted = new Promise(resolve => { leave = () => resolve(stopped); signal.addEventListener('abort', leave, { once: true }); });
  return Promise.race([promise, halted]).finally(() => signal.removeEventListener('abort', leave));
}
