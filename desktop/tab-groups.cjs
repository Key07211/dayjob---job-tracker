'use strict';

const word = value => typeof value === 'string' ? value.slice(0, 200) : '';
const time = value => Number.isFinite(value) && value > 0 ? value : 0;

// Older runs keep only local month, day and minute in their name. Use the most recent matching year.
function legacyStart(name, reference) {
  const parts = / · (\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(name);
  if (!parts) return 0;
  const [, month, day, hour, minute] = parts.map(Number);
  const date = new Date(new Date(reference).getFullYear(), month - 1, day, hour, minute);
  if (date.getTime() > reference) date.setFullYear(date.getFullYear() - 1);
  return date.getMonth() === month - 1 && date.getDate() === day && date.getHours() === hour && date.getMinutes() === minute ? date.getTime() : 0;
}

function cleanGroup(item, now, restored = false) {
  const id = word(item?.id);
  if (!id) return null;
  const scheduleId = word(item.scheduleId);
  const kinds = ['schedule', 'application', 'conversation', 'task', 'check', 'external'];
  const kind = kinds.includes(item.kind) ? item.kind : !item.kind && scheduleId ? 'schedule' : 'conversation';
  const ended = time(item.endedAt);
  const startedAt = time(item.startedAt) || (kind === 'schedule' && legacyStart(word(item.name), ended || now)) || ended || now;
  const keepName = kind === 'schedule' || item.keepName === true;
  return { id, kind, scheduleId, runId: word(item.runId), conversationId: kind === 'schedule' ? '' : word(item.conversationId),
    name: restored && !keepName ? '' : word(item.name).slice(0, 120), keepName, startedAt,
    endedAt: ended || (restored && kind === 'schedule' ? now : 0) };
}

function savedGroups(groups, tabs) {
  const ids = new Set(tabs.map(tab => tab.group));
  return [...groups.values()].filter(group => ids.has(group.id)).map(group => ({ ...group, name: group.keepName ? group.name : '' }));
}

// v0.77 kept the application key beside its posting. Permission never survives a restart.
function restoredOwner(item) {
  const postingId = word(item.posting);
  return { conversation: word(item.conversation ?? item.run), applying: postingId ? { postingId, batch: false, run: word(item.run) } : null };
}

function reuse(tab, conversation, newTab, url) {
  return Boolean(tab && !newTab && (tab.conversation === conversation || (!tab.group && !tab.conversation && url === 'about:blank')));
}

function closing(tab, { active, waiting, working, quitting }) {
  if (!tab.conversation || !tab.sent || quitting || waiting || working) return '';
  return active ? 'later' : 'close';
}

function cancelSent(tab) {
  tab.sent = null;
  tab.closeLater = false;
  tab.generation = (tab.generation || 0) + 1;
}

const pendingSend = tab => Boolean(tab.sent || tab.closeLater || tab.confirming);

function detachPage(tab) {
  cancelSent(tab);
  Object.assign(tab, { conversation: '', group: null, sleepy: false, runSentAt: 0, sentAt: 0 });
}

module.exports = { cleanGroup, savedGroups, restoredOwner, reuse, closing, cancelSent, pendingSend, detachPage };
