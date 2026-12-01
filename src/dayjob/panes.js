// The browser is a page of its own: chosen in the sidebar it stands where any page does, as large as the page. Only
// when the user puts it at the side (its "切出" button) does it stand beside the page, at the right of the window.
// The assistant's side chat opens at the right as ever. From left to right: the sidebar, the page (or the browser in
// its place), the side chat, and the browser when it is at the side: then it is the one at the window's edge. This
// works out who gets how much of a window of a given width.
export const SIDEBAR = 216;
export const PANE_MIN = 420;
export const VIEW_MIN = 360;
// The side chat keeps a fixed width; the page and the browser share what is left. As a full page the chat takes
// the page's place, with the browser still at its right.
export const ASSISTANT_WIDTH = 360;
// A browser put at the side stands beside the page while this much of the window is theirs (the sidebar included,
// the side chat not). Below it there is no room for both, and the browser is a page of its own again. The browser
// is never put away: in the desktop app it is there from the start, and while another page is on show it goes on
// working unseen (the sidebar's browser key says what goes on in it).
export const SIDE_MIN_WINDOW = 1000;

// Pages in the browser are laid out 1280 wide and shown smaller in a narrower place (desktop/browser.cjs). Put at
// the side, and until the user drags it, the browser takes at least this much when the page beside it can spare it:
// pages are then shown at about 0.7, which still reads well.
export const PANE_SHOWN = 896;

// The widths the browser may be dragged to, in a window that is windowWidth wide once the side chat is taken off.
export const paneLimits = windowWidth => [PANE_MIN, Math.max(PANE_MIN, windowWidth - SIDEBAR - VIEW_MIN)];

//   windowWidth              the window's inner width
//   browserOpen              there is a browser (the desktop app)
//   browserDocked            the user put it at the side, beside the page
//   browserFolded            where the page and the browser share one place: the page is on show (true) or the
//                            browser is (false)
//   chatOpen, chatForm       the assistant is open, as 'side' or 'full'
//   paneWidth                the browser's width at the side as the user dragged it, or null
// Gives back:
//   assistantFull / assistantOpen  the chat stands where the page does / is the column at the page's right
//   beside       the width the side chat takes (0 without it)
//   room         the window's width less the side chat
//   canSide      the page and the browser fit side by side
//   docked       the browser stands at the side, beside the page
//   tight        the page and the browser share one place (the browser is a page, or there is no room at the side)
//   folded       they share one place, and the page is on show: the browser works unseen (Electron is told "tucked")
//   wide         the browser has the page's place
//   width        the browser's own width when it is at the side
//   minPane, maxPane  how narrow and how wide it can be dragged
//   pageHidden   the page is not shown: the browser or the full-page chat stands in its place
export function panesFor({ windowWidth, browserOpen = false, browserDocked = false, browserFolded = false, chatOpen = false, chatForm = 'side', paneWidth = null }) {
  // Is there room for the browser beside what is open? The side chat keeps its column; the page (or the full-page
  // chat in its place) needs the rest.
  const sideChat = Boolean(chatOpen) && chatForm !== 'full';
  const tight = browserOpen && (!browserDocked || windowWidth - (sideChat ? ASSISTANT_WIDTH : 0) < SIDE_MIN_WINDOW);
  const folded = tight && Boolean(browserFolded);
  // When the browser has the page's place (it is a page and on show, or it is at the side of a window too narrow for
  // both), a full-page chat goes to the side so it stays in sight.
  const assistantFull = chatForm === 'full' && !(browserOpen && !folded && (!browserDocked || windowWidth < SIDE_MIN_WINDOW));
  const assistantOpen = Boolean(chatOpen) && !assistantFull;
  const beside = assistantOpen ? ASSISTANT_WIDTH : 0;
  const room = windowWidth - beside;
  const canSide = room >= SIDE_MIN_WINDOW;
  const wide = browserOpen && !folded && (!browserDocked || !canSide);
  const docked = browserOpen && Boolean(browserDocked) && !tight && canSide;
  const [minPane, maxPane] = paneLimits(room);
  const width = Math.min(maxPane, Math.max(minPane, paneWidth || Math.max(Math.round((room - SIDEBAR) * 0.58), PANE_SHOWN)));
  return { assistantFull, assistantOpen, beside, room, canSide, docked, tight, folded, wide, width, minPane, maxPane, pageHidden: wide || assistantFull };
}
