import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_WIDTH, PANE_MIN, PANE_SHOWN, SIDEBAR, SIDE_MIN_WINDOW, VIEW_MIN, panesFor, paneLimits } from '../src/dayjob/panes.js';

// The browser is a page of its own: chosen in the sidebar it has the page's place, as large as the page
// (browserFolded: the page is on show instead, and the browser works unseen). Only put at the side by the user
// (browserDocked, the "切出" button) does it stand beside the page. From left to right then: the sidebar, the
// page, the assistant's side chat, the browser. What the page keeps is the window less the sidebar, the side chat
// and the browser.
const pageWidth = (windowWidth, panes) => windowWidth - SIDEBAR - panes.beside - (panes.wide ? Infinity : panes.width);
const WIDTHS = [700, 960, SIDE_MIN_WINDOW - 1, SIDE_MIN_WINDOW, 1280, 1440, 1920, 2560];

test('the browser is a page of its own: chosen it has the whole page, at any width of window', () => {
  for (const windowWidth of WIDTHS) {
    const chosen = panesFor({ windowWidth, browserOpen: true });
    assert.deepEqual([chosen.wide, chosen.pageHidden, chosen.docked, chosen.folded, chosen.tight], [true, true, false, false, true], `chosen at ${windowWidth}`);
    assert.equal(chosen.beside, 0);
    // Another page chosen: the page is on show and the browser works unseen. Nothing of it stands at the side.
    const page = panesFor({ windowWidth, browserOpen: true, browserFolded: true });
    assert.deepEqual([page.wide, page.pageHidden, page.docked, page.folded, page.tight], [false, false, false, true, true], `the page at ${windowWidth}`);
  }
  // It can be put at the side where the window holds both.
  assert.equal(panesFor({ windowWidth: SIDE_MIN_WINDOW, browserOpen: true }).canSide, true);
  assert.equal(panesFor({ windowWidth: SIDE_MIN_WINDOW - 1, browserOpen: true }).canSide, false);
});

test('never at the side unless the user put it there', () => {
  for (const windowWidth of WIDTHS) {
    for (const chatOpen of [false, true]) {
      for (const chatForm of ['side', 'full']) {
        for (const browserFolded of [false, true]) {
          const panes = panesFor({ windowWidth, browserOpen: true, browserFolded, chatOpen, chatForm, paneWidth: 500 });
          assert.equal(panes.docked, false, `at ${windowWidth}, chat ${chatOpen} ${chatForm}, folded ${browserFolded}`);
          // On show it has the page's place; out of sight it has none.
          assert.equal(panes.wide, !browserFolded);
          assert.equal(panes.folded, browserFolded);
        }
      }
    }
  }
  // Without a browser (the web version) there is nothing to place.
  const web = panesFor({ windowWidth: 1440, browserDocked: true, browserFolded: true });
  assert.deepEqual([web.docked, web.wide, web.folded, web.tight, web.pageHidden], [false, false, false, false, false]);
});

test('the assistant\'s side chat stands at the right of the browser page as of any page', () => {
  for (const windowWidth of WIDTHS) {
    const chosen = panesFor({ windowWidth, browserOpen: true, chatOpen: true });
    assert.deepEqual([chosen.assistantOpen, chosen.assistantFull, chosen.beside, chosen.wide, chosen.docked], [true, false, ASSISTANT_WIDTH, true, false], `chosen at ${windowWidth}`);
    const page = panesFor({ windowWidth, browserOpen: true, browserFolded: true, chatOpen: true });
    assert.deepEqual([page.assistantOpen, page.beside, page.wide, page.folded, page.pageHidden], [true, ASSISTANT_WIDTH, false, true, false], `the page at ${windowWidth}`);
  }
});

