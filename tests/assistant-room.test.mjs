import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ASSISTANT_WIDTH, SIDE_MIN_WINDOW, panesFor } from '../src/dayjob/panes.js';
import * as roomPage from '../src/dayjob/assistant/room.js';

const { roomClass, widthFor } = roomPage;
import { createHorn } from '../src/dayjob/assistant/horn.js';

const { ROOM, OPEN_MS, CLOSE_MS, CLOSE_WAIT, TINT_KEEP, bezier, planOpen, planClose, createAssistantRoom } = createRequire(import.meta.url)('../desktop/assistant-room.cjs');

// 助手的位置: the side chat has room of its own. Opening it makes the window wider at the right by the chat's width
// (and the gap beside it), so the page keeps its width; closing it takes the window back.
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };

test('the room is the side chat and the gap beside it, and the moves keep the app\'s beat', () => {
  assert.equal(ROOM, ASSISTANT_WIDTH + 8);
  assert.deepEqual([OPEN_MS, CLOSE_MS, CLOSE_WAIT], [312, 234, 78]);
});

test('with room at the right the window grows there and stays where it is', () => {
  const plan = planOpen({ bounds: { x: 100, y: 40, width: 1440, height: 900 }, area: AREA });
  assert.deepEqual(plan, { extra: ROOM, shift: 0, to: { x: 100, width: 1440 + ROOM } });
  // Exactly enough room is enough.
  assert.equal(planOpen({ bounds: { x: 1920 - 1440 - ROOM, y: 0, width: 1440, height: 900 }, area: AREA }).shift, 0);
});

test('at the screen\'s right edge the window moves left by what is missing, and no further', () => {
  const plan = planOpen({ bounds: { x: 480, y: 40, width: 1440, height: 900 }, area: AREA });
  assert.deepEqual(plan, { extra: ROOM, shift: ROOM, to: { x: 480 - ROOM, width: 1440 + ROOM } });
  const part = planOpen({ bounds: { x: 300, y: 40, width: 1440, height: 900 }, area: AREA });
  assert.deepEqual([part.shift, part.to.x, part.to.x + part.to.width], [188, 112, 1920]);
  // A second screen at the left of the first: its own edges count.
  const left = planOpen({ bounds: { x: -1500, y: 0, width: 1440, height: 900 }, area: { x: -1920, y: 0, width: 1920, height: 1040 } });
  assert.deepEqual([left.shift, left.to.x], [ROOM - 60, -1500 - (ROOM - 60)]);
});

test('no room at all, a window that is maximized or one that lies off the screen: nothing moves', () => {
  assert.equal(planOpen({ bounds: { x: 0, y: 0, width: 1920, height: 1040 }, area: AREA }), null);
  assert.equal(planOpen({ bounds: { x: 100, y: 0, width: 1600, height: 900 }, area: AREA }), null, 'half a chat is no use');
  assert.equal(planOpen({ bounds: { x: 100, y: 40, width: 1440, height: 900 }, area: AREA, blocked: true }), null);
  assert.equal(planOpen({ bounds: { x: 900, y: 40, width: 1440, height: 900 }, area: AREA }), null, 'past the right edge');
  assert.equal(planOpen({ bounds: { x: -200, y: 40, width: 1440, height: 900 }, area: AREA }), null, 'past the left edge');
});

test('closing gives the room back, and moves the window back only where the opening left it', () => {
  const room = { extra: ROOM, shift: 188, x: 112 };
  assert.deepEqual(planClose({ bounds: { x: 112, y: 40, width: 1808, height: 900 }, room, minWidth: 960 }).to, { x: 300, width: 1440 });
  // The user moved the window since: it shrinks where it stands.
  assert.deepEqual(planClose({ bounds: { x: 20, y: 40, width: 1808, height: 900 }, room, minWidth: 960 }).to, { x: 20, width: 1440 });
  // The user made it too narrow to give the whole room back, or maximized it: it keeps its size.
  assert.equal(planClose({ bounds: { x: 112, y: 40, width: 1200, height: 900 }, room, minWidth: 960 }), null);
  assert.equal(planClose({ bounds: { x: 112, y: 40, width: 1808, height: 900 }, room, minWidth: 960, blocked: true }), null);
});

