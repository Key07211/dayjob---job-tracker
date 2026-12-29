// 助手的位置: the assistant's side chat gets room of its own. When it opens, the window grows to the right by the
// chat's width, so the page keeps the width it had; when it closes, the window goes back. At the screen's right edge
// the window moves left as it grows, and moves back when it shrinks. Where there is no room at all (a maximized or
// full-screen window, a window as wide as the screen) nothing here moves, and the page makes room inside the window
// as it always did (src/dayjob/assistant/room.js).
//
// Electron animates a window's bounds only on macOS, so the window is moved here, a step at a time.

// The side chat's 360 and the 8 between it and the page (panes.js ASSISTANT_WIDTH, frame.css --bezel).
const ROOM = 368;
// On the app's beat (96 a minute): two sixteenths to open; to close, the chat's contents go first (half a sixteenth)
// and the window follows in a sixteenth and a half.
const OPEN_MS = 312;
const CLOSE_MS = 234;
const CLOSE_WAIT = 78;
const STEP_MS = 12;
// How long after the window has stopped the strip it uncovered keeps the chat's colour (see tint below).
const TINT_KEEP = 120;

// A CSS cubic-bezier(x1, y1, x2, y2), as a function of time 0..1.
function bezier(x1, y1, x2, y2) {
  const at = (a, b, t) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let low = 0, high = 1, t = x;
    for (let i = 0; i < 24; i += 1) {
      const here = at(x1, x2, t);
      if (Math.abs(here - x) < 1e-5) break;
      if (here < x) low = t; else high = t;
      t = (low + high) / 2;
    }
    return at(y1, y2, t);
  };
}
const EASE_OUT = bezier(0.2, 0.8, 0.2, 1);
const EASE_IN_OUT = bezier(0.4, 0, 0.2, 1);

// Where the window goes to make the room. bounds: the window; area: the part of its screen windows may use.
// Nothing (null) when the window does not lie inside that area, or when it cannot take the whole room: half a chat
// is no use, so it is all or nothing.
function planOpen({ bounds, area, want = ROOM, blocked = false }) {
  if (blocked || !bounds || !area) return null;
  const right = area.x + area.width - (bounds.x + bounds.width);
  const left = bounds.x - area.x;
  if (right < 0 || left < 0) return null;
  const shift = Math.max(0, want - right);
  if (shift > left) return null;
  return { extra: want, shift, to: { x: bounds.x - shift, width: bounds.width + want } };
}

// The way back. The window moves right again only if it still stands where the opening left it: one the user has
// moved since stays where they put it. Nothing when it cannot give the whole room back (the user made it narrow).
function planClose({ bounds, room, minWidth = 0, blocked = false }) {
  if (blocked || !bounds || !room) return null;
  if (bounds.width - room.extra < minWidth) return null;
  const back = bounds.x === room.x ? room.shift : 0;
  return { extra: room.extra, to: { x: bounds.x + back, width: bounds.width - room.extra } };
}

// A Windows overlay frame can report two extra DIPs in getBounds() at
// fractional DPI. Feeding those back into setBounds grows the page each turn.
// Use the same content coordinates as the renderer for both halves.
function roomBounds(window) {
  return process.platform === 'win32' && window.getContentBounds ? window.getContentBounds() : window.getBounds();
}
function placeRoom(window, rect) {
  if (process.platform === 'win32' && window.setContentBounds) window.setContentBounds(rect);
  else window.setBounds(rect);
}

