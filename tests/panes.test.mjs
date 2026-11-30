import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_WIDTH, PANE_MIN, PANE_SHOWN, SIDEBAR, SIDE_MIN_WINDOW, VIEW_MIN, panesFor, paneLimits } from '../src/dayjob/panes.js';

// From left to right: the sidebar, the page, the assistant's side chat, the browser. What the page keeps is the
// window less the sidebar, the side chat and the browser. In the desktop app the browser is always there
// (browserOpen); without room for both, the page and the browser share one place (browserFolded: the page has it).
const pageWidth = (windowWidth, panes) => windowWidth - SIDEBAR - panes.beside - (panes.wide ? Infinity : panes.width);

test('the browser alone stands beside the page', () => {
  const alone = panesFor({ windowWidth: 1440, browserOpen: true });
  assert.deepEqual([alone.beside, alone.wide, alone.pageHidden, alone.canSide], [0, false, false, true]);
  // Until it is dragged it takes the larger of its share and the width pages still read well at, as far as the page can spare.
  assert.equal(alone.width, 1440 - SIDEBAR - VIEW_MIN);
  assert.equal(panesFor({ windowWidth: 1840, browserOpen: true }).width, Math.round((1840 - SIDEBAR) * 0.58));
  assert.equal(panesFor({ windowWidth: 1840, browserOpen: true, chatOpen: true }).width, PANE_SHOWN);
  // Dragged, it keeps the width it was given, between the narrowest it works at and what the page needs.
  assert.equal(panesFor({ windowWidth: 1440, browserOpen: true, paneWidth: 500 }).width, 500);
  assert.equal(panesFor({ windowWidth: 1440, browserOpen: true, paneWidth: 100 }).width, PANE_MIN);
  assert.equal(panesFor({ windowWidth: 1440, browserOpen: true, paneWidth: 5000 }).width, 1440 - SIDEBAR - VIEW_MIN);
  // Asked to take the page's place, it does.
  const filling = panesFor({ windowWidth: 1440, browserOpen: true, browserWide: true });
  assert.deepEqual([filling.wide, filling.pageHidden], [true, true]);
  // Under the narrowest window that holds both there is no room beside the page: chosen in the sidebar the browser
  // has the page's place; otherwise the page is on show and the browser works unseen (no bar is left of it).
  assert.deepEqual([panesFor({ windowWidth: SIDE_MIN_WINDOW, browserOpen: true }).wide, panesFor({ windowWidth: SIDE_MIN_WINDOW, browserOpen: true }).tight], [false, false]);
  const small = panesFor({ windowWidth: SIDE_MIN_WINDOW - 1, browserOpen: true });
  assert.deepEqual([small.tight, small.folded, small.wide, small.pageHidden], [true, false, true, true]);
  const bar = panesFor({ windowWidth: SIDE_MIN_WINDOW - 1, browserOpen: true, browserFolded: true });
  assert.deepEqual([bar.tight, bar.folded, bar.wide, bar.pageHidden], [true, true, false, false]);
});

test('the page and the browser share one place only for want of room: in a window wide enough they stand side by side again', () => {
  for (const chatOpen of [false, true]) {
    const roomy = panesFor({ windowWidth: 1440, browserOpen: true, browserFolded: true, chatOpen });
    assert.deepEqual([roomy.tight, roomy.folded, roomy.wide, roomy.pageHidden], [false, false, false, false], `chat ${chatOpen}`);
  }
  // Without a browser (the web version) nothing is folded.
  assert.equal(panesFor({ windowWidth: 960, browserFolded: true }).folded, false);
});