test('the easing starts and ends where it should and never goes backwards', () => {
  const ease = bezier(0.2, 0.8, 0.2, 1);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  let last = 0;
  for (let i = 1; i <= 100; i += 1) { const now = ease(i / 100); assert.ok(now >= last - 1e-6 && now <= 1.0001, `${i}: ${now}`); last = now; }
  assert.ok(ease(0.25) > 0.6, 'most of the way early: it comes out quickly and settles');
});

// A window that only keeps its bounds, and a clock moved by hand.
function stage({ bounds = { x: 100, y: 40, width: 1440, height: 900 }, area = AREA } = {}) {
  let time = 0, ids = 0;
  const jobs = new Map();
  const window = { bounds: { ...bounds }, maximized: false, moves: [],
    getBounds() { return { ...this.bounds }; }, setBounds(next) { this.bounds = { ...this.bounds, ...next }; this.moves.push({ ...this.bounds }); },
    isMaximized() { return this.maximized; }, getMinimumSize: () => [960, 640], isFullScreen: () => false, isMinimized: () => false, isDestroyed: () => false };
  const timers = {
    setInterval: (work, every) => { ids += 1; jobs.set(ids, { work, every, next: time + every }); return ids; },
    clearInterval: id => jobs.delete(id),
    setTimeout: (work, wait) => { ids += 1; jobs.set(ids, { work, next: time + wait }); return ids; },
    clearTimeout: id => jobs.delete(id),
  };
  const pass = ms => {
    const end = time + ms;
    for (;;) {
      const due = [...jobs.entries()].filter(([, job]) => job.next <= end).sort((a, b) => a[1].next - b[1].next)[0];
      if (!due) break;
      const [id, job] = due;
      time = job.next;
      if (job.every) job.next += job.every; else jobs.delete(id);
      job.work();
    }
    time = end;
  };
  const tints = [];
  const moved = [];
  const room = createAssistantRoom({ win: () => window, areaOf: () => area, tint: color => tints.push(color), moved: phase => moved.push([phase, window.bounds.width]), timers, now: () => time });
  return { window, room, pass, tints, moved, pending: () => jobs.size };
}

test('opening grows the window a step at a time to the room\'s width, and closing brings it back', () => {
  const { window, room, pass, pending } = stage();
  assert.deepEqual(room.set(true), { extra: ROOM, delta: ROOM, ms: OPEN_MS });
  pass(OPEN_MS / 2);
  assert.ok(window.bounds.width > 1440 + ROOM / 2 && window.bounds.width < 1440 + ROOM, `half way in time it is most of the way out: ${window.bounds.width}`);
  assert.equal(room.state().state, 'opening');
  pass(OPEN_MS);
  assert.deepEqual([window.bounds.x, window.bounds.width, room.state().state, pending()], [100, 1440 + ROOM, 'open', 0]);
  const widths = window.moves.map(move => move.width);
  assert.ok(widths.length > 10 && widths.every((width, index) => index === 0 || width >= widths[index - 1]), 'it only grows');
  assert.ok(window.moves.every(move => move.y === 40 && move.height === 900), 'nothing else about the window changes');
  // Asked again while it is open: nothing to do.
  assert.deepEqual(room.set(true), { extra: ROOM, delta: 0, ms: 0 });

  assert.deepEqual(room.set(false), { extra: ROOM, delta: ROOM, ms: CLOSE_WAIT + CLOSE_MS });
  pass(CLOSE_WAIT - 10);
  assert.equal(window.bounds.width, 1440 + ROOM, 'the chat\'s contents go first: the window waits');
  pass(CLOSE_MS + 40);
  assert.deepEqual([window.bounds.x, window.bounds.width, room.state(), pending()], [100, 1440, null, 0]);
  assert.deepEqual(room.set(false), { extra: 0, delta: 0, ms: 0 });
});

