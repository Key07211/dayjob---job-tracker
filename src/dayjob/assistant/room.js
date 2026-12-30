import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ASSISTANT_WIDTH } from '../panes.js';
import { reducedMotion } from '../groove/sound.js';
import { hexColor } from '../titlebar.js';

// 助手的位置: the side chat has room of its own. Opening it makes the window wider at the right (the desktop app,
// desktop/assistant-room.cjs), so the page keeps its width and the chat comes out from behind it; closing it takes
// the window back. Where the window cannot grow (maximized, no room on the screen, or not the desktop app) the chat
// opens inside the window instead and the page gives way, with the same motion.
//
// A room, while there is one:
//   phase  'in' coming out, 'on' at rest, 'out' going away
//   extra  how much wider the window is for it; 0 when the room is made inside the window; null while the window has
//          been asked and has not answered
//   base   (extra not 0) the window's inner width without the room: while the window moves, the chat's place is what
//          the window has beyond it (assistant.css), so nothing has to be worked out frame by frame
//   came   counts the arrivals that are shown: the pane plays its entrance when this changes (0: none to play)
//
// Two things keep the chat, and not the window's frame, the thing that comes out:
// - The window is asked only once the chat's card is in the page and drawn (out of sight, in a place with no width).
//   Putting the card there takes the page a moment the first time; a window that set off at once grew over an
//   empty strip in the frame's colour, and the card turned up when the move was nearly over.
// - A window that grows is always a frame or two ahead of the page drawn in it. For those frames the strip it has
//   uncovered shows what lies behind the page: the document's own ground, and behind that the window's own colour.
//   While the chat comes out both are the card's colour (the class below, and tint in desktop/assistant-room.cjs),
//   so what leads the way is the card and not a strip of the frame.
export const OPEN_MS = 312;
export const CLOSE_MS = 234;
export const CLOSE_WAIT = 78;
// Past the end of the window's own move, so its last step is in before the page is measured again.
const SETTLE_MS = 48;

// The width panesFor works with. The room is not the page's: with the window grown for the chat, the page and the
// browser are laid out as in the window without it, so nothing folds or changes size as the chat comes and goes.
//   sideOpen  the side chat is open
//   hopeful   the window can be asked to grow (the first look after the chat opened, before a room is there)
export function widthFor({ windowWidth, room = null, sideOpen = false, hopeful = false }) {
  const chat = sideOpen ? ASSISTANT_WIDTH : 0;
  if (!room) return sideOpen && hopeful ? windowWidth + chat : windowWidth;
  if (room.extra === 0) return windowWidth;
  if (room.phase === 'on') return windowWidth - room.extra + chat;
  return room.base + chat;
}

// The classes of the chat's place for a room (assistant.css).
export function roomClass(room) {
  if (!room) return '';
  const how = room.extra === null ? 'pending' : room.extra > 0 ? 'grow' : 'inside';
  return ` ${room.phase} ${how}${room.pinStop && room.extra !== 0 ? ' pin-stop' : ''}`;
}

// Keep the same placement through both the opening move and the original
// reply. Removing just the pin preserves the entrance counter and geometry.
export function roomForReply(room, sameReply) {
  if (!room?.pinStop || sameReply || room.phase !== 'on') return room;
  const { pinStop, ...settled } = room;
  return settled;
}

// The room a change of the chat starts from. It is what the first commit that sees the chat open or close lays out:
// the hook below works it out as it renders, before its effect has run, since a commit laid out in any other state
// is still seen by the native views placed over the page (the browser's page is one, BrowserView.jsx). Opening, the
// card goes into its place with no width yet (extra null: the window has been asked); closing, it stays in its place
// and goes away from there.
//   before   the room as it stands (null: none)
//   width    the window's inner width now
//   grows    the window can be asked to grow (the desktop app)
//   still    nothing is animated (a chat open already when the window loaded, or motion reduced)
export function roomFrom(before, sideOpen, { width, grows, still, busy }) {
  if (sideOpen) return { phase: 'in', extra: null, base: before && before.extra ? before.base : width, came: before?.came || 0,
    ...(busy && grows && !still ? { pinStop: true } : {}) };
  if (!before) return null;
  if (!grows || before.extra === 0) return still ? null : { phase: 'out', extra: 0, came: before.came };
  return { phase: 'out', extra: before.extra, base: before.phase === 'on' ? width - (before.extra || 0) : before.base, came: before.came };
}

const bridge = () => (typeof window !== 'undefined' && window.dayjobDesktop?.assistantRoom) || null;
export const canGrow = () => Boolean(bridge());

// Once the page has drawn what was just put in it: two frames on. A window that draws no frames (hidden, minimized)
// must not leave the chat waiting, so a short timer does as well.
const DRAWN_MS = 120;
function onceDrawn(work) {
  let done = false;
  const go = () => { if (done) return; done = true; clearTimeout(timer); work(); };
  const timer = setTimeout(go, DRAWN_MS);
  requestAnimationFrame(() => requestAnimationFrame(go));
  return () => { done = true; clearTimeout(timer); };
}
// The chat card's colour as '#RRGGBB', for the strip the growing window uncovers.
const cardColor = () => hexColor(getComputedStyle(document.documentElement).getPropertyValue('--card')) || '';
// The document's ground in the card's colour (assistant.css) while the chat comes out, and a moment longer, until
// the page has surely caught up with the window.
const COMING = 'asst-coming';
const COMING_KEEP = 120;
let comingOff = 0;
function setComing(on) {
  clearTimeout(comingOff);
  if (on) document.documentElement.classList.add(COMING);
  else comingOff = setTimeout(() => document.documentElement.classList.remove(COMING), COMING_KEEP);
}

