import { useSyncExternalStore } from 'react';
import { inOrder } from '../in-order.js';
import { api, apiLines } from '../../api.js';

// The assistant's state for the window: the open conversation, what the gramophone is doing, and the list of kept
// conversations. It lives outside the pane so a reply carries on while the pane is closed, and so the chat keeps
// its place (and what is half typed) when it moves between the side of the window and the whole of it.
//
// form: closed | side (a pane at the right edge) | full (the whole page); open is true for the last two.
// phase: idle | thinking | speaking | tool | compacting (the gramophone's four looks; compacting looks like thinking).
// failure: what went wrong outside a reply, as text or as { code, message } when the pane has its own words for it.
// runs: 同时申请, the applications that have a conversation of their own ({ id, postingId, job, state, outcome, … }).
// They go on in the background whatever the pane shows; the pane looks in on one (follow) and leaves again.
// check: 申请状态检查, as the server has it ({ settings, last, running, browser }); see server/assistant/check.mjs.
// stopping: the stop was asked for and the reply has not ended yet (停止). conversation.pending: messages written
// while the assistant works that it has not read yet (追加消息).
const FORMS = ['closed', 'side', 'full'];
const saved = read();
const firstForm = saved === 'open' ? 'side' : FORMS.includes(saved) ? saved : 'closed';
let state = { form: firstForm, open: firstForm !== 'closed', info: null, conversation: null, busy: false, stopping: false, phase: 'idle', failure: '', draft: '', runs: [], check: null };
const listeners = new Set();
const effects = new Set();
const hearers = new Set();
let flight = null;
let poll = 0;
let checkPoll = 0;
const RUNS_EVERY = 2500, WAITING_EVERY = 15000;
// 停止: how long the pane waits for a stopped reply to end before it lets go of it and says so.
export const STOP_MS = 5000;
let stopTimer = 0;
// A stop pressed before the reply had a conversation to name: it goes to the server as soon as the reply has one.
let stopOnStart = false;
// 追加消息: the messages the assistant has read, so that one read before the server's answer to sending it came back
// does not show as waiting again.
const heard = new Set();
const askStop = id => api(`/api/assistant/conversations/${id}/stop`, { method: 'POST' }).catch(() => {});
const CHECK_EVERY = 3000;

function read() { try { return sessionStorage.getItem('dayjob-assistant'); } catch { return null; } }
function set(patch) {
  state = { ...state, ...patch };
  listeners.forEach(listener => listener());
}
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const useAssistant = () => useSyncExternalStore(subscribe, () => state, () => state);
// What a finished tool call should set off in the window (a note to a key, a refresh, a page change).
export function onAssistantEffect(listener) { effects.add(listener); return () => effects.delete(listener); }
const effect = detail => effects.forEach(listener => listener(detail));
// Each piece of a reply as it arrives, for the gramophone, which sends out notes as fast as the words come.
export function onAssistantWords(listener) { hearers.add(listener); return () => hearers.delete(listener); }

// A conversation whose reply goes on in the background, whatever the pane shows: an application's, the status check's,
// or a task a schedule started while it runs.
const background = conversation => Boolean(conversation?.run || conversation?.check || (conversation?.task && conversation.task.state === 'running'));
const keepMemory = result => { globalThis.window?.dispatchEvent?.(new Event('dayjob-review-refresh')); if (state.info) set({ info: { ...state.info, memory: result.memory, profileRevision:result.profileRevision } }); };
const lastTurn = conversation => conversation.turns[conversation.turns.length - 1];
// The reply being written is the last turn; every change makes a new conversation object for React.
function writing(change) {
  const conversation = state.conversation;
  if (!conversation) return;
  const turns = conversation.turns.slice();
  turns[turns.length - 1] = change({ ...lastTurn(conversation) });
  set({ conversation: { ...conversation, turns } });
}

