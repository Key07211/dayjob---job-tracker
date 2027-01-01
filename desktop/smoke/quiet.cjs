// For runs nobody watches (the smoke, the scripts that check forms). Electron answers an error nobody caught, even a
// log line written after its reader went away, with a window: "A JavaScript error occurred in the main process". On
// someone's own computer that window lands in front of them and stays. Here the error goes to stderr and the run ends.
const fs = require('node:fs');

// drawn() needs a visible window. Keep it above the entire desktop so the
// layout checks can still move it horizontally and measure its real size.
function quietWindow(win, screen, focus) {
  const outside = ({ y, height }) => {
    const top = Math.min(...screen.getAllDisplays().map(display => display.bounds.y));
    return y + height < top ? y : top - height - 64;
  };
  let moving = false;
  function park() {
    if (moving || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const y = outside(bounds);
    if (y === bounds.y) return;
    moving = true;
    try { win.setPosition(bounds.x, y); } finally { moving = false; }
  }
  function protect() {
    if (win.isDestroyed()) return;
    win.setOpacity(0);
    win.setSkipTaskbar(true);
    if (!focus) win.setFocusable(false);
    park();
  }
  protect();
  win.on('show', protect);
  win.on('restore', protect);
  win.on('move', park);
  win.on('resize', park);

  // Redirect explicit moves before applying them, even if the native window
  // emits no move event. Check again after size constraints and DPI rounding.
  const setBounds = win.setBounds.bind(win);
  win.setBounds = (bounds, ...args) => {
    const next = { ...win.getBounds(), ...bounds };
    setBounds({ ...bounds, x: next.x, y: outside(next) }, ...args);
    protect();
  };

  const changes = ['display-added', 'display-removed', 'display-metrics-changed'];
  for (const event of changes) screen.on(event, park);
  win.once('closed', () => {
    for (const event of changes) screen.off(event, park);
  });
}

// logs: 'needed' when the output is the result (without a reader the run ends), 'extra' when a report file is.
module.exports = function quiet(app, logs = 'needed', { focus = false } = {}) {
  // On a build machine nobody is looking. There the window stays on the display: off it, hover, sizes and frame rates
  // differ and the layout steps fail. Electron's screen is available only after app readiness.
  if (!process.env.CI) app.on('browser-window-created', (_, win) => quietWindow(win, require('electron').screen, focus));
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => { if (logs === 'needed') app.exit(1); });
  process.on('uncaughtException', error => {
    try { fs.writeSync(2, `${error?.stack || error}\n`); } catch { /* no reader */ }
    app.exit(1);
  });
};