// sideOpen: the side chat is open. measured(): called when the window has stopped moving, to read its width again.
// Gives back the room (null without one) and whether the window is being moved for it right now (a ref: window
// resizes during the move are the room's own and are not the page's business).
export function useAssistantRoom(sideOpen, measured, busy) {
  const [room, setRoom] = useState(null);
  const moving = useRef(false);
  const state = useRef({ was: false, first: true, turn: 0, came: 0, timer: 0, room: null, wait: () => {} });
  const settle = useRef(measured);
  settle.current = measured;
  state.current.room = room;
  state.current.busy = busy;
  // Rendered with the chat just opened or closed, before the effect below has run: the room it starts from.
  const shown = sideOpen === state.current.was ? room
    : roomFrom(room, sideOpen, { width: window.innerWidth, grows: Boolean(bridge()), still: state.current.first || reducedMotion(), busy });
  moving.current = Boolean(shown && shown.extra !== 0 && shown.phase !== 'on');

  useLayoutEffect(() => {
    const s = state.current;
    const first = s.first;
    s.first = false;
    if (sideOpen === s.was) return;
    s.was = sideOpen;
    const turn = s.turn += 1;
    clearTimeout(s.timer);
    s.wait();
    s.wait = () => {};
    // Nothing is animated for a chat that was open already when the window loaded, or with motion reduced.
    const still = first || reducedMotion();
    const ask = bridge();
    const mine = () => state.current.turn === turn;
    const rest = (next, ms) => {
      const land = () => { if (!mine()) return; setRoom(next); settle.current?.(); };
      if (ms > 0) s.timer = setTimeout(land, ms); else land();
    };
    const before = s.room;

    const from = roomFrom(before, sideOpen, { width: window.innerWidth, grows: Boolean(ask), still, busy: s.busy });

    if (sideOpen) {
      // The entrance is counted when the move starts, so what is on the card rises in step with it.
      const arrive = () => (still ? 0 : s.came += 1);
      const inside = () => {
        const came = arrive();
        if (still) rest({ phase: 'on', extra: 0, came }, 0); else { setRoom({ phase: 'in', extra: 0, came }); rest({ phase: 'on', extra: 0, came }, OPEN_MS); }
      };
      const start = () => {
        if (!mine()) return;
        if (!ask) { inside(); return; }
        ask(true, { instant: still, color: cardColor() }).then(reply => {
          if (!mine()) return;
          const extra = Number(reply?.extra) || 0;
          if (!(extra > 0)) { inside(); return; }
          // A reversed close can leave innerWidth several resize events
          // behind the native window. Keep the original page edge instead.
          const base = reply.base ?? (reply.ms > 0 ? from.base : window.innerWidth + (Number(reply.delta) || 0) - extra);
          const grown = { extra, base, came: arrive(), pinStop: from.pinStop };
          if (reply.ms > 0) { setRoom({ phase: 'in', ...grown }); rest({ phase: 'on', ...grown }, reply.ms + SETTLE_MS); } else rest({ phase: 'on', ...grown }, 0);
        }).catch(() => { if (mine()) inside(); });
      };
      // A running reply already has a live Stop control. Start making room
      // for it at commit, without waiting two frames for the decorative entrance.
      setRoom(from);
      if (still || s.busy) start(); else s.wait = onceDrawn(start);
      return;
    }

    if (!before) return;
    const inside = () => { if (still) rest(null, 0); else { setRoom({ phase: 'out', extra: 0, came: before.came }); rest(null, CLOSE_WAIT + CLOSE_MS); } };
    if (!ask || before.extra === 0) { if (ask) ask(false, { instant: still }).catch(() => {}); inside(); return; }
    setRoom(from);
    ask(false, { instant: still }).then(reply => {
      if (!mine()) return;
      const extra = Number(reply?.extra) || 0;
      // The window keeps its size (it was maximized since, or is too narrow to give the room back): close inside it.
      if (!(extra > 0)) { settle.current?.(); inside(); return; }
      const leaving = { phase: 'out', extra, base: window.innerWidth - (Number(reply.delta) || 0), came: before.came };
      if (reply.ms > 0) { setRoom(leaving); rest(null, reply.ms + SETTLE_MS); } else rest(null, 0);
    }).catch(() => { if (mine()) inside(); });
  }, [sideOpen]);

  useLayoutEffect(() => {
    if (!sideOpen || !room?.pinStop) return;
    const s = state.current;
    // Remember an idle interval even if the next reply begins before landing.
    if (!busy) s.replyEndedAt = s.turn;
    const next = roomForReply(room, s.replyEndedAt !== s.turn);
    if (next !== room) setRoom(next);
  }, [sideOpen, room, busy]);

  useEffect(() => () => { clearTimeout(state.current.timer); state.current.wait(); }, []);
  const coming = Boolean(shown && shown.phase === 'in' && shown.extra !== 0);
  useLayoutEffect(() => {
    if (!coming) return undefined;
    setComing(true);
    return () => setComing(false);
  }, [coming]);

  return { room: shown, moving };
}