// The list of applications as the server has it. One that has just ended lets the lists in the window catch up;
// the one the pane is on is looked in on once it starts, and read again once it is over.
let runsVersion = 0, checkVersion = 0;
function takeRuns(runs) {
  runsVersion++;
  const before = state.runs;
  set({ runs });
  if (runs.some(run => run.state === 'done' && before.some(was => was.id === run.id && was.state !== 'done'))) effect({ changed: true });
  const open = state.conversation?.id ? runs.find(run => run.id === state.conversation.id) : null;
  if (open && !state.busy && !flight) {
    const was = before.find(run => run.id === open.id);
    if (open.state === 'working') void follow(open.id);
    else if (was && was.state !== open.state) api(`/api/assistant/conversations/${open.id}`).then(conversation => { if (!state.busy && state.conversation?.id === open.id) set({ conversation }); }).catch(() => {});
  }
  clearTimeout(poll);
  // Asked again only while something is waiting or at work, and now and then while one waits for the user (it goes on
  // by itself once the step is done); a quiet list is left alone.
  const live = runs.filter(run => run.state !== 'done');
  if (live.length) poll = setTimeout(() => void assistant.refreshRuns(), live.every(run => run.state === 'parked') ? WAITING_EVERY : RUNS_EVERY);
}
// 申请状态检查 as the server has it. While one runs it is asked about again; when it ends, the lists catch up.
function takeCheck(check) {
  checkVersion++;
  const was = state.check;
  set({ check });
  if (was?.running && !check.running) effect({ changed: true });
  clearTimeout(checkPoll);
  if (check.running) checkPoll = setTimeout(() => void assistant.refreshCheck(), CHECK_EVERY);
}
// Leaves the reply the pane is following without stopping it (an application goes on in the background).
function detach() {
  const leaving = flight;
  flight = null;
  leaving?.abort();
  idle();
}
// The pane is free again: nothing it follows is being written, nor being stopped.
function idle() {
  clearTimeout(stopTimer);
  stopOnStart = false;
  set({ busy: false, stopping: false, phase: 'idle' });
}
// Losing a stream is not evidence that the user stopped the reply.
const leftOff = (manual = false) => writing(turn => turn.role === 'assistant' && turn.writing
  ? { ...turn, writing: false, stopped: manual && !turn.error, ...(!manual && !turn.error ? { endReason: { outcome: 'interrupted' } } : {}) }
  : turn);
// 追加消息: the conversation's messages that wait to be read, with one more or one fewer.
function setPending(change) {
  const conversation = state.conversation;
  if (conversation) set({ conversation: { ...conversation, pending: change(conversation.pending || []) } });
}
// What the assistant never read goes back into the box, before anything typed since.
function giveBack(texts) {
  if (texts?.length) set({ draft: [...texts, state.draft].filter(Boolean).join('\n\n') });
}
// Looks in on a conversation: how it stands now, and, while a reply is being made there, the reply as it goes on.
async function follow(id) {
  const controller = new AbortController();
  flight = controller;
  heard.clear();
  set({ busy: true, phase: 'thinking' });
  try {
    await apiLines(`/api/assistant/conversations/${id}/live`, { signal: controller.signal, onEvent(event) { if (flight === controller) handle(event); } });
  } catch (failure) {
    if (failure.name !== 'AbortError' && flight === controller) set({ failure: failure.message });
  }
  if (flight !== controller) return;
  flight = null;
  idle();
  void assistant.refreshRuns();
}

