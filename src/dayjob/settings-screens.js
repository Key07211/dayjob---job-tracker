// Screen order is shared by the menu and the compact picker.
export const groups = [
  ['ai', ['AI', 'AI'], ['models', 'scoring', 'accounts', 'mcp']],
  ['search', ['抓取与提醒', 'Search & alerts'], ['daily', 'tracking', 'notify']],
  ['applying', ['助手与投递', 'Assistant & applications'], ['assistant', 'vault', 'browser']],
  ['app', ['应用', 'App'], ['look', 'performance', 'sound', 'background']],
];

const screens = groups.flatMap(([, , ids]) => ids);
const targets = new Map([
  ...groups.map(([group, , ids]) => [group, ids[0]]),
  ...screens.map(id => [id, id]),
  ['api-keys', 'accounts'], ['ai-status', 'accounts'], ['api-spend', 'accounts'],
  ['assistant-memory', 'assistant'], ['source-quota', 'daily'], ['jobspy', 'daily'],
  ['form-records', 'browser'], ['close', 'background'], ['updates', 'background'],
]);
export const screenFor = target => targets.get(target);
export const guideScreen = step => screenFor(({ keys: 'api-keys', spend: 'api-spend', sources: 'source-quota', memory: 'assistant-memory' })[step] || step);

// A deep link can move when data above it arrives. Stop following it on
// blur or the first user input, including a scroll inside the pane.
export function followHeading(heading, group = heading?.parentElement) {
  const page = heading?.closest('.settings-pane');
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
