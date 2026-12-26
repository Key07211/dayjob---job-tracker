export function pagesOf(browser, id) {
  return id ? (browser?.tabs || []).filter(tab => tab.conversation === id) : [];
}

export function pageOf(browser, id) {
  const pages = pagesOf(browser, id);
  return pages.find(tab => tab.id === browser.activeId) || pages.at(-1);
}

export function conversationPlace(id, state) {
  if (!id || id.startsWith('mcp-')) return '';
  if (state.conversation?.id === id) return 'current';
  if (state.runs.some(run => run.id === id)) return 'run';
  if (state.check?.running?.conversationId === id || state.check?.last?.conversationId === id) return 'check';
  return state.info?.kept?.some(item => item.id === id) ? 'kept' : '';
}

export function groupLabel(group, now, fallback) {
  const start = new Date(group.startedAt || now);
  const two = n => String(n).padStart(2, '0');
  const day = start.toDateString() === new Date(now).toDateString() ? '' : `${two(start.getMonth() + 1)}-${two(start.getDate())} `;
  const time = `${day}${two(start.getHours())}:${two(start.getMinutes())}`;
  const title = group.name || '';
  const name = (group.kind === 'schedule' ? title.replace(/ · \d\d-\d\d \d\d:\d\d$/, '') : title) || fallback;
  return { time, name, text: `${time} · ${name}` };
}

// Only group slots move. The order of individual pages within a group stays the same.
export function orderedStrip(items) {
  const groups = items.filter(item => item.group).sort((a, b) => a.group.startedAt - b.group.startedAt);
  let next = 0;
  return items.map(item => item.group ? groups[next++] : item);
}