function handle(event) {
  if (event.type === 'start') {
    set({ conversation: { ...state.conversation, ...event.conversation }, phase: 'thinking' });
    if (stopOnStart && event.conversation?.id) { stopOnStart = false; askStop(event.conversation.id); }
  }
  // How a conversation stands when the pane looks in on it. A reply still being made is its last turn.
  else if (event.type === 'snapshot') {
    const conversation = event.conversation;
    const turns = conversation.busy && conversation.turns.at(-1)?.role === 'assistant' ? [...conversation.turns.slice(0, -1), { ...conversation.turns.at(-1), writing: true }] : conversation.turns;
    set({ conversation: { ...conversation, turns }, phase: conversation.busy ? 'thinking' : 'idle', stopping: Boolean(conversation.stopping) });
  }
  // 停止: the server has the stop; the reply ends within about a second.
  else if (event.type === 'stopping') set({ stopping: true });
  // 追加消息: a message written while the assistant works (from this window or another), and the moment it is read.
  else if (event.type === 'said') { if (!heard.has(event.message.id)) setPending(pending => (pending.some(item => item.id === event.message.id) ? pending : [...pending, event.message])); }
  else if (event.type === 'heard') {
    heard.add(event.id);
    const item = (state.conversation?.pending || []).find(entry => entry.id === event.id);
    setPending(pending => pending.filter(entry => entry.id !== event.id));
    if (item) writing(turn => ({ ...turn, said: [...(turn.said || []), { text: item.text, at: item.at, offset: event.offset ?? turn.text.length }] }));
  }
  // 助手设定时: a card about a schedule waits for the user's answer, and is gone once answered (or no longer waiting).
  else if (event.type === 'ask') {
    const conversation = state.conversation;
    if (conversation) set({ conversation: { ...conversation, asks: [...(conversation.asks || []).filter(item => item.id !== event.ask.id), event.ask] } });
  } else if (event.type === 'asked') {
    const conversation = state.conversation;
    if (conversation) set({ conversation: { ...conversation, asks: (conversation.asks || []).filter(item => item.id !== event.id) } });
  }
  // What one request to the model used, as each one ends.
  else if (event.type === 'step') writing(turn => ({ ...turn, steps: [...(turn.steps || []), event.step] }));
  else if (event.type === 'thinking') { if (state.phase !== 'thinking') set({ phase: 'thinking' }); }
  else if (event.type === 'text') {
    writing(turn => ({ ...turn, text: turn.text + event.delta }));
    if (state.phase !== 'speaking') set({ phase: 'speaking' });
    hearers.forEach(listener => listener(event.delta));
  }
  else if (event.type === 'rewind') writing(turn => ({ ...turn, text: event.text }));
  else if (event.type === 'tool' && event.phase === 'start') {
    writing(turn => ({ ...turn, tools: [...turn.tools, { id: event.id, name: event.name, tier: event.tier, running: true, offset: turn.text.length }] }));
    set({ phase: 'tool' });
  } else if (event.type === 'tool' && event.phase === 'done') {
    // A tool that was already running when the pane looked in is first heard of when it is done.
    writing(turn => ({ ...turn, tools: turn.tools.some(tool => tool.id === event.id) ? turn.tools.map(tool => (tool.id === event.id ? event.tool : tool)) : [...turn.tools, event.tool] }));
    effect({ tool: event.tool, changed: event.changed, applied: event.applied, ui: event.ui });
    // The assistant noted or dropped something: the list under Settings follows.
    if (event.ui?.memory) void assistant.refresh();
    // It started applications of their own: their list follows.
    if (event.ui?.runs) void assistant.refreshRuns();
  } else if (event.type === 'compacting') set({ phase: 'compacting' });
  // The conversation was compacted: a marker takes its place among the turns, where the summary now stands in.
  else if (event.type === 'compact') {
    const conversation = state.conversation;
    if (conversation) set({ conversation: { ...conversation, turns: [...conversation.turns.slice(0, event.index), event.turn, ...conversation.turns.slice(event.index)] } });
  } else if (event.type === 'end') {
    clearTimeout(stopTimer);
    set({ conversation: event.conversation, stopping: false, ...(event.failure ? { failure: event.failure } : {}) });
    giveBack(event.unsent);
    if (event.conversation?.turns?.some(turn => turn.billing)) awaitBill(event.conversation.id);
  }
  // 申请账单: the bill of a reply that was over already, written once its tool results were counted.
  else if (event.type === 'bill') billed(event.at, event.bill);
}
const billed = (at, bill) => {
  const conversation = state.conversation;
  if (conversation?.turns?.some(turn => turn.at === at && turn.role === 'assistant')) {
    set({ conversation: { ...conversation, turns: conversation.turns.map(turn => (turn.at === at && turn.role === 'assistant' ? { ...turn, bill, billing: false } : turn)) } });
  }
};
// The reply is over and its stream with it, but its bill is still being counted: asked for a few times until it is there.
function awaitBill(id, tries = 6) {
  setTimeout(() => {
    const open = state.conversation;
    if (open?.id !== id || !open.turns.some(turn => turn.billing)) return;
    api(`/api/assistant/conversations/${id}`).then(conversation => {
      const turn = conversation.turns.find(item => item.role === 'assistant' && item.bill && open.turns.some(was => was.billing && was.at === item.at));
      if (turn && state.conversation?.id === id) billed(turn.at, turn.bill);
      else if (tries > 1 && conversation.turns.some(item => item.billing)) awaitBill(id, tries - 1);
    }).catch(() => {});
  }, 2000);
}

