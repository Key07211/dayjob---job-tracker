// Slots cover new <img> tasks. Chromium still controls network/cache behavior.
export function imageQueue() {
  const waiting = [], active = new Set();
  function pump() {
    while (active.size < 3) {
      const index = waiting.findIndex(item => {
        const live = [...active];
        return !live.some(other => item.src === other.src) && live.filter(other => item.origin === other.origin).length < 2;
      });
      if (index < 0) return;
      const [next] = waiting.splice(index, 1);
      active.add(next);
      next.start(next.release);
    }
  }
  return (src, priority, start) => {
    const item = { src, priority, start, origin: new URL(src, 'https://invalid.local/').origin, release() {
      if (!active.delete(item)) {
        const index = waiting.indexOf(item);
        if (index < 0) return;
        waiting.splice(index, 1);
      }
      pump();
    } };
    waiting.push(item);
    waiting.sort((a, b) => b.priority - a.priority);
    pump();
    return item.release;
  };
}
