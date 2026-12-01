import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ASSISTANT_WIDTH } from '../panes.js';
import { reducedMotion } from '../groove/sound.js';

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
  return ` ${room.phase} ${how}`;
}

const bridge = () => (typeof window !== 'undefined' && window.dayjobDesktop?.assistantRoom) || null;
export const canGrow = () => Boolean(bridge());

// sideOpen: the side chat is open. measured(): called when the window has stopped moving, to read its width again.
// Gives back the room (null without one) and whether the window is being moved for it right now (a ref: window
// resizes during the move are the room's own and are not the page's business).
export function useAssistantRoom(sideOpen, measured) {
  const [room, setRoom] = useState(null);
  const moving = useRef(false);
  const state = useRef({ was: false, first: true, turn: 0, came: 0, timer: 0, room: null });
  const settle = useRef(measured);
  settle.current = measured;
  state.current.room = room;
  moving.current = Boolean(room && room.extra !== 0 && room.phase !== 'on');

  useLayoutEffect(() => {
    const s = state.current;
    const first = s.first;
    s.first = false;
    if (sideOpen === s.was) return;
    s.was = sideOpen;
    const turn = s.turn += 1;
    clearTimeout(s.timer);
    // Nothing is animated for a chat that was open already when the window loaded, or with motion reduced.
    const still = first || reducedMotion();
    const ask = bridge();
    const mine = () => state.current.turn === turn;
    const rest = (next, ms) => {
      const land = () => { if (!mine()) return; setRoom(next); settle.current?.(); };
      if (ms > 0) s.timer = setTimeout(land, ms); else land();
    };
    const before = s.room;

    if (sideOpen) {
      const came = still ? 0 : s.came += 1;
      // A room that was on its way out keeps its base: the window is still partly out there.
      const base = before && before.extra ? before.base : window.innerWidth;
      const inside = () => { if (still) rest({ phase: 'on', extra: 0, came }, 0); else { setRoom({ phase: 'in', extra: 0, came }); rest({ phase: 'on', extra: 0, came }, OPEN_MS); } };
      if (!ask) { inside(); return; }
      setRoom({ phase: 'in', extra: null, base, came });
      ask(true, { instant: still }).then(reply => {
        if (!mine()) return;
        const extra = Number(reply?.extra) || 0;
        if (!(extra > 0)) { inside(); return; }
        const grown = { extra, base: window.innerWidth + (Number(reply.delta) || 0) - extra, came };
        if (reply.ms > 0) { setRoom({ phase: 'in', ...grown }); rest({ phase: 'on', ...grown }, reply.ms + SETTLE_MS); } else rest({ phase: 'on', ...grown }, 0);
      }).catch(() => { if (mine()) inside(); });
      return;
    }

    if (!before) return;
    const inside = () => { if (still) rest(null, 0); else { setRoom({ phase: 'out', extra: 0, came: before.came }); rest(null, CLOSE_WAIT + CLOSE_MS); } };
    if (!ask || before.extra === 0) { if (ask) ask(false, { instant: still }).catch(() => {}); inside(); return; }
    const base = before.phase === 'on' ? window.innerWidth - (before.extra || 0) : before.base;
    setRoom({ phase: 'out', extra: before.extra, base, came: before.came });
    ask(false, { instant: still }).then(reply => {
      if (!mine()) return;
      const extra = Number(reply?.extra) || 0;
      // The window keeps its size (it was maximized since, or is too narrow to give the room back): close inside it.
      if (!(extra > 0)) { settle.current?.(); inside(); return; }
      const leaving = { phase: 'out', extra, base: window.innerWidth - (Number(reply.delta) || 0), came: before.came };
      if (reply.ms > 0) { setRoom(leaving); rest(null, reply.ms + SETTLE_MS); } else rest(null, 0);
    }).catch(() => { if (mine()) inside(); });
  }, [sideOpen]);
  useEffect(() => () => { clearTimeout(state.current.timer); }, []);

  return { room, moving };
}