let agentCheck = 0;
function checkSelectedAgents(settings) {
  const token = ++agentCheck;
  const helper = settings.helper?.split('|')[0];
  if (![settings.engine, helper].some(id => id?.endsWith('-cli') && id !== 'claude-cli')) return;
  // Discovery can take longer than the next save. Do not replace settings,
  // conversation state or a newer provider selection with its snapshot.
  void api('/api/assistant').then(({ engines }) => {
    const active = state.info?.settings;
    if (token === agentCheck && active?.engine === settings.engine && active.helper === settings.helper) {
      set({ info: { ...state.info, engines } });
    }
  }).catch(() => { /* A later settings refresh can retry detection. */ });
}

export const assistant = {
  get: () => state,
  // A new service cannot honor an old approval, an undo closure or an
  // unkept chat id. Keep text on screen and return unheard input to the
  // composer. Only a new user action may start another reply.
  backendLost() {
    agentCheck++;
    runsVersion++;
    checkVersion++;
    clearTimeout(poll);
    clearTimeout(checkPoll);
    detach();
    leftOff();
    const chat = state.conversation;
    if (!chat) return;
    giveBack((chat.pending || []).map(item => item.text));
    const lost = !chat.kept && !chat.run;
    const turns = chat.turns.map(turn => turn.tools ? { ...turn,
      tools: turn.tools.map(tool => ({ ...tool, running: false, undoable: false })) } : turn);
    set({ conversation: { ...chat, id: lost ? null : chat.id, localOnly: lost,
      compactable: false, asks: [], pending: [], turns } });
  },
  setForm(form) {
    if (!FORMS.includes(form) || form === state.form) return;
    try { sessionStorage.setItem('dayjob-assistant', form); } catch { /* optional */ }
    set({ form, open: form !== 'closed' });
    if (form !== 'closed' && !state.info) void assistant.refresh();
  },
  setOpen(open) { assistant.setForm(open ? (state.form === 'closed' ? 'side' : state.form) : 'closed'); },
  setDraft(draft) { if (draft !== state.draft) set({ draft }); },
  // Which engines can run, the chosen one, and the kept conversations.
  async refresh() {
    try {
      const runsAt = runsVersion, checkAt = checkVersion;
      const info = await api('/api/assistant');
      set({ info });
      if (runsAt === runsVersion) takeRuns(info.runs || []);
      if (info.check && checkAt === checkVersion) takeCheck(info.check);
    } catch (failure) { set({ failure: failure.message }); }
  },
  // 同时申请. The list of applications; asked for again by itself while one of them is waiting or at work.
  async refreshRuns() {
    const version = runsVersion;
    try {
      const { runs } = await api('/api/assistant/runs');
      if (version === runsVersion) takeRuns(runs);
    } catch {
      if (version !== runsVersion || !state.runs.some(run => run.state !== 'done')) return;
      clearTimeout(poll);
      poll = setTimeout(() => void assistant.refreshRuns(), RUNS_EVERY * 2);
    }
  },
  // Has the assistant apply to a posting in a conversation and a browser tab of its own. The pane opens beside the
  // page, on this application unless it is in the middle of something else. Throws what the server refused.
  async apply(postingId) {
    const result = await api('/api/assistant/applications', { method: 'POST', body: { postingId } });
    takeRuns(result.runs);
    if (state.form === 'closed') assistant.setOpen(true);
    const idle = !state.busy && !(state.conversation?.turns || []).length;
    if (idle || state.conversation?.id === result.run.id) void assistant.openRun(result.run.id);
    return result.run;
  },
  // Shows an application's conversation in the pane. A reply in an ordinary conversation is not left half way.
  async openRun(id) {
    if (state.form === 'closed') assistant.setOpen(true);
    const run = state.runs.find(item => item.id === id);
    if (!run) return;
    if (state.conversation?.id === id) { if (!state.busy && !flight && run.state === 'working') void follow(id); return; }
    if (state.busy && !background(state.conversation)) { set({ failure: { code: 'busy-here', message: 'The assistant is still answering here.' } }); return; }
    const leaving = state.conversation;
    if (flight) detach();
    set({ conversation: { id, title: run.job, kept: false, archivedAt: null, turns: [], run }, failure: '' });
    if (leaving?.id && !background(leaving)) api(`/api/assistant/conversations/${leaving.id}/close`, { method: 'POST' }).catch(() => {});
    await follow(id);
  },
  // Stops an application (one that is still waiting never starts); it stays in the list.
  async stopRun(id) {
    try { await api(`/api/assistant/conversations/${id}/stop`, { method: 'POST' }); } catch (failure) { set({ failure: failure.message }); }
    void assistant.refreshRuns();
  },
  // 一键恢复: an unfinished application is taken up again where it stood (it waits its turn like any other); all of
  // them at once. 撤销 on one whose job was found gone: the posting is open again.
  async resumeRun(id) {
    try { takeRuns((await api(`/api/assistant/runs/${id}/resume`, { method: 'POST' })).runs); } catch (failure) { set({ failure: failure.message }); void assistant.refreshRuns(); }
  },
  async resumeAll() {
    try { takeRuns((await api('/api/assistant/runs/resume', { method: 'POST' })).runs); } catch (failure) { set({ failure: failure.message }); }
  },
  async reopenPosting(postingId) {
    const conversationId = state.conversation?.id;
    const result = await api(`/api/assistant/postings/${encodeURIComponent(postingId)}/reopen`, {
      method: 'POST', body: { conversationId },
    });
    if (!state.busy && state.conversation?.id === conversationId) set({ conversation: result.conversation });
    effect({ changed: true });
  },
  async reopenRun(id) {
    try { takeRuns((await api(`/api/assistant/runs/${id}/reopen`, { method: 'POST' })).runs); effect({ changed: true }); } catch (failure) { set({ failure: failure.message }); }
  },
  // Takes an application off the list. One that is at work is stopped; its conversation is forgotten unless kept.
  async dismissRun(id) {
    try {
      if (state.conversation?.id === id) { if (flight) detach(); set({ conversation: null }); }
      takeRuns((await api(`/api/assistant/runs/${id}`, { method: 'DELETE' })).runs);
    } catch (failure) { set({ failure: failure.message }); }
  },
  async send(text) {
    const message = text.trim();
    if (!message || state.busy) return;
    const at = new Date().toISOString();
    const base = state.conversation && !state.conversation.localOnly
      ? state.conversation : { id: null, title: '', kept: false, archivedAt: null, turns: [] };
    const controller = new AbortController();
    flight = controller;
    heard.clear();
    set({ busy: true, phase: 'thinking', failure: '',
      conversation: { ...base, turns: [...base.turns, { role: 'user', text: message, at }, { role: 'assistant', text: '', tools: [], at, writing: true }] } });
    let ended = false;
    try {
      await apiLines('/api/assistant/chat', { body: { text: message, conversationId: base.id }, signal: controller.signal,
        onEvent(event) { if (flight !== controller) return; if (event.type === 'end') ended = true; handle(event); } });
    } catch (failure) {
      if (flight !== controller) return;
      // Refused before any reply started (still answering, too long, not found): the message is taken back.
      // Claude Code being signed out keeps its own code, for the button that signs in again.
      const out = failure.detail?.reason === 'signed-out' && state.info?.settings.engine === 'claude-cli';
      if (failure.name !== 'AbortError' && (!state.conversation?.id || base.run)) set({ conversation: base.turns.length || base.run ? base : null, failure: out ? { code: 'signed-out', message: failure.message } : failure.message });
      else if (failure.name !== 'AbortError') {
        writing(turn => ({ ...turn, error: failure.message, errorCode: out ? 'signed-out' : 'http', writing: false }));
      }
    }
    // The pane went to another conversation meanwhile: this one is an application and goes on by itself.
    if (flight !== controller) return;
    flight = null;
    idle();
    const id = state.conversation?.id;
    // A stopped or broken stream has no last word from the server: ask for the conversation as it now stands.
    if (!ended) leftOff();
    if (!ended && id) {
      setTimeout(() => { if (!state.busy && state.conversation?.id === id) api(`/api/assistant/conversations/${id}`).then(conversation => { if (!state.busy && state.conversation?.id === id) set({ conversation }); }).catch(() => {}); }, 600);
    }
    if (state.conversation?.kept) void assistant.refresh();
    if (state.conversation?.run) void assistant.refreshRuns();
  },
  // 写求职信 and the like: something asked of the assistant from a button elsewhere in the window. The pane opens and
  // the request is sent as a message; an application's conversation is left for a new one first.
  async write(text) {
    if (state.form === 'closed') assistant.setOpen(true);
    if (state.busy) { set({ failure: { code: 'busy-ask', message: 'The assistant is still answering here.' } }); return false; }
    if (background(state.conversation)) await assistant.reset();
    await assistant.send(text);
    return true;
  },
  // 停止: every conversation is stopped the same way, by asking the server; the pane shows "Stopping…" at once and
  // listens on until the reply's end. A stop pressed before the reply has a conversation to name (the server has not
  // said which yet) is asked for as soon as it has one. Should the reply not end within STOP_MS, the pane lets go of
  // it, says so, and can be written in again; the messages that waited for the assistant go back into the box.
  stop() {
    if (!state.busy || state.stopping) return;
    const id = state.conversation?.id;
    set({ stopping: true });
    if (id) askStop(id); else stopOnStart = true;
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      if (!state.stopping) return;
      if (flight) detach(); else idle();
      leftOff(true);
      const waiting = state.conversation?.pending || [];
      if (waiting.length) { setPending(() => []); giveBack(waiting.map(item => item.text)); }
      set({ failure: { code: 'stop-slow', message: 'The assistant did not stop within 5 seconds.' } });
      if (background(state.conversation)) void assistant.refreshRuns();
    }, STOP_MS);
  },
  // 追加消息: a message for the assistant while it works. It shows at once, marked as waiting, until the assistant
  // has read it. A reply that has just ended takes it as an ordinary message; one the server refused goes back
  // into the box with the reason.
  async say(text) {
    const message = text.trim();
    const id = state.conversation?.id;
    if (!message) return;
    if (!state.busy) { await assistant.send(message); return; }
    if (!id || state.stopping) { giveBack([message]); set({ failure: { code: 'say-early', message: 'The assistant is starting; send it again in a moment.' } }); return; }
    try {
      const result = await api(`/api/assistant/conversations/${id}/say`, { method: 'POST', body: { text: message } });
      if (state.conversation?.id === id && !heard.has(result.message.id)) setPending(pending => (pending.some(item => item.id === result.message.id) ? pending : [...pending, result.message]));
    } catch (failure) {
      if (failure.detail?.idle) {
        // The reply ended on the way: once the pane has heard so, the message goes as usual.
        for (let waited = 0; state.busy && waited < STOP_MS; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
        if (!state.busy && state.conversation?.id === id) { await assistant.send(message); return; }
      }
      giveBack([message]);
      set({ failure: failure.message });
    }
  },
  // Compacts the open conversation: the assistant writes a summary and goes on from it. focus: what the summary
  // should keep an eye on. The turns stay on screen; a line among them marks where it happened.
  async compact(focus = '') {
    const id = state.conversation?.id;
    if (!id || state.busy) return;
    const controller = new AbortController();
    flight = controller;
    set({ busy: true, phase: 'compacting', failure: '' });
    let ended = false;
    try {
      await apiLines(`/api/assistant/conversations/${id}/compact`, { body: { focus }, signal: controller.signal,
        onEvent(event) { if (event.type === 'end') ended = true; handle(event); } });
    } catch (failure) {
      if (failure.name !== 'AbortError') set({ failure: failure.message });
    }
    flight = null;
    idle();
    // Stopped half way: nothing was compacted, and the conversation is asked for as it stands.
    if (!ended) setTimeout(() => { if (!state.busy && state.conversation?.id === id) api(`/api/assistant/conversations/${id}`).then(conversation => { if (!state.busy && state.conversation?.id === id) set({ conversation }); }).catch(() => {}); }, 600);
    if (state.conversation?.kept) void assistant.refresh();
  },
  // Something to tell the user that is not a reply.
  fail(failure) { set({ failure }); },
  // 助手的记忆, as edited under Settings. Each call gives back the whole list.
  memory: {
    async add(text) { keepMemory(await api('/api/assistant/memory', { method: 'POST', body: { text, baseRevision:state.info?.profileRevision, changeId:crypto.randomUUID() } })); },
    async update(id, text) { keepMemory(await api(`/api/assistant/memory/${id}`, { method: 'PATCH', body: { text, baseRevision:state.info?.profileRevision, changeId:crypto.randomUUID() } })); },
    async remove(id) { keepMemory(await api(`/api/assistant/memory/${id}`, { method: 'DELETE', body:{baseRevision:state.info?.profileRevision, changeId:crypto.randomUUID()} })); },
  },
  // A new conversation: the one left behind is forgotten unless it was kept.
  async reset() {
    const leaving = state.conversation;
    if (background(leaving)) detach(); else flight?.abort();
    set({ conversation: null, failure: '', phase: 'idle' });
    if (leaving?.id && !background(leaving)) await api(`/api/assistant/conversations/${leaving.id}/close`, { method: 'POST' }).catch(() => {});
  },
  async keep(keep) {
    const id = state.conversation?.id;
    if (!id) return;
    try {
      const result = await api(`/api/assistant/conversations/${id}/keep`, { method: 'POST', body: { keep } });
      set({ conversation: state.busy ? { ...state.conversation, kept: result.conversation.kept, archivedAt: result.conversation.archivedAt } : result.conversation, info: state.info && { ...state.info, kept: result.kept } });
    } catch (failure) { set({ failure: failure.message }); }
  },
  // Puts a kept conversation away, or takes it back out. Archiving the open one keeps it from then on.
  async archive(id, archived) {
    try {
      const result = await api(`/api/assistant/conversations/${id}/archive`, { method: 'POST', body: { archived } });
      const open = state.conversation?.id === id && result.conversation;
      set({ info: state.info && { ...state.info, kept: result.kept },
        ...(open ? { conversation: state.busy ? { ...state.conversation, kept: result.conversation.kept, archivedAt: result.conversation.archivedAt } : result.conversation } : {}) });
    } catch (failure) { set({ failure: failure.message }); }
  },
  async openKept(id) {
    if (state.form === 'closed') assistant.setOpen(true);
    if (state.conversation?.id === id) return;
    if (state.busy && !background(state.conversation)) { set({ failure: { code: 'busy-here', message: 'The assistant is still answering here.' } }); return; }
    const leaving = state.conversation;
    try {
      const conversation = await api(`/api/assistant/conversations/${id}`);
      if (flight) detach();
      set({ conversation, failure: '' });
      if (leaving?.id && !background(leaving)) api(`/api/assistant/conversations/${leaving.id}/close`, { method: 'POST' }).catch(() => {});
    } catch (failure) { set({ failure: failure.message }); }
  },
  async remove(id) {
    try {
      if (state.conversation?.id === id) { if (background(state.conversation)) detach(); else flight?.abort(); }
      const result = await api(`/api/assistant/conversations/${id}`, { method: 'DELETE' });
      set({ info: state.info && { ...state.info, kept: result.kept }, ...(state.conversation?.id === id ? { conversation: null } : {}) });
      if (state.runs.some(run => run.id === id)) void assistant.refreshRuns();
    } catch (failure) { set({ failure: failure.message }); }
  },
  // 助手设定时: the user's Save (save: true) or Cancel on a card about a schedule.
  async answer(askId, save) {
    const id = state.conversation?.id;
    if (!id) return;
    try { await api(`/api/assistant/conversations/${id}/answer`, { method: 'POST', body: { askId, save } }); } catch (failure) { set({ failure: failure.message }); }
    const conversation = state.conversation;
    if (conversation?.id === id) set({ conversation: { ...conversation, asks: (conversation.asks || []).filter(item => item.id !== askId) } });
  },
  async undo(actionId) {
    const id = state.conversation?.id;
    if (!id) return;
    try {
      await api(`/api/assistant/conversations/${id}/undo`, { method: 'POST', body: { actionId } });
      const conversation = state.conversation;
      if (conversation?.id === id) {
        set({ conversation: { ...conversation, turns: conversation.turns.map(turn => (turn.tools
          ? { ...turn, tools: turn.tools.map(tool => (tool.id === actionId ? { ...tool, undone: true, undoable: false } : tool)) } : turn)) } });
      }
      effect({ undone: true, changed: true });
      // What was taken back may have been a note in the assistant's memory.
      void assistant.refresh();
    } catch (failure) { set({ failure: failure.message }); }
  },
  // Each reply carries all assistant settings. Keep the engine, helper and
  // application switches in click order even when different rows save at once.
  saveSettings: inOrder(async patch => {
    try {
      const settings = await api('/api/assistant/settings', { method: 'PATCH', body: patch });
      set({ info: state.info && { ...state.info, settings } });
      if (patch.engine || patch.helper || patch.models) checkSelectedAgents(settings);
      return true;
    } catch (failure) { set({ failure: failure.message }); return false; }
  }),
  clearFailure() { if (state.failure) set({ failure: '' }); },
  // 申请状态检查. Each of these throws what the server refused, for the card to show.
  async refreshCheck() {
    const version = checkVersion;
    try {
      const check = await api('/api/assistant/check');
      if (version === checkVersion) takeCheck(check);
    } catch {
      if (version !== checkVersion || !state.check?.running) return;
      clearTimeout(checkPoll);
      checkPoll = setTimeout(() => void assistant.refreshCheck(), CHECK_EVERY * 2);
    }
  },
  async saveCheck(patch) { takeCheck(await api('/api/assistant/check', { method: 'PATCH', body: patch })); },
  async runCheck() { takeCheck(await api('/api/assistant/check/run', { method: 'POST' })); },
  async stopCheck() { takeCheck(await api('/api/assistant/check/stop', { method: 'POST' })); },
  // Takes back one change the last check made, while its conversation is still there.
  async undoCheck(conversationId, actionId) {
    await api(`/api/assistant/conversations/${conversationId}/undo`, { method: 'POST', body: { actionId } });
    effect({ undone: true, changed: true });
    await assistant.refreshCheck();
  },
  // Shows the check's conversation in the pane: what it searched, read and wrote down, as it goes or afterwards.
  async openCheck(id) {
    if (state.form === 'closed') assistant.setOpen(true);
    if (state.conversation?.id === id) return;
    if (state.busy && !background(state.conversation)) { set({ failure: { code: 'busy-here', message: 'The assistant is still answering here.' } }); return; }
    const leaving = state.conversation;
    if (flight) detach();
    set({ conversation: { id, title: '', kept: false, archivedAt: null, turns: [], check: true }, failure: '' });
    if (leaving?.id && !background(leaving)) api(`/api/assistant/conversations/${leaving.id}/close`, { method: 'POST' }).catch(() => {});
    await follow(id);
  },
};
