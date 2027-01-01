import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import quiet from '../desktop/smoke/quiet.cjs';

function fixture(t, options, ci) {
  const before = process.env.CI;
  t.after(() => { if (before === undefined) delete process.env.CI; else process.env.CI = before; });
  if (ci) process.env.CI = ci; else delete process.env.CI;
  const app = new EventEmitter();
  const displays = [
    { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { bounds: { x: -1600, y: -900, width: 1600, height: 900 } },
  ];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  const require = createRequire(import.meta.url);
  const id = require.resolve('electron');
  const saved = require.cache[id];
  require.cache[id] = { loaded: true, exports: { screen } };
  t.after(() => {
    if (saved) require.cache[id] = saved;
    else delete require.cache[id];
  });
  // Scope quiet's process-wide logging hooks to this test.
  for (const [emitter, event] of [[process, 'uncaughtException'], [process.stdout, 'error'], [process.stderr, 'error']]) {
    const existing = emitter.listeners(event);
    t.after(() => {
      for (const listener of emitter.listeners(event)) if (!existing.includes(listener)) emitter.off(event, listener);
    });
  }
  quiet(app, 'needed', options);
  function create() {
    const win = Object.assign(new EventEmitter(), {
      bounds: { x: 40, y: 20, width: 600, height: 720 },
      opacity: 1, skipTaskbar: false, focusable: true, visible: false,
      isDestroyed() { return false; },
      setOpacity(value) { this.opacity = value; },
      setSkipTaskbar(value) { this.skipTaskbar = value; },
      setFocusable(value) { this.focusable = value; },
      getBounds() { return { ...this.bounds }; },
      setBounds(bounds) { Object.assign(this.bounds, bounds); },
      setPosition(x, y) { Object.assign(this.bounds, { x, y }); this.emit('move'); },
      showInactive() { this.visible = true; this.emit('show'); },
      show() { this.visible = true; this.emit('show'); },
      restore() { this.visible = true; this.emit('restore'); },
    });
    app.emit('browser-window-created', {}, win);
    return win;
  }
  function assertQuiet(win) {
    assert.equal(win.opacity, 0);
    assert.equal(win.skipTaskbar, true);
    assert.equal(win.focusable, !!options?.focus);
    const { x, y, width, height } = win.getBounds();
    for (const { bounds: d } of displays) {
      assert.ok(x + width < d.x || x > d.x + d.width || y + height < d.y || y > d.y + d.height);
    }
  }
  return { create, assertQuiet, displays, screen };
}

test('all script windows stay off every display while Electron can still show and restore them', t => {
  const { create, assertQuiet } = fixture(t);
  for (const win of [create(), create()]) {
    assertQuiet(win);
    assert.equal(win.visible, false);
    for (const action of ['showInactive', 'show', 'restore']) {
      Object.assign(win, { opacity: 1, skipTaskbar: false, focusable: true });
      Object.assign(win.bounds, { x: -900, y: -850 });
      win[action]();
      assert.equal(win.visible, true);
      assertQuiet(win);
    }
    // setBounds need not send a move event. Keep the layout checks' horizontal coordinates.
    win.setBounds({ x: -1200, y: -800, width: 968, height: 720 });
    assertQuiet(win);
    win.setBounds({ height: 2400 });
    assertQuiet(win);
    assert.equal(win.bounds.x, -1200);
    assert.equal(win.bounds.width, 968);
    assert.equal(win.bounds.height, 2400);
  }
});

test('a focus opt-in still keeps the window transparent and off screen after native moves and display changes', t => {
  const { create, assertQuiet, displays, screen } = fixture(t, { focus: true });
  const win = create();
  win.showInactive();
  win.setPosition(0, 0);
  assertQuiet(win);
  displays.push({ bounds: win.getBounds() });
  screen.emit('display-added');
  assertQuiet(win);
  win.emit('closed');
  assert.equal(screen.listenerCount('display-added'), 0);
});

test('a build machine keeps its windows on the display, where hover and layout are measured', t => {
  const { create } = fixture(t, undefined, 'true');
  const win = create();
  win.showInactive();
  assert.deepEqual([win.opacity, win.focusable, win.bounds.x, win.bounds.y], [1, true, 40, 20]);
});