test('with both open the page, the side chat and the browser stand side by side while the page keeps its least width', () => {
  for (const windowWidth of [1920, 1600, 1440, SIDE_MIN_WINDOW + ASSISTANT_WIDTH]) {
    const both = panesFor({ windowWidth, browserOpen: true, chatOpen: true });
    assert.deepEqual([both.assistantOpen, both.assistantFull, both.beside, both.wide, both.pageHidden], [true, false, ASSISTANT_WIDTH, false, false], `at ${windowWidth}`);
    assert.ok(both.width >= PANE_MIN, `the browser is wide enough at ${windowWidth}`);
    assert.ok(pageWidth(windowWidth, both) >= VIEW_MIN, `the page keeps its least width at ${windowWidth}`);
    // However far the divider is dragged, the page keeps it.
    const dragged = panesFor({ windowWidth, browserOpen: true, chatOpen: true, paneWidth: 5000 });
    assert.ok(pageWidth(windowWidth, dragged) >= VIEW_MIN, `dragged at ${windowWidth}`);
  }
  // Not room for all three. With the page on show the browser is out of sight and the page and the side chat
  // stay; chosen in the sidebar the browser takes the page's place, and the side chat is still at its left.
  for (const windowWidth of [SIDE_MIN_WINDOW + ASSISTANT_WIDTH - 1, 1280, 1100, 960]) {
    const bar = panesFor({ windowWidth, browserOpen: true, browserFolded: true, chatOpen: true });
    assert.deepEqual([bar.assistantOpen, bar.beside, bar.tight, bar.folded, bar.wide, bar.pageHidden], [true, ASSISTANT_WIDTH, true, true, false, false], `the bar at ${windowWidth}`);
    // No bar takes any of it: the page keeps the window less the sidebar and the side chat.
    assert.ok(windowWidth - SIDEBAR - bar.beside >= VIEW_MIN, `the page has room at ${windowWidth}`);
    const opened = panesFor({ windowWidth, browserOpen: true, chatOpen: true });
    assert.deepEqual([opened.assistantOpen, opened.beside, opened.canSide, opened.folded, opened.wide, opened.pageHidden], [true, ASSISTANT_WIDTH, false, false, true, true], `opened at ${windowWidth}`);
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
  // The browser beside it: the chat keeps the page's place, the browser the edge.
  const beside = panesFor({ windowWidth: 1440, browserOpen: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([beside.assistantFull, beside.wide, beside.beside], [true, false, 0]);
  assert.ok(1440 - SIDEBAR - beside.width >= VIEW_MIN);
  // The browser asked to take the page's place, or a window too narrow for both: the chat is the side chat.
  const filled = panesFor({ windowWidth: 1440, browserOpen: true, browserWide: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([filled.assistantFull, filled.assistantOpen, filled.beside, filled.wide], [false, true, ASSISTANT_WIDTH, true]);
  const narrow = panesFor({ windowWidth: 980, browserOpen: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([narrow.assistantFull, narrow.assistantOpen, narrow.wide], [false, true, true]);
  // With the page on show and the browser out of sight, the full-page chat keeps the page's place.
  const bar = panesFor({ windowWidth: 980, browserOpen: true, browserFolded: true, chatOpen: true, chatForm: 'full' });
  assert.deepEqual([bar.assistantFull, bar.assistantOpen, bar.folded, bar.wide], [true, false, true, false]);
});

test('the browser on show is never out of sight for want of room: it has the page\'s place instead', () => {
  for (const windowWidth of [700, 960, SIDE_MIN_WINDOW - 1, SIDE_MIN_WINDOW, 1440, 1920]) {
    for (const chatOpen of [false, true]) {
      const shown = panesFor({ windowWidth, browserOpen: true, browserFolded: false, chatOpen });
      assert.equal(shown.folded, false, `at ${windowWidth}, chat ${chatOpen}`);
      assert.ok(shown.wide || (shown.canSide && shown.width >= PANE_MIN), `at ${windowWidth}, chat ${chatOpen}: beside the page, or in its place`);
      // Asked for the page, the browser is out of sight only where there is no room for both.
      const page = panesFor({ windowWidth, browserOpen: true, browserFolded: true, chatOpen });
      assert.equal(page.folded, !page.canSide && page.tight, `the page at ${windowWidth}, chat ${chatOpen}`);
      assert.equal(page.pageHidden && !page.assistantFull, false);
    }
  }
});

test('paneLimits never lets the browser under its least width', () => {
  assert.deepEqual(paneLimits(1440), [PANE_MIN, 1440 - SIDEBAR - VIEW_MIN]);
  assert.deepEqual(paneLimits(700), [PANE_MIN, PANE_MIN]);
});