test('put at the side, the browser stands beside the page', () => {
  const alone = panesFor({ windowWidth: 1440, browserOpen: true, browserDocked: true });
  assert.deepEqual([alone.docked, alone.beside, alone.wide, alone.pageHidden, alone.canSide, alone.tight, alone.folded], [true, 0, false, false, true, false, false]);
  // Until it is dragged it takes the larger of its share and the width pages still read well at, as far as the page can spare.
  assert.equal(alone.width, 1440 - SIDEBAR - VIEW_MIN);
  assert.equal(panesFor({ windowWidth: 1840, browserOpen: true, browserDocked: true }).width, Math.round((1840 - SIDEBAR) * 0.58));
  assert.equal(panesFor({ windowWidth: 1840, browserOpen: true, browserDocked: true, chatOpen: true }).width, PANE_SHOWN);
  // Dragged, it keeps the width it was given, between the narrowest it works at and what the page needs.
  assert.equal(panesFor({ windowWidth: 1440, browserOpen: true, browserDocked: true, paneWidth: 500 }).width, 500);
  assert.equal(panesFor({ windowWidth: 1440, browserOpen: true, browserDocked: true, paneWidth: 100 }).width, PANE_MIN);
  assert.equal(panesFor({ windowWidth: 1440, browserOpen: true, browserDocked: true, paneWidth: 5000 }).width, 1440 - SIDEBAR - VIEW_MIN);
  // Going to another page leaves it there: at the side nothing is folded.
  for (const chatOpen of [false, true]) {
    const other = panesFor({ windowWidth: 1440, browserOpen: true, browserDocked: true, browserFolded: true, chatOpen });
    assert.deepEqual([other.docked, other.tight, other.folded, other.wide, other.pageHidden], [true, false, false, false, false], `chat ${chatOpen}`);
  }
});

test('at the side in a window too narrow for both, the browser is a page again', () => {
  assert.deepEqual([panesFor({ windowWidth: SIDE_MIN_WINDOW, browserOpen: true, browserDocked: true }).docked, panesFor({ windowWidth: SIDE_MIN_WINDOW, browserOpen: true, browserDocked: true }).tight], [true, false]);
  // Chosen in the sidebar it has the page's place; otherwise the page is on show and the browser works unseen.
  const small = panesFor({ windowWidth: SIDE_MIN_WINDOW - 1, browserOpen: true, browserDocked: true });
  assert.deepEqual([small.docked, small.tight, small.folded, small.wide, small.pageHidden], [false, true, false, true, true]);
  const page = panesFor({ windowWidth: SIDE_MIN_WINDOW - 1, browserOpen: true, browserDocked: true, browserFolded: true });
  assert.deepEqual([page.docked, page.tight, page.folded, page.wide, page.pageHidden], [false, true, true, false, false]);
});

test('at the side with the side chat open, the page, the side chat and the browser stand side by side while the page keeps its least width', () => {
  for (const windowWidth of [1920, 1600, 1440, SIDE_MIN_WINDOW + ASSISTANT_WIDTH]) {
    const both = panesFor({ windowWidth, browserOpen: true, browserDocked: true, chatOpen: true });
    assert.deepEqual([both.assistantOpen, both.assistantFull, both.beside, both.docked, both.wide, both.pageHidden], [true, false, ASSISTANT_WIDTH, true, false, false], `at ${windowWidth}`);
    assert.ok(both.width >= PANE_MIN, `the browser is wide enough at ${windowWidth}`);
    assert.ok(pageWidth(windowWidth, both) >= VIEW_MIN, `the page keeps its least width at ${windowWidth}`);
    // However far the divider is dragged, the page keeps it.
    const dragged = panesFor({ windowWidth, browserOpen: true, browserDocked: true, chatOpen: true, paneWidth: 5000 });
    assert.ok(pageWidth(windowWidth, dragged) >= VIEW_MIN, `dragged at ${windowWidth}`);
  }
  // Not room for all three. With the page on show the browser is out of sight and the page and the side chat
  // stay; chosen in the sidebar the browser takes the page's place, and the side chat stays open.
  for (const windowWidth of [SIDE_MIN_WINDOW + ASSISTANT_WIDTH - 1, 1280, 1100, 960]) {
    const page = panesFor({ windowWidth, browserOpen: true, browserDocked: true, browserFolded: true, chatOpen: true });
    assert.deepEqual([page.assistantOpen, page.beside, page.docked, page.tight, page.folded, page.wide, page.pageHidden], [true, ASSISTANT_WIDTH, false, true, true, false, false], `the page at ${windowWidth}`);
    assert.ok(windowWidth - SIDEBAR - page.beside >= VIEW_MIN, `the page has room at ${windowWidth}`);
    const chosen = panesFor({ windowWidth, browserOpen: true, browserDocked: true, chatOpen: true });
    assert.deepEqual([chosen.assistantOpen, chosen.beside, chosen.canSide, chosen.docked, chosen.folded, chosen.wide, chosen.pageHidden], [true, ASSISTANT_WIDTH, false, false, false, true, true], `chosen at ${windowWidth}`);
  }
});

