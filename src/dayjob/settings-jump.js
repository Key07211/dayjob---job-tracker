// Content above a settings heading (accounts, spend, the assistant) can
// arrive after a jump. Native scroll anchoring is suppressed during some
// transitions. Follow those size changes until the user takes over.
export function followHeading(heading) {
  const page = heading?.closest('.main-view');
  const group = heading?.parentElement;
  if (!page || !group || typeof ResizeObserver === 'undefined') return;
  const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
  let stopped = false;
  const observer = new ResizeObserver(() => {
    if (stopped || !heading.isConnected || document.activeElement !== heading) return;
    const top = heading.getBoundingClientRect().top - page.getBoundingClientRect().top;
    if (top < 0 || (top > 24 && page.scrollTop + page.clientHeight < page.scrollHeight - 1)) {
      group.scrollIntoView({ block: 'start' });
    }
  });
  function stop() {
    stopped = true;
    observer.disconnect();
    heading.removeEventListener('blur', stop);
    for (const type of events) document.removeEventListener(type, stop, true);
  }
  for (let prior = group.previousElementSibling; prior; prior = prior.previousElementSibling) observer.observe(prior);
  heading.addEventListener('blur', stop, { once: true });
  for (const type of events) document.addEventListener(type, stop, { capture: true, passive: true });
  return stop;
}