// One window's room. win(): the BrowserWindow or null; areaOf(bounds): its screen's work area. The window's least
// width is asked of the window itself each time.
//
// tint(color | null): a window that grows is always a frame or two ahead of the page drawn in it, and the strip it
// has uncovered shows the window's own colour until the page catches up. That colour is the frame's, so the frame
// seemed to shoot out to the right ahead of the chat. While the window grows, the strip is given the chat card's
// colour instead (the page says which), so what comes out is the card; null gives the window its own colour back.
// moved('start' | 'step' | 'end'): the window is about to move, has just taken a step, or has stopped.
//   set(open, { instant }) gives back { extra, delta, ms }:
//     extra  how much wider the window is with the chat open (0: the window does not move, make room inside it)
//     delta  how much of that is still to come (opening) or to go (closing)
//     ms     how long the move takes from now
//     base   when reversing a close, the original width before the room opened
function createAssistantRoom({ win, areaOf, tint = () => {}, moved = () => {}, timers = { setInterval, clearInterval, setTimeout, clearTimeout }, now = () => Date.now() }) {
  let room = null;      // { extra, shift, x, open: { x, width }, closed: { x, width }, state: 'opening' | 'open' | 'closing' }
  let owed = 0;         // closed while the window was maximized: it gives the room back when it is a normal window again
  let move = null;      // { wait, tick }
  let tinted = null;    // the timer that takes the chat's colour off the window again

  const alive = () => { const window = win(); return window && !window.isDestroyed() ? window : null; };
  const least = window => Number(window.getMinimumSize?.()[0]) || 0;
  const blocked = window => window.isMaximized() || window.isFullScreen() || (typeof window.isMinimized === 'function' && window.isMinimized());
  const stop = () => {
    if (!move) return;
    timers.clearTimeout(move.wait);
    timers.clearInterval(move.tick);
    const began = move.began;
    move = null;
    if (began) moved('end');
  };
  function go(window, to, { ms, wait = 0, ease, done }) {
    stop();
    const start = () => {
      if (!alive()) { stop(); return; }
      const from = roomBounds(window);
      const place = k => ({ x: Math.round(from.x + (to.x - from.x) * k), y: from.y, width: Math.round(from.width + (to.width - from.width) * k), height: from.height });
      // Each step is told (moved), so what stands at the window's edge moves with it in the same step.
      const step = bounds => { placeRoom(window, bounds); moved('step'); };
      const finish = () => { if (alive()) step(place(1)); stop(); done(); };
      move.began = true;
      moved('start');
      if (ms <= 0) { finish(); return; }
      const began = now();
      move.tick = timers.setInterval(() => {
        if (!alive()) { stop(); return; }
        const at = Math.min(1, (now() - began) / ms);
        if (at >= 1) finish(); else step(place(ease(at)));
      }, STEP_MS);
    };
    move = { wait: null, tick: null };
    if (wait > 0 && ms > 0) move.wait = timers.setTimeout(start, wait); else start();
  }

  const untint = () => { timers.clearTimeout(tinted); tinted = null; tint(null); };
  // Out to its full width: the strip keeps the chat's colour until the page has surely caught up.
  function out(window, ms, color) {
    timers.clearTimeout(tinted);
    tinted = null;
    if (ms > 0 && color) tint(color);
    go(window, room.open, { ms, ease: EASE_OUT, done: () => {
      if (room) room.state = 'open';
      if (ms > 0 && color) tinted = timers.setTimeout(untint, TINT_KEEP);
    } });
  }

  function open({ instant = false, color = '' } = {}) {
    const window = alive();
    if (!window) return { extra: 0, delta: 0, ms: 0 };
    const bounds = roomBounds(window);
    if (room && room.state !== 'closing') return { extra: room.extra, delta: Math.max(0, room.open.width - bounds.width), ms: 0 };
    const ms = instant ? 0 : OPEN_MS;
    if (room) {
      // Asked for again while it was going away: back out to where it was.
      room.state = 'opening';
      const delta = Math.max(0, room.open.width - bounds.width);
      out(window, ms, color);
      return { extra: room.extra, delta, ms, base: room.open.width - room.extra };
    }
    const plan = planOpen({ bounds, area: areaOf(bounds), blocked: blocked(window) });
    if (!plan) return { extra: 0, delta: 0, ms: 0 };
    owed = 0;
    room = { extra: plan.extra, shift: plan.shift, x: plan.to.x, open: plan.to, closed: { x: bounds.x, width: bounds.width }, state: 'opening' };
    out(window, ms, color);
    return { extra: plan.extra, delta: plan.extra, ms };
  }

  function close({ instant = false } = {}) {
    const window = alive();
    if (!window || !room) return { extra: 0, delta: 0, ms: 0 };
    if (room.state === 'closing') return { extra: room.extra, delta: 0, ms: 0 };
    const bounds = roomBounds(window);
    // A window that shrinks uncovers nothing: it has its own colour again at once.
    if (tinted !== null || room.state === 'opening') untint();
    if (blocked(window)) {
      stop();
      owed = room.extra;
      room = null;
      return { extra: 0, delta: 0, ms: 0 };
    }
    // Closed while still on its way out: back to where it started. Otherwise from where the window stands now.
    const to = room.state === 'opening' ? room.closed : planClose({ bounds, room, minWidth: least(window) })?.to;
    if (!to) { stop(); room = null; return { extra: 0, delta: 0, ms: 0 }; }
    const { extra } = room;
    room.state = 'closing';
    const ms = instant ? 0 : CLOSE_MS, wait = instant ? 0 : CLOSE_WAIT;
    go(window, to, { ms, wait, ease: EASE_IN_OUT, done: () => { room = null; } });
    return { extra, delta: Math.max(0, bounds.width - to.width), ms: ms + wait };
  }

  return {
    set: (wanted, options) => (wanted ? open(options) : close(options)),
    // The window is a normal one again (it was maximized or full screen when the chat closed).
    restored() {
      const window = alive();
      if (!window || !owed || room || blocked(window)) return;
      const bounds = roomBounds(window);
      const give = owed;
      owed = 0;
      if (bounds.width - give >= least(window)) placeRoom(window, { ...bounds, width: bounds.width - give });
    },
    state: () => (room ? { extra: room.extra, shift: room.shift, state: room.state } : null),
  };
}

module.exports = { roomBounds, placeRoom, ROOM, OPEN_MS, CLOSE_MS, CLOSE_WAIT, TINT_KEEP, bezier, planOpen, planClose, createAssistantRoom };