test('at the right edge the window moves left as it grows and goes back as it shrinks', () => {
  const { window, room, pass } = stage({ bounds: { x: 480, y: 40, width: 1440, height: 900 } });
  room.set(true);
  pass(OPEN_MS + 20);
  assert.deepEqual([window.bounds.x, window.bounds.width], [480 - ROOM, 1440 + ROOM]);
  room.set(false);
  pass(CLOSE_WAIT + CLOSE_MS + 20);
  assert.deepEqual([window.bounds.x, window.bounds.width], [480, 1440]);
});

test('closed on its way out, the window goes back to where it started; opened again on its way back, out again', () => {
  const { window, room, pass } = stage();
  room.set(true);
  pass(100);
  const reply = room.set(false);
  assert.equal(reply.extra, ROOM);
  assert.equal(reply.delta, window.bounds.width - 1440, 'what it has to give back is what it has taken so far');
  pass(CLOSE_WAIT + CLOSE_MS + 20);
  assert.deepEqual([window.bounds.width, room.state()], [1440, null]);

  room.set(true);
  pass(OPEN_MS + 20);
  room.set(false);
  pass(CLOSE_WAIT + 100);
  const again = room.set(true);
  assert.deepEqual([again.extra, again.delta, again.ms], [ROOM, 1440 + ROOM - window.bounds.width, OPEN_MS]);
  assert.equal(again.base, 1440, 'reversing a close reports the original edge, even when the renderer is a frame behind');
  pass(OPEN_MS + 20);
  assert.deepEqual([window.bounds.width, room.state().state], [1440 + ROOM, 'open']);
});

test('with motion reduced the window is there at once', () => {
  const { window, room, pending } = stage();
  assert.deepEqual(room.set(true, { instant: true }), { extra: ROOM, delta: ROOM, ms: 0 });
  assert.deepEqual([window.bounds.width, window.moves.length, pending()], [1440 + ROOM, 1, 0]);
  assert.deepEqual(room.set(false, { instant: true }), { extra: ROOM, delta: ROOM, ms: 0 });
  assert.deepEqual([window.bounds.width, room.state()], [1440, null]);
});

// 助手开关时网页不变形: a browser at the side stands at the window's edge, so it is told of each step as it is taken
// (desktop/browser.cjs windowMoved), and of the start and the end.
test('every step of the window is told as it is taken, between a start and an end', () => {
  const { window, room, pass, moved } = stage();
  room.set(true);
  pass(OPEN_MS + 20);
  assert.deepEqual(moved[0], ['start', 1440]);
  assert.deepEqual(moved.at(-1), ['end', 1440 + ROOM]);
  const steps = moved.slice(1, -1);
  assert.ok(steps.length > 10 && steps.every(([phase]) => phase === 'step'));
  assert.deepEqual(steps.map(([, width]) => width), window.moves.map(move => move.width), 'told after each step, with the window where it now is');
  // Closing waits for the chat's contents to go first: the start comes when the window sets off.
  moved.length = 0;
  room.set(false);
  pass(CLOSE_WAIT - 10);
  assert.deepEqual(moved, []);
  pass(CLOSE_MS + 40);
  assert.deepEqual([moved[0][0], moved.at(-1)], ['start', ['end', 1440]]);
  // Turned back half way: the first move ends where the second starts.
  moved.length = 0;
  room.set(true);
  pass(100);
  room.set(false);
  pass(CLOSE_WAIT + CLOSE_MS + 20);
  const phases = moved.map(([phase]) => phase).filter(phase => phase !== 'step');
  assert.deepEqual(phases, ['start', 'end', 'start', 'end']);
  // With motion reduced: one step.
  moved.length = 0;
  room.set(true, { instant: true });
  assert.deepEqual(moved.map(([phase]) => phase), ['start', 'step', 'end']);
});