test('the side chat alone takes its column and nothing else', () => {
  const chat = panesFor({ windowWidth: 960, chatOpen: true });
  assert.deepEqual([chat.assistantOpen, chat.beside, chat.wide, chat.pageHidden], [true, ASSISTANT_WIDTH, false, false]);
  const closed = panesFor({ windowWidth: 960 });
  assert.deepEqual([closed.assistantOpen, closed.beside, closed.pageHidden], [false, 0, false]);
});

test('the full-page chat stands where the page does, and goes to the side when the browser takes that place', () => {
  const full = panesFor({ windowWidth: 1440, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([full.assistantFull, full.assistantOpen, full.beside, full.pageHidden], [true, false, 0, true]);
  // The browser at the side of it: the chat keeps the page's place, the browser the edge.
  const beside = panesFor({ windowWidth: 1440, browserOpen: true, browserDocked: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([beside.assistantFull, beside.docked, beside.wide, beside.beside], [true, true, false, 0]);
  assert.ok(1440 - SIDEBAR - beside.width >= VIEW_MIN);
  // The browser chosen as a page, or at the side of a window too narrow for both: the chat is the side chat.
  const chosen = panesFor({ windowWidth: 1440, browserOpen: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([chosen.assistantFull, chosen.assistantOpen, chosen.beside, chosen.wide], [false, true, ASSISTANT_WIDTH, true]);
  const narrow = panesFor({ windowWidth: 980, browserOpen: true, browserDocked: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([narrow.assistantFull, narrow.assistantOpen, narrow.wide], [false, true, true]);
  // With the browser out of sight, the full-page chat keeps the page's place.
  for (const browserDocked of [false, true]) {
    const unseen = panesFor({ windowWidth: 980, browserOpen: true, browserDocked, browserFolded: true, chatOpen: true, chatForm: 'full' });
    assert.deepEqual([unseen.assistantFull, unseen.assistantOpen, unseen.folded, unseen.wide], [true, false, true, false], `docked ${browserDocked}`);
  }
});

test('the browser on show is never out of sight for want of room: it has the page\'s place instead', () => {
  for (const windowWidth of WIDTHS) {
    for (const chatOpen of [false, true]) {
      for (const browserDocked of [false, true]) {
        const shown = panesFor({ windowWidth, browserOpen: true, browserDocked, browserFolded: false, chatOpen });
        assert.equal(shown.folded, false, `at ${windowWidth}, chat ${chatOpen}, docked ${browserDocked}`);
        assert.ok(shown.wide !== shown.docked, `at ${windowWidth}, chat ${chatOpen}, docked ${browserDocked}: in the page's place or at the side, never both`);
        if (shown.docked) assert.ok(shown.canSide && shown.width >= PANE_MIN && pageWidth(windowWidth, shown) >= VIEW_MIN);
        // Asked for the page, the browser is out of sight exactly where the two share one place.
        const page = panesFor({ windowWidth, browserOpen: true, browserDocked, browserFolded: true, chatOpen });
        assert.equal(page.folded, page.tight, `the page at ${windowWidth}, chat ${chatOpen}, docked ${browserDocked}`);
        assert.equal(page.folded, !page.docked);
        assert.equal(page.pageHidden && !page.assistantFull, false);
      }
    }
  }
});

test('paneLimits never lets the browser under its least width', () => {
  assert.deepEqual(paneLimits(1440), [PANE_MIN, 1440 - SIDEBAR - VIEW_MIN]);
  assert.deepEqual(paneLimits(700), [PANE_MIN, PANE_MIN]);
});
