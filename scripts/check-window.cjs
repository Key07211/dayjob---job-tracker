// Local-only fractional scale regression. Never open the user's profile.
const { app, BrowserWindow, screen } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { createAssistantRoom } = require('../desktop/assistant-room.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { mkdtempSync } = require('node:fs');
app.setPath('userData', mkdtempSync(path.join(require('node:os').tmpdir(), 'dayjob-window-')));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false }, titleBarStyle: 'hidden', titleBarOverlay: { height: 30 }, width: 600, height: 720, x: 0, y: 0 });
  win.removeMenu();
  await win.loadURL('data:text/html,<p>test</p>');
  const area = screen.getPrimaryDisplay().workArea;
  const room = createAssistantRoom({ win: () => win, areaOf: () => area });
  const samples = [];
  async function sample() {
    // Native bounds settle before the resize reaches the renderer.
    const { x, width, height } = win.getBounds();
    const size = win.getSize(), content = win.getContentSize(), bounds = win.getContentBounds();
    let inner, high, scale;
    const deadline = Date.now() + 3000;
    do {
      [inner, high, scale] = await win.webContents.executeJavaScript('[innerWidth,innerHeight,devicePixelRatio]');
      if (inner === content[0] && high === content[1]) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    samples.push({ x, width, height, size, content, box: [bounds.x,bounds.width,bounds.height], inner, high, scale });
  }
  win.setBounds({ x: area.x, y: area.y, width: 600, height: 720 });
  await sample();
  for (let i = 0; i < 2; i++) {
    room.set(true, { instant: true });
    await sample();
    room.set(false, { instant: true });
    await sample();
  }
  console.log(JSON.stringify(samples));
  for (const [i, step] of samples.entries()) {
    assert.equal(step.content[0], 600 + (i % 2) * 368);
    assert.equal(step.content[1], 720);
    assert.equal(step.inner, samples[0].inner + (i % 2) * 368);
    assert.equal(step.high, samples[0].high);
  }
  app.exit(0);
}).catch(error => { console.error(error.message); app.exit(1); });