// The strip a growing window uncovers ahead of the page shows the window's own colour: the frame's. So the frame
// seemed to run out to the right ahead of the chat. While it grows the window is given the card's colour instead.
test('while the window grows it wears the chat card\'s colour, and has its own back a moment after', () => {
  const { room, pass, tints, pending } = stage();
  room.set(true, { color: '#FFFFFF' });
  assert.deepEqual(tints, ['#FFFFFF'], 'before the first step');
  pass(OPEN_MS + 20);
  assert.deepEqual(tints, ['#FFFFFF'], 'kept until the page has caught up');
  pass(TINT_KEEP);
  assert.deepEqual([tints, pending()], [['#FFFFFF', null], 0]);
  // Shrinking uncovers nothing: no colour is put on.
  room.set(false);
  pass(CLOSE_WAIT + CLOSE_MS + 20);
  assert.deepEqual(tints, ['#FFFFFF', null]);

  // Closed on its way out: its own colour at once. Reduced motion, or no colour given: never tinted.
  const quick = stage();
  quick.room.set(true, { color: '#2D2925' });
  quick.pass(100);
  quick.room.set(false);
  assert.deepEqual(quick.tints, ['#2D2925', null]);
  quick.pass(CLOSE_WAIT + CLOSE_MS + TINT_KEEP + 50);
  assert.deepEqual([quick.tints, quick.pending()], [['#2D2925', null], 0]);
  const still = stage();
  still.room.set(true, { instant: true, color: '#FFFFFF' });
  assert.deepEqual(still.tints, []);
  const plain = stage();
  plain.room.set(true);
  plain.pass(OPEN_MS + TINT_KEEP + 50);
  assert.deepEqual(plain.tints, []);
});

test('a maximized window does not move; one maximized while the chat was open gives the room back once it is normal again', () => {
  const full = stage();
  full.window.maximized = true;
  assert.deepEqual(full.room.set(true), { extra: 0, delta: 0, ms: 0 });
  assert.deepEqual([full.window.moves.length, full.room.state()], [0, null]);

  const { window, room, pass } = stage();
  room.set(true);
  pass(OPEN_MS + 20);
  window.maximized = true;
  assert.deepEqual(room.set(false), { extra: 0, delta: 0, ms: 0 }, 'the chat closes inside the window');
  assert.equal(window.bounds.width, 1440 + ROOM);
  room.restored();
  assert.equal(window.bounds.width, 1440 + ROOM, 'still maximized: nothing yet');
  window.maximized = false;
  room.restored();
  assert.equal(window.bounds.width, 1440);
  room.restored();
  assert.equal(window.bounds.width, 1440, 'only once');
});

test('a window made too narrow to give the room back keeps its size', () => {
  const { window, room, pass } = stage();
  room.set(true);
  pass(OPEN_MS + 20);
  window.bounds.width = 1100;
  assert.deepEqual(room.set(false), { extra: 0, delta: 0, ms: 0 });
  assert.deepEqual([window.bounds.width, room.state()], [1100, null]);
});

// The page's side of it (src/dayjob/assistant/room.js): the room is the window's, not the page's.
test('with the window grown for the chat, the page is laid out as in the window without it', () => {
  const W = 1440;
  const closed = panesFor({ windowWidth: W, browserOpen: true, browserDocked: true });
  const layout = (windowWidth, room, sideOpen = true) => panesFor({ windowWidth: widthFor({ windowWidth, room, sideOpen, hopeful: true }), browserOpen: true, browserDocked: true, chatOpen: sideOpen, chatForm: 'side' });
  // The first look after the chat opened, the window asked, the window growing, and at rest.
  const looks = [layout(W, null), layout(W, { phase: 'in', extra: null, base: W }), layout(W, { phase: 'in', extra: ROOM, base: W }), layout(W + ROOM, { phase: 'on', extra: ROOM, base: W })];
  for (const look of looks) {
    assert.deepEqual([look.room, look.width, look.docked, look.tight], [closed.room, closed.width, true, false]);
    assert.equal(look.beside, ASSISTANT_WIDTH);
  }
  // Going away: the chat is closed already, the window still wide.
  const leaving = layout(W + ROOM, { phase: 'out', extra: ROOM, base: W }, false);
  assert.deepEqual([leaving.room, leaving.width, leaving.beside], [closed.room, closed.width, 0]);
  // Without the room a browser at the side of this window would have had to give way to the chat.
  assert.equal(panesFor({ windowWidth: SIDE_MIN_WINDOW + 200, browserOpen: true, browserDocked: true, chatOpen: true }).tight, true);
  assert.equal(panesFor({ windowWidth: widthFor({ windowWidth: SIDE_MIN_WINDOW + 200 + ROOM, room: { phase: 'on', extra: ROOM }, sideOpen: true }), browserOpen: true, browserDocked: true, chatOpen: true }).tight, false);
});

test('a room made inside the window is the page\'s to give: the window\'s real width counts', () => {
  assert.equal(widthFor({ windowWidth: 1440, room: { phase: 'in', extra: 0 }, sideOpen: true, hopeful: true }), 1440);
  assert.equal(widthFor({ windowWidth: 1440, room: { phase: 'on', extra: 0 }, sideOpen: true }), 1440);
  assert.equal(widthFor({ windowWidth: 1440, room: null, sideOpen: true, hopeful: false }), 1440, 'not the desktop app: nothing to ask');
  assert.equal(widthFor({ windowWidth: 1440, room: null, sideOpen: false, hopeful: true }), 1440);
});

test('the chat\'s place says how it is being made', () => {
  assert.equal(roomClass(null), '');
  assert.equal(roomClass({ phase: 'in', extra: null }), ' in pending');
  assert.equal(roomClass({ phase: 'in', extra: ROOM }), ' in grow');
  assert.equal(roomClass({ phase: 'on', extra: ROOM }), ' on grow');
  assert.equal(roomClass({ phase: 'out', extra: 0 }), ' out inside');
});

test('reopening a running reply reserves Stop on the stationary edge throughout growth', () => {
  const options = { width: 1000, grows: true, still: false, busy: true };
  const opening = roomPage.roomFrom(null, true, options);
  assert.equal(roomClass(opening), ' in pending pin-stop');
  for (const phase of ['in', 'on']) {
    const room = { ...opening, phase, extra: ROOM };
    assert.equal(roomClass(room), ' ' + phase + ' grow pin-stop');
  }
  assert.equal(roomClass({ ...opening, extra: 0 }), ' in inside');
  assert.equal(roomClass(roomPage.roomFrom(null, true, { ...options, busy: false })), ' in pending');
});

test('only the reply that was running when the side chat reopened keeps Stop pinned', () => {
  const opening = roomPage.roomFrom(null, true, { width: 1000, grows: true, still: false, busy: true });
  const landed = { ...opening, phase: 'on', extra: ROOM, came: 3 };
  assert.equal(roomClass(opening), ' in pending pin-stop');
  assert.equal(roomPage.roomForReply(landed, true), landed);
  assert.equal(roomClass(landed), ' on grow pin-stop');

  const idle = roomPage.roomForReply(landed, false);
  assert.deepEqual(idle, { phase: 'on', base: 1000, extra: ROOM, came: 3 });
  assert.equal(roomClass(idle), ' on grow');
  const nextReply = roomPage.roomForReply(idle, true);
  assert.equal(nextReply, idle);
  assert.equal(roomClass(nextReply), ' on grow');
});

test('a reply ending during opening leaves Stop in place until the move lands', () => {
  const opening = roomPage.roomFrom(null, true, { width: 1000, grows: true, still: false, busy: true });
  const growing = { ...opening, extra: ROOM, came: 4 };
  assert.equal(roomPage.roomForReply(opening, false), opening);
  assert.equal(roomPage.roomForReply(growing, false), growing);
  const idle = roomPage.roomForReply({ ...growing, phase: 'on' }, false);
  assert.deepEqual(idle, { phase: 'on', base: 1000, extra: ROOM, came: 4 });
  assert.equal(roomClass(roomPage.roomForReply(idle, true)), ' on grow');
});

// 助手开关时网页不变形: the first commit that sees the chat open or close lays the page out as the change starts from,
// not in a state the change never passes through (the browser's page is a native view, and it hears every one).
test('the first look after the chat opens or closes is where the change starts from', () => {
  const { roomFrom } = roomPage;
  assert.equal(typeof roomFrom, 'function');
  const W = 1440;
  const layout = (room, sideOpen) => panesFor({ windowWidth: widthFor({ windowWidth: W, room, sideOpen, hopeful: true }), browserOpen: true, browserDocked: false, chatOpen: sideOpen, chatForm: 'side' });
  const closed = layout(null, false);
  // Opening: the card is in its place with no width yet, so the page keeps the place it had.
  const opening = roomFrom(null, true, { width: W, grows: true, still: false });
  assert.deepEqual(opening, { phase: 'in', extra: null, base: W, came: 0 });
  assert.equal(roomClass(opening), ' in pending');
  assert.equal(layout(opening, true).width, closed.width);
  // Opened again on its way out: the window is partly out there still.
  assert.deepEqual(roomFrom({ phase: 'out', extra: ROOM, base: W, came: 2 }, true, { width: W + 100, grows: true, still: false }), { phase: 'in', extra: null, base: W, came: 2 });
  // Already open when the window loaded, or with motion reduced: the same start, the window answers at once.
  assert.deepEqual(roomFrom(null, true, { width: W, grows: true, still: true }), opening);
  // Closing a grown window: the chat stays in its place, which follows the window back.
  const open = { phase: 'on', extra: ROOM, base: W, came: 1 };
  const closing = roomFrom(open, false, { width: W + ROOM, grows: true, still: false });
  assert.deepEqual(closing, { phase: 'out', extra: ROOM, base: W, came: 1 });
  const leaving = layout(closing, false);
  assert.deepEqual([leaving.width, leaving.room], [closed.width, closed.room]);
  // Closing inside the window: the chat stays to go back the way it came; with nothing to animate it is gone at once.
  const inside = { phase: 'on', extra: 0, came: 1 };
  assert.deepEqual(roomFrom(inside, false, { width: W, grows: true, still: false }), { phase: 'out', extra: 0, came: 1 });
  assert.deepEqual(roomFrom(inside, false, { width: W, grows: false, still: false }), { phase: 'out', extra: 0, came: 1 });
  assert.equal(roomFrom(inside, false, { width: W, grows: true, still: true }), null);
  // Closed before it ever had a room: nothing.
  assert.equal(roomFrom(null, false, { width: W, grows: true, still: false }), null);
});

// 出现: coming into view the gramophone's horn swells once and lets one note go, whatever the assistant is doing.
test('the greeting is one swell of the horn and one note, then rest', () => {
  const FRAME = 1 / 60;
  const horn = createHorn();
  horn.greet();
  const grows = [];
  let notes = 0, last = null;
  for (let i = 0; i < 60; i += 1) { last = horn.step(FRAME, 'idle'); notes += last.notes; if (grows[grows.length - 1] !== last.grow) grows.push(last.grow); }
  assert.deepEqual(grows, [-1, 1, 2, 1, 0]);
  assert.equal(notes, 1);
  assert.deepEqual([last.grow, last.moving], [0, false]);
  // Not greeted: at rest nothing moves.
  assert.equal(createHorn().step(FRAME, 'idle').moving, false);
});
