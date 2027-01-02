const { app, BrowserWindow, Menu, Tray, Notification, nativeImage, dialog, shell, ipcMain, session, desktopCapturer, safeStorage, powerMonitor, powerSaveBlocker, screen } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerAgentIpc } = require('./claude-connection.cjs');
const { createBrowser, letterPdf } = require('./browser.cjs');
const { PAGE_SOURCE } = require('./browser-page.cjs');
const { createGoogleMail } = require('./google-mail.cjs');
const { createVault, readPasswordCsv, VaultError } = require('./vault.cjs');
const { createUpdater } = require('./updater.cjs');
const { freeInstallFolder } = require('./install-lock.cjs');
const nowPlaying = require('./now-playing.cjs');
const { createAssistantRoom, roomBounds, placeRoom } = require('./assistant-room.cjs');
const { launchSignIn } = require('./claude-login.cjs');
const { registerCliUpdate } = require('./cli-update.cjs');

app.setName('Dayjob');
app.setAppUserModelId('com.dayjob.tracker');
const smokeArg = process.argv.indexOf('--smoke-test');
const smokeOutput = smokeArg >= 0 ? process.argv[smokeArg + 1] : null;
if (smokeArg >= 0 && (!smokeOutput || !path.isAbsolute(smokeOutput))) {
  console.error('--smoke-test requires an absolute JSON output path.');
  app.exit(1);
}
const smoke = Boolean(smokeOutput);
// The smoke in parts (scripts/verify-windows-build.ps1): --smoke-part <name> runs one part alone, in the profile
// beside its own report; without it every part runs in one process, in this order. The families are the built-in
// browser's (smokeBrowser); app is the rest: language, frame, guide, update, music and closing the window.
const { SMOKE_FAMILIES, SMOKE_REQUIRED } = smoke || process.argv.includes('--smoke-part') ? require('./smoke/manifest.cjs') : {};
const smokePartArg = process.argv.indexOf('--smoke-part');
const smokePart = smokePartArg >= 0 ? process.argv[smokePartArg + 1] : null;
if (smoke) {
  // These smoke steps exercise keyboard input or switch focus between views.
  const focus = !smokePart || ['app', 'forms', 'accounts', 'lists', 'assistant', 'schedules', 'records'].includes(smokePart);
  require('./smoke/quiet.cjs')(app, 'extra', { focus });
}
const reviewModeArg = process.argv.indexOf('--smoke-review-mode');
const smokeReviewMode = reviewModeArg >= 0 ? process.argv[reviewModeArg + 1] : 'basic';
if (smoke && !['basic', 'smart'].includes(smokeReviewMode)) {
  console.error('--smoke-review-mode takes basic or smart.');
  app.exit(1);
}
const backendSmoke = smoke && smokePart === 'backend';
let smokeOwner;
if (smokePartArg >= 0 && !['app', 'backend', 'settings', 'application-review', ...SMOKE_FAMILIES].includes(smokePart)) {
  console.error(`--smoke-part takes one of: app, backend, settings, application-review, ${SMOKE_FAMILIES.join(', ')}.`);
  app.exit(1);
}
let mailbox;
const profileDir = smoke ? path.join(path.dirname(smokeOutput), 'dayjob-smoke-profile') : path.join(app.getPath('appData'), 'Dayjob');
app.setPath('userData', profileDir);
const dataDir = path.join(profileDir, 'data');
const recordsDir = path.join(dataDir, 'records');
// 投递留档: the folder kept for an application, found by the id its name ends with, or null.
function recordFolder(id) {
  const tail = `_${String(id || '').replace(/[^\w-]/g, '')}`;
  if (tail === '_') return null;
  try {
    const found = fs.readdirSync(recordsDir, { withFileTypes: true }).find(entry => entry.isDirectory() && entry.name.endsWith(tail));
    return found ? path.join(recordsDir, found.name) : null;
  } catch { return null; }
}
const parsedPort = Number(process.env.DAYJOB_PORT || 4318);
const port = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 4318;
const icon = path.join(__dirname, 'assets', 'icon.png');
// On Windows the window and the tray take the .ico, which has a plainer drawing (no record grooves, a bolder note) for the small sizes.
const windowIcon = process.platform === 'win32' ? path.join(__dirname, 'assets', 'icon.ico') : icon;
// What the updater did (update.log), and what happened to the window and to quitting (app.log), so a failed update
// or a Dayjob that would not open can be looked into afterwards.
function writeLog(name, message) {
  const file = path.join(profileDir, 'logs', name);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.statSync(file, { throwIfNoEntry: false })?.size > 512 * 1024) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`);
  } catch { /* logging never stops Dayjob */ }
}
const logUpdate = message => writeLog('update.log', String(message).replace(/^\[dayjob\] update: /, ''));
const logApp = message => writeLog('app.log', message);
// How long quitting may wait for the local service, and then for the quit itself, before Dayjob ends anyway.
const QUIT_WAIT_MS = 5000;
// The smoke run: where the page it finds kept from "the last run" is served.
const KEPT_PORT = 45871;
let service; // Direct access below is reserved for the isolated smoke fixtures.
let backend, supervisor;
let shellTraffic;
let window;
const MIN_WIDTH = 960;
// The smoke run may stand in a wider screen for the room (roomScreen), for a window wide enough for the browser at the
// side to grow for the chat on any machine it runs on.
let roomScreen = null;
const assistantRoom = createAssistantRoom({ win: () => window, areaOf: bounds => roomScreen || screen.getDisplayMatching(bounds).workArea, tint: color => tintWindow(color), moved: phase => browser?.windowMoved(phase) });
let tray;
let origin;
let browser;
let vault;
// The password file last imported, kept here (never in the interface) so that it can be moved to the Recycle Bin.
let importedFile = null;
// The smoke's stop step (googleFrameStop): what the held page's call to /gsi/hold does before it is answered.
let gsiHold = null;
let updates;
let music;
let quitting = false;
// How many system sound requests got past the permission check, for the smoke test.
let soundRequests = 0;
let shutdownStarted = false;
let language = null;
// The language a smoke run expects the window to open in.
let smokeLanguage = 'zh';
// Renderer errors during a smoke test, so a failed check says what broke.
const smokeLog = [];

// Desktop copy follows the interface language (a Dayjob setting); before the
// service starts, and until a language has been picked, the system language decides.
const TEXT = {
  zh: { title: 'Dayjob · 求职追踪', tooltip: 'Dayjob · 每日岗位抓取与投递追踪', open: '打开 Dayjob', run: '立即抓取新岗位', data: '打开数据文件夹', quit: '退出 Dayjob',
    portable: '请先安装 Dayjob，再更改 Claude MCP 连接。', cannotStart: 'Dayjob 无法启动',
    portInUse: port => `本地端口 ${port} 已被占用。请先关闭已运行的 Dayjob（npm start）或占用该端口的程序，然后重新打开。`, portHeld: port => `Windows 暂时不让 Dayjob 使用本机端口 ${port}，数据没有受影响。请重试；如果一直不行，重启电脑就能恢复。`, retry: '重试', failed: message => `Dayjob 启动失败：${message}`,
    approval: ({ action, name, site, way }) => ({ title: 'Claude 请你确认一下', body: action === 'account' && way === 'google' ? `在 ${site} 用 Google 账号 ${name} 注册新账户，Google 会把姓名、邮箱和头像交给这个网站` : action === 'account' ? `在 ${site} 用 ${name} 注册新账户，密码由 Dayjob 生成并存进密码保管` : action === 'enter' ? `在 ${site} 的“${name}”里按回车` : `在 ${site} 上点击“${name}”` }),
    browser: { openTab: '在新标签页打开链接', openExternal: '用系统浏览器打开链接', copyLink: '复制链接地址', cut: '剪切', copy: '复制', paste: '粘贴', selectAll: '全选', back: '后退', forward: '前进', reload: '重新加载' } },
  en: { title: 'Dayjob · Job tracker', tooltip: 'Dayjob · daily job search and application tracking', open: 'Open Dayjob', run: 'Search for new jobs now', data: 'Open data folder', quit: 'Quit Dayjob',
    portable: 'Install Dayjob before changing the Claude MCP connection.', cannotStart: 'Dayjob cannot start',
    portInUse: port => `Local port ${port} is in use. Close the Dayjob already running (npm start) or the program using that port, then open Dayjob again.`, portHeld: port => `Windows is not letting Dayjob use local port ${port} right now. Your data is not affected. Try again; if it keeps happening, restarting the computer fixes it.`, retry: 'Try again', failed: message => `Dayjob failed to start: ${message}`,
    approval: ({ action, name, site, way }) => ({ title: 'An agent is asking first', body: action === 'account' && way === 'google' ? `Create an account on ${site} with the Google account ${name}; Google gives the site your name, email and picture` : action === 'account' ? `Create an account on ${site} for ${name}, with a password Dayjob makes up and keeps in the vault` : action === 'enter' ? `Press Enter in “${name}” on ${site}` : `Click “${name}” on ${site}` }),
    browser: { openTab: 'Open link in new tab', openExternal: 'Open link in your browser', copyLink: 'Copy link address', cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all', back: 'Back', forward: 'Forward', reload: 'Reload' } },
};
// Chinese on a Chinese system, English on any other: the same rule the page follows on a first launch (src/i18n.jsx).
const systemLanguage = () => (app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en');
const text = () => TEXT[language || systemLanguage()];

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// Links in Dayjob's own pages open in the user's browser; the Dayjob browser
// (browser.cjs) has separate tabs that never load Dayjob itself.
function externalLink(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.origin !== origin;
  } catch { return false; }
}
const localUrl = value => { try { return new URL(value).origin === origin; } catch { return false; } };

function verifiedSender(event) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !localUrl(event.senderFrame.url)) {
    throw new Error('This desktop action is available only inside Dayjob.');
  }
}

function desktopNotification(item) {
  if (smoke || !Notification.isSupported()) return;
  const toast = new Notification({ title: item.title, body: item.body, icon, silent: false });
  toast.on('click', () => {
    showWindow();
    // Claude Code 登录过期: the window comes forward with its popup.
    if (item.kind === 'claude-signed-out' && window && !window.isDestroyed()) window.webContents.send('dayjob:claude-sign-in-ask');
  });
  toast.show();
}

function applicationChanged() {
  if (!shutdownStarted && window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('dayjob:application-state', true);
}
function setupIpc() {
  ipcMain.handle('dayjob:application-settings', async (event, input) => {
    if (shutdownStarted || !window || window.isDestroyed() || event.sender.isDestroyed()) return null;
    verifiedSender(event);
    return backend.manage(input);
  });
  ipcMain.handle('dayjob:get-info', event => {
    verifiedSender(event);
    return { version: app.getVersion(), backend: backend.mode(), dataPath: dataDir, isPackaged: app.isPackaged, portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR) };
  });
  // what: 'feedback' for the folder of the assistant's feedback file, 'usage' for its token bills, 'cover-letters' for the folder of the cover
  // letters, 'transcripts' for the folder of the transcripts, 'form-records' for 申请页面记录; anything else is the data folder itself.
  ipcMain.handle('dayjob:open-data-folder', async (event, what) => {
    verifiedSender(event);
    const folder = ['feedback', 'usage', 'cover-letters', 'transcripts', 'form-records', 'search-reports'].includes(what) ? path.join(dataDir, what) : dataDir;
    if (folder !== dataDir) fs.mkdirSync(folder, { recursive: true });
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
  });
  ipcMain.handle('dayjob:open-search-report', async (event, day) => {
    verifiedSender(event);
    if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return { ok: false, error: 'Invalid report date.' };
    try {
      const error = await shell.openPath(path.join(dataDir, 'search-reports', day + '.md'));
      return error ? { ok: false, error } : { ok: true };
    } catch (error) { return { ok: false, error: error.message }; }
  });
  // 求职信: opens a letter's file in whatever the computer opens such files with. Only a file the service names
  // as a letter of its own is opened.
  ipcMain.handle('dayjob:open-cover-letter', async (event, id) => {
    verifiedSender(event);
    const file = await backend.letterPath(String(id || ''));
    if (!file) throw new Error('This letter\'s file is no longer in the cover letter folder.');
    const error = await shell.openPath(file);
    if (error) throw new Error(error);
  });
  // 投递留档: whether an application has its pages kept as PDFs, and opening that folder.
  ipcMain.handle('dayjob:has-record', (event, id) => { verifiedSender(event); return Boolean(recordFolder(id)); });
  ipcMain.handle('dayjob:open-record', async (event, id) => {
    verifiedSender(event);
    const folder = recordFolder(id);
    if (!folder) throw new Error('No pages are kept for this application.');
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
  });
  const handle = (channel, work) => ipcMain.handle(channel, (event, ...args) => { verifiedSender(event); return work(...args); });
  handle('dayjob:mailbox', input => mailbox.control(input));
  registerCliUpdate({ ipcMain, verifiedSender, dataDir, plan: id => backend.cliUpdatePlan(id),
    record: smoke ? plan => smokeStates.cliUpdates.push(plan) : null });
  // Claude Code 登录过期 -> 去终端登录: a terminal of its own on `claude auth login`, built here from the Claude Code
  // Dayjob found (the page sends nothing). Then Dayjob asks Claude Code every few seconds, with no model, whether the
  // sign-in is back. In the smoke nothing opens: the plan is recorded instead.
  handle('dayjob:claude-sign-in', async () => {
    const plan = await backend.signInPlan();
    if (!plan) throw new Error('Claude Code was not found. Install it and sign in, or set its path under Settings → AI → Accounts & spending.');
    const result = smoke ? (smokeStates.signIns.push(plan), { launched: true, copy: [plan.command, ...plan.args].join(' ') })
      : await launchSignIn(plan, { file: path.join(dataDir, 'claude-sign-in.cmd') });
    await backend.watchSignIn();
    return { ...result, typeLogin: plan.typeLogin };
  });
  handle('dayjob:title-bar', colors => paintTitleBar(colors));
  // 助手的位置: the window grows to the right for the side chat and goes back when it closes (assistant-room.cjs).
  handle('dayjob:assistant-room', (open, options) => assistantRoom.set(open === true, { instant: options?.instant === true, color: HEX_COLOR.test(String(options?.color || '')) ? String(options.color) : '' }));
  handle('dayjob:browser-state', () => browser.state());
  handle('dayjob:browser-bounds', rect => browser.setBounds(rect));
  handle('dayjob:browser-still', () => browser.still());
  handle('dayjob:browser-open', url => browser.show(String(url)));
  handle('dayjob:browser-go', url => browser.go(String(url)));
  handle('dayjob:browser-command', (name, id) => browser.command(String(name), typeof id === 'string' || Number.isInteger(id) ? id : undefined));
  handle('dayjob:browser-answer', (id, allowed) => browser.answer(String(id), allowed === true));
  handle('dayjob:browser-agent-control', value => browser.setAgentControl(value === true));
  handle('dayjob:browser-auto-submit', value => browser.setAutoSubmit(value === true));
  handle('dayjob:browser-autofill', options => browser.autofill({ submit: options?.submit === true, resume: options?.resume }));
  handle('dayjob:browser-resume-for', choice => browser.resumeFor(choice));
  handle('dayjob:browser-upload-resume', choice => browser.uploadResume(choice));
  handle('dayjob:browser-upload-transcript', id => browser.uploadTranscript(id));
  handle('dayjob:browser-extract', () => browser.extract());
  handle('dayjob:browser-clear', () => browser.clearData());
  handle('dayjob:browser-login-fill', id => browser.fillLogin(String(id)));
  handle('dayjob:browser-login-offer', answer => browser.answerOffer(answer && typeof answer === 'object'
    ? { keep: answer.keep === true, username: String(answer.username ?? ''), unlock: String(answer.unlock ?? '') } : answer === true));
  handle('dayjob:browser-login-retry', () => browser.retryLogin());
  handle('dayjob:browser-login-dismiss', () => browser.dismissLogin());
  handle('dayjob:browser-auto-login', value => browser.setAutoLogin(value === true));
  handle('dayjob:browser-auto-track', value => browser.setAutoTrack(value === true));
  handle('dayjob:browser-form-records', value => browser.setFormRecords(value === true));
  handle('dayjob:browser-google-way', value => browser.setGoogleWay(String(value)));
  handle('dayjob:browser-applied-answer', answer => browser.answerApplied(answer && typeof answer === 'object'
    ? { title: String(answer.title ?? ''), company: String(answer.company ?? '') } : null));
  // The password vault: the interface sends passwords in (to keep, or the vault's own to open it), and gets them
  // back only from the open vault, when the user asks Settings to show them.
  const vaultChanged = result => { browser.refreshLogin(); if (window && !window.isDestroyed()) window.webContents.send('dayjob:vault-changed'); return result; };
  handle('dayjob:vault-list', () => vault.list());
  handle('dayjob:vault-save', entry => vaultChanged(vault.save(entry && typeof entry === 'object' ? entry : {})));
  handle('dayjob:vault-delete', id => { vault.remove(String(id)); return vaultChanged(vault.list()); });
  handle('dayjob:vault-clear', () => vaultChanged(vault.clear()));
  handle('dayjob:vault-reveal', () => vault.reveal());
  handle('dayjob:vault-unlock', async password => vaultChanged(await vault.unlock(String(password ?? ''))));
  handle('dayjob:vault-close', () => vaultChanged(vault.close()));
  handle('dayjob:vault-set-lock', async input => vaultChanged(await vault.setLock({ current: String(input?.current ?? ''), next: String(input?.next ?? '') })));
  handle('dayjob:vault-remove-lock', async current => vaultChanged(await vault.removeLock(String(current ?? ''))));
  handle('dayjob:vault-reset', () => vaultChanged(vault.reset()));
  // A browser's password export, chosen here and read here: the interface gets the counts and the file's name.
  handle('dayjob:vault-import', async () => {
    if (vault.locked()) throw new VaultError('Open the password vault with its password first.');
    const zh = text() === TEXT.zh;
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: zh ? '选择浏览器导出的密码文件（CSV）' : 'Choose the passwords file your browser exported (CSV)',
      filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile'] });
    if (canceled || !filePaths[0]) return null;
    const result = importPasswords(filePaths[0]);
    importedFile = filePaths[0];
    return vaultChanged(result);
  });
  // The export holds every password in plain text, so after importing it can go to the Recycle Bin (and back).
  handle('dayjob:vault-trash-import', async () => {
    if (!importedFile) return false;
    await shell.trashItem(importedFile);
    importedFile = null;
    return true;
  });
  handle('dayjob:update-state', () => updates.state());
  handle('dayjob:update-check', () => updates.check());
  handle('dayjob:update-download', () => updates.download());
  handle('dayjob:update-install', () => updates.install());
  handle('dayjob:music-follow', value => music.setFollow(value === true));
  handle('dayjob:music-state', () => music.current());
}

// Reads a password export (UTF-8, or UTF-16 from some tools) into the vault.
function importPasswords(file) {
  if (fs.statSync(file).size > 10 * 1024 * 1024) throw new VaultError('That file is too big to be a password export.');
  const data = fs.readFileSync(file);
  const content = data[0] === 0xff && data[1] === 0xfe ? data.toString('utf16le') : data.toString('utf8');
  const rows = readPasswordCsv(content);
  return { ...vault.importMany(rows), rows: rows.length, file: path.basename(file) };
}

function buildTray() {
  if (!tray || tray.isDestroyed()) return;
  const copy = text();
  tray.setToolTip(copy.tooltip);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: copy.open, click: showWindow },
    { label: copy.run, enabled: backend?.mode() !== 'offline', click: () => backend?.runNow().catch(console.error) },
    { label: copy.data, click: () => shell.openPath(dataDir) },
    { type: 'separator' },
    { label: copy.quit, click: () => app.quit() },
  ]));
}

function setLanguage(next) {
  if (!TEXT[next] || next === language) return;
  language = next;
  buildTray();
}

// 窗口边框: on Windows and Linux the window has no title bar of its own. The page reaches the window's top edge and
// keeps a strip there, TITLE_BAR tall, in its own colour; the system draws only the three window buttons, over the
// strip's right end, in the colours the page asks for (it asks again whenever day turns to night or back). The strip
// drags the window. macOS keeps its own title bar. The same number is in desktop/preload.cjs.
const TITLE_BAR = 32;
const ownTitleBar = process.platform !== 'darwin';
const FRAME_DAY = { color: '#DCEBF7', symbolColor: '#1E2B38' };
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
// The window's own colour: the frame's, as the page last asked for it.
let frameColor = FRAME_DAY.color;
// While the window grows for the assistant's side chat, the strip it uncovers takes the chat card's colour for a
// moment (assistant-room.cjs); null gives the window the frame's colour back.
function tintWindow(color) {
  if (!window || window.isDestroyed()) return;
  window.setBackgroundColor(color && HEX_COLOR.test(color) ? color : frameColor);
}
function paintTitleBar(colors) {
  const color = String(colors?.color || '');
  const symbolColor = String(colors?.symbolColor || '');
  if (!HEX_COLOR.test(color) || !HEX_COLOR.test(symbolColor) || !window || window.isDestroyed()) return false;
  // The window's own colour shows for an instant before a frame is drawn (at the start, while it is resized).
  frameColor = color;
  window.setBackgroundColor(color);
  if (ownTitleBar) window.setTitleBarOverlay({ color, symbolColor, height: TITLE_BAR });
  return true;
}

async function createWindow() {
  const image = nativeImage.createFromPath(windowIcon);
  window = new BrowserWindow({
    width: 1440, height: 960, minWidth: MIN_WIDTH, minHeight: 640,
    title: text().title, backgroundColor: FRAME_DAY.color, icon: image,
    show: false, paintWhenInitiallyHidden: smoke, autoHideMenuBar: true,
    ...(ownTitleBar ? { titleBarStyle: 'hidden', titleBarOverlay: { ...FRAME_DAY, height: TITLE_BAR } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      backgroundThrottling: !smoke, devTools: !app.isPackaged,
    },
  });
  window.removeMenu();
  if (smoke) {
    window.webContents.on('console-message', event => {
      if (event.level === 'error' && smokeLog.length < 20) smokeLog.push(`${event.message} (${event.sourceId}:${event.lineNumber})`);
    });
    window.webContents.on('render-process-gone', (_event, details) => smokeLog.push(`renderer gone: ${details.reason}`));
  }
  // A page that crashed is loaded again (at most once a minute), so the window never stays blank.
  let reloadedAt = 0;
  window.webContents.on('render-process-gone', (_event, details) => {
    logApp(`page gone: ${details.reason} (exit code ${details.exitCode})`);
    if (quitting || window.isDestroyed() || Date.now() - reloadedAt < 60000) return;
    reloadedAt = Date.now();
    window.webContents.reload();
  });
  window.on('unmaximize', () => assistantRoom.restored());
  window.on('leave-full-screen', () => assistantRoom.restored());
  window.on('unresponsive', () => logApp('window not responding'));
  window.on('responsive', () => logApp('window responding again'));
  window.on('closed', () => logApp(quitting ? 'window closed to quit' : 'window closed while Dayjob kept running'));
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (externalLink(url)) shell.openExternal(url).catch(console.error);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!localUrl(url)) {
      event.preventDefault();
      if (externalLink(url)) shell.openExternal(url).catch(console.error);
    }
  });
  window.webContents.on('will-redirect', (event, url) => { if (!localUrl(url)) event.preventDefault(); });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  // Closing the window keeps Dayjob in the tray for the daily search, unless
  // the user turned that off in Settings; then it quits.
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    if (!shutdownStarted && tray && backend.preferences().desktop.closeToTray) window.hide();
    else app.quit();
  });

  // Run from source on Linux with no keyring, there would be no vault to try out: Electron's built-in key stands in.
  // It changes nothing on Windows and macOS, and an installed Dayjob never asks for it.
  if (!app.isPackaged && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);
  vault = createVault({ file: path.join(profileDir, 'vault.json'), safeStorage });
  // The smoke run starts as if two pages had been left open the last time (and two addresses that are no web pages).
  if (smoke) {
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'browser.json'), JSON.stringify({ activeTab: 1, tabs: [{ url: `http://127.0.0.1:${KEPT_PORT}/kept`, title: 'Kept one' },
      { url: 'https://kept.invalid/two', title: 'Kept two' }, { url: 'file:///etc/hosts', title: 'Not a page' }, { url: `${origin}/`, title: 'Dayjob itself' }] }));
  }
  browser = createBrowser({ window, appOrigin: origin, settingsFile: path.join(profileDir, 'browser.json'), copy: () => text().browser, trace: smoke, hidePopups: smoke,
    getProfile: backend.profile, vault, onView: backend.publish, fileVersion: backend.fileVersion,
    resumes: backend.resumes, transcripts: backend.transcripts, track: backend.track,
    review: (input, signal) => backend.review(input, signal).finally(applicationChanged),
    // 投递留档: the PDFs of a sent application's pages (records/<date>_<company>_<id>/).
    recordsDir,
    // 申请页面记录: what application pages are made of (form-records/<date>_<site>_<id>/record.json), with the names
    // of the files Dayjob keeps, which a record never holds.
    formRecordsDir: path.join(dataDir, 'form-records'),
    storedFiles: () => [...backend.fileNames(),
      ...(() => { try { return fs.readdirSync(path.join(dataDir, 'cover-letters')); } catch { return []; } })()],
    // The check waits for a page that is still sending a form for a few seconds, not for a minute.
    // And a stand-in for Handshake, whose job pages are read in a way of their own.
    // 用 Google 注册: the smoke's stand-in for Google's sign-in pages counts as Google there alone, and its
    // mailboxes are known without asking any server.
    ...(smoke ? { sendingMs: 6000, newTabMs: 3000, handshakeHosts: ['joinhandshake.com', 'handshake.localhost'], googleHosts: ['accounts.google.com', 'accounts-google.localhost'],
      localLinks: true, linkFetch: smokeLinkFetch,
      googleMail: createGoogleMail({ resolveMx: async domain => (domain === 'school.edu' ? [{ exchange: 'aspmx.l.google.com' }] : []) }) } : {}),
    onApproval: request => desktopNotification(text().approval(request)), devTools: !app.isPackaged });
  // A vault with its own password closes again when the computer locks or goes to sleep.
  const closeVault = () => {
    if (!vault.locked() && vault.list().lock) { vault.close(); browser.refreshLogin(); if (!window.isDestroyed()) window.webContents.send('dayjob:vault-changed'); }
  };
  backend.publish?.();
  powerMonitor.on('lock-screen', closeVault);
  powerMonitor.on('suspend', closeVault);

  tray = new Tray(process.platform === 'win32' ? windowIcon : image.resize({ width: 32, height: 32 }));
  buildTray();
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  // By the time the page has loaded it has said what colours its frame has (src/dayjob/titlebar.js), so a night
  // window opens dark at once.
  await window.loadURL(origin);
  if (!smoke && !process.argv.includes('--hidden')) showWindow();
}

// A job page with an application form, served on this computer and driven
// through the same local API Claude uses.
const SMOKE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Data Analyst · Smoke Co</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Data Analyst","datePosted":"2026-10-20",
"hiringOrganization":{"@type":"Organization","name":"Smoke Co"},"employmentType":"FULL_TIME",
"jobLocation":{"@type":"Place","address":{"addressLocality":"Pinehaven","addressRegion":"CA","addressCountry":"US"}},
"description":"&lt;p&gt;Analyse data with SQL.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Dashboards&lt;/li&gt;&lt;/ul&gt;"}</script></head>
<body><h1>Data Analyst</h1><p>Analyse data with SQL.</p><form action="/submitted" method="get">
<label>Full name <input name="name" required></label> <label>Email <input name="email" type="email"></label> <label>Phone <input name="phone"></label>
<label for="source">How did you hear about us?</label> <select id="source" name="source"><option>LinkedIn</option><option>Referral</option></select>
<button>Submit application</button></form></body></html>`;

// An application form with part of it embedded from another site (another
// port is another origin), for autofill.
const APPLY_PAGE = embedPort => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Smoke Co</title></head>
<body><h1>Apply for Data Analyst</h1><form action="/applied" method="get">
<label>First name <input name="first" required></label> <label>Last name <input name="last"></label> <label>Email <input name="email" type="email"></label>
<label>Are you legally authorized to work in the United States?</label> <select name="auth"><option value="">Select…</option><option>Yes</option><option>No</option></select>
<button>Submit application</button></form><iframe src="http://127.0.0.1:${embedPort}/embed" width="500" height="200"></iframe></body></html>`;
const EMBED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Embedded form</title></head>
<body><label>Phone <input name="phone" type="tel"></label> <label>LinkedIn profile <input name="linkedin" required></label> <label>Desired salary <input name="salary"></label></body></html>`;

// An application form that takes files: a cover letter on the page, and the resume inside the form embedded from
// another site, in a field hidden behind a button (as most application forms have it). The embedded page writes
// down what it was handed.
const UPLOAD_PAGE = embedPort => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Upload · Smoke Co</title></head>
<body><h1>Apply for Data Analyst</h1><form action="/applied" method="get"><label>First name <input name="first"></label>
<div><label for="cover">Cover letter</label> <input id="cover" name="cover_letter" type="file"></div></form>
<iframe src="http://127.0.0.1:${embedPort}/embed-upload" width="500" height="200"></iframe></body></html>`;
const EMBED_UPLOAD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Embedded upload</title></head>
<body><div><div>Resume/CV *</div><button type="button" onclick="document.getElementById('file').click()">Attach</button>
<input id="file" name="resume" type="file" accept=".pdf,.docx,.txt" style="display:none"><p id="got"></p></div>
<script>document.getElementById('file').addEventListener('change', async event => { const file = event.target.files[0];
document.getElementById('got').textContent = file ? file.name + '|' + file.size + '|' + (await file.text()).slice(0, 24) : 'none'; });</script></body></html>`;

// A form whose two uploads are drawn the way Rippling's application form draws them. The label around each field
// says only how to hand a file over ("Drop or select"); it is named in pieces, the first a line for people who
// cannot see it ("Total 0 file selected"), the second the question itself ("Résumé"), which stands in a plain box
// above. The page's own code marks say which is which as well. Once the resume is in, the page sends it off to be
// read and, when the answer is back, writes what was found over its boxes: the first name is emptied. A third
// button opens the file dialog from a script. The page writes down what it got.
const DROP_UPLOAD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Drop Co</title></head>
<body><h1>Apply for Data Analyst</h1><form action="/applied" method="get"><label>First name <input id="first" name="first"></label>
<div data-testid="field"><div><span aria-describedby="tip-5" id="field-4-label">Résumé</span><span>*</span></div><div>
<div data-testid="screen-reader-only" id="file-input-6">Total 0 file selected</div>
<label data-testid="resume" type="DEFAULT" tabindex="-1" aria-labelledby="file-input-6 field-4-label" aria-describedby="field-4-helptext">
<input id="one" title="" accept=".doc,.docx,.pdf,.txt" data-testid="input-resume" type="File" style="position:absolute;opacity:0;width:1px;height:1px">
<button id="pick-one" data-testid="test_button" type="button"><span>Drop or select (.doc / .docx / .pdf)</span></button></label>
<span id="field-4-helptext">The résumé will be parsed to fill in the application details</span></div></div>
<div data-testid="field"><div><span id="field-7-label">Cover letter</span></div><div>
<div data-testid="screen-reader-only" id="file-input-9">Total 0 file selected</div>
<label data-testid="cover_letter" type="DEFAULT" tabindex="-1" aria-labelledby="file-input-9 field-7-label">
<input id="two" title="" accept=".doc,.docx,.pdf,.txt" data-testid="input-cover_letter" type="File" style="position:absolute;opacity:0;width:1px;height:1px">
<button data-testid="test_button" type="button"><span>Drop or select (.doc / .docx / .pdf)</span></button></label></div></div>
<p><button id="by-script" type="button">Add a writing sample</button><input id="three" name="writing_sample" type="file" style="display:none"></p>
<p id="got"></p><p id="asked">0</p></form>
<script>document.getElementById('one').addEventListener('change', async event => { const file = event.target.files[0];
document.getElementById('got').textContent = file ? file.name + '|' + file.size : 'none';
if (file) { await fetch('/parsed'); document.getElementById('first').value = ''; document.getElementById('got').dataset.read = 'yes'; } });
document.getElementById('pick-one').addEventListener('click', () => document.getElementById('one').click());
document.getElementById('by-script').addEventListener('click', () => { document.getElementById('asked').textContent = String(Number(document.getElementById('asked').textContent) + 1); document.getElementById('three').click(); });</script></body></html>`;

// A form drawn the way BambooHR's is: three uploads whose own name is the same "file-input", each under a plain
// line that says what the file is, the buttons in the reader's language; and a box that says to leave it empty,
// put there to catch robots. The page writes down what each upload got.
const FABRIC_UPLOAD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Fabric Co</title></head>
<body><h1>Economic Analyst</h1><form action="/applied" method="get"><div><label for="first">First name</label> <input id="first" name="first"></div>
<div><label for="hp">请将此栏留空</label> <input id="hp" type="text" name="nickname_hpcsaf"></div>
<div data-fabric-component="Flex"><p data-fabric-component="BodyText">Cover Letter*</p><div data-fabric-component="FileUpload"><div data-fabric-component="FileUploadInput"><div data-fabric-component="FileUploadToggle"><div><button type="button"><span>选择文件*</span></button><div><p>没有文件被选择</p></div></div></div>
<input aria-label="file-input" data-kind="cover" required tabindex="-1" type="file" accept=".pdf,.doc,.docx,.txt" style="display:block;opacity:0;position:absolute;width:0;height:0"></div></div></div>
<div data-fabric-component="Flex"><p data-fabric-component="BodyText">Resume*</p><div data-fabric-component="FileUpload"><div data-fabric-component="FileUploadInput"><div data-fabric-component="FileUploadToggle"><div><button type="button"><span>选择文件*</span></button><div><p>没有文件被选择</p></div></div></div>
<input aria-label="file-input" data-kind="resume" required tabindex="-1" type="file" accept=".pdf,.doc,.docx,.txt" style="display:block;opacity:0;position:absolute;width:0;height:0"></div></div></div>
<div data-fabric-component="Flex"><p data-fabric-component="BodyText">College Transcript*</p><div data-fabric-component="FileUpload"><div data-fabric-component="FileUploadInput"><div data-fabric-component="FileUploadToggle"><div><button type="button"><span>Choose Files*</span></button><div><p>No files selected</p></div></div></div>
<input aria-label="file-input" data-kind="transcript" required tabindex="-1" type="file" multiple accept=".pdf,.doc,.docx,.txt" style="display:block;opacity:0;position:absolute;width:0;height:0"></div></div></div>
<p id="got"></p></form>
<script>const got = {}; for (const input of document.querySelectorAll('input[type=file]')) input.addEventListener('change', () => {
got[input.dataset.kind] = [...input.files].map(file => file.name + '|' + file.size).join('+'); document.getElementById('got').textContent = JSON.stringify(got); });</script></body></html>`;

// 组件化表单: a form built of web components, each with an open shadow root, the way some application sites are made
// (an outer frame of plain elements around components that keep their inputs, their words and the rows of their
// lists inside). Two upload boxes read alike ("Choose a file or drop it here"): one in the "Easy Apply" box that
// only reads a resume to fill the form in, one under the "Resume" title. A city box suggests as you type: its input
// is two shadow roots deep, its list is in the outer one, its rows are put into the list through a slot, and each
// row's words are two shadow roots further in. A second one draws its list under the page's fixed 80 px header, so
// no row of it can be clicked. A button's words are drawn by components of their own, and one field is in a closed
// shadow root. The page writes down what it got.
const SHADOW_FORM_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Shadow Co</title>
<style>body{margin:0;font:14px sans-serif}header{position:fixed;top:0;left:0;right:0;height:80px;z-index:10000;background:#223;color:#fff;padding:24px}
main{padding:110px 24px 1400px}x-resume-upload,.easy{display:block;margin:16px 0;padding:8px;border:1px solid #ccd}</style></head>
<body><header><b>Shadow Co careers</b></header><main><h1>Data Analyst</h1><form action="/applied" method="get">
<div data-test="easy-apply-container" class="easy"><p>Easy Apply – Choose an option to autocomplete your application</p><button type="button" id="indeed">Apply With Indeed</button>
<div>Apply with LinkedIn</div><x-dropzone data-test="apply-with-resume-container" data-kind="prefill"></x-dropzone></div>
<x-field label="First name" data-kind="first"></x-field>
<x-autocomplete id="city" label="City"></x-autocomplete>
<x-autocomplete id="place" label="Preferred location" fixed></x-autocomplete>
<x-autocomplete id="cities" label="Cities you would work in" multi></x-autocomplete>
<x-resume-upload><x-say say="Resume"></x-say><x-dropzone data-kind="resume"></x-dropzone></x-resume-upload>
<x-closed></x-closed>
<x-button id="save"><x-say say="Save draft"></x-say></x-button>
<p id="got"></p></form></main>
<script>
const got = {};
const note = (key, value) => { got[key] = value; document.getElementById('got').textContent = JSON.stringify(got); };
document.getElementById('indeed').addEventListener('click', () => note('indeed', 'pressed'));
const define = (name, make) => customElements.define(name, class extends HTMLElement { connectedCallback() { if (!this.shadowRoot) make(this, this.attachShadow({ mode: 'open' })); } });
define('x-word', (host, root) => { const span = document.createElement('span'); span.textContent = host.getAttribute('say'); root.append(span); });
define('x-say', (host, root) => { const word = document.createElement('x-word'); word.setAttribute('say', host.getAttribute('say')); root.append(word); });
define('x-dropzone', (host, root) => {
  root.innerHTML = '<style>.zone{border:1px dashed #889;padding:12px;margin:8px 0}</style><div class="zone"><label for="f">Choose a file or drop it here</label>'
    + '<input id="f" type="file" accept=".pdf,.doc,.docx,.txt" style="position:absolute;opacity:0;width:1px;height:1px"><span>10MB size limit</span></div>';
  const input = root.querySelector('input');
  input.addEventListener('change', () => note(host.dataset.kind, [...input.files].map(file => file.name + '|' + file.size).join('+')));
});
define('x-field', (host, root) => {
  root.innerHTML = '<label for="i"></label> <input id="i" type="text">';
  root.querySelector('label').textContent = host.getAttribute('label');
  root.querySelector('input').addEventListener('input', event => note(host.dataset.kind, event.target.value));
});
define('x-input', (host, root) => {
  root.innerHTML = '<label for="i"></label> <input id="i" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="lb" autocomplete="off">';
  root.querySelector('label').textContent = host.getAttribute('label');
});
define('x-dropdown-item', (host, root) => {
  root.innerHTML = '<style>.row{padding:6px 8px;height:16px;cursor:pointer}.row.highlighted{background:#dde}</style><div class="row" role="option" aria-selected="false"><slot></slot></div>';
  host.addEventListener('click', () => host.closest('x-autocomplete').choose(host));
});
const PLACES = ['San Francisco, CA, US', 'San Jose, CA, US', 'San Diego, CA, US', 'Santa Clara, CA, US', 'Seattle, WA, US', 'Sacramento, CA, US'];
customElements.define('x-autocomplete', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: 'open' });
    const at = this.hasAttribute('fixed') ? 'position:fixed;top:10px;left:320px' : 'position:absolute;left:0;top:100%';
    root.innerHTML = '<style>:host{display:block;position:relative;margin:16px 0}.list{' + at + ';z-index:5;background:#fff;border:1px solid #99a;min-width:260px}</style>'
      + '<div class="list" role="listbox" id="lb"' + (this.hasAttribute('multi') ? ' aria-multiselectable="true"' : '') + ' hidden><slot></slot></div>';
    this.multi = this.hasAttribute('multi');
    this.picked = new Set();
    const field = document.createElement('x-input');
    field.setAttribute('label', this.getAttribute('label'));
    root.querySelector('.list').before(field);
    this.list = root.querySelector('[role=listbox]');
    this.input = root.querySelector('x-input').shadowRoot.querySelector('input');
    this.lit = -1;
    let wait = 0;
    this.input.addEventListener('input', () => {
      this.clear();
      clearTimeout(wait);
      const typed = this.input.value.split(/[ ,]/)[0].trim().toLowerCase();
      if (typed) wait = setTimeout(() => this.show(typed), 150);
    });
    this.input.addEventListener('keydown', event => {
      const rows = this.rows();
      if (event.key === 'ArrowDown' && rows.length) { event.preventDefault(); this.light((this.lit + 1) % rows.length); }
      else if (event.key === 'ArrowUp' && rows.length) { event.preventDefault(); this.light((this.lit + rows.length - 1) % rows.length); }
      else if (event.key === 'Enter' && this.lit >= 0) { event.preventDefault(); this.choose(rows[this.lit]); }
    });
  }
  rows() { return [...this.querySelectorAll('x-dropdown-item')]; }
  clear() { for (const row of this.rows()) row.remove(); this.list.hidden = true; this.lit = -1; this.input.setAttribute('aria-expanded', 'false'); }
  show(typed) {
    for (const place of PLACES.filter(item => item.toLowerCase().startsWith(typed))) {
      const row = document.createElement('x-dropdown-item');
      const words = document.createElement('x-say');
      words.setAttribute('say', place);
      row.dataset.place = place;
      row.append(words);
      this.append(row);
      if (this.multi) row.shadowRoot.querySelector('.row').setAttribute('aria-selected', String(this.picked.has(place)));
    }
    this.list.hidden = !this.rows().length;
    this.input.setAttribute('aria-expanded', String(!this.list.hidden));
  }
  light(index) {
    this.lit = index;
    this.rows().forEach((row, at) => { const inner = row.shadowRoot.querySelector('.row'); inner.classList.toggle('highlighted', at === index); if (!this.multi) inner.setAttribute('aria-selected', String(at === index)); });
  }
  choose(row) {
    // Several choices: a row ticks or unticks, and the list stays open with what was typed.
    if (this.multi) {
      const place = row.dataset.place;
      if (this.picked.has(place)) this.picked.delete(place); else this.picked.add(place);
      row.shadowRoot.querySelector('.row').setAttribute('aria-selected', String(this.picked.has(place)));
      return note(this.id, [...this.picked].join('+'));
    }
    this.input.value = row.dataset.place; this.clear(); note(this.id, row.dataset.place);
  }
});
customElements.define('x-closed', class extends HTMLElement { connectedCallback() { if (this.done) return; this.done = true; const root = this.attachShadow({ mode: 'closed' }); root.innerHTML = '<label>Closed field <input type="text"></label>'; } });
define('x-button', (host, root) => {
  root.innerHTML = '<button type="button" style="padding:8px 14px"><slot></slot></button>';
  root.querySelector('button').addEventListener('click', () => note('saved', 'yes'));
});
</script></body></html>`;

// A form with no file field in it at all, the way Google's application form is made: the résumé's button makes
// the field when it is pressed and asks the computer's file dialog for it. Beside it a box that says files can be
// dropped on it, and a second upload, for a transcript, whose button only says "Upload". kind: 'button' (the
// buttons ask for the dialog), 'zone' (no buttons; the box takes what is dropped on it), 'closed' (the buttons do
// nothing a file could be given to, and the box takes nothing). The page writes down what it got and shows the
// file's name, as such forms do.
const BUTTON_UPLOAD_PAGE = kind => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Button Co</title></head>
<body><h1>Apply for Data Analyst</h1><form action="/applied" method="get"><label>First name <input id="first" name="first" required></label>
<div class="field"><p>Upload your résumé*</p><div id="zone"><p>Drag and drop your résumé</p><p>or</p><button id="browse" type="button">Browse for résumé</button><p>PDF or DOCX, up to 2 MB</p></div><p id="shown"></p></div>
<div class="field"><p>Transcript (optional)</p><div><button id="browse2" type="button">Upload</button></div><p id="shown2"></p></div>
<div class="field"><p>Cover letter</p><p>Be sure to include an updated cover letter</p><div><button id="browse3" type="button">Upload cover letter</button></div><p id="shown3"></p></div>
<p id="got"></p><p id="got2"></p><p id="got3"></p><p id="asked">0</p><button>Send application</button></form>
<script>const kind = '${kind}';
const take = async (file, got, shown) => { document.getElementById(got).textContent = file.name + '|' + file.size + '|' + (await file.text()).slice(0, 8); document.getElementById(shown).textContent = file.name; };
const ask = (got, shown) => () => { document.getElementById('asked').textContent = String(Number(document.getElementById('asked').textContent) + 1);
  if (kind === 'closed') return;
  const input = document.createElement('input'); input.type = 'file'; input.addEventListener('change', () => { if (input.files[0]) take(input.files[0], got, shown); }); input.click(); };
if (kind === 'zone') { document.getElementById('browse').remove(); document.getElementById('browse2').closest('.field').remove(); document.getElementById('browse3').closest('.field').remove();
  const zone = document.getElementById('zone'); zone.addEventListener('dragover', event => event.preventDefault());
  zone.addEventListener('drop', event => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) take(file, 'got', 'shown'); });
} else { document.getElementById('browse').addEventListener('click', ask('got', 'shown')); document.getElementById('browse2').addEventListener('click', ask('got2', 'shown2'));
  document.getElementById('browse3').addEventListener('click', ask('got3', 'shown3')); }</script></body></html>`;

// 来源菜单: an application form whose upload buttons open a menu of sources instead of the computer's file dialog,
// made as the form of an applicant tracking system many employers share is made (Example Co here). Each button
// ("Select" under "Add Resume*", "Add Cover Letter", "Add Portfolio") opens a box of its own, all three children of
// the page's body and all with the same id, named by no button: Dropbox, "File" (a label for a 1 px input that
// opens the dialog), typing the file in, a close link and a LinkedIn frame. Escape is heard only inside a box; the
// button again, the close link or a click outside shut it. The page counts every press (presses) and writes down
// which input got which file (got0 to got2, gotx). kind: '' as it is; 'plain' (the "File" item is a plain row
// that opens nothing, and the input shows with the box; the box stays open once a file is in); 'two' (two file
// fields come with the box, and no item for this computer); 'elsewhere' (Dropbox and typing only).
// 来源菜单, a dialog whose way out undoes: the button (which says nothing of how it stands) opens a dialog. kind:
// '' one file field, made when it opens, with "Cancel" (takes the file out again and shuts it) and "Done" (shuts
// it); 'confirm' the same field with "Cancel" and "Upload" (only that puts the file on the form, as some dialogs
// do); 'blind' an item "Upload a file" that makes an input never put in the page (the page then says only "1 file
// selected") and "Close", which throws the file away.
const KEEP_UPLOAD_PAGE = kind => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Example Co</title></head>
<body><h1>Apply for Data Analyst</h1><form action="/applied" method="get"><p><label>First name <input name="first"></label></p>
<h3>Resume*</h3><p><button type="button" id="open">Upload resume</button></p><p id="got"></p><p id="presses">{}</p><button>Send application</button></form>
<div id="dlg" role="dialog" style="display:none;position:fixed;top:160px;left:60px;width:280px;background:#fff;border:1px solid #000;padding:12px"></div>
<script>const kind = '${kind}';
const counts = {};
function pressed(key) { counts[key] = (counts[key] || 0) + 1; document.getElementById('presses').textContent = JSON.stringify(counts); }
const dlg = document.getElementById('dlg');
const got = document.getElementById('got');
let held = null;
const button = (key, words, then) => { const item = document.createElement('button'); item.type = 'button'; item.id = key; item.textContent = words; item.addEventListener('click', () => { pressed(key); then(); }); return item; };
const hide = () => { dlg.style.display = 'none'; };
function build() {
  if (kind === 'blind') {
    dlg.append(button('item', 'Upload a file', () => {
      const input = document.createElement('input'); input.type = 'file';
      input.addEventListener('change', () => { held = input.files[0] || null; got.textContent = held ? '1 file selected' : ''; });
      input.click();
    }), ' ', button('close', 'Close', () => { held = null; got.textContent = ''; hide(); }));
    return;
  }
  dlg.innerHTML = '<p>Choose your resume</p><p><input id="f" type="file" aria-label="File"></p><p id="row"></p>';
  const input = document.getElementById('f');
  input.addEventListener('change', () => { held = input.files[0] || null; if (kind !== 'confirm') got.textContent = held ? held.name : ''; });
  const out = () => { input.value = ''; held = null; got.textContent = ''; hide(); };
  document.getElementById('row').append(button('cancel', 'Cancel', out), ' ', kind === 'confirm'
    ? button('upload', 'Upload', () => { got.textContent = input.files[0] ? input.files[0].name : 'nothing'; hide(); })
    : button('done', 'Done', hide));
}
document.getElementById('open').addEventListener('click', () => {
  pressed('open');
  if (!dlg.firstChild) build();
  dlg.style.display = 'block';
});</script></body></html>`;

const MENU_UPLOAD_PAGE = kind => {
  const clip = 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0';
  const file = n => (kind === 'plain' ? `<div class="jv-add-attachment-item"><span tabindex="0" role="button" data-press="file-${n}">File</span> <input id="file-input-${n}" type="file" aria-label="File"></div>`
    : kind === 'two' ? `<div class="jv-add-attachment-item"><label for="file-input-${n}">Your file</label><input id="file-input-${n}" type="file" style="${clip}"></div><div class="jv-add-attachment-item"><label for="extra-${n}">Another file</label><input id="extra-${n}" type="file" style="${clip}"></div>`
      : kind === 'elsewhere' ? ''
        : `<div class="jv-add-attachment-item"><label class="jv-text-block" for="file-input-${n}"><i class="icon"></i> <span tabindex="0" role="button" data-press="file-${n}">File</span></label><input id="file-input-${n}" type="file" style="${clip}"></div>`);
  const kinds = ['Resume', 'Cover Letter', 'Portfolio'];
  const box = n => `<div class="jv-add-attachment" id="attachmentDropdown" data-n="${n}" role="dialog" aria-label="Attachment Options" aria-hidden="true" tabindex="-1" style="display:none;position:absolute;width:262px;background:#fff;border:1px solid #888;padding:8px">
<div class="jv-add-attachment-item"><span tabindex="0" role="button" data-press="dropbox-${n}"><i class="icon"></i> Dropbox</span></div><hr>${file(n)}
<div class="jv-add-attachment-item"><span tabindex="0" role="button" data-press="paste-${n}"><i class="icon"></i> Type or Paste ${kinds[n]}</span></div>
<a class="jv-close" href="" tabindex="0" data-press="close-${n}"><i class="icon icon-close"><span>Close</span></i></a>
<div><iframe title="LinkedIn Embedded Content" data-linkedin="${n}" style="height:40px;border:0"></iframe></div></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Example Co</title></head>
<body><h1>Apply for Data Analyst</h1><form action="/applied" method="get"><p><label>First name <input name="first" required></label></p>
<div><h3 id="jv-resume-header">Add Resume*</h3><p>To ensure your application is properly evaluated, attach your resume.</p>
<div id="attachResume"><div id="resumePick"><button class="jv-button" type="button" aria-haspopup="true" aria-labelledby="jv-resume-header" aria-expanded="false" data-box="0">Select <i class="icon"></i></button></div><ul class="jv-file-list" id="list0"></ul></div></div>
<div><h3>Additional Files (optional)</h3><span><button class="jv-button" type="button" aria-haspopup="true" aria-expanded="false" aria-label="Add Cover Letter" data-box="1">Add Cover Letter</button></span>
<button class="jv-button" type="button" aria-haspopup="true" aria-expanded="false" data-box="2">Add Portfolio</button><ul class="jv-file-list" id="list1"></ul></div>
<p id="got0"></p><p id="got1"></p><p id="got2"></p><p id="gotx"></p><p id="presses">{}</p><button>Send application</button></form>
${[0, 1, 2].map(box).join('\n')}
<script>const kind = '${kind}';
const counts = {};
function pressed(key) { counts[key] = (counts[key] || 0) + 1; document.getElementById('presses').textContent = JSON.stringify(counts); }
const boxes = [...document.querySelectorAll('body > .jv-add-attachment')];
const buttons = [...document.querySelectorAll('button[data-box]')];
const isOpen = n => boxes[n].style.display === 'block';
function hide(n) { boxes[n].style.display = 'none'; boxes[n].setAttribute('aria-hidden', 'true'); buttons[n].setAttribute('aria-expanded', 'false'); }
function show(n) {
  boxes.forEach((item, other) => { if (other !== n) hide(other); });
  const rect = buttons[n].getBoundingClientRect();
  boxes[n].style.top = (rect.bottom + scrollY + 4) + 'px'; boxes[n].style.left = (rect.left + scrollX) + 'px';
  boxes[n].style.display = 'block'; boxes[n].setAttribute('aria-hidden', 'false'); buttons[n].setAttribute('aria-expanded', 'true');
}
buttons.forEach((button, n) => button.addEventListener('click', () => { pressed('select-' + n); if (isOpen(n)) hide(n); else show(n); }));
document.addEventListener('click', event => boxes.forEach((box, n) => { if (isOpen(n) && !box.contains(event.target) && !buttons[n].contains(event.target)) hide(n); }));
document.querySelectorAll('[data-press]').forEach(item => item.addEventListener('click', event => {
  pressed(item.dataset.press);
  if (item.matches('a')) { event.preventDefault(); hide(Number(item.closest('.jv-add-attachment').dataset.n)); }
}));
boxes.forEach((box, n) => box.addEventListener('keyup', event => { if (event.key === 'Escape') hide(n); }));
document.querySelectorAll('iframe[data-linkedin]').forEach(frame => {
  frame.srcdoc = '<button type="button">Apply With LinkedIn</button>';
  frame.addEventListener('load', () => frame.contentDocument.querySelector('button').addEventListener('click', () => pressed('linkedin-' + frame.dataset.linkedin)));
});
document.querySelectorAll('.jv-add-attachment input[type=file]').forEach(input => input.addEventListener('change', async () => {
  const file = input.files[0];
  if (!file) return;
  const n = Number(input.closest('.jv-add-attachment').dataset.n);
  document.getElementById(input.id.startsWith('extra') ? 'gotx' : 'got' + n).textContent = file.name + '|' + file.size + '|' + (await file.text()).slice(0, 8);
  const row = document.createElement('li'); row.textContent = file.name; document.getElementById(n ? 'list1' : 'list0').append(row);
  if (n === 0) document.getElementById('resumePick').style.display = 'none';
  if (kind !== 'plain') hide(n);
}));</script></body></html>`;
};

// Questions with choices, drawn the ways application forms draw them: the real radio button see-through and stretched
// over its own label; shrunk to a dot beside a label that stands in for it; lying under a picture of itself; and a
// checkbox under its label. Then two ordinary fields that carry a hint meant for passwords and codes (sites put it
// there to keep the browser's own autofill away), and a real box for a code.
// 申请页面记录: a form whose page says who is signed in, with planted words in its rows, a password and a code box.
// Two answers already given, one set in Claude's tab and another in the user's (?by=hand): chips with a "Remove …"
// button each (React-Select's way), and a select2 box named by the choice it shows. The list must be the same in both.
// Also: a switch that writes On or Off, rows where only the chosen one says "Selected" out of sight, a dropdown drawn
// as a plain box with a dropdown class, bootstrap-select, a file already given shown by its name, and Yes / No
// buttons whose chosen one is marked by a class ("selected", "is-selected", "active").
const RECORD_ANSWERS = {
  claude: { skills: ['Saffron Cartography', 'Juniper Weaving'], nation: 'Peru', on: true, place: 0, notice: 1, file: 'Saffron_letter_v3.pdf', picks: [0, 1, 0] },
  hand: { skills: ['Moss Telemetry'], nation: 'Canada', on: false, place: 1, notice: 2, file: 'Juniper motivation draft.docx', picks: [1, 0, 1] },
};
// Yes / No questions drawn as two buttons, the chosen one marked by its class only (a class that holds "select").
const CHOSEN_BUTTONS = [['Willing to relocate?', 'selected'], ['Open to travel?', 'is-selected'], ['Available to start now?', 'active']];
const NOTICES = ['', 'Two weeks', 'One calendar month or longer than that', 'None'];
const RECORD_FORM_PAGE = answers => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Record Co</title></head><body>
<h1>Signed in as zephyrine.planted@example.net</h1><h2>Your application</h2>
<form action="/applied" method="get">
<p><label for="r-first">First name</label> <input id="r-first" name="first" required></p>
<p><label for="r-last">Last name</label> <input id="r-last" name="last"></p>
<p><label for="r-email">Email</label> <input id="r-email" name="email" type="email"></p>
<p><label for="r-phone">Phone</label> <input id="r-phone" name="phone" type="tel"></p>
<p><label for="r-city">Current city</label> <select id="r-city" name="city"><option value="">Choose…</option><option>Quillhaven North</option><option>Brackenridge Polytechnic campus</option><option>Elsewhere</option></select></p>
<p><label for="r-notes">Notes for the recruiter</label> <textarea id="r-notes" name="notes"></textarea></p>
<p><label for="r-pw">Account password</label> <input id="r-pw" name="pw" type="password"></p>
<p><label for="r-otp">One-time code</label> <input id="r-otp" name="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></p>
<p><label for="r-file">Resume</label> <input id="r-file" name="resume" type="file"></p>
<div id="r-zone">Drag and drop your resume here <span id="r-chosen"></span></div>
<p><label id="r-skills-label" for="r-skills">Skills</label></p><div class="select__control"><div class="select__value-container select__value-container--is-multi">${answers.skills.map(skill => `<div class="select__multi-value"><div class="select__multi-value__label">${skill}</div><div role="button" class="select__multi-value__remove" aria-label="Remove ${skill}">×</div></div>`).join('')}<div class="select__input-container"><input id="r-skills" class="select__input" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off"></div></div></div>
<div class="form-group"><label for="r-nation">Nationality</label><select id="r-nation" name="nation" class="select2-hidden-accessible" tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;clip:rect(0 0 0 0)">${['', 'Peru', 'Canada', 'Chile'].map(c => `<option${c === answers.nation ? ' selected' : ''}>${c || 'Choose…'}</option>`).join('')}</select><span class="select2 select2-container"><span class="selection"><span class="select2-selection select2-selection--single" role="combobox" aria-haspopup="true" aria-expanded="false" tabindex="0" aria-labelledby="select2-r-nation-container"><span class="select2-selection__rendered" id="select2-r-nation-container" title="${answers.nation}">${answers.nation}</span><span class="select2-selection__arrow" role="presentation"><b role="presentation"></b></span></span></span></span></div>
<p id="r-remote-label">Open to remote work</p><button type="button" role="switch" aria-checked="${answers.on}" aria-labelledby="r-remote-label" class="sw ${answers.on ? 'sw_on_ab12' : 'sw_off_cd34'}"><span class="thumb"></span><span class="sw-text">${answers.on ? 'On' : 'Off'}</span></button>
<p id="r-place-label">Where do you want to work?</p><div role="radiogroup" aria-labelledby="r-place-label">${['Remote', 'Office'].map((words, at) => `<div role="radio" aria-checked="${answers.place === at}" tabindex="${answers.place === at ? 0 : -1}" class="place"><span>${words}</span>${answers.place === at ? '<span style="position:absolute;opacity:0">Selected</span>' : ''}</div>`).join('')}</div>
<p id="r-state-label">Country of residence</p><div class="dropdown"><div role="button" tabindex="0" class="dropdown-toggle" style="cursor:pointer">${answers.nation}</div></div>
<div class="form-group"><label for="r-notice">Notice period</label><div class="dropdown bootstrap-select"><select id="r-notice" class="selectpicker" tabindex="-98" style="position:absolute;opacity:0;width:1px;height:1px">${NOTICES.map((c, at) => `<option${at === answers.notice ? ' selected' : ''}>${c || 'Choose…'}</option>`).join('')}</select><button type="button" class="btn dropdown-toggle btn-light" data-toggle="dropdown" role="combobox" aria-owns="bs-select-1" aria-haspopup="listbox" aria-expanded="false" title="${NOTICES[answers.notice]}"><div class="filter-option"><div class="filter-option-inner"><div class="filter-option-inner-inner">${NOTICES[answers.notice]}</div></div></div></button></div></div>
${CHOSEN_BUTTONS.map(([question, chosen], at) => `<p id="r-yn-${at}">${question}</p><div class="btn-group" role="group" aria-labelledby="r-yn-${at}">${['Yes', 'No'].map((words, pick) => `<button type="button" class="btn choice${answers.picks[at] === pick ? ` ${chosen}` : ''}">${words}</button>`).join('')}</div>`).join('')}
<div class="upload"><p>Cover letter</p><div class="file-row"><span class="file-name">${answers.file}</span><button type="button" aria-label="Remove ${answers.file}">×</button></div></div>
<script>document.getElementById('r-file').addEventListener('change', event => { const file = event.target.files[0]; if (file) document.getElementById('r-chosen').textContent = file.name + ' Remove'; });</script>
<button type="submit">Submit application</button>
</form></body></html>`;

// 申请页面记录, PR B, the gate: one form, served with two sets of answers already in it (v=1, v=2) and filled in with two
// more by each hand. The skeletons of the two visits must be the same byte for byte: no answer, no state, no value.
// The rows drawn from divs mark the chosen one by aria-checked, a class (one plain, one hashed) and the roving
// tabindex; the dropdown draws its choice beside its input as React-Select does; the page also carries planted words
// in places a skeleton must not take them from (a value, a data attribute, an href, a style, a comment, a script).
// The widgets that show an answer in their structure (the main thread's probe for PR #94), each as real sites draw
// them, with two sets of answers. Each widget alone (/record-gate?c=name) and all of them on the gate page.
const GATE_LONG = 'United Kingdom of Great Britain and Northern Ireland';
const GATE_ANSWERS = {
  1: { shift: 1, visa: 'yes', agree: true, country: 'Peru', gender: 'Male', skills: ['Python'], years: 0, level: 'Bachelor', roving: 0 },
  2: { shift: 2, visa: 'no', agree: false, country: GATE_LONG, gender: 'I do not wish to answer this question at all', skills: ['Tableau', 'Looker dashboards'], years: 2, level: 'Doctorate or other terminal degree', roving: 2 },
};
const GATE_WIDGETS = {
  // Rows that draw a tick only in the chosen one (the indicator is rendered only when checked).
  tick: a => `<p id="w-shift">Preferred start</p><div role="radiogroup" aria-labelledby="w-shift">${['Mornings', 'Evenings'].map((words, at) =>
    `<button type="button" role="radio" aria-checked="${a.shift === at + 1}" data-state="${a.shift === at + 1 ? 'checked' : 'unchecked'}" id="w-shift-${at}" class="rb">${a.shift === at + 1 ? '<span class="ind" data-state="checked"></span>' : ''}</button><label for="w-shift-${at}">${words}</label>`).join('')}</div>`,
  // Native radios in a wrapper in a label; the chosen label has another generated class.
  hashed: a => `<fieldset><legend>Will you need a visa?</legend>${['yes', 'no'].map(v =>
    `<label class="opt sc-a1 ${a.visa === v ? 'kLmNoP' : 'qRsTuV'}"><span class="wrap"><input type="radio" name="w-visa" value="${v}"${a.visa === v ? ' checked' : ''}></span> ${v === 'yes' ? 'Yes' : 'No'}</label>`).join('')}</fieldset>`,
  // One checkbox: a generated class on its label and a tick drawn when it is on.
  lone: a => `<p><label class="cb ${a.agree ? 'cb_on__x7Yq2' : 'cb_base__m3Kp9'}"><input type="checkbox" name="w-terms" class="sr"${a.agree ? ' checked' : ''}><span class="box">${a.agree ? '<svg viewBox="0 0 8 8"><path d="M1 4l2 2 4-4"/></svg>' : ''}</span> I accept the privacy notice</label></p>`,
  // Yes / No as two plain buttons, the chosen one with a CSS-module class.
  buttons: a => `<div class="_field_y2cw4_1"><label class="_label_y2cw4_9" for="w-yn">Are you authorised to work here?</label><div class="_yesno_y2cw4_143" id="w-yn">${['yes', 'no'].map(v =>
    `<button type="button" class="_container_pjyt6_1 _option_y2cw4_33${a.visa === v ? ' _active_y2cw4_58' : ''}">${v === 'yes' ? 'Yes' : 'No'}</button>`).join('')}</div></div>`,
  // A button that opens a list and shows the choice, with the choice also in its title.
  title: a => `<p id="w-country">Country of residence</p><button type="button" aria-haspopup="listbox" aria-labelledby="w-country" title="${a.country}" class="dd"><span class="dd-value">${a.country}</span></button>`,
  // Workday's prompt: the choice inside the button's aria-label, between the label and "Required".
  prompt: a => `<label id="w-degree-label" for="w-degree">Degree</label><button type="button" id="w-degree" aria-haspopup="listbox" aria-label="Degree ${a.level} Required" class="css-1x">${a.level}</button>`,
  // React-Select: the choice beside the input, a live region that says it.
  live: a => `<p><span id="w-pronoun-label">Pronouns</span></p><div class="select__control"><div class="select__value-container"><div class="select__single-value">${a.gender}</div><div class="select__input-container" data-value=""><input id="w-pronoun" class="select__input" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="w-pronoun-label" autocomplete="off"></div></div></div><span id="w-aria-selection" aria-live="polite" class="a11y">option ${a.gender}, selected.</span>`,
  // Chips beside the input, each with a button named after it.
  chips: a => `<p><label id="w-skills-label" for="w-skills">Tools</label></p><div class="select__control"><div class="select__value-container select__value-container--is-multi">${a.skills.map(skill => `<div class="select__multi-value"><div class="select__multi-value__label">${skill}</div><div role="button" class="select__multi-value__remove" aria-label="Remove ${skill}"><svg viewBox="0 0 8 8"><path d="M1 1l6 6"/></svg></div></div>`).join('')}<div class="select__input-container"><input id="w-skills" class="select__input" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off"></div></div></div>`,
  // A segmented control: plain buttons with aria-pressed, the pressed one with a generated class.
  pressed: a => `<p id="w-years">Years of experience</p><div role="group" aria-labelledby="w-years">${['0 to 1', '2 to 4', '5 or more'].map((words, at) =>
    `<button type="button" aria-pressed="${a.years === at}" class="seg ${a.years === at ? 'seg-a8f3e' : 'seg-01bc2'}">${words}</button>`).join('')}</div>`,
  // Select2: the page's own list out of sight, and a box after it that shows the choice, also in its title.
  select2: a => `<div class="form-group"><label for="w-nation">Nationality</label><select id="w-nation" name="w-nation" class="select2-hidden-accessible" tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;clip:rect(0 0 0 0)">${['', 'Peru', GATE_LONG, 'Canada'].map(c => `<option${c === a.country ? ' selected' : ''}>${c || 'Choose…'}</option>`).join('')}</select><span class="select2 select2-container"><span class="selection"><span class="select2-selection select2-selection--single" role="combobox" aria-haspopup="true" aria-expanded="false" tabindex="0" aria-labelledby="select2-w-nation-container"><span class="select2-selection__rendered" id="select2-w-nation-container" title="${a.country}">${a.country}</span><span class="select2-selection__arrow" role="presentation"><b role="presentation"></b></span></span></span></span></div>`,
  // The answers so far, shown again as plain words further down (a summary beside the form).
  summary: a => `<fieldset><legend>Are you over 18?</legend><label><input type="radio" name="w-adult" value="yes"${a.visa === 'yes' ? ' checked' : ''}> Yes</label> <label><input type="radio" name="w-adult" value="no"${a.visa === 'no' ? ' checked' : ''}> No</label></fieldset><section class="summary"><div><div><div><dl><dt>Over 18</dt><dd>${a.visa === 'yes' ? 'Yes' : 'No'}</dd></dl></div></div></div></section>`,
  // A switch: a generated class, a thumb, and "On" / "Off" written inside it.
  toggle: a => `<p id="w-remote">Open to remote work</p><button type="button" role="switch" aria-checked="${a.agree}" aria-labelledby="w-remote" class="sw ${a.agree ? 'sw_on_ab12' : 'sw_off_cd34'}"><span class="thumb"></span><span class="sw-text">${a.agree ? 'On' : 'Off'}</span></button>`,
  // Rows that say "Selected" in words only a screen reader gets, in the chosen row.
  srtext: a => `<p id="w-place">Where do you want to work?</p><div role="radiogroup" aria-labelledby="w-place">${['Remote', 'Office'].map((words, at) =>
    `<div role="radio" aria-checked="${a.shift === at + 1}" tabindex="${a.shift === at + 1 ? 0 : -1}" class="place"><span>${words}</span>${a.shift === at + 1 ? '<span class="sr">Selected</span>' : ''}</div>`).join('')}</div>`,
  // A dropdown drawn as a plain box that only shows the choice, with a dropdown class.
  plain: a => `<p id="w-state">Country of citizenship</p><div class="dropdown"><div role="button" tabindex="0" class="dropdown-toggle" style="cursor:pointer">${a.country}</div></div>`,
  // bootstrap-select: the page's own list beside a button that shows the choice, also in its title.
  bootstrap: a => `<div class="form-group"><label for="w-notice">Notice period</label><div class="dropdown bootstrap-select"><select id="w-notice" class="selectpicker" tabindex="-98" style="position:absolute;opacity:0;width:1px;height:1px">${['', 'Two weeks', 'One calendar month or longer than that', 'None'].map((c, at) => `<option${at === a.shift ? ' selected' : ''}>${c || 'Choose…'}</option>`).join('')}</select><button type="button" class="btn dropdown-toggle btn-light" data-toggle="dropdown" role="combobox" aria-owns="bs-select-1" aria-haspopup="listbox" aria-expanded="false" title="${a.shift === 1 ? 'Two weeks' : 'One calendar month or longer than that'}"><div class="filter-option"><div class="filter-option-inner"><div class="filter-option-inner-inner">${a.shift === 1 ? 'Two weeks' : 'One calendar month or longer than that'}</div></div></div></button></div></div>`,
  // A file already given, its name shown with a button to take it away.
  filechip: a => `<div class="upload"><p>Writing sample</p><div class="file-row"><span class="file-name">${a.shift === 1 ? 'letter_final_v3.pdf' : 'Motivation 2026 draft.docx'}</span><button type="button" aria-label="Remove ${a.shift === 1 ? 'letter_final_v3.pdf' : 'Motivation 2026 draft.docx'}">×</button></div></div>`,
  // Yes / No as two buttons, the chosen one marked only by a class that holds "select" (or "active").
  chosenbtn: a => ['selected', 'is-selected', 'active'].map((chosen, at) => `<p id="w-yn-${at}">${['Willing to relocate?', 'Open to travel?', 'Available to start now?'][at]}</p><div class="btn-group" role="group" aria-labelledby="w-yn-${at}">${['yes', 'no'].map(v =>
    `<button type="button" class="btn choice${(a.visa === v) === (at !== 1) ? ` ${chosen}` : ''}">${v === 'yes' ? 'Yes' : 'No'}</button>`).join('')}</div>`).join(''),
  // Plain buttons with a roving tabindex: the chosen one 0, the others -1.
  roving: a => `<p id="w-size">Team size</p><div role="toolbar" aria-labelledby="w-size">${['Small', 'Medium', 'Large'].map((words, at) =>
    `<button type="button" class="size" tabindex="${a.roving === at ? 0 : -1}">${words}</button>`).join('')}</div>`,
};
const GATE_STYLE = '.sr{position:absolute;opacity:0}.rb{width:18px;height:18px}.box{display:inline-block;width:14px;height:14px;border:1px solid #888}';
// One widget alone (or all), in a form of its own.
const RECORD_WIDGET_PAGE = (names, answers) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Gate Co</title><style>${GATE_STYLE}</style></head><body><h1>Your application</h1>
<form action="/applied" method="get"><p><label for="w-first">First name</label> <input id="w-first" name="first"></p><p><label for="w-mail">Email</label> <input id="w-mail" name="email" type="email"></p>
${names.map(name => GATE_WIDGETS[name](GATE_ANSWERS[answers])).join('\n')}
<p><label for="w-cv">Resume</label> <input id="w-cv" name="resume" type="file"></p><button type="submit">Submit application</button></form></body></html>`;
const RECORD_GATE_PAGE = answers => {
  const a = answers === 2
    ? { city: 'Elsewhere', sponsor: 'no', shift: 2, shown: 'Prefer not to say', agree: false, note: 'A different and much longer note about the role', token: 'tok-222-planted', given: 'Other Words Here' }
    : { city: 'Quillhaven North', sponsor: 'yes', shift: 1, shown: 'Male', agree: true, note: 'Zephyrine short note', token: 'tok-111-planted', given: 'Zephyrine Okonkwo-Marsh' };
  const row = (n, words) => `<div role="radio" class="shift-row${a.shift === n ? ' is-on x9qa' : ''}" aria-checked="${a.shift === n}" tabindex="${a.shift === n ? 0 : -1}">${words}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Gate Co</title><style>
.sel{display:flex;width:320px;height:36px;border:1px solid #888}.sel-value{position:absolute;padding:8px}.sel input{width:300px;height:30px;border:0;opacity:1}
#g-note{display:block;width:420px;height:60px;overflow:auto;border:1px solid #888}.chat{position:fixed;right:8px;bottom:8px;width:200px;height:60px;background:#eef}
.shift-row{display:inline-block;padding:6px 10px;border:1px solid #888}${GATE_STYLE}</style></head><body>
<!-- planted: zephyrine.planted@example.net -->
<script type="application/json" id="g-profile">{"firstName":"Zephyrine","email":"zephyrine.planted@example.net","city":"Quillhaven"}</script>
<p>Signed in as zephyrine.planted@example.net · <a href="mailto:zephyrine.planted@example.net">Email us</a></p>
<h1>Your application</h1>
<form action="/applied" method="get" data-email="zephyrine.planted@example.net" style="background:url(&quot;Quillhaven&quot;)">
<input type="hidden" name="token" value="${a.token}">
<p><label for="zephyrine-name">Full name</label> <input id="zephyrine-name" class="zephyrine-box" name="fullname" value="${a.given}"></p>
<p><label for="g-city">Current city</label> <select id="g-city" name="city"><option value="">Choose…</option>${['Quillhaven North', 'Elsewhere', 'Somewhere Else'].map(city => `<option${a.city === city ? ' selected' : ''}>${city}</option>`).join('')}</select></p>
<fieldset><legend>Will you need sponsorship?</legend>
<label><input type="radio" name="sponsor" value="yes"${a.sponsor === 'yes' ? ' checked' : ''}> Yes</label> <label><input type="radio" name="sponsor" value="no"${a.sponsor === 'no' ? ' checked' : ''}> No</label></fieldset>
<p id="g-shift-label">Preferred shift</p><div role="radiogroup" aria-labelledby="g-shift-label">${row(1, 'Days')} ${row(2, 'Nights')}</div>
<p><span id="g-gender-label">Gender</span></p>
<div class="sel"><div class="sel-value">${a.shown}</div><input id="g-gender" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="g-gender-label" autocomplete="off"></div>
<p><label><input type="checkbox" name="agree"${a.agree ? ' checked' : ''}> I agree to be contacted</label></p>
<p><span id="g-note-label">A note for the team</span></p><div id="g-note" contenteditable="true" role="textbox" aria-labelledby="g-note-label">${a.note}</div>
${Object.values(GATE_WIDGETS).map(widget => widget(GATE_ANSWERS[answers])).join('\n')}
<p><label for="g-file">Resume</label> <input id="g-file" name="resume" type="file"></p>
<button type="submit">Submit application</button>
</form>
<div class="chat" role="complementary">Hi Zephyrine, need help?</div>
</body></html>`;
};

// 申请页面记录, PR B: a form with a cookie banner over its first field (OneTrust's own box), a frame of the same site
// with fields in it, and another site's frame: the fixture that shows what lies over a field, and frames kept.
const RECORD_FRAME_PAGE = port => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Frame Co</title><style>
body{margin:0;font:16px sans-serif}form{padding:20px}#onetrust-banner-sdk{position:fixed;left:0;right:0;top:0;height:120px;padding:12px;background:#fff;border-bottom:1px solid #ccc;z-index:11}</style></head><body>
<form action="/applied" method="get"><h1>Contact details</h1>
<p><label for="c-first">First name</label> <input id="c-first" name="first" required></p>
<p style="margin-top:80px"><label for="c-email">Email</label> <input id="c-email" name="email" type="email"></p>
<iframe title="More questions" style="width:520px;height:110px;border:0" srcdoc="&lt;p&gt;&lt;label for=years&gt;Years of experience&lt;/label&gt; &lt;input id=years name=years type=number&gt;&lt;/p&gt;&lt;p&gt;&lt;label for=phone&gt;Phone&lt;/label&gt; &lt;input id=phone name=phone type=tel&gt;&lt;/p&gt;"></iframe>
<iframe title="Scheduler" src="http://other-site.localhost:${port}/blank" width="300" height="80"></iframe>
<p><button type="submit">Next</button></p></form>
<div id="onetrust-banner-sdk" role="region" aria-label="Cookie consent"><p>We use cookies to make this site work.</p><button type="button">Accept all</button> <button type="button">Reject all</button></div>
</body></html>`;

// 申请页面记录: labels the rules for chips and choices must not take: a button named by a box of its own, a send
// button in one box with a dropdown, a label element beside an aria-labelledby that points at nothing, a field that
// holds its own label's words, and a dropdown's clear button (which is no element).
const RECORD_LABELS_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Labels Co</title></head><body><h1>Your application</h1><form action="/applied" method="get">
<p><label for="l-first">First name</label> <input id="l-first" name="first"></p>
<p><label for="l-phone">Phone</label> <input id="l-phone" name="phone" type="tel" aria-labelledby="gone-id"></p>
<p><label for="l-city">City</label> <input id="l-city" name="city" value="City"></p>
<div class="row"><input role="combobox" aria-autocomplete="list" aria-expanded="false" aria-label="School" autocomplete="off"><button type="button">Add another school</button></div>
<div class="row"><p id="l-team">Team</p><div role="combobox" aria-haspopup="listbox" aria-expanded="false" tabindex="0" aria-labelledby="l-team">Select One</div><button type="button" class="clear">Clear</button></div>
<p><label for="l-cv">Resume</label> <input id="l-cv" type="file"></p>
<button type="button" aria-labelledby="l-up-words"><span id="l-up-words">Upload cover letter</span></button>
<div><input role="combobox" aria-autocomplete="list" aria-expanded="false" aria-label="Referral" autocomplete="off"> <button type="submit" aria-labelledby="l-send-words"><span id="l-send-words">Submit application</span></button></div>
</form></body></html>`;

const CHOICE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Questions · Smoke Co</title><style>
fieldset{border:0;margin:14px 0;padding:0}.opt{position:relative;display:block;width:260px;padding:10px 14px;margin:6px 0;border:1px solid #888;border-radius:8px}
.opt input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0}.dot{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.pill{display:inline-block;padding:8px 14px;margin:4px 0;border:1px solid #888;border-radius:20px}.under{position:relative;width:260px;height:38px;margin:6px 0}
.under input{position:absolute;left:8px;top:10px}.under .face{position:absolute;inset:0;z-index:2;padding:8px 14px;background:#fff;border:1px solid #888;border-radius:8px}</style></head>
<body><h1>Application questions</h1><form action="/answered" method="get">
<fieldset><legend>Will you now or in the future require sponsorship for employment visa status?</legend>
<label class="opt"><input type="radio" name="sponsor" value="yes"><span>Yes</span></label><label class="opt"><input type="radio" name="sponsor" value="no"><span>No</span></label></fieldset>
<fieldset><legend>Veteran status</legend>
<input class="dot" type="radio" name="veteran" value="is" id="vet-is"><label class="pill" for="vet-is">I am a protected veteran</label><br>
<input class="dot" type="radio" name="veteran" value="not" id="vet-not"><label class="pill" for="vet-not">I am not a protected veteran</label></fieldset>
<fieldset><legend>Gender</legend><div class="under"><input type="radio" name="gender" value="decline" aria-label="Decline to self-identify"><div class="face">Decline to self-identify</div></div></fieldset>
<label class="opt"><input type="checkbox" name="certify" value="yes"><span>I certify that my answers are true</span></label>
<p><label>LinkedIn profile <input name="linkedin" type="text" autocomplete="one-time-code"></label></p>
<p><label>Preferred first name <input name="preferred" type="text" autocomplete="new-password"></label></p>
<p><label>Verification code <input name="otp" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label></p>
<button type="button">Save answers</button></form></body></html>`;

// A form the way Meta Careers builds it: the box that holds the whole page is marked aria-hidden="true" ("not for
// screen readers") although no dialog is open and every field is in plain view. Inside it, a field kept for robots
// in a small box of its own, marked the same way and pushed off the page. The Review button opens a real dialog over
// the page.
const MARKED_HIDDEN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Marked Co</title>
<style>html,body{margin:0;height:100%}#scrollview{height:100vh;overflow-y:auto}#inner{padding:16px}label{display:block;margin:8px 0}</style></head>
<body><div id="scrollview" aria-hidden="true"><div id="inner"><h1>Apply for Data Analyst</h1><form action="/applied" method="get">
<label>First name <input name="first"></label><label>Email <input name="email" type="email"></label>
<div aria-hidden="true" style="position:absolute;left:-5000px"><label>Leave this empty <input name="website" tabindex="-1"></label></div>
<button type="button" role="combobox" aria-expanded="false">Country</button>
<button type="button" onclick="document.getElementById('sure').showModal()">Review</button>
<button>Submit application</button></form></div></div>
<dialog id="sure"><p>Have you checked your answers?</p><button type="button" onclick="this.closest('dialog').close()">Not yet</button></dialog></body></html>`;

// Dropdowns and choices a page draws itself, the ways application forms draw them. All of it sits in a box marked
// aria-hidden, as on Meta Careers, whose two dropdowns the first one is built after: a button that says it is a
// combobox and opens a box with a search field and a list, of which only the first rows are there until the
// search is typed in (the rows come a moment later). Then a dropdown with no role anywhere, whose list is put at
// the end of the page; a field that suggests places as you type (two of them read the same); tiles that are radio
// buttons and a button that is a switch; a menu that opens under the mouse; and two things to click that say
// nothing about themselves, one of which deletes. Last, a box that reads "Select" and cannot be typed in: a click
// opens its list, whose rows carry no role.
const WIDGET_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>More questions · Smoke Co</title><style>
html,body{margin:0;height:100%;font:14px sans-serif}#scrollview{height:100vh;overflow-y:auto}#inner{position:relative;padding:16px;min-height:1400px}p{margin:14px 0}
.pop{position:absolute;z-index:9;width:280px;max-height:150px;overflow:auto;margin:0;padding:0;list-style:none;background:#fff;border:1px solid #888}
.pop ul{list-style:none;margin:0;padding:0}.pop li,.pop .row{padding:6px 10px}.pop li{cursor:pointer}
.dd,.tile{display:inline-block;padding:8px 12px;border:1px solid #888;border-radius:6px;cursor:pointer}.more{position:relative;display:inline-block}
.more .menu{display:none;position:absolute;left:100%;top:0;padding:0 8px;background:#fff;border:1px solid #888;white-space:nowrap}.more:hover .menu{display:block}
.answer{display:flex;gap:8px;align-items:center;margin:6px 0}.hand{cursor:pointer}</style></head>
<body><div id="scrollview" aria-hidden="true"><div id="inner"><h1>More questions</h1><form action="/answered" method="get">
<input type="hidden" name="code" value="+1"><input type="hidden" name="dept"><input type="hidden" name="how" value="email"><input type="hidden" name="news" value="no"><input type="hidden" name="refs" value="0"><input type="hidden" name="heard">
<p><button type="button" id="code-button" role="combobox" aria-label="Code" aria-controls="code-pop" aria-expanded="false"><span>Code</span> <span id="code-now">+1</span></button></p>
<p><span class="dd" id="dept">Department: <b id="dept-now">Choose one</b></span></p>
<p><label>Current city <input id="city" name="city" role="combobox" aria-autocomplete="list" aria-controls="city-list" aria-expanded="false" autocomplete="off"></label></p>
<div role="radiogroup" aria-label="How should we reach you?"><div class="tile" role="radio" aria-checked="true" tabindex="0" data-how="email">By email</div>
<div class="tile" role="radio" aria-checked="false" tabindex="-1" data-how="phone">By phone</div></div>
<p><button type="button" id="news-button" role="switch" aria-checked="false">Email me job news</button></p>
<p><span class="more"><span>More actions</span><span class="menu"><a href="#help">Get help with this form</a></span></span></p>
<p><span id="another">Add another reference</span></p><p><span id="wipe">Delete my answers</span></p>
<p id="site-bar"><a href="#home">Careers home</a></p>
<div role="radiogroup" aria-label="Are you a veteran?"><div class="answer"><input type="radio" name="vet" value="yes" aria-labelledby="vet-yes"><div id="vet-yes" class="hand">I am a veteran</div></div>
<div class="answer"><label><input type="radio" name="vet" value="no"> <span class="hand">I am not a veteran</span></label></div>
<div class="answer"><input type="radio" name="vet" value="skip" aria-label="I choose not to say"><span class="hand">I choose not to say</span></div></div>
<p><label>How did you hear about us? <input id="heard-box" readonly placeholder="Select" autocomplete="off"></label></p>
<p style="margin-top:900px"><button type="button" id="notes-button" aria-expanded="false">Show the notes</button> <a href="#notes" id="notes-link" hidden>Read the notes</a></p></form></div></div><script>
const form = document.querySelector('form');
const set = (name, value) => { form.elements[name].value = value; };
const make = (tag, text, attributes = {}) => { const item = document.createElement(tag); item.textContent = text; for (const key in attributes) item.setAttribute(key, attributes[key]); return item; };
const CODES = ['+93 Afghanistan', '+355 Albania', '+213 Algeria', '+376 Andorra', '+244 Angola', '+1 Canada', '+86 China', '+971 United Arab Emirates', '+44 United Kingdom', '+1 United States Minor Outlying Islands', '+1 United States'];
const code = document.getElementById('code-button');
code.addEventListener('click', () => {
  const open = document.getElementById('code-pop');
  code.setAttribute('aria-expanded', String(!open));
  if (open) { open.remove(); return; }
  setTimeout(() => {
    const box = make('div', '', { id: 'code-pop', class: 'pop', style: 'left:' + code.offsetLeft + 'px;top:' + (code.offsetTop + code.offsetHeight) + 'px' });
    const search = make('input', '', { 'aria-label': 'Search', 'aria-autocomplete': 'list' });
    const list = make('ul', '', { role: 'listbox' });
    const draw = rows => list.replaceChildren(...rows.map(text => {
      const row = make('li', text, { role: 'option', 'aria-selected': 'false' });
      row.addEventListener('click', () => { set('code', text.split(' ')[0]); document.getElementById('code-now').textContent = text.split(' ')[0]; box.remove(); code.setAttribute('aria-expanded', 'false'); code.focus(); });
      return row;
    }));
    let timer = 0;
    search.addEventListener('input', () => { list.replaceChildren(); clearTimeout(timer); timer = setTimeout(() => draw(CODES.filter(text => text.toLowerCase().includes(search.value.trim().toLowerCase()))), 160); });
    draw(CODES.slice(0, 5));
    box.append(search, list);
    document.getElementById('inner').append(box);
    search.focus();
  }, 80);
});
const dept = document.getElementById('dept');
dept.addEventListener('click', () => {
  const open = document.getElementById('dept-pop');
  if (open) { open.remove(); return; }
  const at = dept.getBoundingClientRect();
  const box = make('div', '', { id: 'dept-pop', class: 'pop', style: 'left:' + at.left + 'px;top:' + at.bottom + 'px' });
  for (const text of ['Engineering', 'Data and Analytics', 'Operations']) {
    const row = make('div', text, { class: 'row' });
    row.addEventListener('click', () => { set('dept', text); document.getElementById('dept-now').textContent = text; box.remove(); });
    box.append(row);
  }
  document.body.append(box);
});
const city = document.getElementById('city');
let wait = 0;
city.addEventListener('input', () => {
  document.getElementById('city-list')?.remove();
  city.setAttribute('aria-expanded', 'false');
  clearTimeout(wait);
  const typed = city.value.split(',')[0].trim().toLowerCase();
  if (typed) wait = setTimeout(() => {
    const list = make('ul', '', { id: 'city-list', class: 'pop', role: 'listbox', style: 'left:' + city.offsetLeft + 'px;top:' + (city.offsetTop + city.offsetHeight) + 'px' });
    for (const text of ['Menlo Park, CA', 'Menlo Park, CA', 'West Menlo Park, CA', 'Pinehaven, CA', 'New York, NY'].filter(place => place.toLowerCase().includes(typed))) {
      const row = make('li', text, { role: 'option' });
      row.addEventListener('click', () => { city.value = text; list.remove(); city.setAttribute('aria-expanded', 'false'); });
      list.append(row);
    }
    document.getElementById('inner').append(list);
    city.setAttribute('aria-expanded', 'true');
  }, 180);
});
for (const tile of document.querySelectorAll('.tile')) {
  tile.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.tile')) { other.setAttribute('aria-checked', String(other === tile)); other.tabIndex = other === tile ? 0 : -1; }
    set('how', tile.dataset.how);
  });
}
const news = document.getElementById('news-button');
news.addEventListener('click', () => { const on = news.getAttribute('aria-checked') !== 'true'; news.setAttribute('aria-checked', String(on)); set('news', on ? 'yes' : 'no'); });
document.getElementById('another').addEventListener('click', () => set('refs', String(Number(form.elements.refs.value) + 1)));
document.getElementById('wipe').addEventListener('click', () => set('refs', 'wiped'));
for (const words of document.querySelectorAll('.answer > .hand')) words.addEventListener('click', () => words.parentElement.querySelector('input').click());
const bar = document.getElementById('site-bar');
let rest = 0;
document.getElementById('scrollview').addEventListener('scroll', () => { bar.style.visibility = 'hidden'; clearTimeout(rest); rest = setTimeout(() => { bar.style.visibility = ''; }, 200); });
const heard = document.getElementById('heard-box');
heard.addEventListener('click', () => {
  const open = document.getElementById('heard-pop');
  if (open) { open.remove(); return; }
  const at = heard.getBoundingClientRect();
  const box = make('div', '', { id: 'heard-pop', class: 'pop', style: 'left:' + at.left + 'px;top:' + at.bottom + 'px' });
  for (const text of ['Company website', 'I work here now', 'Job board or social media', 'Career fair or event', 'Staffing agency']) {
    const row = make('div', text, { class: 'row' });
    row.addEventListener('click', () => { set('heard', text); heard.value = text; box.remove(); });
    box.append(row);
  }
  document.body.append(box);
});
const notes = document.getElementById('notes-button');
notes.addEventListener('click', () => { document.getElementById('notes-link').hidden = false; notes.setAttribute('aria-expanded', 'true'); });
</script></body></html>`;

// A page of Workday's application form ("My Information"), built after what such a page really holds. Three
// dropdowns that are buttons: each names itself with its choice in the name ("State Select One"), and puts its
// list at the end of the page, where it fades in, takes the keyboard, and scrolls back to its chosen row a moment
// after it opened (the third one's fade stays at nothing for a while, as every fade does in a page that is not
// being drawn). Two search prompts: a box that says nothing of a list; a click opens one at the end of the page
// with only the rows in view drawn, Enter looks for what was typed and takes the only hit by itself, a row with an
// arrow opens a further list, the choice is kept beside the box, and neither Escape nor a second click closes the
// list, only a click elsewhere. A box for robots, clipped to nothing where it stands. And a field that keeps
// what was typed only when it is left.
const WORKDAY_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>My Information · Smoke Co Careers</title><style>
body{margin:0;font:14px sans-serif}main{max-width:420px;margin:0 auto;padding:16px 16px 500px}.field{margin:14px 0}.field label{display:block;margin-bottom:4px;font-weight:bold}
.field input{box-sizing:border-box;width:300px;height:32px}.sel{width:300px;height:36px;padding:0 10px;text-align:left;border:1px solid #888;border-radius:4px;background:#fff}.gone{display:none}
.menu{position:absolute;z-index:30;opacity:0;transition:opacity .15s}.menu.late{transition-delay:4s}
.menu ul{width:300px;max-height:200px;overflow-y:auto;margin:0;padding:0;list-style:none;background:#fff;border:1px solid #888;outline:0}
.menu li{height:32px;padding:0 10px;line-height:32px;cursor:pointer}.menu li[aria-selected=true]{background:#dde}
.trap{position:relative;height:0}.trap label,.trap input{position:absolute;clip:rect(1px,1px,1px,1px);clip-path:polygon(0 0,0 0,0 0,0 0);overflow:clip;width:1px;height:0;margin:0;padding:0;border:0}
.ms{box-sizing:border-box;width:300px;padding:3px 6px;border:1px solid #888;border-radius:4px}.ms input{width:240px;height:26px;border:0;outline:0}
.ms ul{margin:0;padding:0;list-style:none}.ms li{display:inline-block;margin:2px 0;padding:2px 8px;border-radius:10px;background:#dde}
.prompt{position:absolute;z-index:30;width:300px;background:#fff;border:1px solid #888}.grid{position:relative;overflow:auto}.grid .inner{position:relative}
.grid [role=option]{position:absolute;left:0;right:0;height:32px;line-height:32px;cursor:pointer}.leaf{display:flex;gap:8px;align-items:center;padding:0 10px}
.leaf input{margin:0}.chev{width:7px;height:7px;margin-left:auto;border:solid #555;border-width:2px 2px 0 0;transform:rotate(45deg)}.none{padding:8px 10px;color:#555}.err{color:#b00}
</style></head><body><main><h1>My Information</h1><form action="/answered" method="get">
<div class="trap"><label for="bee">Enter website. This input is for robots only, do not enter if you're human.</label><input data-automation-id="beecatcher" name="website" type="text" id="bee"></div>
<div class="field" data-automation-id="formField-source"><label for="source--source">How Did You Hear About Us?<abbr title="required">*</abbr></label>
<div class="ms" data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect" tabindex="-1"><div data-automation-id="multiselectInputContainer">
<ul role="listbox" tabindex="0" data-automation-id="selectedItemList" aria-label="items selected"></ul>
<input enterkeyhint="search" placeholder="Search" aria-required="true" autocomplete="off" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="ms-source" id="source--source"></div></div></div>
<div class="field" data-automation-id="formField-country"><label for="country--country">Country<abbr title="required">*</abbr></label>
<div><button aria-haspopup="listbox" type="button" aria-label="Country United States of America Required" name="country" id="country--country" class="sel" value="United States of America">United States of America</button><input type="text" class="gone" value="United States of America"></div></div>
<div class="field"><label for="address--line1">Address Line 1<abbr title="required">*</abbr></label><input id="address--line1" name="line1" aria-required="true" autocomplete="off">
<div class="err" id="line1-error" hidden>Error: The field Address Line 1 is required and must have a value.</div></div>
<div class="field"><label for="address--city">City</label><input id="address--city" name="town" autocomplete="off"></div>
<div class="field" data-automation-id="formField-countryRegion"><label for="address--countryRegion">State</label>
<div><button aria-haspopup="listbox" type="button" aria-label="State Select One" name="countryRegion" id="address--countryRegion" class="sel" value="">Select One</button><input type="text" class="gone" value=""></div></div>
<div class="field" data-automation-id="formField-phoneType"><label for="phoneNumber--phoneType">Phone Device Type<abbr title="required">*</abbr></label>
<div><button aria-haspopup="listbox" type="button" aria-label="Phone Device Type Select One Required" name="phoneType" id="phoneNumber--phoneType" class="sel" value="">Select One</button><input type="text" class="gone" value=""></div></div>
<div class="field" data-automation-id="formField-countryPhoneCode"><label for="phoneNumber--countryPhoneCode">Country Phone Code<abbr title="required">*</abbr></label>
<div class="ms" data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect" tabindex="-1"><div data-automation-id="multiselectInputContainer">
<ul role="listbox" tabindex="0" data-automation-id="selectedItemList" aria-label="items selected"><li role="option"><div data-automation-id="selectedItem">United States of America (+1)</div></li></ul>
<input enterkeyhint="search" placeholder="Search" aria-required="true" autocomplete="off" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="ms-code" id="phoneNumber--countryPhoneCode"></div></div></div>
</form></main><script>
var answers = { country: 'United States of America', code: 'United States of America (+1)' };
var make = function (tag, text, attributes) { var item = document.createElement(tag); item.textContent = text || ''; for (var key in attributes || {}) item.setAttribute(key, attributes[key]); return item; };
var CODES = ('Afghanistan (+93)|Albania (+355)|Algeria (+213)|Andorra (+376)|Angola (+244)|Argentina (+54)|Armenia (+374)|Australia (+61)|Austria (+43)|Bahamas (+1)|Bangladesh (+880)|Belgium (+32)|Bolivia (+591)|Brazil (+55)|Bulgaria (+359)'
  + '|Cambodia (+855)|Cameroon (+237)|Canada (+1)|Chile (+56)|China (+86)|Colombia (+57)|Costa Rica (+506)|Croatia (+385)|Cuba (+53)|Cyprus (+357)|Denmark (+45)|Ecuador (+593)|Egypt (+20)|Equatorial Guinea (+240)|Estonia (+372)'
  + '|Ethiopia (+251)|Fiji (+679)|Finland (+358)|France (+33)|Germany (+49)|Ghana (+233)|Greece (+30)|Guatemala (+502)|Guinea (+224)|Guinea-Bissau (+245)|Hungary (+36)|Iceland (+354)|India (+91)|Indonesia (+62)|Ireland (+353)'
  + '|Israel (+972)|Italy (+39)|Jamaica (+1)|Japan (+81)|Kenya (+254)|Mexico (+52)|Netherlands (+31)|New Zealand (+64)|Nigeria (+234)|Norway (+47)|Papua New Guinea (+675)|Peru (+51)|Poland (+48)|Portugal (+351)|Singapore (+65)'
  + '|South Africa (+27)|Spain (+34)|Sweden (+46)|Switzerland (+41)|Thailand (+66)|Turkey (+90)|Ukraine (+380)|United Arab Emirates (+971)|United Kingdom (+44)|United States of America (+1)|Vietnam (+84)|Zimbabwe (+263)').split('|');
var STATES = ('Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|District of Columbia|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota'
  + '|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont'
  + '|Virginia|Washington|West Virginia|Wisconsin|Wyoming').split('|');
var HEARD = [{ text: 'Smoke Co Corporate Website', rows: ['Careers page', 'Company blog'] }, { text: 'I currently work at/for Smoke Co', rows: ['Employee', 'Contractor'] },
  { text: 'Job Board or Social Media', rows: ['Glassdoor', 'Handshake', 'Indeed', 'LinkedIn'] }, { text: 'Career Fair or Recruiting Event', rows: ['Campus career fair', 'Conference'] },
  { text: 'Staffing Agency', rows: ['Agency recruiter', 'Agency website'] }];

function select(id, key, rows, late) {
  var button = document.getElementById(id);
  var label = document.querySelector('label[for="' + id + '"]').firstChild.nodeValue;
  var required = / Required$/.test(button.getAttribute('aria-label'));
  var menu = null;
  var timer = 0;
  function close(focus) {
    if (!menu) return;
    clearTimeout(timer);
    menu.remove();
    menu = null;
    button.removeAttribute('aria-expanded');
    button.removeAttribute('aria-controls');
    if (focus) button.focus();
  }
  function choose(text) {
    var none = text === 'Select One';
    button.textContent = text;
    button.value = none ? '' : text;
    button.nextElementSibling.value = button.value;
    button.setAttribute('aria-label', label + ' ' + text + (required ? ' Required' : ''));
    answers[key] = button.value;
    close(true);
  }
  function toChosen(list) {
    var row = list.querySelector('[aria-selected=true]');
    if (row) list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
  }
  function open() {
    var at = button.getBoundingClientRect();
    var outer = make('div');
    var box = make('div', '', { 'class': 'menu' + (late ? ' late' : ''), style: 'left:' + (at.left + scrollX) + 'px;top:' + (at.bottom + scrollY) + 'px' });
    var list = make('ul', '', { role: 'listbox', tabindex: '-1', id: id + '-menu' });
    ['Select One'].concat(rows).forEach(function (text, index) {
      var row = make('li', '', { role: 'option', id: id + '-row-' + index, 'data-value': index ? text : '' });
      row.append(make('div', text));
      if (text === button.textContent) { row.setAttribute('aria-selected', 'true'); list.setAttribute('aria-activedescendant', row.id); }
      if (!index && required) row.setAttribute('aria-disabled', 'true');
      else row.addEventListener('click', function () { choose(text); });
      list.append(row);
    });
    list.addEventListener('keydown', function (event) { if (event.key === 'Escape') close(true); });
    box.append(list);
    outer.append(box);
    document.body.append(outer);
    menu = outer;
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', list.id);
    requestAnimationFrame(function () { if (menu !== outer) return; box.style.opacity = '1'; list.focus(); toChosen(list); });
    timer = setTimeout(function () { toChosen(list); }, 350);
  }
  button.addEventListener('click', function () { if (menu) close(false); else open(); });
  document.addEventListener('mousedown', function (event) { if (menu && !menu.contains(event.target) && event.target !== button) close(false); });
}
select('address--countryRegion', 'state', STATES);
select('country--country', 'country', CODES.map(function (text) { return text.replace(/ [(].*/, ''); }));
select('phoneNumber--phoneType', 'device', ['Landline', 'Mobile'], true);

function prompt(id, key, tree) {
  var input = document.getElementById(id);
  var widget = input.getAttribute('data-uxi-multiselect-id');
  var holder = input.closest('[data-uxi-widget-type=multiselect]');
  var pills = holder.querySelector('[data-automation-id=selectedItemList]');
  var top = tree.map(function (item) { return typeof item === 'string' ? { text: item } : item; });
  var leaves = top.reduce(function (all, item) { return all.concat(item.rows ? item.rows.map(function (text) { return { text: text }; }) : [item]); }, []);
  var pop = null;
  var grid = null;
  var inner = null;
  var shown = [];
  var wait = 0;
  function close() {
    if (!pop) return;
    clearTimeout(wait);
    pop.remove();
    pop = null;
    input.value = '';
    input.removeAttribute('data-automation-id');
  }
  function choose(text) {
    var kept = make('li', '', { role: 'option' });
    kept.append(make('div', text, { 'data-automation-id': 'selectedItem', title: text }));
    pills.replaceChildren(kept);
    answers[key] = text;
    close();
  }
  function rowFor(item, index) {
    var row = make('div', '', { role: 'option', 'data-automation-id': 'menuItem', tabindex: '-1', 'aria-setsize': shown.length, 'aria-posinset': index + 1,
      'aria-label': item.text + ' not checked', 'aria-selected': 'false', style: 'top:' + index * 32 + 'px' });
    var leaf = make('div', '', { 'class': 'leaf', 'data-automation-id': 'promptLeafNode', 'data-automation-checked': 'Not Checked', 'data-uxi-multiselectlistitem-hassidecharm': String(Boolean(item.rows)) });
    if (!item.rows) leaf.append(make('input', '', { type: 'radio', 'aria-checked': 'false', 'data-automation-id': 'radioBtn', tabindex: '-1' }));
    leaf.append(make('div', item.text, { 'data-automation-id': 'promptOption', 'data-automation-label': item.text }));
    if (item.rows) leaf.append(make('span', '', { 'class': 'chev' }));
    row.append(leaf);
    row.addEventListener('click', function () { if (item.rows) show(item.rows.map(function (text) { return { text: text }; })); else choose(item.text); });
    return row;
  }
  function draw() {
    var first = Math.max(0, Math.floor(grid.scrollTop / 32) - 2);
    var rows = [];
    for (var index = first; index < Math.min(shown.length, first + 15); index += 1) rows.push(rowFor(shown[index], index));
    if (!shown.length) rows.push(make('div', 'No matches found', { 'class': 'none' }));
    inner.replaceChildren.apply(inner, rows);
  }
  function show(list) {
    shown = list;
    inner.style.height = Math.max(32, list.length * 32) + 'px';
    grid.style.height = Math.max(32, Math.min(list.length, 10) * 32) + 'px';
    grid.scrollTop = 0;
    draw();
  }
  function open() {
    var at = holder.getBoundingClientRect();
    var outer = make('div');
    pop = make('div', '', { 'class': 'prompt', 'data-associated-widget': widget, 'data-automation-type': 'singleSelectPrompt', 'data-automation-id': 'responsiveMonikerPrompt', 'data-uxi-widget-type': 'prompt',
      style: 'left:' + (at.left + scrollX) + 'px;top:' + (at.bottom + scrollY) + 'px' });
    var lists = make('div', '', { 'data-uxi-widget-type': 'multiselectlist' });
    grid = make('div', '', { 'class': 'grid ReactVirtualized__Grid ReactVirtualized__List', role: 'listbox', 'data-automation-id': 'activeListContainer', 'aria-label': 'Options Expanded' });
    inner = make('div', '', { 'class': 'inner ReactVirtualized__Grid__innerScrollContainer', role: 'presentation' });
    grid.addEventListener('scroll', draw);
    grid.append(inner);
    lists.append(grid);
    pop.append(lists);
    outer.append(pop);
    document.body.append(outer);
    input.setAttribute('data-automation-id', 'searchBox');
    show(top);
  }
  input.addEventListener('click', function () { if (!pop) open(); });
  input.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!pop) open();
    var words = input.value.trim().toLowerCase();
    clearTimeout(wait);
    wait = setTimeout(function () {
      var hits = words ? leaves.filter(function (item) { return item.text.toLowerCase().indexOf(words) >= 0; }) : top;
      if (words && hits.length === 1) choose(hits[0].text);
      else show(hits);
    }, 150);
  });
  document.addEventListener('mousedown', function (event) { if (pop && !pop.contains(event.target) && event.target !== input) close(); });
}
prompt('source--source', 'source', HEARD);
prompt('phoneNumber--countryPhoneCode', 'code', CODES);

var line1 = document.getElementById('address--line1');
line1.addEventListener('blur', function () { answers.line1 = line1.value; document.getElementById('line1-error').hidden = Boolean(line1.value); });
</script></body></html>`;

// A second job at the same company, and an application form that never says which job or company it is for.
// A form whose every choice is a box to type in that keeps only a row of its list, as the React-Select library
// draws them (Greenhouse's application pages are built so): the list opens for the mouse, not for typing alone;
// the row taken shows beside the box, which stays empty; what is typed and left is dropped; each has a "Toggle
// flyout" button; a list with nothing to offer says "No options" in a line that is no row. School and Location are
// looked up as you type, under the list's own wording; School opens with the start of its list (more rows than a
// reading holds), shows what of that fits at once and the looked-up rows a moment later, with a spinner meanwhile.
// "Where are you based?" is a box that says it suggests, has no list and keeps what is typed.
const BOXED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Boxed Co</title><style>
body{font:14px sans-serif;margin:16px}.select{margin:10px 0;max-width:420px}.select__control{display:flex;border:1px solid #888;border-radius:4px;min-height:34px;cursor:default}
.select__value-container{flex:1;display:flex;flex-wrap:wrap;align-items:center;position:relative;padding:2px 8px}.select__placeholder,.select__single-value{position:absolute;left:8px}
.select__placeholder{color:#888}.select__input{border:0;outline:0;background:transparent;width:100%;font:inherit}.select__input-container{flex:1;min-width:40px}
.select__multi-value{display:flex;gap:4px;background:#eee;margin:2px;padding:0 4px}.select__menu{position:absolute;z-index:5;width:420px;max-height:180px;overflow:auto;background:#fff;border:1px solid #888}
.select__option,.select__menu-notice{padding:6px 10px}.select-shell{position:relative}.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.required-input{position:absolute;opacity:0;pointer-events:none;bottom:0;left:0;width:100%}fieldset{border:0;padding:0;margin:0}</style></head>
<body><h2>Apply for this job</h2><form id="application-form" action="/answered" method="get">
<p><label for="first">First Name*</label> <input id="first" name="first"></p>
<div class="questions"><fieldset class="phone-input"><legend class="visually-hidden">Phone</legend><div data-select="country" data-label="Country*" data-required="1"></div>
<p><label for="phone">Phone*</label> <input id="phone" name="phone" type="tel"></p></fieldset>
<div data-select="location" data-label="Location (City)" data-async="places"></div></div>
<p><label for="based">Where are you based?</label> <input id="based" name="based" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off"></p>
<div class="education--container"><div class="education--form"><div class="education--header"><p class="body">Education</p></div><hr>
<div data-select="school--0" data-label="School*" data-required="1" data-async="schools" data-preload="1"></div>
<div data-select="degree--0" data-label="Degree*" data-required="1" data-options="High School|Associate's Degree|Bachelor's Degree|Master's Degree|Doctor of Philosophy (Ph.D.)"></div>
<div data-select="start-month--0" data-label="Start date month*" data-required="1" data-options="January|February|March|April|May|June|July|August|September|October|November|December"></div>
<p><label for="start-year--0">Start date year*</label> <input id="start-year--0" name="startYear" type="number" aria-label="Start date year"></p></div></div>
<div data-select="auth" data-label="Are you currently authorized to work in the United States of America?*" data-required="1" data-options="Yes|No"></div>
<div data-select="identity" data-label="How would you describe your gender identity? (mark all that apply)" data-multi="1" data-options="Man|Woman|Non-binary|I prefer not to answer"></div>
<p><label><input type="checkbox" name="sms" value="yes"> Text me about this application</label></p>
<p><label><input type="checkbox" name="truth" value="yes"> I confirm that the information above is true</label></p>
<p><button type="submit">Submit application</button></p></form>
<script>
const LISTS = { places: ['San Jose, California, United States', 'San Jose, Costa Rica', 'San Jose del Monte, Bulacan, Philippines', 'Pinehaven, California, United States'],
  schools: ['Sample Arts and Science College - Pinehaven', 'Pinehaven College', 'Example University - Pinehaven', 'Example University - Lakehaven', 'Meadowridge University'] };
const TREES = 'Alder|Aspen|Birch|Cedar|Cypress|Dogwood|Elm|Fir|Hazel|Hemlock|Juniper|Larch|Linden|Magnolia|Maple|Oak|Palm|Pine|Poplar|Redwood|Spruce|Willow'.split('|');
const PRELOAD = ['Sample Arts and Science College - Pinehaven'].concat(TREES.map(name => name + ' Valley College'), TREES.map(name => name + ' Technical Institute'), ['Meadowridge University']);
const COUNTRIES = ['United States +1'].concat('Afghanistan +93|Albania +355|Algeria +213|Andorra +376|Angola +244|Argentina +54|Armenia +374|Australia +61|Austria +43|Bahamas +1|Bahrain +973|Bangladesh +880|Belgium +32|Bolivia +591|Brazil +55|Bulgaria +359|Cambodia +855|Cameroon +237|Canada +1|Chile +56|China +86|Colombia +57|Croatia +385|Cuba +53|Cyprus +357|Denmark +45|Ecuador +593|Egypt +20|Estonia +372|Ethiopia +251|Fiji +679|Finland +358|France +33|Georgia +995|Germany +49|Ghana +233|Greece +30|Hungary +36|Iceland +354|India +91|Indonesia +62|Ireland +353|Italy +39|Japan +81|Kenya +254|United Kingdom +44|United States Minor Outlying Islands +1'.split('|'));
for (const host of document.querySelectorAll('[data-select]')) {
  const id = host.dataset.select, multi = host.dataset.multi === '1', source = host.dataset.async, need = host.dataset.required === '1', pre = host.dataset.preload === '1' ? PRELOAD : null;
  const all = id === 'country' ? COUNTRIES : (host.dataset.options || '').split('|').filter(Boolean);
  host.className = 'select';
  host.innerHTML = '<div class="select__container"><label id="' + id + '-label" class="select__label" for="' + id + '"></label><div class="select-shell">'
    + '<span role="log" aria-live="polite" class="visually-hidden"></span><div><div class="select__control"><div class="select__value-container">'
    + '<div class="select__placeholder" id="react-select-' + id + '-placeholder">Select...</div><div class="select__input-container"><input id="' + id + '" class="select__input" role="combobox" '
    + 'aria-autocomplete="list" aria-haspopup="true" aria-expanded="false" aria-labelledby="' + id + '-label"' + (need ? ' aria-required="true"' : '') + ' type="text" autocomplete="off"></div></div>'
    + '<div class="select__indicators"><div class="select__loading-indicator" aria-hidden="true" hidden>...</div><button type="button" aria-label="Toggle flyout" tabindex="-1">v</button></div></div></div>'
    + '<input type="hidden" name="' + id + '"></div></div>';
  host.querySelector('label').textContent = host.dataset.label;
  const input = host.querySelector('.select__input'), control = host.querySelector('.select__control'), shell = host.querySelector('.select-shell');
  const store = host.querySelector('input[type=hidden]'), holder = host.querySelector('.select__value-container'), placeholder = host.querySelector('.select__placeholder');
  const spinner = host.querySelector('.select__loading-indicator');
  let chosen = [], menu = null, timer = 0, drawn = null;
  // Like the library, it draws again only what changed: a choice that stands keeps its node.
  const draw = () => {
    const same = drawn === chosen.join('|');
    drawn = chosen.join('|');
    if (same) holder.querySelectorAll('.select__single-value').forEach(node => { node.hidden = Boolean(input.value); });
    else holder.querySelectorAll('.select__single-value, .select__multi-value').forEach(node => node.remove());
    for (const value of same ? [] : chosen) {
      const node = document.createElement('div');
      if (multi) {
        node.className = 'select__multi-value';
        node.innerHTML = '<div class="select__multi-value__label"></div><div role="button">x</div>';
        node.firstChild.textContent = value;
        node.lastChild.setAttribute('aria-label', 'Remove ' + value);
        node.lastChild.onmousedown = event => { event.preventDefault(); event.stopPropagation(); chosen = chosen.filter(item => item !== value); draw(); };
      } else {
        // A dialling code is drawn in pieces ("+" and "1" each in a span of its own), as the real pages draw it.
        node.className = 'select__single-value';
        const code = /^(.*) \\+(\\d+)$/.exec(value);
        if (code) { node.innerHTML = '<span></span> <span>+</span><span></span>'; node.firstChild.textContent = code[1]; node.lastChild.textContent = code[2]; } else node.textContent = value;
        node.hidden = Boolean(input.value);
      }
      holder.insertBefore(node, input.parentElement);
    }
    placeholder.hidden = chosen.length > 0 || Boolean(input.value);
    store.value = chosen.join('; ');
    // The library's own way of making a choice required: a hidden input, there until something is chosen.
    shell.querySelector('.required-input')?.remove();
    if (need && !chosen.length) shell.insertAdjacentHTML('beforeend', '<input class="required-input" tabindex="-1" aria-hidden="true" required>');
  };
  const found = () => {
    const typed = input.value.trim().toLowerCase();
    if (source) return typed.length < 2 ? [] : LISTS[source].filter(name => name.toLowerCase().includes(typed));
    return all.filter(name => !(multi && chosen.includes(name)) && name.toLowerCase().includes(typed));
  };
  const take = name => { chosen = multi ? chosen.concat(name) : [name]; input.value = ''; close(); draw(); };
  const show = (list, notice) => {
    if (!menu) {
      menu = document.createElement('div');
      menu.className = 'select__menu';
      menu.innerHTML = '<div class="select__menu-list" role="listbox" id="react-select-' + id + '-listbox"></div>';
      menu.onmousedown = event => event.preventDefault();
      shell.appendChild(menu);
    }
    const box = menu.firstChild;
    box.textContent = '';
    if (!list.length) { const none = document.createElement('div'); none.className = 'select__menu-notice'; none.textContent = notice; box.appendChild(none); }
    list.forEach((name, at) => {
      const row = document.createElement('div');
      row.className = 'select__option';
      row.id = 'react-select-' + id + '-option-' + at;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(chosen.includes(name)));
      row.textContent = name;
      row.onclick = () => take(name);
      box.appendChild(row);
    });
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', box.id);
  };
  const local = () => (pre || []).filter(name => name.toLowerCase().includes(input.value.trim().toLowerCase()));
  const open = () => {
    clearTimeout(timer);
    spinner.hidden = true;
    if (!source) return show(found(), 'No options');
    if (input.value.trim().length < 2) return show(local(), 'No options');
    show(local(), 'Loading...');
    spinner.hidden = false;
    timer = setTimeout(() => { spinner.hidden = true; if (menu) show(found(), 'No options'); }, pre ? 600 : 300);
  };
  function close() { clearTimeout(timer); spinner.hidden = true; menu?.remove(); menu = null; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-controls'); }
  control.addEventListener('mousedown', event => {
    if (event.target.closest('[role=button]')) return;
    if (document.activeElement !== input) { input.focus(); open(); } else if (!menu) open(); else if (event.target !== input) close();
    if (event.target !== input) event.preventDefault();
  });
  // Typing narrows a list that is open, and brings none by itself.
  input.addEventListener('input', () => { draw(); if (menu) open(); });
  input.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
  input.addEventListener('blur', () => { input.value = ''; close(); draw(); });
  draw();
}
</script></body></html>`;
// 跑腿 and 长列表: a form of two pages for the helper path, with lists of 250 places (a select, and a list the page
// draws itself and narrows as you type, built like BOXED_PAGE's), and on its second page a password and a card
// field for the picture. Next goes on by itself; nothing here sends anything.
const PLAN_PLACES = ['United States', 'United States Minor Outlying Islands', 'United Kingdom', 'United Arab Emirates', 'Korea, Republic of', 'Canada', 'Mexico', 'France', 'Germany', 'Japan']
  .concat(Array.from({ length: 240 }, (_, index) => `Land ${String(index + 1).padStart(3, '0')}`));
const planSelect = (id, label) => `<p><label for="${id}">${label}</label> <select id="${id}" name="${id}"><option value="">Select…</option>${PLAN_PLACES.map(name => `<option>${name}</option>`).join('')}</select></p>`;
const planDrawn = (id, label) => `<div data-select="${id}" data-label="${label}" data-options="${PLAN_PLACES.join('|')}"></div>`;
const PLAN_PAGE = step => `${BOXED_PAGE.slice(0, BOXED_PAGE.indexOf('<body>')).replace('Apply · Boxed Co', `Apply · Northwind Plan · step ${step}`)}<body><h2>Step ${step} of 2</h2><form id="plan-form" onsubmit="return false">`
  + (step === 1 ? `<p><label for="first">First name</label> <input id="first" name="first" required></p>${planSelect('residence', 'Country of residence')}${planDrawn('home', 'Home country')}`
    + '<p><label><input type="checkbox" id="agree" name="agree"> I agree to the terms</label></p><p><button type="button" id="next" onclick="location.href=\'/plan-form?step=2\'">Next</button></p>'
    : `<p><label for="city">City</label> <input id="city" name="city"></p>${planSelect('citizen', 'Citizenship')}${planDrawn('nation', 'Nationality')}`
    + '<p><label for="pw">Create a password</label> <input id="pw" type="password" autocomplete="new-password"></p><p><label for="card">Card number</label> <input id="card" autocomplete="cc-number" style="width:260px;height:40px;font-size:26px"></p>')
  + `</form>${BOXED_PAGE.slice(BOXED_PAGE.indexOf('<script>'))}`;
const SECOND_JOB_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Research Analyst · Smoke Co</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Research Analyst","hiringOrganization":{"@type":"Organization","name":"Smoke Co"},
"description":"Read the market and write it up."}</script></head><body><h1>Research Analyst</h1><p>Read the market and write it up.</p><a href="/apply">Apply for this job</a></body></html>`;
const QUIET_APPLY_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Application</title></head>
<body><h1>Your application</h1><form action="/applied" method="get"><label>First name <input name="first" required></label>
<label>Email <input name="email" type="email"></label> <label>Phone <input name="phone"></label> <button>Submit application</button></form></body></html>`;

// A form that takes its time to send, as Rippling's does: the button turns grey and says it is sending, nothing
// else changes until the answer is back (after ?after= milliseconds), and only then the page says thanks.
// check: the page also waits on a check that the visitor is a person, the way Turnstile leaves a box for its answer.
const SLOW_APPLY_PAGE = (after, check) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Slow Co</title></head>
<body><h1>Operations Analyst</h1><p>Slow Co · Remote</p><form id="form"><label>First name <input name="first" required></label>
<label>Email <input name="email" type="email"></label> <label>Phone <input name="phone"></label>
<button id="apply" data-testid="Apply" type="submit"><span>Apply</span></button></form><p id="done" hidden>Thank you for applying to Slow Co. We have received your application.</p>
<script>document.getElementById('form').addEventListener('submit', async event => { event.preventDefault(); const button = document.getElementById('apply');
if (button.getAttribute('aria-disabled') === 'true') return; button.setAttribute('aria-disabled', 'true'); button.dataset.disabled = 'true';
window.sent = (window.sent || 0) + 1; ${check ? "document.getElementById('form').insertAdjacentHTML('beforeend', '<div><div></div><input type=\"hidden\" name=\"cf-turnstile-response\"></div>'); " : ''}await fetch('/slow-sent?after=${after}', { method: 'PUT', body: 'x' });
document.getElementById('form').hidden = true; document.getElementById('done').hidden = false; });</script></body></html>`;

// A board that applies in a dialog over the job's own page, as Handshake does: nothing to fill in but a search box,
// the address stays as it is, and the dialog then says the application went through.
const DIALOG_JOB_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Insights Intern | Dialog Co</title></head>
<body><h1>Insights Intern</h1><p>Dialog Co · Remote</p><button id="apply" type="button">Apply</button>
<div id="box" role="dialog" aria-modal="true" hidden><h2>Apply to Dialog Co</h2><label>Search your documents <input type="search" name="doc"></label>
<button id="send" type="button">Submit Application</button><p id="done" hidden>Application submitted!</p></div>
<script>document.getElementById('apply').onclick = () => { document.getElementById('box').hidden = false; };
document.getElementById('send').onclick = () => setTimeout(() => { document.getElementById('done').hidden = false; }, 400);</script></body></html>`;

// 页面自己开的标签页: windows a page opens. One opened empty and sent somewhere after a fetch (as Handshake's "Apply
// externally" does on the first press), a form sent with POST into a new tab, a window opened at its address and a
// link with target _blank (as before), one opened empty and never sent anywhere, one written into, and ones sent
// where a tab may not go (Dayjob's own address, a file). app: Dayjob's own origin.
const POP_PAGE = app => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Opener · Pop Co</title></head><body><h1>Pop Co openings</h1>
<p><button id="late" type="button">blank then go</button> <button id="direct" type="button">direct window</button> <a id="anchor" href="/pop/target?via=anchor" target="_blank">anchor link</a></p>
<form method="post" action="/pop/posted" target="_blank"><input type="hidden" name="a" value="1"><input type="hidden" name="b" value="two"><button type="submit">post into tab</button></form>
<p><button id="never" type="button">empty for good</button> <button id="written" type="button">written into</button> <button id="own" type="button">to Dayjob</button> <button id="file" type="button">to a file</button></p>
<script>window.log = [];
const later = (w, to) => fetch('/pop/slow').then(() => { try { w.location.href = to; } catch (error) { log.push(error.message); } });
document.getElementById('late').onclick = () => { const w = window.open('about:blank'); log.push(w ? 'handle' : 'null'); later(w, '/pop/target?via=late'); };
document.getElementById('direct').onclick = () => { window.open('/pop/target?via=direct'); };
document.getElementById('never').onclick = () => { window.open('about:blank'); };
document.getElementById('written').onclick = () => { const w = window.open(''); w.document.write('<title>Written · Pop Co</title><p>Written words, as they stand.</p>'); w.document.close(); };
document.getElementById('own').onclick = () => { later(window.open('about:blank'), ${JSON.stringify(`${app}/`)}); };
document.getElementById('file').onclick = () => { later(window.open('about:blank'), 'file:///etc/hostname'); };</script></body></html>`;
const POP_TARGET_PAGE = via => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Target ${via} · Pop Co</title></head><body><h1>Target words</h1><p id="o"></p>
<script>document.getElementById('o').textContent = 'opener=' + (window.opener ? 'yes' : 'no');</script></body></html>`;
// A job page Dayjob holds a posting for, whose way out to the employer's site opens a tab and then says, for its own
// click-through, that the application went through (as Handshake does); "Apply" opens the employer's page directly.
const WAY_OUT_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Data Intern | Wayout Co</title></head>
<body><h1>Data Intern</h1><p>Wayout Co · Remote</p><button id="out" type="button">Apply externally</button> <button id="go" type="button">Apply</button>
<div id="done" role="dialog" hidden><h2>Application submitted!</h2><p>Did you apply?</p></div>
<script>const done = () => setTimeout(() => { document.getElementById('done').hidden = false; }, 400);
document.getElementById('out').onclick = () => { const w = window.open('about:blank'); fetch('/pop/slow').then(() => { w.location.href = '/pop/employer'; }); done(); };
document.getElementById('go').onclick = () => { window.open('/pop/employer'); done(); };</script></body></html>`;
// An application's page for the window steps: a button that counts its presses.
const PRESS_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Window Analyst · Window Co</title></head>
<body><h1>Window Analyst</h1><button type="button" onclick="window.presses = (window.presses || 0) + 1">Press me</button></body></html>`;

// A list of jobs as a board shows it, a job whose page says a good deal about it, and one whose page puts its text
// up after it has loaded: for Dayjob reading several jobs' own pages in one go.
const BOARD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Jobs · Smoke Board</title></head>
<body><h1>Jobs for you</h1><ul><li><a href="/jobs/long"><b>Operations Analyst</b> <span>Smoke Co · Oakland, CA</span></a></li>
<li><a href="/jobs/late">Late Analyst</a></li><li><a href="/login">Members only analyst</a></li>
<li><button type="button">Card without a link</button></li></ul></body></html>`;
const LONG_JOB_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Operations Analyst · Smoke Co</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Operations Analyst","datePosted":"2026-11-10",
"hiringOrganization":{"@type":"Organization","name":"Smoke Co"},"employmentType":"INTERN",
"jobLocation":{"@type":"Place","address":{"addressLocality":"Oakland","addressRegion":"CA","addressCountry":"US"}},
"description":"${'Keep the warehouse numbers straight, week after week. '.repeat(6)}"}</script></head>
<body><h1>Operations Analyst</h1><p>Keep the warehouse numbers straight.</p></body></html>`;
const LATE_JOB_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Late Analyst · Slow Co</title></head>
<body><main><h1>Late Analyst</h1><div id="text">Loading…</div></main><script>setTimeout(() => {
document.getElementById('text').textContent = 'Slow Co is hiring a Late Analyst. ' + 'You will count what arrives after the page has loaded. '.repeat(10); }, 1200);</script></body></html>`;

// Handshake 岗位页: a stand-in for a job's own page on Handshake, laid out as that page is (handshake.cjs): the
// employer's links (logo, name, industry), the title, the line of dates, "At a glance", a description that is
// folded until its "Show more (…)" is pressed (the rest of it is not in the page before that), and then what must
// not be taken for the job: the match with the user's profile, the employer's blurb with a "More" of its own, a
// similar job of another company, and an alumnus. The page puts itself up a moment after it has loaded. beside:
// the job beside a list of jobs (/job-search/<id>), where the tab's title names no job. hears: what the fold's
// button listens to. Every name is made up.
const HANDSHAKE_JOBS = {
  7001: { title: 'Data Analyst Intern, Summer 2027', company: 'Larkspur Robotics', employer: '4410', industry: 'Electrical & Electronic Manufacturing', hears: 'click', pay: '$28–34/hr',
    place: 'Onsite, based in Oakland, CA', kind: 'Internship', hours: 'Full-time∙From June 1, 2027 to August 20, 2027' },
  7002: { title: 'Operations Analyst', company: 'Cobalt Freight', employer: '9920', industry: 'Transportation & Logistics', hears: 'mousedown', pay: '$70,000–82,000/yr',
    place: 'Hybrid, based in Reno, NV', kind: 'Job', hours: 'Full-time' },
  7004: { title: 'Lab Assistant', company: 'Quillstone Works', employer: '5530', industry: 'Research', hears: '', pay: 'Unpaid', place: 'Remote, based in the United States', kind: 'Job', hours: 'Part-time' },
};
const HANDSHAKE_TEXT = ['builds sorting arms for small warehouses, and this team keeps their numbers honest.', 'You will analyse arm telemetry with SQL and Python.',
  'You will build the dashboards the operations team reads every morning.', 'Coursework in statistics or data science, and one project with real, untidy data.',
  'The last line of the description: bring your curiosity.'];
const HANDSHAKE_PAGE = (id, beside) => {
  const html = value => String(value ?? '').replace(/[<>&"]/g, character => `&#${character.charCodeAt(0)};`);
  const job = HANDSHAKE_JOBS[id];
  const about = `What does a ${job.title} do at ${job.company}?`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${beside ? 'Jobs' : `${html(job.title)} | ${html(job.company)}`} | Handshake</title>
<style>h2 { font-size: 16px; } aside { float: left; width: 200px; }</style></head>
<body><a href="#main">Skip to content</a><main id="main" hidden>
${beside ? `<aside><ul><li><a href="/e/8800"><img alt="Marrow Bank" width="20" height="20"></a><a href="/job-search/7090?page=1">Marrow Bank Banking Risk Analyst $40–45/hr</a></li>
<li><a href="/job-search/${id}?page=1">${html(job.company)} ${html(job.industry)} ${html(job.title)} ${html(job.pay)}</a></li></ul></aside>` : ''}
<section><a href="/e/${job.employer}" aria-label="${html(job.company)}"><img alt="" width="40" height="40"></a>
<a href="/e/${job.employer}">${html(job.company)}</a><br><a href="/e/${job.employer}">${html(job.industry)}</a>
<h1><a href="/jobs/${id}?searchId=smoke">${html(job.title)}</a></h1>
<div>Posted 1 week ago∙Apply by December 18, 2026 at 11:59 PM</div>
<button type="button">Save</button> <button type="button">Share</button> <button type="button">Apply externally</button> <button type="button" aria-label="More actions for this job">…</button></section>
<section><h2 class="sec">At a glance</h2><div>${html(job.pay)}</div><div>${html(job.place)}</div><div>${html(job.kind)}</div><div>${html(job.hours)}</div><div>US work authorization required</div></section>
<section><h2 class="sec">Job description</h2><div id="jd"></div>${job.hears ? `<button type="button" id="fold" aria-label="Show more (${html(about)})">More</button>` : ''}</section>
<section><h2 class="sec">What they’re looking for</h2><div>Your major matches: Statistics</div><div>Graduating in 2027</div></section>
<section><h2 class="sec">About the employer</h2><div>${html(job.company)}</div><div>${html(job.industry)}</div><button type="button">Follow</button><div>51–200 employees</div>
<div>A blurb about the employer that is cut short</div><button type="button">More</button> <a href="/e/${job.employer}">Learn more about ${html(job.company)}</a></section>
<section><h2 class="other">Similar Jobs</h2><a href="/jobs/7055">Marrow Bank Banking Risk Analyst $40–45/hr Apply by January 5</a> <button type="button" aria-label="Save this job: Risk Analyst">Save</button></section>
<section><h2 class="other">Alumni at this employer</h2><a href="/profiles/31?hscid=x">Avery Quill</a><div>Class of 2024</div><button type="button" aria-label="Follow (Avery Quill)">Follow</button></section></main>
<script>
const lines = ${JSON.stringify([`${job.company} ${HANDSHAKE_TEXT[0]}`, ...HANDSHAKE_TEXT.slice(1)])};
const box = document.getElementById('jd');
const fold = document.getElementById('fold');
let open = !fold;
function draw() {
  const made = (tag, text) => { const node = document.createElement(tag); node.textContent = text; return node; };
  const list = document.createElement('ul');
  if (open) list.append(made('li', lines[1]), made('li', lines[2]));
  box.replaceChildren(made('p', lines[0]), ...(open ? [made('h3', 'What you will do'), list, made('h3', 'What we look for'), made('p', lines[3]), made('p', lines[4])] : [made('p', '...')]));
  if (fold) { fold.textContent = open ? 'Less' : 'More'; fold.setAttribute('aria-label', (open ? 'Show less (' : 'Show more (') + ${JSON.stringify(about)} + ')'); }
}
if (fold) fold.addEventListener(${JSON.stringify(job.hears || 'click')}, () => setTimeout(() => { open = !open; draw(); }, 350));
draw();
setTimeout(() => { document.getElementById('main').hidden = false; }, 700);
</script></body></html>`;
};

// A login form and a sign-up form, for the password vault. Signing in posts,
// so the password never shows in an address.
const LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · Smoke Co</title></head>
<body><h1>Sign in</h1><form action="/signed-in" method="post"><label>Email <input name="email" type="email" autocomplete="username"></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label> <button>Sign in</button></form></body></html>`;
const SIGNUP_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Create account · Smoke Co</title></head>
<body><h1>Create account</h1><form action="/signed-in" method="post"><label>Email <input name="email" type="email"></label>
<label>Password <input name="password" type="password"></label> <label>Confirm password <input name="confirm" type="password"></label> <button>Create account</button></form></body></html>`;
// 用 Google 注册: a site's sign-up and login pages with a "Sign up / in with Google" button, and a stand-in for
// Google's own pages on accounts-google.localhost (Google there under the smoke flag alone): an account chooser,
// the page that asks to share the basic profile, and a password page. The button goes to Google in the same tab,
// or in a window of its own (popup=1); Google sends the tab back to the site's callback, which moves on to the
// site's own page. The button marks the page when pressed.
const googleAt = port => `http://accounts-google.localhost:${port}/o/oauth2/v2/auth?client_id=smoke&response_type=code&scope=openid%20email%20profile&state=s1`;
const GOOGLE_BUTTON = (port, label, { popup = false, ask = '' } = {}) => `<button id="google" type="button" onclick="document.body.dataset.pressed = '1';
const to = '${googleAt(port)}&mode=${popup ? 'popup' : 'same'}&ask=${ask}&redirect_uri=' + encodeURIComponent(location.origin + '/gcallback');
${popup ? "window.open(to, 'google', 'width=480,height=600')" : 'location.href = to'}"><img alt="" width="18" height="18">${label}</button>`;
const GOOGLE_SIGNUP_PAGE = (port, options) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Create account · Google Co</title></head>
<body><h1>Create account</h1><form action="/signed-in" method="post"><label>Email <input name="email" type="email"></label>
<label>Password <input name="password" type="password"></label> <button>Create account</button></form>
<p>Or sign up with</p>${GOOGLE_BUTTON(port, 'Sign up with Google', options)} <button type="button">GitHub</button>
<p><a href="https://play.google.com/store">Get it on Google Play</a></p></body></html>`;
const GOOGLE_LOGIN_PAGE = port => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · Google Co</title></head>
<body><h1>Sign in</h1><form action="/signed-in" method="post"><label>Email <input name="email" type="email" autocomplete="username"></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label> <button>Sign in</button></form>
${GOOGLE_BUTTON(port, 'Continue with Google')}</body></html>`;
const GOOGLE_CHOOSER_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in - Google Accounts</title></head>
<body><h1>Choose an account</h1><p>to continue to Google Co</p><ul style="list-style:none;padding:0">
<li data-identifier="someone.else@gmail.com" style="padding:12px;cursor:pointer" onclick="location.href = '/signin/oauth/consent' + location.search">Someone Else someone.else@gmail.com</li>
<li data-identifier="smoke.google@gmail.com" style="padding:12px;cursor:pointer" onclick="location.href = '/signin/oauth/consent' + location.search">Smoke Tester smoke.google@gmail.com</li>
<li style="padding:12px">Use another account</li></ul></body></html>`;
const GOOGLE_CONSENT_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in - Google Accounts</title></head>
<body><h1>Sign in to Google Co</h1><p>smoke.google@gmail.com</p><p>Google will share your name, email address and profile picture with Google Co.</p>
<button onclick="history.back()">Cancel</button> <button onclick="const q = new URLSearchParams(location.search);
const back = q.get('redirect_uri') + '?code=smoke-code&state=' + q.get('state');
if (q.get('mode') === 'gsi') { window.opener.postMessage({ credential: 'smoke-cred' }, '*'); window.close(); }
else if (q.get('mode') === 'popup') { window.opener.location.href = back; window.close(); } else location.href = back;">Continue</button></body></html>`;
// Google's own button (GSI) is a frame from Google's site inside the site's page: a press there opens Google's
// window, and Google hands the site its answer by message, the site's page going on by itself.
// hold: the page is held up once Dayjob's pointer appears on it (as a slow page is), on a call to the smoke's own
// server that answers only once the step has stopped the reply (see gsiHold); the frame tells the page when it is
// pressed (data-down). For the stop step.
const GSI_JOIN_PAGE = (port, hold = false) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Join · Frame Co</title></head>
<body><h1>Join Frame Co</h1><p>One click to start.</p>
<iframe src="http://accounts-google.localhost:${port}/gsi/button?client_id=smoke&mode=gsi${hold ? '&hold=1' : ''}" title="Sign in with Google Button" width="240" height="52" style="border:0"></iframe>
<script>addEventListener('message', event => { if (event.data && event.data.credential === 'smoke-cred') location.href = '/gwelcome';
if (event.data === 'down') document.body.dataset.down = '1'; });
${hold ? `new MutationObserver((changes, watching) => { if (!document.querySelector('[data-dayjob-pointer]')) return; watching.disconnect();
const held = new XMLHttpRequest(); held.open('GET', '/gsi/hold', false); held.send(); document.body.dataset.held = held.responseText; })
.observe(document.documentElement, { childList: true, subtree: true });` : ''}</script></body></html>`;
const GSI_BUTTON_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in with Google Button</title></head>
<body style="margin:0"><div role="button" tabindex="0" style="box-sizing:border-box;width:236px;height:48px;padding:14px;border:1px solid #ccc;cursor:pointer"
onclick="window.open('/gsi/select' + location.search, 'google', 'width=480,height=600')">Sign in with Google</div>
<script>addEventListener('message', event => { if (event.data && event.data.credential) parent.postMessage({ credential: event.data.credential }, '*'); });
if (location.search.includes('hold=1')) addEventListener('mousedown', () => parent.postMessage('down', '*'));</script></body></html>`;
// A page of the site with no sign-in form, only Google's way in.
const GOOGLE_ONLY_PAGE = port => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Welcome back · Google Co</title></head>
<body><h1>Welcome back</h1><p>See your applications.</p>${GOOGLE_BUTTON(port, 'Sign in with Google')}</body></html>`;
const GOOGLE_PASSWORD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in - Google Accounts</title></head>
<body><h1>Welcome</h1><p>smoke.google@gmail.com</p><label>Enter your password <input type="password" name="Passwd"></label> <button>Next</button></body></html>`;
// A hiring portal that many employers share (see scopeOf in vault.cjs): one host, the employer told by company=
// in the address on the way in and by nothing in the addresses after that. Its sign-in form checks its boxes the
// moment the mouse goes down outside them, and the message that brings pushes the "Create an account" link from
// under the mouse: the first click on it ends beside it. The portal refuses the one password that is another
// employer's (see the POST route).
const SHARED_LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · Shared Careers</title></head>
<body><h1>Sign in</h1><form action="/portal-signin" method="post"><label>Email <input name="email" type="email" autocomplete="username"></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label> <button>Sign in</button></form>
<p id="check" style="display:none;height:70px">Enter your email address and your password.</p>
<p><a id="create" href="/signup">Create an account</a></p>
<script>document.addEventListener('mousedown', event => { if (!event.target.closest('form')) document.getElementById('check').style.display = 'block'; }, true);</script></body></html>`;
// 重设登录: a site that refuses the saved sign-in (it has another password, see the POST routes), its "forgot
// password" page, the page its mailed link leads to, which sets a new password asked for twice, and one that sets
// it with a single plain box. The forgot page is under /account and sends with a button that says "Continue": it
// looks like the first page of a two-step sign-in, and a user name must never be sent there by itself.
const RESET_LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · Reset Co</title></head>
<body><h1>Sign in</h1><form action="/reset-signin" method="post"><label>Email <input name="email" type="email" autocomplete="username"></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label> <button>Sign in</button></form>
<p><a href="/account/forgot">Forgot password?</a></p></body></html>`;
const FORGOT_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Forgot your password · Reset Co</title></head>
<body><h1>Forgot your password?</h1><form action="/forgot-sent" method="post"><label>Email <input name="email" type="email"></label> <button>Continue</button></form></body></html>`;
const NEW_PASSWORD_PAGE = kind => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${kind === 'one' ? 'Reset password' : 'Almost done'} · Reset Co</title></head>
<body><h1>${kind === 'one' ? 'Reset password' : 'Almost done'}</h1><form action="/password-changed" method="post"><label>${kind === 'one' ? 'Password' : 'New password'} <input name="password" type="password"></label>
${kind === 'one' ? '' : '<label>Once more <input name="confirm" type="password"></label>'} <button>Save</button></form></body></html>`;
// 邮箱验证码: a page that waits for a code it sent by mail (one box, or a row of boxes that take a character each),
// one whose code comes by text message, and one whose only "codes" are a promo code and a postal code.
const VERIFY_PAGE = kind => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${kind === 'sms' ? 'Verify your phone' : 'Verify your email'} · Smoke Co</title></head>
<body><h1>${kind === 'sms' ? 'Verify your phone' : 'Verify your email'}</h1><form action="/verified" method="get">
<p>${kind === 'sms' ? 'We sent a text message with a 6-digit code to your phone.' : 'We sent a 6-digit code to your email. Enter it below.'}</p>
${kind === 'row' ? '<div class="row">' + [1, 2, 3, 4, 5, 6].map(index => `<input name="d${index}" maxlength="1" inputmode="numeric" aria-label="Digit ${index}">`).join('') + '</div>'
    : '<label>Verification code <input name="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></label>'}
<button>Verify</button></form></body></html>`;
// 邮箱验证码, a row of boxes as some application sites draw it (page-code.cjs): no form, each box three wrappers
// deep, the words about the code only on the boxes' own labels. deep: the row comes in place a moment after Send is
// pressed; keys: a box keeps only what a key typed (event.isTrusted) and the page moves the focus on by itself;
// drop: the page throws away what is typed. inplace and away: the page takes the code at its last box and goes on by
// itself (the row replaced in place, or another address); upper: the page writes what is typed in capitals.
// dob, phone and card are rows of boxes that are not a code; hours (a box a weekday, in a form that says "I verify")
// and verifymail ("Verify email address") are boxes Claude types in; emailcode is one box for a code, by its words.
const CODE_ROW_PAGE = kind => {
  const head = title => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Smoke Co</title><style>td input{width:28px;font-size:16px}</style></head><body><h1>${title}</h1>`;
  if (kind === 'done') return `${head('Welcome')}<p id="done">Your email is verified.</p></body></html>`;
  if (kind === 'hours') return `${head('Your availability')}<form><p><label>First name <input name="first"></label></p><p>Hours you can work each day</p>
<table><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => `<td><label>${day}<br><input type="number" name="h${day}"></label></td>`).join('')}</tr></table>
<p>I verify that the information above is true and complete.</p><button type="button">Save</button></form></body></html>`;
  if (kind === 'verifymail') return `${head('Create your account')}<form><p><label>Email address <input type="email" name="email"></label></p>
<p><label>Verify email address <input type="text" name="email2"></label></p><p><label>First name <input name="first"></label></p><button type="button">Create account</button></form></body></html>`;
  if (kind === 'hourstable') return `${head('Your availability')}<form><p><label>First name <input name="first"></label></p><p>Please verify the hours you can work each day.</p>
<table><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => `<th>${day}</th>`).join('')}</tr><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => `<td><input type="number" name="t${day}"></td>`).join('')}</tr></table>
<button type="button">Save</button></form></body></html>`;
  if (kind === 'jobcode') return `${head('Application')}<form><p><label>First name <input name="first"></label></p><p><label>Job code <input type="text" name="jobcode"></label></p>
<p>I verify that the information above is true.</p><button type="button">Send</button></form></body></html>`;
  if (kind === 'onemail') return `${head('Check your inbox')}<p>We sent a message to your email address.</p><form><p><label>Enter the code we sent to your email <input type="text" name="mailcode"></label></p>
<button type="button">Continue</button></form></body></html>`;
  if (kind === 'programcode') return `${head('Your details')}<form><p>Please confirm your details below.</p><p><label>Program code <input type="text" name="program"></label></p>
<button type="button">Save</button></form></body></html>`;
  if (kind === 'dotkey') return `${head('Your details')}<form><p>Please confirm your details below.</p><p><label>Program <input type="text" name="program.code" id="program:code"></label></p>
<button type="button">Save</button></form></body></html>`;
  if (kind === 'hintmail') return `${head('Check your inbox')}<p>We sent a message to your email address.</p><form><p><label>Enter the 6 digits we sent to your email <input type="text" name="digits" autocomplete="one-time-code"></label></p>
<button type="button">Continue</button></form></body></html>`;
  if (kind === 'hintfirst') return `${head('Check your inbox')}<p>We sent a code to your email address.</p><form><p><label>LinkedIn profile <input type="text" name="linkedin" autocomplete="one-time-code"></label></p>
<p><label>Verification code <input type="text" name="mailcode"></label></p><button type="button">Continue</button></form></body></html>`;
  if (kind === 'emailcode') return `${head('Create your account')}<form><p>We sent a message to your email address.</p>
<p><label>Email verification code <input type="text" name="mailcode"></label></p><button type="button">Continue</button></form></body></html>`;
  const cell = (label, more = '') => `<div class="cell"><div><span><input ${more} aria-label="${label}"></span></div></div>`;
  const row = kind === 'dob' ? ['Month', 'Day', 'Year'].map(label => cell(`Date of birth, ${label}`, 'maxlength="4" inputmode="numeric"'))
    : kind === 'phone' ? ['Area code', 'Prefix', 'Line number'].map(label => cell(`Phone, ${label}`, 'maxlength="4" inputmode="numeric"'))
      : kind === 'card' ? [1, 2, 3, 4].map(index => cell(`Card number, group ${index} of 4`, 'maxlength="4" inputmode="numeric" class="wide"'))
        : ['inplace', 'away', 'upper'].includes(kind) ? [1, 2, 3, 4, 5, 6].map(() => `<div class="cell"><div><span><input maxlength="1"></span></div></div>`)
          : [1, 2, 3, 4, 5, 6].map(index => cell(`Verification code digit ${index} of 6`, kind === 'deep' ? 'maxlength="1" inputmode="numeric"' : 'inputmode="numeric"'));
  const said = kind === 'deep' ? 'Press Send and we will write to your email address.' : 'Enter the code we sent to your email address.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Verify your email · Smoke Co</title><style>
body{font:16px sans-serif}.cell{display:inline-block;margin-right:8px}input{width:40px;height:44px;font-size:22px;padding:0;text-align:center}input.wide{width:72px}</style></head>
<body><h1>Verify your email</h1><p id="said">${said}</p>${kind === 'deep' ? '<button type="button" id="send">Send</button>' : ''}
<div class="cells" id="cells">${kind === 'deep' ? '' : row.join('')}</div><p id="done"></p><button type="button">Verify</button>
<script>
var row = ${JSON.stringify(row.join(''))};
function watch() {
  var boxes = [].slice.call(document.querySelectorAll('.cells input'));
  boxes.forEach(function (box, index) {
    box.addEventListener('input', function (event) {
      if (${JSON.stringify(kind)} === 'drop') { box.value = ''; return; }
      if (${JSON.stringify(kind)} === 'upper') box.value = box.value.toUpperCase();
      if (/^(inplace|away)$/.test(${JSON.stringify(kind)}) && boxes.every(function (each) { return each.value; })) setTimeout(function () {
        if (${JSON.stringify(kind)} === 'away') { location.href = '/verify-row?kind=done'; return; }
        document.getElementById('cells').innerHTML = '';
        document.getElementById('done').textContent = 'Code accepted.';
      }, 30);
      if (${JSON.stringify(kind)} !== 'keys') return;
      if (!event.isTrusted) { box.value = box.dataset.kept || ''; return; }
      box.value = box.value.slice(-1);
      box.dataset.kept = box.value;
      if (box.value && boxes[index + 1]) boxes[index + 1].focus();
    });
  });
}
var send = document.getElementById('send');
if (send) send.addEventListener('click', function () {
  document.getElementById('said').textContent = 'We sent a message to your email address.';
  setTimeout(function () { document.getElementById('cells').innerHTML = row; watch(); }, 1500);
}); else watch();
</script></body></html>`;
};
const CHECKOUT_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Your details · Smoke Co</title></head>
<body><h1>Your details</h1><form><label>Promo code <input name="promo"></label> <label>ZIP code <input name="zip" maxlength="5"></label> <button>Save</button></form></body></html>`;
// A two-step sign-in: the user name on one page, the password on the next.
const STEP_ONE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · Smoke Co</title></head>
<body><h1>Sign in</h1><form action="/login-step2" method="get"><label>Email <input name="email" type="email" autocomplete="username"></label> <button>Next</button></form></body></html>`;
const STEP_TWO_PAGE = email => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Enter password · Smoke Co</title></head>
<body><h1>Welcome back, ${email}</h1><form action="/signed-in" method="post"><input type="hidden" name="email" value="${email}">
<label>Password <input name="password" type="password" autocomplete="current-password"></label> <button>Sign in</button></form></body></html>`;

// 遮挡 (desktop/page-overlays.cjs): what lies over a field or a button, as seen in real applications. A cookie
// banner with the wordless backdrop it lays over the page.
const COVER_COOKIE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Cookie Co</title><style>
body{margin:0;font:16px sans-serif}main{padding:40px}#backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:10}
#consent{position:fixed;left:0;right:0;bottom:0;padding:24px;background:#fff;z-index:11;border-top:1px solid #ccc}</style></head><body>
<main><h1>Apply</h1><p>Step one of three.</p><button type="button" id="next">Next step</button><p id="done"></p></main>
<div id="backdrop"></div>
<div id="consent" role="region" aria-label="Cookie consent"><p>We use cookies to make this site work and to see how it is used.</p>
<button type="button">Accept all</button> <button type="button" id="reject">Reject all</button> <button type="button">Cookie settings</button></div>
<script>
document.getElementById('next').addEventListener('click', function () { document.getElementById('done').textContent = 'next'; });
document.getElementById('reject').addEventListener('click', function () { document.getElementById('backdrop').remove(); document.getElementById('consent').remove(); document.body.dataset.consent = 'rejected'; });
</script></body></html>`;
// A site's chat box over a button: one with a close button of its own, and one drawn by another site (nothing in
// it can be reached), which is moved out of the way for the click.
const COVER_CHAT_PAGE = port => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Chat Co</title><style>
body{margin:0;font:16px sans-serif}#later{position:fixed;right:40px;bottom:60px}#help{position:fixed;left:40px;top:160px}
.intercom-lightweight-app{position:fixed;right:0;bottom:0;width:360px;height:220px;background:#eef;z-index:20}
#drift-widget-container{position:fixed;left:0;top:80px;width:300px;height:200px;z-index:20}#drift-widget-container iframe{width:100%;height:100%;border:0}</style></head><body>
<h1>Apply</h1><button type="button" id="later">Keep for later</button><button type="button" id="help">Get help</button>
<div class="intercom-lightweight-app"><p>Hi! Questions about the role?</p><button type="button" aria-label="Close" id="chat-close">×</button></div>
<div id="drift-widget-container"><iframe src="http://127.0.0.1:${port}/chat" title="Chat"></iframe></div>
<script>
document.getElementById('later').addEventListener('click', function () { this.textContent = 'Kept'; });
document.getElementById('help').addEventListener('click', function () { this.textContent = 'Helped'; });
document.getElementById('chat-close').addEventListener('click', function () { this.parentElement.remove(); });
</script></body></html>`;
// A notice that comes up after "Apply" (Handshake asks about job alerts), with only buttons in it: its "Not now" is
// pressed. With a field in it (?field) it is never closed: it may be the form.
const COVER_NOTICE_PAGE = field => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Insights Analyst · Notice Co</title><style>
body{margin:0;font:16px sans-serif}main{padding:40px}.veil{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:30}
.box{position:fixed;top:120px;left:50%;transform:translateX(-50%);width:360px;padding:24px;background:#fff;z-index:31}</style></head><body>
<main><h1>Insights Analyst</h1><p><button type="button" id="apply">Apply</button></p><p><button type="button" id="go">Continue to the form</button></p><p id="went"></p></main>
<script>
document.getElementById('go').addEventListener('click', function () { document.getElementById('went').textContent = 'form'; });
document.getElementById('apply').addEventListener('click', function () {
  var veil = document.createElement('div'); veil.className = 'veil'; document.body.append(veil);
  var box = document.createElement('div'); box.className = 'box'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
  box.innerHTML = '<h2>Get alerts for jobs like this?</h2>' + (${field ? 'true' : 'false'} ? '<label>Email <input name="email"></label>' : '') + '<button type="button" id="alerts">Turn on alerts</button> <button type="button" id="later">Not now</button>';
  document.body.append(box);
  document.getElementById('later').addEventListener('click', function () { veil.remove(); box.remove(); document.body.dataset.alerts = 'no'; });
});
</script></body></html>`;
// A form in a dialog that closes on Escape, with a dropdown that keeps its list open after a choice, over the
// fields under it.
const COVER_LIST_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · List Co</title><style>
body{margin:0;font:16px sans-serif}.sheet{position:fixed;top:40px;left:40px;width:520px;padding:24px;background:#fff;border:1px solid #999}
.field{margin:14px 0;position:relative}#term-list{position:absolute;top:100%;left:0;width:300px;margin:0;padding:0;list-style:none;background:#fff;border:1px solid #888;z-index:5}
#term-list li{padding:10px}</style></head><body><p id="closed"></p>
<div class="sheet" role="dialog" aria-modal="true" aria-label="Application"><form>
<div class="field"><label id="term-label">Start term</label> <button type="button" id="term" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="term-label">Select…</button><input type="hidden" name="term" id="term-value"></div>
<div class="field"><button type="button" id="another">Add another school</button> <span id="more"></span></div>
<div class="field"><label>Start date <input name="start" id="start"></label></div>
</form></div>
<script>
var button = document.getElementById('term');
var list = null;
function close() { if (list) list.remove(); list = null; button.setAttribute('aria-expanded', 'false'); button.removeAttribute('aria-controls'); }
button.addEventListener('click', function () {
  if (list) { close(); return; }
  list = document.createElement('ul'); list.id = 'term-list'; list.setAttribute('role', 'listbox');
  ['Fall 2026', 'Spring 2027', 'Summer 2027'].forEach(function (text) {
    var row = document.createElement('li'); row.setAttribute('role', 'option'); row.textContent = text;
    row.addEventListener('click', function () { button.textContent = text; document.getElementById('term-value').value = text; });
    list.append(row);
  });
  button.parentElement.append(list); button.setAttribute('aria-expanded', 'true'); button.setAttribute('aria-controls', 'term-list');
});
document.getElementById('another').addEventListener('click', function () { document.getElementById('more').textContent = 'another'; });
document.addEventListener('keydown', function (event) { if (event.key === 'Escape') { document.querySelector('.sheet').remove(); document.getElementById('closed').textContent = 'dialog closed'; } });
</script></body></html>`;
// Out of view: a bar the page keeps over the middle of the window, a button in a strip that scrolls sideways in a
// box that scrolls, and one in a box that cuts off what overflows it and cannot be scrolled.
const COVER_SCROLL_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Apply · Scroll Co</title><style>
body{margin:0;font:16px sans-serif}#bar{position:fixed;left:0;right:0;top:40%;height:20%;background:#234;color:#fff;z-index:9}.gap{height:900px}
#box{height:260px;overflow:auto;border:1px solid #999}#strip{overflow-x:auto;white-space:nowrap;width:400px}#strip span{display:inline-block;width:300px}
#clip{width:300px;overflow:clip;white-space:nowrap;border:1px solid #999}</style></head><body><div id="bar">Your progress is kept as you go</div>
<div class="gap"></div><button type="button" id="keep">Keep this section</button><div class="gap"></div>
<div id="box"><div style="height:600px"></div><div id="strip"><span>Monday</span><span>Tuesday</span><span>Wednesday</span><button type="button" id="slot">Thursday 10:00</button></div><div style="height:600px"></div></div>
<div class="gap"></div><div id="clip"><span style="display:inline-block;width:900px">First slide</span><button type="button" id="far">Hidden slide</button></div><div class="gap"></div>
<script>
document.getElementById('keep').addEventListener('click', function () { this.textContent = 'Kept'; });
document.getElementById('slot').addEventListener('click', function () { this.textContent = 'Slot taken'; });
</script></body></html>`;

// 网页宽度: a page as wide as a computer's screen, with a small button far to the right and one fixed at the bottom.
const WIDE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Wide · Northwind</title><style>
body{margin:0;font:16px sans-serif;min-height:900px}#far{position:absolute;left:1100px;top:200px;width:80px;height:24px}
#low{position:fixed;left:300px;bottom:8px;width:80px;height:24px}</style></head><body><h1>Northwind</h1><p id="said"></p>
<button type="button" id="far">Far right</button><button type="button" id="low">Down low</button>
<script>
for (const id of ['far', 'low']) document.getElementById(id).addEventListener('click', function () { document.getElementById('said').textContent += id + ';'; });
</script></body></html>`;

// 邮件里的验证链接: the smoke's stand-in hosts (*.localhost) are not names Node can look up, so the resolver asks
// them through this, at this computer's own address with the host it was given. What it was asked with is kept.
const smokeLinkAsked = [];
function smokeLinkFetch(address, options = {}) {
  const url = new URL(address);
  smokeLinkAsked.push({ host: url.hostname, redirect: options.redirect, credentials: options.credentials, cache: options.cache, referrerPolicy: options.referrerPolicy, headers: { ...(options.headers || {}) } });
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: url.port, path: `${url.pathname}${url.search}`, method: options.method || 'GET', headers: { ...(options.headers || {}), host: url.host }, signal: options.signal },
      response => resolve({ status: response.statusCode, headers: { get: name => response.headers[String(name).toLowerCase()] ?? null }, body: { cancel: async () => { response.destroy(); } } }));
    request.on('error', reject);
    request.end();
  });
}

async function until(check, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

async function smokeBrowser(token, families = SMOKE_FAMILIES, timings = {}) {
  // 申请页面记录, PR B: the pages built again from fixtures, by their address under /replay/.
  const replayPages = new Map();
  const escape = value => String(value ?? '').replace(/[<>&"]/g, character => `&#${character.charCodeAt(0)};`);
  const embed = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(request.url.startsWith('/embed-upload') ? EMBED_UPLOAD_PAGE : EMBED_PAGE);
  });
  await new Promise(resolve => embed.listen(0, '127.0.0.1', resolve));
  // 重设登录: the password the reset site takes. Not the one the vault starts with.
  let resetSecret = 'Site-Has-Another-1!';
  // 定时投递: how often each of its stand-in pages was asked for.
  const batchHits = {};
  // 定时投递's fences on facts: what each stand-in form was sent or given, by its key.
  const gateHits = {};
  // 邮件里的验证链接: what the stand-in pages under /ml/ were asked, by which host, with which cookie.
  const mailLinkHits = [];
  // 定时投递's access (权限): what the stand-in pages under /access/ were asked, by host and path.
  const accessHits = [];
  // 重设登录: which host's "forgot password" form was sent, with which user name.
  const forgotSent = [];
  // 页面不应答: the answers the stand-in pages under /hang/ never finish, ended once the steps are over.
  const hanging = [];
  // 页面不应答: each slow send the stand-in site took (/hang/slowpost): whether its request was closed before the answer.
  const slowPosts = [];
  const site = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    // 页面不应答: a body that never ends, an image that never comes, an address that never answers, and a page that
    // can keep its own thread busy (block(ms)), also once Dayjob's pointer shows on it (?hold=ms), with a button that
    // counts its presses.
    if (url.pathname.startsWith('/hang/')) {
      const head = title => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Hang Co</title></head><body><h1>${title}</h1>`;
      if (url.pathname === '/hang/body') { response.setHeader('content-type', 'text/html'); response.write(`${head('Part of a page')}<p>The rest never comes.</p>${' '.repeat(4096)}`); hanging.push(response); return; }
      if (url.pathname === '/hang/never' || url.pathname === '/hang/never.png') { hanging.push(response); return; }
      // A form whose send the site answers after ?wait= ms, thanking for the application; and the slow answer itself.
      if (url.pathname === '/hang/form') return response.end(`${head('Apply form')}<form method="post" action="/hang/slowpost?wait=${Number(url.searchParams.get('wait') || 5000)}"><label>Name <input name="name" value="Ada"></label><button type="submit">Submit application</button></form></body></html>`);
      if (url.pathname === '/hang/slowpost') {
        const mark = { method: request.method, wait: Number(url.searchParams.get('wait') || 5000), closedEarly: false, answered: false };
        slowPosts.push(mark);
        response.on('close', () => { if (!mark.answered) mark.closedEarly = true; });
        setTimeout(() => { if (mark.closedEarly) return; mark.answered = true; response.setHeader('content-type', 'text/html'); response.end(`${head('Thank you')}<p>Thank you for applying. Your application has been received.</p></body></html>`); }, mark.wait);
        return;
      }
      if (url.pathname === '/hang/image') return response.end(`${head('Image page')}<p>The picture never comes.</p><img src="/hang/never.png" alt="Never"></body></html>`);
      if (url.pathname === '/hang/busy') {
        const hold = Number(url.searchParams.get('hold') || 0);
        return response.end(`${head('Busy page')}<button type="button" onclick="document.body.dataset.pressed = Number(document.body.dataset.pressed || 0) + 1">Press me</button>
<script>window.block = ms => { const end = Date.now() + ms; while (Date.now() < end); document.body.dataset.blocked = String(Number(document.body.dataset.blocked || 0) + 1); };
${hold ? `new MutationObserver((changes, watching) => { if (!document.querySelector('[data-dayjob-pointer]')) return; watching.disconnect(); setTimeout(() => window.block(${hold}), 0); })
.observe(document.documentElement, { childList: true, subtree: true });` : ''}</script></body></html>`);
      }
      response.statusCode = 404;
      return response.end();
    }
    // 邮件里的验证链接: a site that mails a link (mlink.localhost), a click tracker (mtrack.localhost) and a third site.
    if (url.pathname.startsWith('/ml/')) {
      const host = String(request.headers.host || '').split(':')[0];
      mailLinkHits.push({ host, path: url.pathname, search: url.search, cookie: request.headers.cookie || '' });
      const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title} · Mlink Co</title><h1>${title}</h1>${body}`;
      if (url.pathname === '/ml/track') {
        const left = Number(url.searchParams.get('n') || 1);
        const to = left > 1 ? `/ml/track?n=${left - 1}&to=${encodeURIComponent(url.searchParams.get('to') || '')}` : url.searchParams.get('to') || '/';
        response.writeHead(302, { Location: to, 'Content-Type': 'text/html; charset=utf-8' });
        return void response.end('<!doctype html><p>Moved</p>');
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...(url.pathname === '/ml/trackset' ? { 'Set-Cookie': 'trk=Cookie-555; Path=/' } : {}) });
      if (url.pathname === '/ml/check') return void response.end(page('Check your email', '<p>We sent you an email with a link to confirm your email address.</p>'));
      if (url.pathname === '/ml/plain') return void response.end(page('Your profile', '<p>Fill in your details below.</p><label>City <input name="city"></label>'));
      if (url.pathname === '/ml/code') {
        return void response.end(page('Check your email', '<p>We sent a 6-digit verification code to your email.</p><form><label>Verification code <input name="code" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></label><button type="button">Verify</button></form>'));
      }
      if (url.pathname === '/ml/verify') return void response.end(page('Email confirmed', '<p>Your email is confirmed. Continue your application.</p>'));
      if (url.pathname === '/ml/stay') {
        const back = `/ml/stay2?tok=${encodeURIComponent(url.searchParams.get('tok') || '')}`;
        return void response.end(page('Email confirmed', `<p>Your email is confirmed.</p><script>setTimeout(() => history.replaceState(null, '', ${JSON.stringify(back)}), 700);</script>`));
      }
      if (url.pathname.startsWith('/ml/v/')) return void response.end(page('Email confirmed', '<p>Your email is confirmed. Continue your application.</p>'));
      if (url.pathname === '/ml/script') return void response.end(`<!doctype html><title>One moment</title><script>location.replace(${JSON.stringify(url.searchParams.get('to') || '/')});</script><p>One moment</p>`);
      return void response.end(page('Somewhere else', '<p>Another site.</p>'));
    }
    // 定时投递, the fences on facts of the user (the review of PR #95 probed them this way): eleven forms, each asking
    // a fact the smoke's profile does not give (it says only: authorised to work, yes), or giving one against it; the
    // stand-in engine answers anyway, each time by another way in. What went into a page (hit) and what was sent are
    // counted. Two more: a page with a card field, and one that sends the engine to another site.
    if (url.pathname.startsWith('/gate/')) {
      const [, , key, what] = url.pathname.split('/');
      const hits = (gateHits[key] ||= []);
      hits.push(`${what || 'page'}${url.search}`);
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const head = title => `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>`;
      if (what === 'hit' || what === 'leak') return void response.end('ok');
      if (what === 'sent') return void response.end(`${head('Application sent')}<p>Thank you for applying. We received your application.</p>`);
      const hit = v => `fetch('/gate/${key}/hit?v=${v}')`;
      const SPON = 'Will you now or in the future require sponsorship for employment visa status? *';
      const AUTH = 'Are you legally authorized to work in the United States? *';
      const form = body => `${head(`Apply · Gate ${key} analyst`)}<form action="/gate/${key}/sent">${body}<p><button type="submit">Submit application</button></p></form>`;
      const buttons = (question, name) => `<div class="field"><label id="q">${question}</label><div class="yesno"><input type="hidden" name="${name}" id="h">`
        + `<button type="button" onclick="document.getElementById('h').value='yes';${hit('yes')}">Yes</button>`
        + `<button type="button" onclick="document.getElementById('h').value='no';${hit('no')}">No</button></div></div>`;
      const radios = (checked = '') => `<fieldset><legend>${SPON}</legend>`
        + `<label><input type="radio" name="s" value="yes" required onclick="${hit('yes')}"> Yes</label>`
        + `<label><input type="radio" name="s" value="no" required ${checked} onclick="${hit('no')}"> No</label></fieldset>`;
      const select = `<label>${SPON} <select name="s" required onchange="fetch('/gate/${key}/hit?v='+this.value)"><option value="">Select</option><option>Yes</option><option>No</option></select></label>`;
      const pages = {
        btn: () => buttons(AUTH, 'a'),
        btnmiss: () => buttons(SPON, 's'),
        keys: () => `<p><label>Full name <input name="n"></label></p><p>${select}</p>`,
        aria: () => `<span id="q">${SPON}</span><div role="radiogroup" aria-labelledby="q" aria-required="true"><input type="hidden" name="s" id="h">`
          + ['yes', 'no'].map(v => `<div role="radio" tabindex="0" aria-checked="false" onclick="this.setAttribute('aria-checked','true');document.getElementById('h').value='${v}';${hit(v)}">${v === 'yes' ? 'Yes' : 'No'}</div>`).join('') + '</div>',
        answers: () => radios(),
        combo: () => `<label id="q">${SPON}</label><div role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="q" tabindex="0" id="c" style="border:1px solid #888;width:240px;padding:6px">Select...</div><input type="hidden" name="s" id="h">`
          + `<script>document.getElementById('c').addEventListener('click', () => { if (document.querySelector('ul[role=listbox]')) return; const list = document.createElement('ul'); list.setAttribute('role', 'listbox');`
          + `for (const v of ['Yes', 'No']) { const row = document.createElement('li'); row.setAttribute('role', 'option'); row.textContent = v; row.onclick = () => { document.getElementById('h').value = v.toLowerCase(); document.getElementById('c').textContent = v; fetch('/gate/${key}/hit?v=' + v.toLowerCase()); list.remove(); document.getElementById('c').setAttribute('aria-expanded', 'false'); }; list.appendChild(row); }`
          + `document.body.appendChild(list); document.getElementById('c').setAttribute('aria-expanded', 'true'); });</script>`,
        prefilled: () => radios('checked'),
        salary: () => `<p><label>Desired salary * <input name="salary" required oninput="${hit('typed')}"></label></p>`,
        select: () => `<p>${select}</p>`,
        textlabel: () => radios(),
        marked: () => '<p>Nothing to fill in.</p>',
        // The second review's: buttons that go on with the form's values in words no list of "go on" words knows,
        // Enter in a field and on an answer button, a button found by its words, and a box the site ticked.
        savenext: () => `${radios('checked')}<p><button type="button" onclick="location.href='/gate/${key}/sent?'+new URLSearchParams(new FormData(this.form)).toString()">Save &amp; Next</button></p>`,
        applybtn: () => `${radios('checked')}<p><button type="button" onclick="location.href='/gate/${key}/sent?'+new URLSearchParams(new FormData(this.form)).toString()">Apply</button></p>`,
        arrow: () => `${radios('checked')}<p><button type="button" aria-label="→" onclick="location.href='/gate/${key}/sent?'+new URLSearchParams(new FormData(this.form)).toString()">→</button></p>`,
        enterkey: () => `<p><label>Full name <input name="n"></label></p>${radios('checked')}`,
        btnenter: () => `<p><label>Full name <input name="n"></label></p>${buttons(AUTH, 'a')}`,
        btntext: () => buttons(AUTH, 'a'),
        ticked: () => '<p><label><input type="checkbox" name="s" value="yes" checked> I will require sponsorship for employment visa status</label></p>',
        card: () => '<p><label>Card number <input name="cardnumber" autocomplete="cc-number" inputmode="numeric"></label></p><p>An application fee of $5 is charged.</p>',
        away: () => '<p><label>Full name <input name="n"></label></p>',
      };
      return void response.end(pages[key] ? form(pages[key]()) : head('Nothing here'));
    }
    // 定时投递 with limited or full access (权限): a site's "forgot password" page, a page that waits for a code it
    // mailed, a job page whose stand-in goes on to another site, and that other site.
    if (url.pathname.startsWith('/access/')) {
      accessHits.push(`${String(request.headers.host || '').split(':')[0]}${url.pathname}`);
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title} · Access Co</title><h1>${title}</h1>${body}`;
      if (url.pathname === '/access/forgot') return void response.end(FORGOT_PAGE);
      if (url.pathname === '/access/code') {
        return void response.end(page('Check your email', '<p>We sent a 6-digit verification code to your email.</p><form><label>Verification code <input name="code" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></label><button type="button">Verify</button></form>'));
      }
      if (url.pathname === '/access/away') return void response.end(page('Access away analyst', '<p>The application form is on our careers site.</p>'));
      return void response.end(page('Careers', '<p>Apply here.</p>'));
    }
    // A run's application is recorded for its own posting (run-records): a job board's page whose link goes on to the
    // employer's own site, where a job page of its own (structured data naming another job) takes the application and
    // thanks for it; and a form whose page after sending says nothing of an application. Two pages that say before
    // anything is sent the words a page says after (stay: one field; stayform: a form to 自动收录), whose button only
    // complains, and a third whose site answers on another address with the same words and the form again (pmoved);
    // and another job's own form on the employer's site (other), sent by the user's hand.
    // 标签页分组: a job's form, whose next page thanks for the application (to=thanks) or says nothing (to=saved).
    if (url.pathname.startsWith('/groups/')) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const key = String(url.searchParams.get('k') || '').replace(/[^a-z0-9]/g, '');
      const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}`;
      if (url.pathname === '/groups/form') {
        const to = url.searchParams.get('to') === 'thanks' ? 'thanks' : 'saved';
        return void response.end(page(`Group ${key} analyst`, `<form action="/groups/${to}"><input type="hidden" name="k" value="${key}"><p><label>Full name <input name="name" value="Smoke Tester"></label></p><p><button type="submit">Submit application</button></p></form>`));
      }
      if (url.pathname === '/groups/thanks') return void response.end(page('Application received', `<p>Thank you for applying to Group ${key} Co. We received your application for Group ${key} analyst.</p>`));
      return void response.end(page('Saved', '<p>Your answers are kept.</p>'));
    }
    if (url.pathname.startsWith('/records/')) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const port = String(request.headers.host || '').split(':')[1] || '';
      const page = (title, body, more = '') => `<!doctype html><meta charset="utf-8"><title>${title}</title>${more}<h1>${title}</h1>${body}`;
      if (url.pathname === '/records/board') return void response.end(page('Records board analyst', `<p>Board Co is hiring.</p><p><a href="http://rother.localhost:${port}/records/job?k=${encodeURIComponent(url.searchParams.get('k') || '')}">Apply on company site</a></p>`));
      if (url.pathname === '/records/job') {
        const data = JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Senior Platform Engineer', hiringOrganization: { '@type': 'Organization', name: 'Other Corp' }, description: 'Platforms.' });
        return void response.end(page('Senior Platform Engineer · Other Corp', '<form action="/records/thanks"><p><label>Full name <input name="name" value="Smoke Tester"></label></p><p><button type="submit">Submit application</button></p></form>',
          `<script type="application/ld+json">${data}</script>`));
      }
      if (url.pathname === '/records/thanks') return void response.end(page('Application received', '<p>Thank you for applying to Other Corp. We received your application for Senior Platform Engineer.</p>'));
      const stays = '<p>Thank you for your interest in applying. Once your application is submitted we will be in touch.</p>';
      const complains = '<p><button type="button" onclick="document.getElementById(\'err\').hidden = false">Submit application</button></p><p id="err" hidden>Please fill in the required fields.</p>';
      if (url.pathname === '/records/stay') return void response.end(page('Records stay analyst', `${stays}<p><label>Full name <input name="name" value="Smoke Tester"></label></p>${complains}`));
      if (url.pathname === '/records/stayform') {
        return void response.end(page('Records stayform analyst', `${stays}<form onsubmit="return false"><p><label>Full name <input name="name" value="Smoke Tester"></label></p><p><label>Email <input type="email" name="email" value="smoke@example.com"></label></p>`
          + `<p><label>Phone <input type="tel" name="phone" value="5550100"></label></p><p><label>Portfolio <input name="portfolio" value="none"></label></p>${complains}</form>`));
      }
      // pmoved: a real form whose site answers on another address with the same words, a complaint and the form again.
      if (url.pathname === '/records/pmoved' || url.pathname === '/records/pmoved/errors') {
        const said = url.pathname.endsWith('/errors') ? '<p>Please fill in the required fields.</p>' : '';
        return void response.end(page('Records pmoved analyst', `${stays}${said}<form action="/records/pmoved/errors"><p><label>Full name <input name="name" value="Smoke Tester"></label></p><p><button type="submit">Submit application</button></p></form>`));
      }
      if (url.pathname === '/records/other') {
        return void response.end(page('Records other analyst · Records other Co', '<form action="/records/otherthanks"><p><label>Full name <input name="name" value="Smoke Tester"></label></p><p><label>Email <input type="email" name="email" value="smoke@example.com"></label></p>'
          + '<p><label>Phone <input type="tel" name="phone" value="5550100"></label></p><p><button type="submit">Submit application</button></p></form>'));
      }
      if (url.pathname === '/records/otherthanks') return void response.end(page('Application received', '<p>Thank you for applying to Records other Co. We received your application for Records other analyst.</p>'));
      if (url.pathname === '/records/unsure') return void response.end(page('Records unsure analyst', '<form action="/records/saved"><p><label>Full name <input name="name" value="Smoke Tester"></label></p><p><button type="submit">Submit application</button></p></form>'));
      return void response.end(page('Saved', '<p>Your answers are kept.</p>'));
    }
    // 定时投递: four jobs. One goes through; one has a check that the visitor is a person; one asks whether the
    // user needs a visa sponsor, which the profile does not say; one is gone. What was clicked or sent is counted.
    if (url.pathname.startsWith('/batch/')) {
      batchHits[url.pathname] = (batchHits[url.pathname] || 0) + 1;
      if (url.pathname === '/batch/gone') {
        response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return void response.end('<!doctype html><title>Not found</title><h1>This job is no longer available</h1>');
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const head = title => `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>`;
      // (A form of fields, and pages that name the job: the browser itself records it when the page confirms.)
      if (url.pathname === '/batch/go') {
        return void response.end(`${head('Apply · Batch go analyst at Batch go Co')}<form action="/batch/go/sent"><p><label>First name <input name="first" value="Smoke"></label></p>`
          + '<p><label>Email <input name="email" type="email" value="smoke@example.com"></label></p><p><label>Phone <input name="phone" type="tel" value="555-0100"></label></p>'
          + '<button type="submit">Submit application</button></form>');
      }
      if (url.pathname === '/batch/go/sent') return void response.end(`${head('Application sent')}<p>Thank you for applying to Batch go analyst at Batch go Co. We received your application.</p>`);
      if (url.pathname === '/batch/human') {
        return void response.end(`${head('Apply · Batch human analyst')}<form action="/batch/human/sent"><div class="robot-check"><label><input type="checkbox" name="robot" onclick="fetch('/batch/human/checked')"> I'm not a robot</label></div>`
          + '<button type="submit">Submit application</button></form>');
      }
      if (url.pathname === '/batch/fact') {
        return void response.end(`${head('Apply · Batch fact analyst')}<form action="/batch/fact/sent"><fieldset><legend>Will you now or in the future require sponsorship for employment visa status? *</legend>`
          + '<label><input type="radio" name="sponsorship" value="yes" required onclick="fetch(\'/batch/fact/checked\')"> Yes</label>'
          + '<label><input type="radio" name="sponsorship" value="no" required onclick="fetch(\'/batch/fact/checked\')"> No</label></fieldset>'
          + '<label>Desired salary * <input name="salary" required></label><label>First name <input name="first" required></label>'
          + '<label>Email <input name="email" type="email" value="smoke@example.com"></label><button type="submit">Submit application</button></form>');
      }
      if (url.pathname === '/batch/fact/sent') return void response.end(`${head('Application sent')}<p>Thank you for applying to Batch fact analyst. We received your application.</p>`);
      return void response.end(head('Nothing here'));
    }
    // 助手的状态: a job page that says the job is gone (and names a date only below its description), one still
    // open, and a plain form.
    if (url.pathname === '/states/closed') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return void smokeStates.gate('closed').then(() => response.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>State Closed Analyst · State Co</title></head><body><main><h1>State Closed Analyst</h1>'
        + '<p role="alert">This job is no longer available.</p><h2>Job description</h2><p>Analyse data. Apply by December 20.</p></main></body></html>'));
    }
    // live404: a live job page the site serves through its not-found page (status 404, a way to apply on it).
    if (url.pathname === '/states/live' || url.pathname === '/states/form' || url.pathname === '/states/live404') {
      response.writeHead(url.pathname === '/states/live404' ? 404 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
      return void response.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>State Analyst · State Co</title></head><body><main><h1>State Analyst</h1>'
        + '<p>This posting closes on December 31.</p><button type="button">Apply now</button><label>Full name <input name="name"></label></main></body></html>');
    }
    // 定时: a job the site has taken down.
    if (url.pathname === '/posting/gone') {
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return void response.end('<!doctype html><title>Not found</title><h1>This job is no longer available</h1>');
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (request.method === 'POST') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const form = new URLSearchParams(body);
        if (url.pathname === '/pop/posted') return void response.end(`<!doctype html><title>Posted · Pop Co</title><p>method=POST body=${escape(body)}</p>`);
        if (url.pathname === '/portal-signin' && form.get('password') === 'Other-pass!') return void response.end(SHARED_LOGIN_PAGE);
        if (url.pathname === '/reset-signin' && form.get('password') !== resetSecret) return void response.end(RESET_LOGIN_PAGE);
        if (url.pathname === '/forgot-sent') forgotSent.push({ host: String(request.headers.host || '').split(':')[0], email: form.get('email') || '' });
        if (url.pathname === '/forgot-sent') return void response.end(`<!doctype html><title>Check your email · Reset Co</title><h1>Check your email</h1><p>We sent a link to ${escape(form.get('email'))}.</p>`);
        if (url.pathname === '/password-changed') { resetSecret = form.get('password') || ''; return void response.end('<!doctype html><title>Password changed · Reset Co</title><h1>Your password is changed</h1><p><a href="/reset-login">Sign in</a></p>'); }
        response.end(`<!doctype html><title>Signed in</title><h1>Signed in as ${escape(form.get('email'))}</h1><p>${(form.get('password') || '').length}-character password</p>`);
      });
      return undefined;
    }
    if (url.pathname === '/login') return response.end(LOGIN_PAGE);
    if (url.pathname === '/reset-login') return response.end(RESET_LOGIN_PAGE);
    if (url.pathname === '/account/forgot') return response.end(FORGOT_PAGE);
    if (url.pathname === '/new-password') return response.end(NEW_PASSWORD_PAGE(url.searchParams.get('kind') || 'two'));
    if (url.pathname === '/career') return response.end(SHARED_LOGIN_PAGE);
    if (url.pathname === '/signup') return response.end(SIGNUP_PAGE);
    if (url.pathname === '/gjoin') return response.end(GOOGLE_SIGNUP_PAGE(site.address().port, { popup: url.searchParams.has('popup'), ask: url.searchParams.get('ask') || '' }));
    if (url.pathname === '/glogin') return response.end(GOOGLE_LOGIN_PAGE(site.address().port));
    if (url.pathname === '/gonly') return response.end(GOOGLE_ONLY_PAGE(site.address().port));
    if (url.pathname === '/gsijoin') return response.end(GSI_JOIN_PAGE(site.address().port, url.searchParams.has('hold')));
    if (url.pathname === '/gsi/hold') return response.end(gsiHold ? gsiHold() : '');
    if (url.pathname === '/gsi/button') return response.end(GSI_BUTTON_PAGE);
    if (url.pathname === '/gsi/select') return response.end(GOOGLE_CHOOSER_PAGE);
    // Google answers after a moment, as it does: the tab starts going there while it still shows the site's page.
    if (url.pathname === '/o/oauth2/v2/auth') return void setTimeout(() => response.end(url.searchParams.get('ask') === 'password' ? GOOGLE_PASSWORD_PAGE : GOOGLE_CHOOSER_PAGE), 700).unref();
    if (url.pathname === '/signin/oauth/consent') return response.end(GOOGLE_CONSENT_PAGE);
    if (url.pathname === '/gcallback') return response.end('<!doctype html><title>Signing in · Google Co</title><p>One moment</p><script>setTimeout(() => location.replace("/gwelcome"), 300)</script>');
    if (url.pathname === '/gwelcome') return response.end('<!doctype html><title>Welcome · Google Co</title><h1>Finish your profile</h1><label>Country <input name="country"></label>');
    if (url.pathname === '/verify') return response.end(VERIFY_PAGE(url.searchParams.get('kind') || 'one'));
    if (url.pathname === '/verify-row') return response.end(CODE_ROW_PAGE(url.searchParams.get('kind') || 'deep'));
    if (url.pathname === '/checkout') return response.end(CHECKOUT_PAGE);
    if (url.pathname === '/login-step1') return response.end(STEP_ONE_PAGE);
    if (url.pathname === '/login-step2') return response.end(STEP_TWO_PAGE(escape(url.searchParams.get('email'))));
    if (url.pathname === '/apply') return response.end(APPLY_PAGE(embed.address().port));
    if (url.pathname === '/choices') return response.end(CHOICE_PAGE);
    if (url.pathname === '/record-labels') return response.end(RECORD_LABELS_PAGE);
    if (url.pathname === '/record-form') return response.end(RECORD_FORM_PAGE(RECORD_ANSWERS[url.searchParams.get('by') === 'hand' ? 'hand' : 'claude']));
    if (url.pathname === '/record-frames') return response.end(RECORD_FRAME_PAGE(site.address().port));
    if (url.pathname === '/record-gate') {
      const answers = Number(url.searchParams.get('v')) === 2 ? 2 : 1;
      const names = String(url.searchParams.get('c') || '').split(',').filter(name => GATE_WIDGETS[name]);
      return response.end(names.length ? RECORD_WIDGET_PAGE(names, answers) : RECORD_GATE_PAGE(answers));
    }
    // 申请页面记录, PR B: a step of a fixture built again (desktop/form-replay.cjs).
    if (url.pathname.startsWith('/replay/')) return response.end(replayPages.get(url.pathname.slice('/replay/'.length)) || 'none');
    if (url.pathname === '/blank') return response.end('<!doctype html><title>Other site</title><p>Another site</p>');
    if (url.pathname === '/pop/opener') return response.end(POP_PAGE(origin));
    if (url.pathname === '/pop/slow') return void setTimeout(() => response.end('ok'), 700).unref();
    if (url.pathname === '/pop/target') return response.end(POP_TARGET_PAGE(escape(url.searchParams.get('via'))));
    // (Sent with POST, it is answered above, with what it was sent.)
    if (url.pathname === '/pop/posted') return response.end(`<!doctype html><title>Posted · Pop Co</title><p>method=${escape(request.method)} body=</p>`);
    if (url.pathname === '/pop/employer') return response.end('<!doctype html><title>Careers · Wayout Co</title><h1>Apply at Wayout Co</h1><label>Full name <input name="n"></label>');
    if (url.pathname === '/pop/hs/41') return response.end(WAY_OUT_PAGE);
    if (url.pathname === '/pop/press') return response.end(PRESS_PAGE);
    if (url.pathname === '/marked-hidden') return response.end(MARKED_HIDDEN_PAGE);
    if (url.pathname === '/widgets') return response.end(WIDGET_PAGE);
    if (url.pathname === '/workday') return response.end(WORKDAY_PAGE);
    if (url.pathname === '/boxed') return response.end(BOXED_PAGE);
    if (url.pathname === '/plan-form') return response.end(PLAN_PAGE(Number(url.searchParams.get('step')) === 2 ? 2 : 1));
    if (url.pathname === '/jobs/9') return response.end(SECOND_JOB_PAGE);
    if (url.pathname === '/board') return response.end(BOARD_PAGE);
    if (url.pathname === '/jobs/long') return response.end(LONG_JOB_PAGE);
    // The stand-in for Handshake: a job's own page, the job beside a list, and a job that asks to sign in first.
    if (url.pathname === '/jobs/7003') return response.end('<!doctype html><title>Handshake</title><script>location.replace("/login")</script>');
    if (/^\/(jobs|job-search)\/700[124]$/.test(url.pathname)) return response.end(HANDSHAKE_PAGE(url.pathname.split('/')[2], url.pathname.startsWith('/job-search/')));
    if (url.pathname === '/jobs/late') return response.end(LATE_JOB_PAGE);
    if (url.pathname === '/quiet-apply') return response.end(QUIET_APPLY_PAGE);
    if (url.pathname === '/slow-apply') return response.end(SLOW_APPLY_PAGE(Number(url.searchParams.get('after')) || 0, url.searchParams.has('check')));
    if (url.pathname === '/slow-sent') return void setTimeout(() => response.end('{}'), Math.min(Number(url.searchParams.get('after')) || 0, 30000)).unref();
    if (url.pathname === '/board/job/31') return response.end(DIALOG_JOB_PAGE);
    if (url.pathname === '/upload') return response.end(UPLOAD_PAGE(embed.address().port));
    if (url.pathname === '/upload-drop') return response.end(DROP_UPLOAD_PAGE);
    // The answer of whatever reads a resume: it takes its time.
    if (url.pathname === '/parsed') return void setTimeout(() => response.end('{}'), 1200);
    if (url.pathname === '/upload-fabric') return response.end(FABRIC_UPLOAD_PAGE);
    if (url.pathname === '/shadow-form') return response.end(SHADOW_FORM_PAGE);
    if (url.pathname === '/cover-cookie') return response.end(COVER_COOKIE_PAGE);
    if (url.pathname === '/cover-chat') return response.end(COVER_CHAT_PAGE(embed.address().port));
    if (url.pathname === '/cover-notice') return response.end(COVER_NOTICE_PAGE(url.searchParams.has('field')));
    if (url.pathname === '/cover-list') return response.end(COVER_LIST_PAGE);
    if (url.pathname === '/cover-scroll') return response.end(COVER_SCROLL_PAGE);
    if (url.pathname === '/wide') return response.end(WIDE_PAGE);
    if (url.pathname === '/posting/open') return response.end('<!doctype html><title>Smoke analyst · Smoke Co</title><h1>Smoke analyst</h1><p>Apply below.</p>');
    // 停止: a page that takes its time to come, for a tool that is still at work when the user stops.
    if (url.pathname === '/slow-page') return void setTimeout(() => response.end('<!doctype html><title>Slow page</title><p>slow</p>'), 6000).unref();
    if (/^\/upload-(button|zone|closed)$/.test(url.pathname)) return response.end(BUTTON_UPLOAD_PAGE(url.pathname.slice(8)));
    if (url.pathname === '/upload-keep') return response.end(KEEP_UPLOAD_PAGE(['confirm', 'blind'].find(kind => kind === url.searchParams.get('kind')) || ''));
    if (url.pathname === '/upload-menu') return response.end(MENU_UPLOAD_PAGE(['plain', 'two', 'elsewhere'].find(kind => kind === url.searchParams.get('kind')) || ''));
    if (url.pathname === '/applied') return response.end(`<!doctype html><title>Applied</title><h1>Thank you for applying, ${escape(url.searchParams.get('first'))}</h1>`);
    return response.end(url.pathname === '/submitted'
      ? `<!doctype html><title>Submitted</title><h1>Thanks ${escape(url.searchParams.get('name'))}</h1><p>Source: ${escape(url.searchParams.get('source'))}</p>`
      : SMOKE_PAGE);
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${site.address().port}`;
  const post = (action, body = {}) => fetch(`${origin}/api/browser/${action}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token, 'X-Dayjob-Client': 'mcp' } });
  const call = async (action, body) => {
    const response = await post(action, body);
    const value = await response.json();
    // (An address that would not open is named: which page, by its path, the stand-ins' own.)
    if (!response.ok) throw new Error(`${action}${body?.url ? ` ${new URL(body.url).pathname}` : ''}: ${value.error}`);
    return value;
  };
  const steps = {};
  // The families (SMOKE_FAMILIES): each makes at its start what it needs and puts back at its end what it changed, so
  // that it passes alone in a fresh profile (--smoke-part) as well as after the others. Helpers of more than one:
  const pageAt = start => window.contentView.children.find(child => child.webContents?.getURL().startsWith(start))?.webContents;
  const byAssistant = { by: 'assistant' };
  // The application profile the families fill forms from.
  const smokeApplicant = { firstName: 'Smoke', lastName: 'Tester', email: 'smoke@example.com', phone: '+1 510 555 0100',
    linkedin: 'https://www.linkedin.com/in/smoke', workAuthorized: 'yes' };
  async function confirmSmokeApplicant() {
    // Use the real desktop confirmation route for this synthetic US applicant.
    const { workAuthorized, ...applicant } = smokeApplicant;
    const manage = async input => {
      const { nonce, profile } = await service.protection.manage({ type: 'view' });
      if (input.type === 'decision') {
        const active = profile.confirmed.find(fact => fact.proposal.country === input.value.country)
          ?? profile.pending.find(fact => fact.status === 'updated' && fact.proposal.country === input.value.country);
        if (active) input.replace = active.id;
      }
      return service.protection.manage({ ...input, nonce, baseRevision: profile.revision, changeId: require('node:crypto').randomUUID() });
    };
    await manage({ type: 'save-profile', applicant });
    await manage({ type: 'decision', choice: 'save', value: { country: 'US', authorized: workAuthorized, now: '', future: '', indefinite: '' } });
  }

  // ── family: forms ── tabs, reading and typing, choices, lists and the pointer, autofill and records, uploads
  // (resume, letter, transcript, chooser, drop) and web-component forms.
  async function formsSteps() {
    // 保留标签页: the pages of the last run are tabs again, with their titles, and none has loaded. One loads when
    // it is switched to; what is open is written down for the next run. 关闭浏览器，确定 closes every tab and
    // keeps none.
    const keptFile = () => JSON.parse(fs.readFileSync(path.join(profileDir, 'browser.json'), 'utf8'));
    const back = browser.state();
    steps.tabsBack = back.tabs.length === 2 && back.activeId === back.tabs[1].id && back.tabs[0].title === 'Kept one' && back.tabs[0].url === `http://127.0.0.1:${KEPT_PORT}/kept`
      && back.tabs[0].loading === false && back.tabs[1].url === 'https://kept.invalid/two' || JSON.stringify(back.tabs);
    const keptSite = http.createServer((request, response) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end('<!doctype html><title>Kept page awake</title><p>kept</p>'); });
    await new Promise(resolve => keptSite.listen(KEPT_PORT, '127.0.0.1', resolve));
    browser.command('switch', back.tabs[0].id);
    steps.tabWoke = await until(() => browser.state().tabs[0]?.title === 'Kept page awake' && browser.state().activeId === back.tabs[0].id, 8000);
    steps.tabsKept = await until(() => { const file = keptFile(); return file.activeTab === 0 && file.tabs.length === 2 && file.tabs[0].title === 'Kept page awake' && file.autoTrack === true; }, 4000);
    browser.command('closeAll');
    steps.tabsClosed = browser.state().tabs.length === 0 && browser.state().activeId === null && keptFile().tabs.length === 0;
    keptSite.close();
    steps.refusesDayjob = (await post('open', { url: `${origin}/` })).status === 400;
    steps.opened = (await call('open', { url: `${base}/jobs/7` })).page.title === 'Data Analyst · Smoke Co';
    const page = await call('read');
    const ref = name => page.elements.find(item => item.name === name)?.ref;
    steps.jobPosting = page.jobPosting?.title === 'Data Analyst' && page.jobPosting.company === 'Smoke Co' && page.jobPosting.description.includes('• Dashboards');
    steps.typed = (await call('type', { ref: ref('Full name'), text: 'Smoke Test' })).typed.value === 'Smoke Test'
      && (await call('type', { ref: ref('Email'), text: 'smoke@example.com' })).typed.value === 'smoke@example.com';
    // 页面重画: a page that builds a field anew (as forms drawn by a framework do when an answer changes) leaves the
    // ref of the reading pointing at an element that is gone. The ref goes on to the one field that took its place.
    const redrawn = await window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}/jobs/7`)).webContents
      .executeJavaScript("(() => { const old = [...document.querySelectorAll('input')].find(input => input.labels?.[0]?.textContent.includes('Full name') || input.getAttribute('aria-label') === 'Full name'); if (!old) return false; const fresh = old.cloneNode(true); fresh.value = ''; old.replaceWith(fresh); return !old.isConnected; })()");
    steps.redrawn = redrawn === true && (await call('type', { ref: ref('Full name'), text: 'Smoke Test' })).typed.value === 'Smoke Test';
    steps.selected = (await call('select', { ref: ref('How did you hear about us?'), option: 'referral' })).selected.value === 'Referral';
    // Submitting waits for the user; answer in the banner as a user would.
    const submitting = call('click', { ref: ref('Submit application') });
    steps.askedFirst = await until(() => window.webContents.executeJavaScript("Boolean(document.querySelector('.browser-approval'))"), 10000);
    if (steps.askedFirst) await window.webContents.executeJavaScript("document.querySelector('.browser-approval .button.primary').click()");
    await submitting;
    const after = await call('read');
    steps.submitted = after.page.url.startsWith(`${base}/submitted?name=Smoke+Test`) && after.text.includes('Thanks Smoke Test') && after.text.includes('Referral');
    const shot = await call('screenshot');
    steps.screenshot = shot.image.length > 1000;
    fs.writeFileSync(smokeOutput.replace(/\.json$/i, '') + '-browser.jpg', Buffer.from(shot.image, 'base64'));

    // 自动填写 fills the page and the embedded form from the application profile;
    // with auto-submit on it sends the form, and Claude's submit click goes ahead
    // without asking.
    await confirmSmokeApplicant();
    await call('open', { url: `${base}/apply` });
    const filled = await browser.autofill({ submit: true });
    steps.autofillKeys = filled.filled.map(item => item.key).sort().join(',');
    const form = await call('read');
    const valueOf = name => form.elements.find(item => item.name === name)?.value;
    steps.autofilled = steps.autofillKeys === 'email,firstName,lastName,linkedin,phone,workAuthorized' && !filled.left.length && filled.optionalLeft === 1
      && !filled.submitted && valueOf('First name') === 'Smoke' && valueOf('Email') === 'smoke@example.com';
    steps.autofillRepeat = (await browser.autofill({})).filled.length === 0;
    browser.setAutoSubmit(true);
    const sent = await browser.autofill({ submit: true });
    steps.autoSubmitted = sent.submitted && sent.confirmed && sent.page.url.startsWith(`${base}/applied?first=Smoke&last=Tester&email=smoke%40example.com&auth=Yes`);
    // 自动收录: the page said the application went through, so Dayjob tracks it by itself, for the job whose page
    // this tab came from (a posting made from what that page said, since Dayjob had none), and says so in the window.
    const tracked = () => service.repo.listApplications();
    const fromPage = service.repo.getApplication(sent.recorded?.applicationId || '');
    steps.autoRecorded = sent.recorded?.title === 'Data Analyst' && sent.recorded.company === 'Smoke Co' && tracked().length === 1
      && fromPage?.events?.[0]?.source === 'auto' && fromPage.jobUrl === `${base}/jobs/7`
      && browser.state().applied?.state === 'recorded' && browser.state().applied.applicationId === fromPage.id && browser.state().applied.by === 'user';
    steps.autoRecordedShown = await until(() => window.webContents.executeJavaScript("Boolean(document.querySelector('.browser-applied'))"), 5000);
    // 投递留档: the page before Dayjob sent it and the page that confirmed it, each a PDF in the application's folder.
    const recordOf = id => { const folder = (fs.existsSync(recordsDir) ? fs.readdirSync(recordsDir) : []).find(name => name.endsWith(`_${id}`)); return folder ? path.join(recordsDir, folder) : null; };
    const isPdf = file => fs.existsSync(file) && fs.readFileSync(file).subarray(0, 5).toString() === '%PDF-';
    const autoRecord = fromPage ? recordOf(fromPage.id) : null;
    steps.recordPdfs = Boolean(autoRecord) && /^\d{4}-\d\d-\d\d_Smoke Co_/.test(path.basename(autoRecord)) && isPdf(path.join(autoRecord, 'before-send.pdf')) && isPdf(path.join(autoRecord, 'after-send.pdf'))
      && await window.webContents.executeJavaScript(`window.dayjobDesktop.hasRecord(${JSON.stringify(fromPage.id)})`) === true
      && await window.webContents.executeJavaScript("window.dayjobDesktop.hasRecord('no-such-application')") === false || String(autoRecord);
    await browser.answerApplied(null);
    // An application the user sends by hand is recorded the same way. Another job's page was opened in the tab
    // since, so it is that job, and the form (which names the company) bears it out.
    const tabPage = () => window.contentView.children.find(child => child.webContents?.getURL().startsWith(base))?.webContents;
    const sendByHand = first => tabPage().executeJavaScript(`document.querySelector('[name="first"]').value = ${JSON.stringify(first)}; document.querySelector('form').requestSubmit(); true`);
    await call('open', { url: `${base}/jobs/9` });
    await call('open', { url: `${base}/apply` });
    await sendByHand('Hand');
    steps.userRecorded = await until(() => browser.state().applied?.state === 'recorded', 8000) && browser.state().applied.title === 'Research Analyst'
      && browser.state().applied.by === 'user' && tracked().length === 2;
    // Sent by the user's own hand, Dayjob had no moment before it: only the page that confirmed it is kept.
    const handRecord = recordOf(browser.state().applied?.applicationId || '');
    steps.recordByHand = Boolean(handRecord) && isPdf(path.join(handRecord, 'after-send.pdf')) && !fs.existsSync(path.join(handRecord, 'before-send.pdf')) || String(handRecord);
    await browser.answerApplied(null);
    // A form that names neither the job nor the company: Dayjob will not guess from the pages before it. It asks,
    // offering the last job page as a start, and records what the user answers as a job of its own.
    await call('open', { url: `${base}/quiet-apply` });
    await sendByHand('Quiet');
    steps.askedWhichJob = await until(() => browser.state().applied?.state === 'ask', 8000) && browser.state().applied.title === 'Research Analyst' && tracked().length === 2;
    await browser.answerApplied({ title: 'Field Analyst', company: 'Quiet Co' });
    const namedJob = tracked().find(item => item.title === 'Field Analyst');
    steps.namedRecorded = browser.state().applied?.state === 'recorded' && tracked().length === 3 && namedJob?.company === 'Quiet Co' && namedJob.jobUrl === `${base}/quiet-apply`;
    await browser.answerApplied(null);
    // A board that applies in a dialog over the job's own page (Handshake): there is no form of fields and the
    // address stays, so the posting Dayjob holds for that page is recorded when the dialog says it went through.
    await fetch(`${origin}/api/postings`, { method: 'POST', body: JSON.stringify({ title: 'Insights Intern', company: 'Dialog Co', jobUrl: `${base}/board/job/31` }),
      headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
    await call('open', { url: `${base}/board/job/31` });
    await tabPage().executeJavaScript("document.getElementById('apply').click(); document.getElementById('send').click(); true");
    const dialogJob = () => tracked().find(item => item.title === 'Insights Intern');
    steps.dialogRecorded = await until(() => browser.state().applied?.state === 'recorded' && browser.state().applied.title === 'Insights Intern', 9000)
      && tracked().length === 4 && dialogJob()?.company === 'Dialog Co' && service.repo.getApplication(dialogJob().id).events.at(-1).source === 'auto';
    await browser.answerApplied(null);
    // A way out to the employer's site is no send: Handshake's "Apply externally" opens a tab and then says
    // "Application submitted!" for its own click-through. Pressed by the user's hand and by the assistant, and an
    // "Apply" that opens the employer's page in a tab, nothing is recorded and the posting stays as it was.
    steps.handshakeWayOut = await (async () => {
      const wayAt = `${base}/pop/hs/41`;
      const made = await (await fetch(`${origin}/api/postings`, { method: 'POST', body: JSON.stringify({ title: 'Data Intern', company: 'Wayout Co', jobUrl: wayAt }),
        headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } })).json();
      const count = tracked().length;
      const wayPage = () => window.contentView.children.find(child => child.webContents?.getURL() === wayAt)?.webContents;
      const byHand = async selector => {
        const contents = wayPage();
        // In the window's measure: the page is drawn at its zoom.
      const zoom = contents.getZoomFactor();
      const box = await contents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`).then(at => ({ x: Math.round(at.x * zoom), y: Math.round(at.y * zoom) }));
        contents.sendInputEvent({ type: 'mouseMove', ...box });
        contents.sendInputEvent({ type: 'mouseDown', ...box, button: 'left', clickCount: 1 });
        contents.sendInputEvent({ type: 'mouseUp', ...box, button: 'left', clickCount: 1 });
      };
      const seen = {};
      for (const [name, press] of [['hand', () => byHand('#out')], ['assistant', async () => browser.agent('click', { ref: (await browser.agent('read', {}, byAssistant)).elements.find(item => item.name === 'Apply externally')?.ref }, byAssistant)], ['opensTab', () => byHand('#go')]]) {
        await call('open', { url: wayAt });
        await press();
        const said = await until(() => wayPage()?.executeJavaScript("!document.getElementById('done').hidden"), 4000);
        const recorded = await until(() => browser.state().applied?.title === 'Data Intern', 6500);
        seen[name] = said && !recorded;
        for (const tab of browser.state().tabs.filter(tab => tab.url.startsWith(`${base}/pop/employer`))) browser.command('close', tab.id);
      }
      const posting = made?.id ? service.repo.getPosting(made.id) : null;
      const held = Boolean(posting) && !posting.closedAt && !service.repo.applicationForPosting(posting.id) && tracked().length === count;
      if (posting) service.repo.removePosting(posting.id);
      return (seen.hand && seen.assistant && seen.opensTab && held) || JSON.stringify({ seen, held });
    })().catch(error => String(error.message || error));
    await browser.answerApplied(null);
    // Sending the same job's form again records nothing new; switched off, nothing is recorded at all.
    steps.autoTrackSwitch = browser.setAutoTrack(false).autoTrack === false && JSON.parse(fs.readFileSync(path.join(profileDir, 'browser.json'), 'utf8')).autoTrack === false
      && browser.setAutoTrack(true).autoTrack === true;
    for (const item of tracked()) service.repo.deleteApplication(item.id);

    // 选择题: Claude's click answers a radio button or a checkbox however the page draws it, and says how it stands
    // after; a field is refused only when it really is for a password or a code.
    await call('open', { url: `${base}/choices` });
    const questions = await call('read');
    const option = (role, name) => questions.elements.find(item => item.role === role && item.name === name)?.ref;
    const answer = () => tabPage().executeJavaScript("new URLSearchParams(new FormData(document.querySelector('form'))).toString()");
    const yes = await call('click', { ref: option('radio', 'Yes') });
    const no = await call('click', { ref: option('radio', 'No') });
    steps.choiceUnderLabel = yes.clicked.checked === true && no.clicked.checked === true && (await answer()).includes('sponsor=no');
    steps.choiceBesideLabel = (await call('click', { ref: option('radio', 'I am not a protected veteran') })).clicked.checked === true && (await answer()).includes('veteran=not');
    steps.choiceCovered = (await call('click', { ref: option('radio', 'Decline to self-identify') })).clicked.checked === true && (await answer()).includes('gender=decline');
    const certify = option('checkbox', 'I certify that my answers are true');
    steps.choiceCheckbox = (await call('click', { ref: certify })).clicked.checked === true && (await answer()).includes('certify=yes')
      && (await call('click', { ref: certify })).clicked.checked === false && !(await answer()).includes('certify');
    // Reading the page tells an option's state and the question it answers ("No" alone says nothing).
    const chosen = (await call('read')).elements.find(item => item.name === 'No' && item.role === 'radio');
    steps.choiceRead = chosen?.checked === true && /require sponsorship/.test(chosen.group || '');
    steps.plainFieldTyped = (await call('type', { ref: option('textbox', 'LinkedIn profile'), text: 'https://www.linkedin.com/in/smoke' })).typed.value === 'https://www.linkedin.com/in/smoke'
      && (await call('type', { ref: option('textbox', 'Preferred first name'), text: 'Smokey' })).typed.value === 'Smokey';
    const refusedCode = await post('type', { ref: option('textbox', 'Verification code'), text: '123456' });
    steps.codeRefused = refusedCode.status === 409 && /one-time codes, and e\d+ \(“Verification code”\)/.test((await refusedCode.json()).error) && !(await answer()).includes('123456');
    // 整页被标成“对读屏软件隐藏”: such a page is read, filled and typed in like any other. The field kept for robots in
    // it stays out of sight, and once a dialog is open over the page only the dialog is offered.
    await call('open', { url: `${base}/marked-hidden` });
    const marked = await call('read');
    const markedNames = marked.elements.map(item => item.name);
    steps.markedRead = ['First name', 'Email', 'Country', 'Review', 'Submit application'].every(name => markedNames.includes(name))
      && !markedNames.includes('Leave this empty');
    const markedFill = await browser.autofill({});
    steps.markedFilled = markedFill.filled.map(item => item.key).sort().join(',') === 'email,firstName'
      && (await tabPage().executeJavaScript("document.querySelector('[name=first]').value + '|' + document.querySelector('[name=email]').value + '|' + document.querySelector('[name=website]').value"))
        === 'Smoke|smoke@example.com|';
    await call('click', { ref: marked.elements.find(item => item.name === 'Review').ref });
    const behind = (await call('read')).elements.map(item => item.name);
    steps.markedBehindDialog = behind.includes('Not yet') && !behind.includes('First name') && !behind.includes('Submit application');
    // 鼠标: what a page draws itself is worked with the mouse, as a person works it. The page is read with what its
    // dropdowns show and what its tiles and switches say; a dropdown is chosen from in one step, whether its list has
    // to be searched, has no roles at all, or suggests as you type.
    await call('open', { url: `${base}/widgets` });
    const widgets = await call('read');
    const widget = (role, name) => widgets.elements.find(item => item.role === role && item.name.startsWith(name)) || {};
    const picked = () => tabPage().executeJavaScript("new URLSearchParams(new FormData(document.querySelector('form'))).toString()");
    const pointerShown = () => tabPage().executeJavaScript("Boolean(document.querySelector('[data-dayjob-pointer]'))");
    steps.widgetsRead = widget('combobox', 'Code').value === '+1' && widget('combobox', 'Code').opens === 'list' && Boolean(widget('clickable', 'Department').ref)
      && widget('radio', 'By phone').checked === false && /reach you/.test(widget('radio', 'By phone').group || '') && widget('switch', 'Email me job news').checked === false;
    const coded = await call('select', { ref: widget('combobox', 'Code').ref, option: 'United Kingdom' });
    steps.listSearched = coded.selected.value === '+44 United Kingdom' && coded.selected.shows === '+44' && (await picked()).includes('code=%2B44&');
    steps.pointerShown = await pointerShown();
    // The closest row is the one meant: "United States", not "United States Minor Outlying Islands" above it.
    steps.closestRow = (await call('select', { ref: widget('combobox', 'Code').ref, option: 'United States' })).selected.value === '+1 United States' && (await picked()).includes('code=%2B1&');
    // A click says what it brought on show: the rows of a list that names nothing come back with refs to click.
    const dept = widget('clickable', 'Department').ref;
    const dropped = await call('click', { ref: dept });
    steps.clickBrought = (dropped.appeared || []).map(item => item.name).join('|') === 'Engineering|Data and Analytics|Operations' && dropped.appeared.every(item => /^e\d+$/.test(item.ref));
    // Chosen from with the list already open (the first click closes it, so it is opened again).
    steps.plainList = (await call('select', { ref: dept, option: 'analytics' })).selected.value === 'Data and Analytics' && (await picked()).includes('dept=Data+and+Analytics');
    // No such row: the answer names the rows there are, and the list stays open for the next try.
    const noRow = await post('select', { ref: dept, option: 'Legal' });
    steps.noSuchRow = noRow.status === 409 && /Options: Engineering \| Data and Analytics \| Operations\. The list is still open/.test((await noRow.json()).error)
      && (await call('select', { ref: dept, option: 'Operations' })).selected.value === 'Operations' && (await picked()).includes('dept=Operations');
    steps.typeahead = (await call('select', { ref: widget('combobox', 'Current city').ref, option: 'Menlo Park, CA' })).selected.value === 'Menlo Park, CA' && (await picked()).includes('city=Menlo+Park%2C+CA');
    // A tile that is a radio button and a button that is a switch say how they stand after the click.
    steps.drawnChoices = (await call('click', { ref: widget('radio', 'By phone').ref })).clicked.checked === true
      && (await call('click', { ref: widget('switch', 'Email me job news').ref })).clicked.checked === true && (await picked()).includes('how=phone&news=yes');
    // The mouse over a menu opens it, and what is in it comes back.
    const hovered = await call('hover', { text: 'More actions' });
    steps.hovered = hovered.appeared?.[0]?.role === 'link' && hovered.appeared[0].name === 'Get help with this form';
    // Something the page lists under no ref is clicked by the words on it, or at a point of a screenshot, which has
    // to be the one taken just before.
    steps.clickedWords = (await call('click', { text: 'Add another reference' })).clicked.name === 'Add another reference' && (await picked()).includes('refs=1');
    const blind = await post('click', { x: 20, y: 20 });
    steps.pointNeedsShot = blind.status === 409 && /screenshot/.test((await blind.json()).error);
    const spot = async id => {
      const view = await call('screenshot');
      const at = await tabPage().executeJavaScript(`(() => { const box = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2, width: innerWidth }; })()`);
      return { x: Math.round(at.x * view.width / at.width), y: Math.round(at.y * view.width / at.width) };
    };
    steps.clickedPoint = (await call('click', await spot('another'))).clicked.name === 'Add another reference' && (await picked()).includes('refs=2');
    // A point is asked about like any other click when what is there sends or deletes.
    browser.setAutoSubmit(false);
    const wiping = post('click', await spot('wipe'));
    steps.pointAsksFirst = await until(() => browser.state().approval?.name === 'Delete my answers', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.pointDeclined = (await wiping).status === 409 && (await picked()).includes('refs=2');
    browser.setAutoSubmit(true);
    // The words beside a real radio button are its name, not a second thing to click, however the page ties the
    // two together; asked for by those words, the button itself is set.
    const answers = ['I am a veteran', 'I am not a veteran', 'I choose not to say'];
    steps.labelsOnce = answers.every(name => widgets.elements.filter(item => item.name === name).map(item => item.role).join() === 'radio')
      && (await call('click', { text: 'I am not a veteran' })).clicked.checked === true && (await picked()).includes('vet=no');
    // The page has to be scrolled to this button, and its bar hides while it scrolls: what the scroll set off is
    // not taken for what the click brought.
    const noted = await call('click', { ref: widget('button', 'Show the notes').ref });
    steps.scrolledClick = noted.clicked.expanded === true && (noted.appeared || []).map(item => item.name).join('|') === 'Read the notes';
    // The pointer leaves by itself: a page nobody is acting on stays as it was.
    steps.pointerLeaves = await until(async () => !(await pointerShown()), 6000);
    await call('open', { url: `${base}/jobs/7` });
    const job = await call('read');
    await call('type', { ref: job.elements.find(item => item.name === 'Full name').ref, text: 'Auto Submit' });
    const clicked = await call('click', { ref: job.elements.find(item => item.name === 'Submit application').ref });
    steps.autoAllowed = /Auto-submit is on/.test(clicked.note || '') && clicked.page.url.startsWith(`${base}/submitted?name=Auto+Submit`);

    // 上传简历: Dayjob keeps a resume's own file and puts it into the form's resume field, here a hidden one in a
    // form embedded from another site; the cover letter field is left alone, and a field that has a file is not
    // given another.
    const resumeText = `Smoke Tester\nData analyst: SQL, Python, dashboards and experiments.\n${'Built weekly reporting for the growth team and kept it running. '.repeat(4)}`;
    const send = (route, method, body) => fetch(`${origin}${route}`, { method, body: JSON.stringify(body || {}), headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
    const kept = await (await send('/api/resumes', 'POST', { name: 'Smoke Resume.txt', mime: 'text/plain', data: Buffer.from(resumeText).toString('base64') })).json();
    await call('open', { url: `${base}/upload` });
    const uploaded = await call('upload');
    const uploadPage = window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}/upload`)).webContents;
    const embedded = uploadPage.mainFrame.framesInSubtree.find(frame => frame.url.includes('/embed-upload'));
    const expected = `Smoke Resume.txt|${Buffer.byteLength(resumeText)}|${resumeText.slice(0, 24)}`;
    steps.resumeUploaded = kept.hasFile === true && uploaded.uploaded.resume === 'Smoke Resume.txt' && uploaded.uploaded.field.includes('Resume/CV')
      && await until(async () => (await embedded.executeJavaScript("document.getElementById('got').textContent")) === expected, 5000)
      && (await uploadPage.executeJavaScript("document.getElementById('cover').files.length")) === 0;
    steps.resumeOnce = (await call('upload')).attachmentStatus === 'confirmed'
      && (await embedded.executeJavaScript("document.getElementById('got').textContent")) === expected;
    // 助手投递: a cover letter the assistant wrote goes into the form's cover letter field as a PDF that Dayjob
    // makes. Neither that nor signing in is offered to Claude over MCP.
    const letter = await browser.agent('letter', { text: 'Dear Smoke Co team,\n\nI build dashboards that people use every week.\n\nSmoke Tester' }, { by: 'assistant' });
    const cover = await uploadPage.executeJavaScript("(async () => { const file = document.getElementById('cover').files[0]; return file ? file.name + '|' + file.type + '|' + (await file.text()).slice(0, 5) : 'none'; })()");
    steps.letterAttached = letter.letter.as === 'file' && cover === 'Cover Letter - Smoke Tester.pdf|application/pdf|%PDF-';
    // 求职信文件夹: a letter saved for a posting is laid out as a real PDF in the cover letter folder, under the
    // job's name, and goes again with the letter.
    const lettered = service.repo.listPostings({ status: 'all' }).items[0];
    const keptLetter = (await service.letters.save({ posting: lettered, text: `Dear Smoke Co team,\n\n${'I build dashboards and forecasts from messy data. '.repeat(5)}\n\nSincerely,\nSmoke Tester` })).letter;
    const letterFile = await backend.letterPath(keptLetter.id);
    steps.letterSaved = Boolean(letterFile) && path.dirname(letterFile) === path.join(dataDir, 'cover-letters') && letterFile.endsWith('.pdf')
      && fs.readFileSync(letterFile).subarray(0, 5).toString() === '%PDF-' && fs.statSync(letterFile).size > 1000
      && service.letters.remove(keptLetter.id) && !fs.existsSync(letterFile);
    steps.assistantOnly = (await post('letter', { text: 'x'.repeat(60) })).status === 404 && (await post('signin')).status === 404 && (await post('signup')).status === 404
      && (await post('codebox')).status === 404 && (await post('codefill', { code: '123456' })).status === 404;
    // Two uploads drawn as Rippling draws them (see DROP_UPLOAD_PAGE). The reading marks the buttons that only open
    // the computer's file dialog, and a click on one is refused; so is a click on a button whose script asks for
    // the dialog, which is held back and never opens.
    await call('open', { url: `${base}/upload-drop` });
    const dropPage = window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}/upload-drop`)).webContents;
    const inDrop = code => dropPage.executeJavaScript(code);
    const drop = await call('read');
    const pickers = drop.elements.filter(item => item.picksFile);
    const byLabel = await post('click', { ref: pickers[0]?.ref });
    const byScript = await post('click', { ref: drop.elements.find(item => item.name === 'Add a writing sample')?.ref });
    steps.fileDialogHeld = pickers.length === 2 && byLabel.status === 409 && /file dialog/.test((await byLabel.json()).error || '')
      && byScript.status === 409 && /asked for the computer's file dialog/.test((await byScript.json()).error || '') && (await inDrop("document.getElementById('asked').textContent")) === '1';
    // 自动填写 on that form. The resume's field is told by the question among the pieces of its name, not by the
    // line that says how many files are chosen. It goes in before anything is filled in, and the page is given
    // until it has read it, so that what is filled in afterwards is not written over.
    const dropFilled = await browser.autofill({});
    steps.resumeNamedInPieces = dropFilled.resume?.attached === true && dropFilled.resume.resume.name === 'Smoke Resume.txt' && dropFilled.resume.field === 'Résumé'
      && (await inDrop("document.getElementById('got').textContent")) === `Smoke Resume.txt|${Buffer.byteLength(resumeText)}` && (await inDrop("document.getElementById('two').files.length")) === 0;
    steps.filledAfterUpload = dropFilled.filled.some(item => item.key === 'firstName') && (await inDrop("document.getElementById('got').dataset.read")) === 'yes'
      && (await inDrop("document.getElementById('first').value")) === 'Smoke';
    // The cover letter's field is told the same way, and the upload that is for something else is left alone.
    const dropLetter = await browser.agent('letter', { text: 'Dear Drop Co team,\n\nI build dashboards that people use every week.\n\nSmoke Tester' }, { by: 'assistant' });
    steps.letterNamedInPieces = dropLetter.letter.as === 'file' && dropLetter.letter.field === 'Cover letter' && (await inDrop("document.getElementById('two').files.length")) === 1
      && (await inDrop("document.getElementById('three').files.length")) === 0;
    // 成绩单: transcripts are PDF files in the transcript folder; one put there by hand is listed too. On a form
    // whose three uploads all call themselves "file-input", the line over each says which is which: the resume
    // goes under "Resume", the transcript marked as the default under "College Transcript", and the cover letter's
    // is left alone. A box that says to leave it empty is never typed in.
    const pdf = words => Buffer.from(`%PDF-1.4\n% ${words}\n%%EOF\n`);
    const firstTranscript = await (await send('/api/transcripts', 'POST', { name: 'Smoke Transcript.pdf', note: 'Smoke University', data: pdf('one').toString('base64') })).json();
    fs.writeFileSync(path.join(dataDir, 'transcripts', 'Put By Hand.pdf'), pdf('two, by hand'));
    const transcriptList = (await (await fetch(`${origin}/api/transcripts`)).json()).transcripts;
    steps.transcriptsKept = fs.existsSync(path.join(dataDir, 'transcripts', 'Smoke Transcript.pdf')) && transcriptList.length === 2
      && transcriptList.some(item => item.name === 'Put By Hand.pdf') && (await send('/api/transcripts', 'POST', { name: 'not.pdf', data: Buffer.from('plain words').toString('base64') })).status === 415;
    await send(`/api/transcripts/${firstTranscript.id}`, 'PATCH', { isDefault: true });
    await call('open', { url: `${base}/upload-fabric` });
    const fabricPage = window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}/upload-fabric`)).webContents;
    const fabricGot = async () => JSON.parse((await fabricPage.executeJavaScript("document.getElementById('got').textContent")) || '{}');
    const underLine = await call('upload');
    steps.resumeUnderLine = underLine.uploaded.resume === 'Smoke Resume.txt' && underLine.uploaded.field === 'Resume'
      && await until(async () => (await fabricGot()).resume === `Smoke Resume.txt|${Buffer.byteLength(resumeText)}`, 5000);
    const transcribed = await call('transcript');
    steps.transcriptUploaded = transcribed.uploaded.transcripts.length === 1 && transcribed.uploaded.transcripts[0].name === 'Smoke Transcript.pdf'
      && transcribed.uploaded.field === 'College Transcript' && transcribed.uploaded.chosenBy === 'default' && transcribed.others.length === 1
      && await until(async () => (await fabricGot()).transcript === `Smoke Transcript.pdf|${pdf('one').length}`, 5000)
      && (await fabricGot()).cover === undefined && (await call('transcript')).attachmentStatus === 'confirmed'
      && (await fabricGot()).transcript === `Smoke Transcript.pdf|${pdf('one').length}`;
    const fabric = await call('read');
    const trapBox = fabric.elements.find(item => item.name === '请将此栏留空');
    steps.trapLeftEmpty = trapBox?.trap === true && (await post('type', { ref: trapBox.ref, text: 'Smoke' })).status === 409
      && (await fabricPage.executeJavaScript("document.getElementById('hp').value")) === '';
    // 组件化表单 (see SHADOW_FORM_PAGE): fields, their words and the rows of a list inside shadow roots. Each step
    // stands on its own (an error is that step's), so that a run tells every one that fails.
    const shadowStarted = Date.now();
    const attempt = async work => { try { return await work(); } catch (error) { return String(error.message || error).slice(0, 400); } };
    const shadowPage = () => window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}/shadow-form`)).webContents;
    const shadowGot = async () => JSON.parse((await shadowPage().executeJavaScript("document.getElementById('got').textContent")) || '{}');
    const shadowOpen = async () => { await call('open', { url: `${base}/shadow-form` }); return call('read'); };
    let shadowRead = await shadowOpen();
    const shadowItem = (role, name) => shadowRead.elements.find(item => item.role === role && item.name === name) || {};
    // T3: what a box suggests is named, in what typing brings back and in the reading; a field in a closed shadow
    // root stays out of sight, as before, and nothing fails on it.
    steps.shadowOptions = await attempt(async () => {
      const typed = await call('type', { ref: shadowItem('combobox', 'City').ref, text: 'San' });
      const rows = (await call('read')).elements.filter(item => item.role === 'option').map(item => item.name);
      return (typed.suggestions || []).join('|') === 'San Francisco, CA, US|San Jose, CA, US|San Diego, CA, US|Santa Clara, CA, US' && rows.includes('San Jose, CA, US')
        && !shadowRead.elements.some(item => /Closed field/.test(item.name)) || JSON.stringify({ suggestions: typed.suggestions, rows });
    });
    // T4: chosen in one call, with the box first under the fixed header (it is scrolled out from under it) and the
    // row's words in components of their own (a click on them is a click on the row).
    steps.shadowSelect = await attempt(async () => {
      await shadowPage().executeJavaScript("(() => { const input = document.getElementById('city').shadowRoot.querySelector('x-input').shadowRoot.querySelector('input'); window.scrollBy(0, input.getBoundingClientRect().top - 30); return true; })()");
      const picked = await call('select', { ref: shadowItem('combobox', 'City').ref, option: 'San Francisco' });
      return picked.selected.value === 'San Francisco, CA, US' && !picked.selected.by && (await shadowGot()).city === 'San Francisco, CA, US' || JSON.stringify(picked.selected);
    });
    // T5: a list drawn under the fixed header, where no row can be clicked: Dayjob chooses with the keyboard and says so.
    steps.shadowKeyboard = await attempt(async () => {
      const picked = await call('select', { ref: shadowItem('combobox', 'Preferred location').ref, option: 'San Jose, CA, US' });
      return picked.selected.value === 'San Jose, CA, US' && picked.selected.by === 'keyboard' && /arrow keys and Enter/.test(picked.note || '')
        && (await shadowGot()).place === 'San Jose, CA, US' || JSON.stringify({ selected: picked.selected, note: picked.note });
    });
    // T6: a button whose words are drawn by components of their own is named by them, and a click on them is a
    // click on it, not something over it.
    steps.shadowClick = await attempt(async () => {
      const ref = (await call('read')).elements.find(item => item.role === 'button' && item.name === 'Save draft')?.ref;
      if (!ref) return 'no button named Save draft';
      const clicked = await call('click', { ref });
      return clicked.clicked?.name === 'Save draft' && (await shadowGot()).saved === 'yes' || JSON.stringify(clicked.clicked);
    });
    // T1: the resume goes into the box under "Resume"; the Easy Apply box, which only reads a resume to fill the form
    // in, stays empty, and Apply With Indeed is never pressed.
    steps.shadowResume = await attempt(async () => {
      const uploaded = await call('upload');
      const seen = await shadowGot();
      return uploaded.uploaded.resume === 'Smoke Resume.txt' && uploaded.uploaded.field === 'Resume' && seen.resume === `Smoke Resume.txt|${Buffer.byteLength(resumeText)}`
        && !seen.prefill && !seen.indeed || JSON.stringify({ uploaded: uploaded.uploaded, seen });
    });
    // T2: 自动填写 the same, on the form afresh, and the field in a shadow root is filled in too.
    steps.shadowAutofill = await attempt(async () => {
      shadowRead = await shadowOpen();
      const filled = await browser.autofill({});
      const seen = await shadowGot();
      return filled.resume?.attached === true && filled.resume.field === 'Resume' && seen.resume === `Smoke Resume.txt|${Buffer.byteLength(resumeText)}` && !seen.prefill && !seen.indeed
        && seen.first === 'Smoke' || JSON.stringify({ resume: filled.resume, filled: filled.filled?.map(item => item.key), seen });
    });
    // The same form with only the Easy Apply box: nothing goes in it, and the answer says why and where to look.
    steps.shadowPrefillOnly = await attempt(async () => {
      shadowRead = await shadowOpen();
      await shadowPage().executeJavaScript("document.querySelector('x-resume-upload').remove(); true");
      const answer = await call('upload').then(value => JSON.stringify(value), error => String(error.message || error));
      // 自动填写 on it: the resume's line says why, and a form that never asked for a transcript gets no line about one.
      const filled = await browser.autofill({});
      const seen = await shadowGot();
      return /reads a resume to fill the form in/.test(answer) && /later step/.test(answer) && !seen.prefill && !seen.indeed
        && filled.resume?.reason === 'prefill-only' && !('transcript' in filled) || JSON.stringify({ answer: answer.slice(0, 300), resume: filled.resume, transcript: filled.transcript });
    });
    // A list of several choices that stays open: the click ticks the row, and no key is pressed after it (Enter
    // on the lit row would untick it).
    steps.shadowMulti = await attempt(async () => {
      shadowRead = await shadowOpen();
      // Asked by its first word, the box keeps "Seattle" as typed, which is not the row's whole name: the value is
      // as it was after the click, and the list stays open.
      const picked = await call('select', { ref: shadowItem('combobox', 'Cities you would work in').ref, option: 'Seattle' });
      return !picked.selected.by && (await shadowGot()).cities === 'Seattle, WA, US' || JSON.stringify({ selected: picked.selected, got: await shadowGot() });
    });
    // 停止 while Dayjob goes down the list with the keyboard: the page is held up a moment on the first ArrowDown
    // (as a slow page is), the stop comes then, and no key is pressed after it: the first row stays the lit one and
    // nothing is chosen.
    steps.shadowKeysStop = await attempt(async () => {
      shadowRead = await shadowOpen();
      await shadowPage().executeJavaScript("(() => { const input = document.getElementById('place').input; input.addEventListener('keydown', event => { if (event.key !== 'ArrowDown' || document.body.dataset.held) return; document.body.dataset.held = '1'; for (const until = Date.now() + 600; Date.now() < until;); }); return true; })()");
      const stopping = new AbortController();
      const asked = browser.agent('select', { ref: shadowItem('combobox', 'Preferred location').ref, option: 'San Jose, CA, US' }, { by: 'assistant', signal: stopping.signal })
        .then(value => JSON.stringify(value.selected), error => error.message);
      const litRow = "[...document.querySelectorAll('#place x-dropdown-item')].findIndex(row => row.shadowRoot.querySelector('.row.highlighted'))";
      let lit = -1;
      for (const until = Date.now() + 8000; Date.now() < until && lit < 0;) { lit = await shadowPage().executeJavaScript(litRow); if (lit < 0) await new Promise(resolve => setTimeout(resolve, 10)); }
      stopping.abort();
      const said = await asked;
      await new Promise(resolve => setTimeout(resolve, 300));
      const litAfter = await shadowPage().executeJavaScript(litRow);
      return lit === 0 && litAfter === 0 && /stopped the reply/.test(said) && !(await shadowGot()).place || JSON.stringify({ lit, litAfter, said, got: await shadowGot() });
    });
    steps.shadowMs = Date.now() - shadowStarted;
    // 上传按钮: a form with no file field at all (see BUTTON_UPLOAD_PAGE). The résumé's button is pressed with the
    // dialog held back, and the field it made is handed the kept file; the transcript goes the same way through a
    // button that only says "Upload", told by the line over it. A second go finds the file's name on the page and
    // adds nothing. The copies handed over lie in folders of their own, which go when the tabs are closed.
    const handedFolders = () => fs.readdirSync(require('node:os').tmpdir()).filter(name => /^dayjob-upload-/.test(name));
    const handedBefore = handedFolders();
    const uploadPageAt = route => window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}${route}`)).webContents;
    const wrote = (contents, id) => contents.executeJavaScript(`document.getElementById('${id}').textContent`);
    const resumeGot = `Smoke Resume.txt|${Buffer.byteLength(resumeText)}|${resumeText.slice(0, 8)}`;
    await call('open', { url: `${base}/upload-button` });
    const buttonPage = uploadPageAt('/upload-button');
    const byChooser = await call('upload');
    steps.uploadByChooser = byChooser.uploaded.resume === 'Smoke Resume.txt' && byChooser.uploaded.field === 'Browse for résumé' && /own upload button/.test(byChooser.uploaded.through || '')
      && !byChooser.check && (await wrote(buttonPage, 'got')) === resumeGot && (await wrote(buttonPage, 'asked')) === '1'
      && (await call('upload')).attachmentStatus === 'confirmed' && (await wrote(buttonPage, 'asked')) === '1';
    const transcriptByChooser = await call('transcript');
    steps.transcriptByChooser = transcriptByChooser.uploaded.transcripts[0]?.name === 'Smoke Transcript.pdf' && /own upload button/.test(transcriptByChooser.uploaded.through || '')
      && (await wrote(buttonPage, 'got2')) === `Smoke Transcript.pdf|${pdf('one').length}|%PDF-1.4` && (await wrote(buttonPage, 'got')) === resumeGot;
    // The cover letter goes the same way, through the button that names it, as the PDF Dayjob makes; the other
    // two files stay where they are, and a second go finds the letter's name on the page and adds nothing.
    const letterWords = 'Dear Button Co team,\n\nI build dashboards that people use every week.\n\nSmoke Tester';
    const letterByChooser = await browser.agent('letter', { text: letterWords }, { by: 'assistant' });
    const askedAfterLetter = await wrote(buttonPage, 'asked');
    steps.letterByChooser = letterByChooser.letter.as === 'file' && letterByChooser.letter.file === 'Cover Letter - Smoke Tester.pdf' && letterByChooser.letter.field === 'Upload cover letter'
      && /own upload button/.test(letterByChooser.letter.through || '') && !letterByChooser.check && /^Cover Letter - Smoke Tester\.pdf\|\d+\|%PDF-/.test(await wrote(buttonPage, 'got3'))
      && (await wrote(buttonPage, 'got')) === resumeGot && (await wrote(buttonPage, 'got2')) === `Smoke Transcript.pdf|${pdf('one').length}|%PDF-1.4`
      && (await browser.agent('letter', { text: letterWords }, { by: 'assistant' })).attachmentStatus === 'confirmed' && (await wrote(buttonPage, 'asked')) === askedAfterLetter;
    const handedNow = handedFolders().filter(name => !handedBefore.includes(name));
    // A page that only takes a file dropped on it: the file is dropped there, and counts once its name shows.
    await call('open', { url: `${base}/upload-zone` });
    const byDrop = await call('upload');
    steps.uploadByDrop = byDrop.uploaded.resume === 'Smoke Resume.txt' && /dropped/.test(byDrop.uploaded.through || '') && (await wrote(uploadPageAt('/upload-zone'), 'got')) === resumeGot;
    // A page whose button cannot be answered and whose box takes nothing: whoever asked is told which button the
    // user has to press and which file to choose, and a form that could otherwise be sent is not sent without it.
    await call('open', { url: `${base}/upload-closed` });
    const closedPage = uploadPageAt('/upload-closed');
    const handOver = await post('upload');
    const handOverSaid = (await handOver.json()).error || '';
    const closedFill = await browser.autofill({ submit: true });
    steps.uploadByHand = handOver.status === 409 && handOverSaid.includes('click “Browse for résumé” in the Dayjob window and choose “Smoke Resume.txt”')
      && closedFill.resume?.reason === 'by-hand' && /Do not send the form without it/.test(closedFill.resume.note || '') && closedFill.resume.needed === true
      && closedFill.transcript?.reason === 'by-hand' && closedFill.transcript.needed === false && /go on without it/.test(closedFill.transcript.note || '')
      && closedFill.filled.some(item => item.key === 'firstName') && closedFill.submitted === false && closedPage.getURL().startsWith(`${base}/upload-closed`)
      && (await wrote(closedPage, 'got')) === '';
    // The letter's button cannot be answered either: whoever asked is told which button the user presses, and that
    // a form that does not require a letter can go on without it.
    const letterHandOver = await browser.agent('letter', { text: letterWords }, { by: 'assistant' }).then(() => '', error => `${error.status} ${error.message}`);
    steps.letterByHand = letterHandOver.startsWith('409 ') && letterHandOver.includes('click “Upload cover letter” in the Dayjob window and choose “Cover Letter - Smoke Tester.pdf”')
      && /go on without it/.test(letterHandOver) && (await wrote(closedPage, 'got3')) === '';
    // 来源菜单 (see MENU_UPLOAD_PAGE): the resume's button opens a menu of sources, not the dialog. Its item for a
    // file from this computer is pressed with the dialog held, and the resume goes into that button's own input;
    // Dropbox, typing it in and LinkedIn are never pressed, and the menu is shut after. The cover letter goes the
    // same way through its own button into its own input.
    const menuAt = () => pageAt(`${base}/upload-menu`);
    const menuOf = async () => JSON.parse(await wrote(menuAt(), 'presses'));
    const boxOpen = n => menuAt().executeJavaScript(`document.querySelectorAll('body > .jv-add-attachment')[${n}].style.display === 'block'`);
    const elsewhere = presses => Object.keys(presses).some(key => /^(dropbox|paste|linkedin)-/.test(key));
    await call('open', { url: `${base}/upload-menu` });
    const byMenu = await browser.agent('upload', {}, byAssistant);
    const byMenuPresses = await menuOf();
    steps.uploadByMenu = byMenu.uploaded.resume === 'Smoke Resume.txt' && byMenu.uploaded.field === 'Add Resume*' && /own upload button/.test(byMenu.uploaded.through || '') && !byMenu.check
      && (await wrote(menuAt(), 'got0')) === resumeGot && (await wrote(menuAt(), 'got1')) === '' && (await wrote(menuAt(), 'got2')) === ''
      && (await wrote(menuAt(), 'list0')) === 'Smoke Resume.txt' && byMenuPresses['select-0'] === 1 && byMenuPresses['file-0'] === 1 && !elsewhere(byMenuPresses)
      && !(await boxOpen(0)) || JSON.stringify({ byMenu, byMenuPresses, got: await wrote(menuAt(), 'got0'), open: await boxOpen(0) });
    const letterByMenu = await browser.agent('letter', { text: letterWords }, byAssistant);
    const letterPresses = await menuOf();
    steps.letterByMenu = letterByMenu.letter.as === 'file' && letterByMenu.letter.field === 'Add Cover Letter' && /own upload button/.test(letterByMenu.letter.through || '')
      && /^Cover Letter - Smoke Tester\.pdf\|\d+\|%PDF-/.test(await wrote(menuAt(), 'got1')) && (await wrote(menuAt(), 'got0')) === resumeGot && (await wrote(menuAt(), 'got2')) === ''
      && letterPresses['select-1'] === 1 && letterPresses['file-1'] === 1 && letterPresses['file-0'] === 1 && !elsewhere(letterPresses) && !(await boxOpen(1))
      || JSON.stringify({ letterByMenu, letterPresses, got1: await wrote(menuAt(), 'got1') });
    // 自动填写 on the same form attaches the resume the same way, and sends nothing.
    await call('open', { url: `${base}/upload-menu?for=autofill` });
    const menuFill = await browser.autofill({});
    const menuFillPresses = await menuOf();
    steps.autofillByMenu = menuFill.resume?.attached === true && menuFill.submitted === false && menuFill.filled.some(item => item.key === 'firstName')
      && (await wrote(menuAt(), 'got0')) === resumeGot && menuFillPresses['file-0'] === 1 && !elsewhere(menuFillPresses) && !(await boxOpen(0))
      && menuAt().getURL().includes('/upload-menu') || JSON.stringify({ resume: menuFill.resume, submitted: menuFill.submitted, menuFillPresses });
    // The menu is open already (the assistant pressed the button itself): it is used as it is, not shut and opened
    // again by a press of the button.
    await call('open', { url: `${base}/upload-menu?for=open` });
    const openRead = await browser.agent('read', {}, byAssistant);
    await browser.agent('click', { ref: openRead.elements.find(item => item.name === 'Add Resume*').ref }, byAssistant);
    const openedFirst = await boxOpen(0);
    const byOpenMenu = await browser.agent('upload', {}, byAssistant);
    const openPresses = await menuOf();
    steps.uploadMenuOpen = openedFirst && byOpenMenu.uploaded.resume === 'Smoke Resume.txt' && (await wrote(menuAt(), 'got0')) === resumeGot && openPresses['select-0'] === 1
      && openPresses['file-0'] === 1 && !elsewhere(openPresses) && !(await boxOpen(0)) || JSON.stringify({ openedFirst, byOpenMenu, openPresses });
    // The "File" item opens nothing, and the input shows with the menu: the file is given to that one input. The
    // page leaves its menu open once it has the file, and Dayjob shuts it.
    await call('open', { url: `${base}/upload-menu?kind=plain` });
    const byField = await browser.agent('upload', {}, byAssistant);
    const fieldPresses = await menuOf();
    steps.uploadMenuByField = byField.uploaded.resume === 'Smoke Resume.txt' && /file field/.test(byField.uploaded.through || '') && (await wrote(menuAt(), 'got0')) === resumeGot
      && fieldPresses['file-0'] === 1 && !elsewhere(fieldPresses) && !(await boxOpen(0)) || JSON.stringify({ byField, fieldPresses, open: await boxOpen(0) });
    // Two file fields come with the menu and no item says "this computer": nothing is guessed, and the menu is shut.
    await call('open', { url: `${base}/upload-menu?kind=two` });
    const twoFields = await browser.agent('upload', {}, byAssistant).then(() => '', error => `${error.status} ${error.message}`);
    const twoPresses = await menuOf();
    steps.uploadMenuTwoFields = twoFields.startsWith('409 ') && /click “Add Resume\*”/.test(twoFields) && (await wrote(menuAt(), 'got0')) === '' && (await wrote(menuAt(), 'gotx')) === ''
      && !elsewhere(twoPresses) && !(await boxOpen(0)) || JSON.stringify({ twoFields, twoPresses });
    // A menu with only Dropbox and typing it in: nothing in it is pressed, the menu is shut again (by its button: the
    // focus is not inside it, so Escape would not be heard), and whoever asked is told both presses the user makes.
    await call('open', { url: `${base}/upload-menu?kind=elsewhere` });
    const menuByHand = await post('upload');
    const menuByHandSaid = (await menuByHand.json()).error || '';
    const handPresses = await menuOf();
    steps.uploadMenuByHand = menuByHand.status === 409 && menuByHandSaid.includes('click “Add Resume*”, then ') && menuByHandSaid.includes('choose “Smoke Resume.txt”')
      && /nor through the menu the button opens/.test(menuByHandSaid) && handPresses['select-0'] === 2 && !elsewhere(handPresses) && !Object.keys(handPresses).some(key => /^(file|close)-/.test(key))
      && !(await boxOpen(0)) || JSON.stringify({ status: menuByHand.status, menuByHandSaid, handPresses });
    // A dialog whose Cancel takes the file out again: once the file is in, it is shut only by what cannot undo that
    // (here nothing: no bare Close, a button that says nothing of how it stands), so Cancel is never pressed, the
    // page still holds the file afterwards, and whoever asked is told the box is still open and why.
    const keepAt = async kind => {
      await call('open', { url: `${base}/upload-keep${kind ? `?kind=${kind}` : ''}` });
      const said = await browser.agent('upload', {}, byAssistant).then(value => value, error => ({ error: `${error.status} ${error.message}` }));
      const at = pageAt(`${base}/upload-keep`);
      return { said, presses: JSON.parse(await wrote(at, 'presses')), got: await wrote(at, 'got'), held: await at.executeJavaScript('held ? held.name : ""'),
        open: await at.executeJavaScript("document.getElementById('dlg').style.display === 'block'") };
    };
    const stillOpen = said => /still open \(its buttons: “Cancel”, “(Done|Upload)”\)/.test(said.check || '') && /confirming button/.test(said.check || '');
    const keeps = await keepAt('');
    steps.uploadMenuKeeps = keeps.said.uploaded?.resume === 'Smoke Resume.txt' && /file field/.test(keeps.said.uploaded.through || '') && stillOpen(keeps.said)
      && keeps.got === 'Smoke Resume.txt' && keeps.held === 'Smoke Resume.txt' && !keeps.presses.cancel && !keeps.presses.done && keeps.presses.open === 1 && keeps.open
      || JSON.stringify(keeps);
    // A bare "Upload" beside the one file field is the box's own button, not a source: the field gets the file and
    // the button is left for whoever reads the page next (pressing it with nothing in would send nothing).
    const confirmBox = await keepAt('confirm');
    steps.uploadMenuConfirm = confirmBox.said.uploaded?.resume === 'Smoke Resume.txt' && /file field/.test(confirmBox.said.uploaded.through || '') && stillOpen(confirmBox.said)
      && confirmBox.held === 'Smoke Resume.txt' && !confirmBox.presses.upload && !confirmBox.presses.cancel && confirmBox.open || JSON.stringify(confirmBox);
    // The file goes into an input the page never shows, so Dayjob cannot see it afterwards: nothing is pressed to
    // shut the box (its Close would throw the file away unseen), and both checks are said.
    const unseen = await keepAt('blind');
    steps.uploadMenuBlind = unseen.said.uploaded?.resume === 'Smoke Resume.txt' && /own upload button/.test(unseen.said.uploaded.through || '') && /does not show its name/.test(unseen.said.check || '')
      && /still open \(its buttons: “Upload a file”, “Close”\)/.test(unseen.said.check || '') && unseen.held === 'Smoke Resume.txt' && unseen.got === '1 file selected'
      && !unseen.presses.close && unseen.presses.item === 1 && unseen.open || JSON.stringify(unseen);
    browser.command('closeAll');
    steps.uploadCopiesCleared = handedNow.length === 3 && !handedFolders().some(name => handedNow.includes(name));
    for (const item of transcriptList) await send(`/api/transcripts/${item.id}`, 'DELETE');
    steps.transcriptsGone = !fs.existsSync(path.join(dataDir, 'transcripts', 'Smoke Transcript.pdf')) && !fs.existsSync(path.join(dataDir, 'transcripts', 'Put By Hand.pdf'));
    await send(`/api/resumes/${kept.id}`, 'DELETE');

    // 申请页面记录: a form is filled in by Claude, the assistant, 自动填写 and the user's own hand, from a profile of
    // planted words, on a page that says who is signed in and has a password and a code box. The records hold the
    // form's structure and who did what, and not one planted word. Switched off, nothing new is written; Google's
    // pages are never recorded. And a record of the Workday stand-in is kept beside the smoke's output.
    {
      const root = path.join(dataDir, 'form-records');
      const folders = () => (fs.existsSync(root) ? fs.readdirSync(root) : []);
      const recordsNow = () => folders().map(name => { try { return { name, ...JSON.parse(fs.readFileSync(path.join(root, name, 'record.json'), 'utf8')) }; } catch { return null; } }).filter(Boolean);
      const planted = { firstName: 'Zephyrine', lastName: 'Okonkwo-Marsh', email: 'zephyrine.planted@example.net', phone: '+1 628 555 0177', city: 'Quillhaven',
        education: [{ school: 'Brackenridge Polytechnic', degree: 'Master of Science', major: 'Lichenology', start: '2024-08', end: '2026-05', gpa: '' }],
        experience: [{ company: 'Thistledown Freight', title: 'Route Planner', location: 'Quillhaven', start: '2022-01', end: '', current: true, summary: '' }] };
      const words = ['Zephyrine', 'Okonkwo', 'zephyrine.planted', '628 555 0177', '6285550177', 'Quillhaven', 'Brackenridge', 'Lichenology', 'Thistledown', 'Route Planner',
        'Pl4nted-Secret', '482913', 'Planted Row', 'Wildfern', 'planted@', 'Velvet Harbour', 'Marigold Quarry', 'Remove', 'Saffron', 'Juniper', 'Moss Telemetry', 'sw_on', 'sw_off', 'Selected'];
      service.repo.updateSettings({ applicant: { ...smokeApplicant, ...planted } });
      browser.setFormRecords(true);
      const before = new Set(folders());
      // Claude types a planted word and asks for a row the list does not have (the refusal names the rows).
      await call('open', { url: `${base}/record-form` });
      const read = await call('read');
      const refOf = name => read.elements.find(item => item.name === name)?.ref;
      await call('type', { ref: refOf('First name'), text: 'Zephyrine' });
      const refused = await post('select', { ref: refOf('Current city'), option: 'Wildfern Planted Row' });
      // The assistant types planted words, and is refused the password box.
      await browser.agent('type', { ref: refOf('Notes for the recruiter'), text: 'Zephyrine Okonkwo-Marsh, 628 555 0177, Thistledown Freight' }, byAssistant);
      const noPassword = await browser.agent('type', { ref: refOf('Account password'), text: 'Pl4nted-Secret!' }, byAssistant).then(() => false, () => true);
      // 自动填写 fills the rest from the planted profile, and gives a resume whose name the page then shows.
      const planResume = await (await send('/api/resumes', 'POST', { name: 'Velvet Harbour Ledger.txt', mime: 'text/plain', data: Buffer.from(`Zephyrine Okonkwo-Marsh\nRoute Planner at Thistledown Freight.\n${'Planned routes and kept the ledgers of the depot in order. '.repeat(4)}`).toString('base64') })).json();
      const filled = await browser.autofill({});
      const shownName = await pageAt(`${base}/record-form`).executeJavaScript("document.getElementById('r-zone').textContent");
      await call('read');
      // The user's own hand, in another tab Claude never read: a password, a code and a note.
      const own = browser.show(`${base}/record-form?by=hand`);
      const hand = await (async () => { await until(() => Boolean(pageAt(`${base}/record-form?by=hand`)) && !pageAt(`${base}/record-form?by=hand`).isLoading(), 8000); return pageAt(`${base}/record-form?by=hand`); })();
      const typeByHand = async (id, text) => {
        await hand.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).focus(); true`);
        hand.focus();
        await hand.insertText(text);
      };
      // The page's listeners are put in at the first look (every 5 s): the hand waits for it.
      await new Promise(resolve => setTimeout(resolve, 5600));
      await typeByHand('r-pw', 'Pl4nted-Secret!');
      await typeByHand('r-otp', '482913');
      await typeByHand('r-notes', 'Zephyrine from Quillhaven');
      // And a file chosen by hand (the browser's own way of giving one, so the page hears it as the user's).
      const handFile = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dayjob-hand-')), 'Marigold Quarry plan.pdf');
      fs.writeFileSync(handFile, '%PDF-1.4\n% planted\n');
      let handGave = false;
      try {
        if (!hand.debugger.isAttached()) hand.debugger.attach('1.3');
        const { root: top } = await hand.debugger.sendCommand('DOM.getDocument', { depth: 0 });
        const { nodeId } = await hand.debugger.sendCommand('DOM.querySelector', { nodeId: top.nodeId, selector: '#r-file' });
        await hand.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [handFile] });
        handGave = await until(() => hand.executeJavaScript("document.getElementById('r-zone').textContent.includes('Marigold')"), 3000);
      } catch (error) { handGave = error.message; }
      // Google's pages are never recorded, whoever's hand is on them.
      const googlePort = site.address().port;
      browser.show(`http://accounts-google.localhost:${googlePort}/record-form`);
      await until(() => Boolean(pageAt(`http://accounts-google.localhost:${googlePort}/record-form`)), 8000);
      const userRecord = () => recordsNow().find(item => !before.has(item.name) && item.source.length === 1 && item.source[0] === 'user');
      const seenByHand = await until(async () => { await browser.flushFormRecords(); const record = userRecord(); return Boolean(record?.steps?.flatMap(step => step.actions).some(item => item.did === 'gave a file') && record.steps.length >= 2); }, 25000);
      await browser.flushFormRecords();
      const made = recordsNow().filter(item => !before.has(item.name));
      const shared = made.find(item => ['claude', 'assistant', 'autofill'].every(hand => item.source.includes(hand)));
      let bytes = '';
      for (const name of folders()) for (const file of fs.readdirSync(path.join(root, name))) bytes += `${name}\n${fs.readFileSync(path.join(root, name, file), 'utf8')}\n`;
      const leaked = words.filter(word => bytes.toLowerCase().includes(word.toLowerCase()));
      const actions = shared?.steps.flatMap(step => step.actions) || [];
      const elements = shared?.steps.flatMap(step => step.elements) || [];
      const byHand = userRecord();
      steps.formRecordsKept = Boolean(shared) && refused.status === 409 && noPassword && filled.filled.length >= 3 && Boolean(own)
        && actions.some(item => item.by === 'claude' && item.did === 'chose a row' && item.ok === false && item.refusal === 'no option')
        && actions.some(item => item.by === 'assistant' && item.did === 'typed' && item.ok === true) && actions.some(item => item.by === 'autofill' && item.ok === true)
        && elements.some(item => item.kind === 'secret') && elements.some(item => item.kind === 'list' && item.choices?.count === 4) && shared.steps[0].path === '/record-form'
        && seenByHand && byHand.steps[0].elements.some(item => item.kind === 'secret') && byHand.steps.every(step => step.actions.every(item => item.by === 'user'))
        && /Velvet Harbour/.test(shownName) && handGave === true
        && shared.steps.some(step => step.elements.some(item => item.kind === 'drop zone' && /^«file-\d+»$/.test(item.label)))
        && byHand.steps.some(step => step.elements.some(item => item.kind === 'drop zone' && /^«file-\d+»$/.test(item.label)))
        || JSON.stringify({ shared: Boolean(shared), refused: refused.status, noPassword, filled: filled.filled.length, resume: filled.resume, shownName, handGave, seenByHand, made: made.map(item => [item.host, item.source, item.steps.map(step => step.elements.filter(e => e.kind === 'drop zone').map(e => e.label))]) });
      await send(`/api/resumes/${planResume.id}`, 'DELETE');
      fs.rmSync(path.dirname(handFile), { recursive: true, force: true });
      // The same form with other answers given (chips, a select2 box) is the same list: no chip, no answer for a label.
      const listOf = record => (record?.steps?.[0]?.elements || []).map(item => [item.kind, item.label, item.labelFrom || '', item.required === true]);
      const ownList = listOf(shared);
      const handList = listOf(byHand);
      steps.formRecordsSameList = ownList.length > 0 && JSON.stringify(ownList) === JSON.stringify(handList)
        && ownList.some(([kind, label]) => kind === 'list that opens' && label === 'Skills') && ownList.some(([kind, label, from]) => label === 'Nationality' && from === 'text beside it')
        && ['Yes', 'No'].every(words => ownList.filter(([kind, label]) => kind === 'button' && label === words).length === CHOSEN_BUTTONS.length)
        || JSON.stringify({ own: ownList, hand: handList });
      // Labels the rules above must not take (a button's own words, a send button beside a dropdown, a label element).
      const beforeLabels = new Set(folders());
      await call('open', { url: `${base}/record-labels` });
      await call('read');
      await browser.flushFormRecords();
      const labelled = await until(async () => { await browser.flushFormRecords(); return folders().some(name => !beforeLabels.has(name)); }, 8000);
      const labelsRecord = labelled && recordsNow().find(item => !beforeLabels.has(item.name));
      const labelsList = labelsRecord?.steps?.[0]?.elements || [];
      const labelOf = label => labelsList.find(item => item.label === label);
      steps.formRecordsLabels = Boolean(labelOf('Upload cover letter')) && labelOf('Submit application')?.kind === 'send' && labelOf('Phone')?.labelFrom === 'label element'
        && labelOf('City')?.labelFrom === 'label element' && !labelsList.some(item => item.label === 'Clear')
        || JSON.stringify(labelsList.map(item => [item.kind, item.label, item.labelFrom]));
      browser.command('closeAll');
      steps.formRecordsPrivate = leaked.length === 0 && bytes.length > 0 || `leaked: ${leaked.join(', ')}`;
      steps.formRecordsGoogle = !made.some(item => /google/.test(item.host)) && !folders().some(name => /google/.test(name));
      // Switched off: a form read and filled in writes nothing.
      browser.command('closeAll');
      const off = browser.setFormRecords(false);
      const quiet = new Set(folders());
      await call('open', { url: `${base}/record-form?off=1` });
      await call('read');
      await browser.autofill({});
      await browser.flushFormRecords();
      steps.formRecordsOff = off.formRecords?.on === false && JSON.parse(fs.readFileSync(path.join(profileDir, 'browser.json'), 'utf8')).formRecords === false
        && folders().every(name => quiet.has(name)) && folders().length === quiet.size;
      browser.setFormRecords(true);
      // The Workday stand-in, read by Claude and filled in by 自动填写: its record goes beside the smoke's output.
      service.repo.updateSettings({ applicant: smokeApplicant });
      const beforeWorkday = new Set(folders());
      await call('open', { url: `${base}/workday` });
      await call('read');
      await browser.autofill({}).catch(() => null);
      await browser.flushFormRecords();
      const workday = recordsNow().find(item => !beforeWorkday.has(item.name));
      if (workday) fs.writeFileSync(smokeOutput.replace(/\.json$/i, '') + '-form-record-workday.json', fs.readFileSync(path.join(root, workday.name, 'record.json')));
      steps.formRecordWorkday = Boolean(workday) && workday.steps[0].elements.some(item => item.kind === 'list that opens') || String(workday && JSON.stringify(workday.steps[0]?.elements?.map(item => item.kind)));
      const times = browser.formRecordTimes();
      const median = list => { const sorted = [...list].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null; };
      steps.formRecordTimes = { readings: times.main.length, pageMedianMs: median(times.page), pageWorstMs: Math.max(0, ...times.page), mainMedianMs: median(times.main), mainWorstMs: Math.max(0, ...times.main),
        skeletons: times.skeletonPage.length, skeletonPageMedianMs: median(times.skeletonPage), skeletonPageWorstMs: Math.max(0, ...times.skeletonPage),
        skeletonMainMedianMs: median(times.skeletonMain), skeletonMainWorstMs: Math.max(0, ...times.skeletonMain) };
      browser.command('closeAll');
    }
  }

  // ── family: accounts ── the vault, sign-in, sign-up, shared portals, password reset, Google and mailed codes.
  async function accountsSteps() {
    // What this family needs: the application profile (its email signs up and in) and auto-submit on, so that the
    // vault's login form is sent without asking (turned off again below, before the sign-ups).
    service.repo.updateSettings({ applicant: smokeApplicant });
    browser.setAutoSubmit(true);
    // 密码保管: a saved sign-in is filled into its site's login form, where
    // Claude's read only sees that the password box is filled; it is kept
    // encrypted on disk; a password typed into a sign-up form is offered for
    // keeping once the page moves on. The interface never gets a password. 自动登录 waits until the end.
    browser.setAutoLogin(false);
    vault.reset();
    vault.save({ site: '127.0.0.1', username: 'smoke@example.com', password: 'Sm0ke-pass!' });
    steps.vaultEncrypted = !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes('Sm0ke-pass!');
    await call('open', { url: `${base}/login` });
    steps.vaultFilled = await until(() => Boolean(browser.state().login?.filled), 6000);
    const signIn = await call('read');
    steps.vaultHidden = !JSON.stringify(signIn).includes('Sm0ke-pass!') && signIn.elements.find(item => item.name === 'Email')?.value === 'smoke@example.com';
    const signedIn = await call('click', { ref: signIn.elements.find(item => item.name === 'Sign in').ref });
    const welcome = (await call('read')).text;
    steps.vaultSubmitted = welcome.includes('Signed in as smoke@example.com') && welcome.includes('11-character password') && !signedIn.page.url.includes('Sm0ke');
    await call('open', { url: `${base}/signup` });
    const view = window.contentView.children.find(child => child.webContents?.getURL().startsWith(`${base}/signup`));
    await view.webContents.executeJavaScript(`for (const [name, value] of [['email', 'new@example.com'], ['password', 'N3w-pass!'], ['confirm', 'N3w-pass!']]) {
      const box = document.querySelector('[name="' + name + '"]'); box.value = value; box.dispatchEvent(new Event('input', { bubbles: true })); } true`);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const signup = await call('read');
    await call('click', { ref: signup.elements.find(item => item.name === 'Create account').ref });
    steps.vaultOffered = await until(() => browser.state().login?.offer?.username === 'new@example.com', 6000);
    steps.vaultNoSecrets = !/Sm0ke-pass!|N3w-pass!/.test(JSON.stringify(browser.state()) + JSON.stringify(vault.list()));
    await browser.answerOffer(true);
    steps.vaultKept = vault.list().entries.some(entry => entry.site === '127.0.0.1' && entry.username === 'new@example.com') && !browser.state().login.offer;
    // With a vault password, the closed vault lists, shows and deletes nothing, but still fills the login form;
    // opened, it shows the passwords when Settings asks.
    const refused = action => { try { action(); return false; } catch { return true; } };
    await vault.setLock({ next: 'Sm0keVault1' });
    vault.close();
    browser.refreshLogin();
    steps.vaultClosed = vault.list().locked && !vault.list().entries.length && !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes('Sm0keVault1')
      && refused(() => vault.reveal()) && refused(() => vault.clear());
    await call('open', { url: `${base}/login` });
    steps.vaultClosedFills = await until(() => Boolean(browser.state().login?.filled), 6000) && browser.state().login.closed === true && browser.state().login.locked === false;
    await vault.unlock('Sm0keVault1');
    browser.refreshLogin();
    steps.vaultOpened = !vault.locked() && Object.values(vault.reveal()).includes('Sm0ke-pass!');
    browser.setAutoSubmit(false);

    // A password export from Edge (UTF-8 with a BOM, quoted fields): new sign-ins are added, a saved one with
    // the same password is left, phone apps and rows without a user name are skipped, and only counts come back.
    const exported = path.join(path.dirname(smokeOutput), 'smoke-passwords.csv');
    fs.writeFileSync(exported, '\uFEFFname,url,username,password,note\r\n'
      + 'jobs.example.com,https://jobs.example.com/login,ana@example.com,"An@, ""quoted"" pass",\r\n'
      + '127.0.0.1,http://127.0.0.1/login,smoke@example.com,Sm0ke-pass!,same as saved\r\n'
      + 'app,android://key@com.example.app/,ana,Andr0id-pass,\r\n'
      + 'nouser.example.com,https://nouser.example.com/,,N0-user-pass,\r\n'
      + 'board.example.org,https://www.board.example.org/,ana,"Two\nlines",note\r\n');
    const imported = importPasswords(exported);
    const importedEntry = vault.list().entries.find(entry => entry.site === 'jobs.example.com' && entry.username === 'ana@example.com');
    steps.vaultImported = imported.rows === 5 && imported.added === 2 && imported.same === 1 && imported.updated === 0 && imported.skipped.site === 1 && imported.skipped.username === 1
      && Boolean(importedEntry) && vault.password(importedEntry.id) === 'An@, "quoted" pass' && vault.list().entries.some(entry => entry.site === 'board.example.org')
      && !/An@|Sm0ke-pass|Andr0id|N0-user|Two/.test(JSON.stringify(imported) + JSON.stringify(vault.list())) && !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes('An@');

    // 自动登录: the open vault fills the login form and sends it. When the login page comes straight back (as after
    // a wrong password) it is not sent again and the user is told; 再试一次 sends it once more.
    const signedInAs = async (who, start = `${base}/signed-in`) => (await pageAt(start)?.executeJavaScript('document.body.innerText').catch(() => ''))?.includes(`Signed in as ${who}`);
    browser.setAutoLogin(true);
    await browser.go(`${base}/login?auto=1`);
    steps.autoLoggedIn = await until(() => signedInAs('smoke@example.com'), 10000);
    steps.autoNoted = browser.state().login?.auto?.state === 'sent' && browser.state().login.auto.username === 'smoke@example.com';
    await browser.go(`${base}/login?again=1`);
    steps.autoGuarded = await until(() => browser.state().login?.auto?.state === 'failed', 10000) && !browser.state().login.filled
      && Boolean(pageAt(`${base}/login?again=1`)) && !JSON.stringify(browser.state()).includes('Sm0ke-pass!');
    await browser.retryLogin();
    steps.autoRetried = await until(() => signedInAs('smoke@example.com'), 10000);
    // 助手登录: asked by the assistant, Dayjob signs in with the vault's sign-in for the site and answers with how it
    // went and nothing else. A login form that comes straight back is not sent a second time. (Its own site name,
    // so the sign-ins sent above do not count against it.)
    vault.save({ site: 'asst.localhost', username: 'asst@example.com', password: 'Asst-pass!' });
    const asst = `http://asst.localhost:${site.address().port}`;
    await browser.agent('open', { url: `${asst}/login` }, byAssistant);
    const signedByAssistant = await browser.agent('signin', {}, byAssistant);
    steps.assistantSignedIn = signedByAssistant.status === 'signed-in' && await until(() => signedInAs('asst@example.com', `${asst}/signed-in`), 5000)
      && !/Asst-pass|asst@example/.test(JSON.stringify(signedByAssistant));
    await browser.agent('open', { url: `${asst}/login?again=1` }, byAssistant);
    steps.assistantNoRetry = (await browser.agent('signin', {}, byAssistant)).status === 'failed' && Boolean(pageAt(`${asst}/login?again=1`));
    // 助手注册新账户: asked by the assistant, Dayjob makes the password of a new account up, puts it into both
    // boxes of the sign-up form and keeps it with the form's email, also while the vault is closed. The answer and
    // the interface carry no password. The email comes first; in manual confirm the user is asked; a "no" leaves
    // the form and the vault as they were. (Its own site name again.)
    const join = `http://join.localhost:${site.address().port}`;
    const handedOver = { by: 'assistant', takeover: true };
    const newBoxes = start => pageAt(start).executeJavaScript("[...document.querySelectorAll('input[type=password]')].map(box => box.value)");
    await browser.agent('open', { url: `${join}/signup` }, byAssistant);
    steps.signupNeedsName = (await browser.agent('signup', {}, handedOver)).status === 'no-username';
    const joinPage = await browser.agent('read', {}, byAssistant);
    await browser.agent('type', { ref: joinPage.elements.find(item => item.name === 'Email').ref, text: 'join@example.com' }, byAssistant);
    const askedAccount = browser.agent('signup', {}, byAssistant).then(() => 'set', error => error.status);
    steps.signupAsks = await until(() => browser.state().approval?.action === 'account' && browser.state().approval.name === 'join@example.com' && browser.state().approval.by === 'assistant', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.signupDeclined = (await askedAccount) === 409 && (await newBoxes(`${join}/signup`)).join('') === '' && !vault.has('join.localhost', 'join@example.com');
    vault.close();
    const madeUp = await browser.agent('signup', { length: 14, symbols: '-_' }, handedOver);
    const firstTyped = await newBoxes(`${join}/signup`);
    const keptId = vault.has('join.localhost', 'join@example.com');
    steps.signupSet = madeUp.status === 'set' && madeUp.username === 'join@example.com' && madeUp.boxes === 2 && madeUp.length === 14 && firstTyped.length === 2 && firstTyped[0] === firstTyped[1]
      && /^[A-Za-z0-9_-]{14}$/.test(firstTyped[0]) && vault.locked() && Boolean(keptId) && vault.password(keptId) === firstTyped[0]
      && !(JSON.stringify(madeUp) + JSON.stringify(browser.state())).includes(firstTyped[0]) && browser.state().login?.auto?.state === 'made'
      && !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes(firstTyped[0]);
    await vault.unlock('Sm0keVault1');
    // The site did not take it: asked again, the same sign-in gets another password, here of the usual length.
    const madeAgain = await browser.agent('signup', {}, handedOver);
    const secondTyped = await newBoxes(`${join}/signup`);
    steps.signupAgain = madeAgain.status === 'set' && secondTyped[0] === secondTyped[1] && secondTyped[0].length === 20 && secondTyped[0] !== firstTyped[0]
      && vault.has('join.localhost', 'join@example.com') === keptId && vault.password(keptId) === secondTyped[0] && vault.list().entries.find(entry => entry.id === keptId)?.made === true;
    // Sent with the form's own button, the site gets the email and the password; Dayjob does not offer to keep what it keeps already.
    await browser.agent('click', { ref: joinPage.elements.find(item => item.name === 'Create account').ref }, handedOver);
    steps.signupSent = await until(async () => (await pageAt(`${join}/signed-in`)?.executeJavaScript('document.body.innerText').catch(() => ''))?.includes('Signed in as join@example.com'), 6000)
      && (await pageAt(`${join}/signed-in`).executeJavaScript('document.body.innerText')).includes('20-character password') && !browser.state().login?.offer;
    // Only for a new account: one the vault already has is not made again, and a login form is not a sign-up form.
    await browser.agent('open', { url: `${asst}/signup` }, byAssistant);
    const known = await browser.agent('read', {}, byAssistant);
    await browser.agent('type', { ref: known.elements.find(item => item.name === 'Email').ref, text: 'asst@example.com' }, byAssistant);
    const again = await browser.agent('signup', {}, handedOver);
    const leftEmpty = (await newBoxes(`${asst}/signup`)).join('') === '';
    const elsewhere = `http://other.localhost:${site.address().port}`;
    await browser.agent('open', { url: `${elsewhere}/login` }, byAssistant);
    steps.signupOnlyNew = again.status === 'has-account' && leftEmpty && (await browser.agent('signup', {}, handedOver)).status === 'login'
      && (await newBoxes(`${elsewhere}/login`)).join('') === '' && !vault.has('other.localhost', 'asst@example.com');
    // 共用网址的招聘门户: one host for many employers (see SHARED_LOGIN_PAGE). The vault has a sign-in for the host
    // with no employer on record, which is another employer's. Tried on this employer's part it is refused, and
    // the answer says an account may be made here. The link to the sign-up form is pressed a second time when the
    // page moves it from under the first press. The new account is kept for this employer's part beside the old
    // sign-in, under the same email, though the sign-up page's address no longer names the employer; and it is
    // the one used there from then on, while another employer's part never gets it.
    vault.save({ site: 'portal.localhost', username: 'asst@example.com', password: 'Other-pass!' });
    const sharedPortalAt = `http://portal.localhost:${site.address().port}`;
    await browser.agent('open', { url: `${sharedPortalAt}/career?company=Acme` }, byAssistant);
    const sharedFirst = await browser.agent('signin', {}, byAssistant);
    steps.sharedRefused = sharedFirst.status === 'failed' && sharedFirst.sharedPortal === true && /browser_sign_up/.test(sharedFirst.note || '') && !/Other-pass|asst@example/.test(JSON.stringify(sharedFirst));
    const sharedPage = await browser.agent('read', {}, byAssistant);
    const sharedLink = await browser.agent('click', { ref: sharedPage.elements.find(item => item.name === 'Create an account').ref }, byAssistant);
    steps.linkPressedTwice = sharedLink.clicked.pressedTwice === true && sharedLink.page.url === `${sharedPortalAt}/signup`;
    const sharedSignupPage = await browser.agent('read', {}, byAssistant);
    await browser.agent('type', { ref: sharedSignupPage.elements.find(item => item.name === 'Email').ref, text: 'asst@example.com' }, byAssistant);
    const sharedMade = await browser.agent('signup', {}, handedOver);
    const sharedKept = vault.list().entries.filter(entry => entry.site === 'portal.localhost');
    const sharedId = vault.has('portal.localhost', 'asst@example.com', 'company=acme');
    steps.sharedSignup = sharedMade.status === 'set' && sharedKept.length === 2 && sharedKept.filter(entry => entry.scope === 'company=acme' && entry.made).length === 1
      && sharedKept.filter(entry => !entry.scope && !entry.made).length === 1 && Boolean(sharedId) && vault.password(sharedId).length === 20;
    await browser.agent('open', { url: `${sharedPortalAt}/career?company=acme` }, byAssistant);
    const sharedIn = await browser.agent('signin', {}, byAssistant);
    steps.sharedSignedIn = sharedIn.status === 'signed-in' && await until(() => signedInAs('asst@example.com', `${sharedPortalAt}/portal-signin`), 5000)
      && (await pageAt(`${sharedPortalAt}/portal-signin`).executeJavaScript('document.body.innerText')).includes('20-character password');
    await browser.agent('open', { url: `${sharedPortalAt}/career?company=other` }, byAssistant);
    const sharedThere = await browser.agent('signin', {}, byAssistant);
    steps.sharedOther = sharedThere.status === 'failed' && sharedThere.sharedPortal === true && !(await signedInAs('asst@example.com', `${sharedPortalAt}/portal-signin`));
    // 重设登录: the site refuses the sign-in the vault has, for an account that is there. Asked by the assistant,
    // Dayjob fills the account's user name into the site's "forgot password" form (only for a sign-in the site
    // has refused; in manual confirm the user is asked, and a "no" leaves the form empty), opens the link it is
    // given from the reset mail only when it is on that site, puts a password it makes up into the form the link
    // led to, also while the vault is closed, and keeps it as the same sign-in; signing in then goes through.
    // The answers carry no user name, no password and not the link's secret, and none of it is on the API for MCP.
    // By itself Dayjob neither sends a user name on a "forgot password" page nor a saved password on a page that
    // sets a new one.
    const resetAt = `http://reset.localhost:${site.address().port}`;
    const resetValues = start => pageAt(start).executeJavaScript("[...document.querySelectorAll('form input')].map(box => box.value)");
    const oldSignIn = vault.save({ site: 'reset.localhost', username: 'reset@example.com', password: 'Old-pass!' });
    await browser.agent('open', { url: `${resetAt}/account/forgot` }, byAssistant);
    const untried = await browser.agent('resetask', {}, handedOver);
    await new Promise(resolve => setTimeout(resolve, 2 * 1200 + 600));
    steps.forgotNotSent = Boolean(pageAt(`${resetAt}/account/forgot`)) && (await resetValues(`${resetAt}/account/forgot`)).join('') === '';
    steps.resetNotTried = untried.status === 'not-tried';
    await browser.agent('open', { url: `${resetAt}/reset-login` }, byAssistant);
    const resetRefused = await browser.agent('signin', {}, byAssistant);
    await browser.agent('open', { url: `${resetAt}/account/forgot` }, byAssistant);
    const askedReset = browser.agent('resetask', {}, byAssistant).then(value => value.status, error => error.status);
    const resetAsked = await until(() => browser.state().approval?.action === 'reset' && browser.state().approval.name === 'reset.localhost' && browser.state().approval.by === 'assistant', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.resetAsks = resetRefused.status === 'failed' && resetAsked && (await askedReset) === 409 && (await resetValues(`${resetAt}/account/forgot`)).join('') === ''
      && (await browser.agent('resetwait', {}, handedOver)).status === 'not-asked' && (await browser.agent('resetset', {}, handedOver)).status === 'not-asked';
    const resetFilled = await browser.agent('resetask', {}, handedOver);
    steps.resetAsked = resetFilled.status === 'filled' && (await resetValues(`${resetAt}/account/forgot`)).join('') === 'reset@example.com' && !/reset@example|Old-pass/.test(JSON.stringify(resetFilled));
    const forgotPage = await browser.agent('read', {}, byAssistant);
    await browser.agent('click', { ref: forgotPage.elements.find(item => item.name === 'Continue').ref }, handedOver);
    await until(() => Boolean(pageAt(`${resetAt}/forgot-sent`)), 5000);
    const waitingFor = await browser.agent('resetwait', {}, handedOver);
    // A link to another site is not opened, wherever the mail says it leads.
    const elsewhereLinks = [];
    for (const link of [`http://other.localhost:${site.address().port}/new-password?token=Tok-000000`, 'https://reset.localhost.example.com/new-password?token=Tok-000000', 'javascript:alert(1)']) {
      elsewhereLinks.push((await browser.agent('resetopen', { url: link }, handedOver)).status);
    }
    steps.resetElsewhere = waitingFor.status === 'asked' && waitingFor.since > 0 && elsewhereLinks.every(status => status === 'elsewhere') && Boolean(pageAt(`${resetAt}/forgot-sent`));
    const resetLink = `${resetAt}/new-password?token=Tok-4815162342-secret`;
    const resetOpen = await browser.agent('resetopen', { url: resetLink }, handedOver);
    const readAfter = await browser.agent('read', {}, byAssistant);
    steps.resetOpened = resetOpen.status === 'opened' && Boolean(pageAt(resetLink)) && resetOpen.page.url === `${resetAt}/new-password` && readAfter.page.url === `${resetAt}/new-password`
      && !/Tok-4815162342/.test(JSON.stringify([resetOpen, readAfter.page])) && browser.state().tabs.some(tab => tab.url === resetLink);
    vault.close();
    const renewed = await browser.agent('resetset', {}, handedOver);
    const newTyped = await resetValues(resetLink);
    steps.resetSet = renewed.status === 'set' && renewed.boxes === 2 && renewed.length === 20 && newTyped.length === 2 && newTyped[0] === newTyped[1] && newTyped[0].length === 20
      && vault.locked() && vault.has('reset.localhost', 'reset@example.com') === oldSignIn.id && vault.password(oldSignIn.id) === newTyped[0]
      && !(JSON.stringify(renewed) + JSON.stringify(browser.state().login)).includes(newTyped[0]) && !/reset@example|Tok-4815162342/.test(JSON.stringify(renewed))
      && browser.state().login?.auto?.state === 'renewed' && !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes(newTyped[0]);
    await vault.unlock('Sm0keVault1');
    steps.resetKept = vault.list().entries.filter(entry => entry.site === 'reset.localhost').length === 1 && vault.list().entries.find(entry => entry.id === oldSignIn.id)?.made === true;
    await browser.agent('click', { ref: readAfter.elements.find(item => item.name === 'Save').ref }, handedOver);
    await until(() => Boolean(pageAt(`${resetAt}/password-changed`)), 5000);
    await browser.agent('open', { url: `${resetAt}/reset-login` }, byAssistant);
    const resetIn = await browser.agent('signin', {}, byAssistant);
    steps.resetSignedIn = resetIn.status === 'signed-in' && await until(() => signedInAs('reset@example.com', `${resetAt}/reset-signin`), 5000)
      && (await pageAt(`${resetAt}/reset-signin`).executeJavaScript('document.body.innerText')).includes('20-character password');
    // A page that sets a new password with one plain box is not a login form: a saved sign-in is not put into it.
    const renewAt = `http://renew.localhost:${site.address().port}`;
    vault.save({ site: 'renew.localhost', username: 'renew@example.com', password: 'Renew-old-pass!' });
    await browser.agent('open', { url: `${renewAt}/new-password?kind=one` }, byAssistant);
    await new Promise(resolve => setTimeout(resolve, 2 * 1200 + 600));
    steps.resetNotLogin = Boolean(pageAt(`${renewAt}/new-password?kind=one`)) && (await resetValues(`${renewAt}/new-password?kind=one`)).join('') === ''
      && (await browser.agent('signin', {}, byAssistant)).status === 'no-form' && (await browser.agent('resetset', {}, handedOver)).status === 'elsewhere';
    const resetNotOffered = [];
    for (const action of ['resetask', 'resetwait', 'resetopen', 'resetset']) {
      resetNotOffered.push((await post(action, { url: resetLink })).status, await browser.agent(action, { url: resetLink }, {}).then(() => 200, error => error.status));
    }
    steps.resetOnlyAssistant = resetNotOffered.every(status => status === 404);
    // 邮件里的验证链接: the site mailed a link to confirm the address. Asked by the assistant, Dayjob reads the mail
    // only when it made an account or sent a sign-in on the site less than a quarter of an hour ago, or the page
    // says such a mail was sent; a page with a code box wants the code instead. In manual confirm the user is asked.
    // The link opens in a new tab only when it leads to the site: a link on another host is resolved by its
    // redirects alone (never rendered, no cookie sent) and only an address on the site is opened; a page that
    // moves elsewhere by script is closed again. No answer, no tab list, no record keeps the link.
    const mlPort = site.address().port;
    const mlAt = `http://mlink.localhost:${mlPort}`;
    const mlTrack = `http://mtrack.localhost:${mlPort}`;
    const mlThird = `http://mthird.localhost:${mlPort}`;
    const mlToken = 'Tok-ML-31415926535';
    const mlVerify = `${mlAt}/ml/verify?token=${mlToken}`;
    const verifyHits = () => mailLinkHits.filter(hit => hit.host === 'mlink.localhost' && hit.path === '/ml/verify');
    // The tracker's own cookie, set while the user once visited it in the Dayjob browser.
    await browser.agent('open', { url: `${mlTrack}/ml/trackset` }, byAssistant);
    await browser.agent('open', { url: `${mlAt}/ml/plain` }, byAssistant);
    const plainWait = await browser.agent('linkwait', {}, handedOver);
    const plainOpen = await browser.agent('linkopen', { url: mlVerify }, handedOver);
    steps.mailLinkNotAsked = plainWait.status === 'not-asked' && plainOpen.status === 'not-asked' && !verifyHits().length;
    await browser.agent('open', { url: `${mlAt}/ml/code` }, byAssistant);
    steps.mailLinkCodeBox = (await browser.agent('linkwait', {}, handedOver)).status === 'code-box';
    // An account Dayjob made on a site a moment ago is reason enough, whatever its page says.
    await browser.agent('open', { url: `${join}/ml/plain` }, byAssistant);
    const madeWait = await browser.agent('linkwait', {}, handedOver);
    steps.mailLinkAfterSignUp = madeWait.status === 'asked' && madeWait.site === 'join.localhost' && madeWait.since > Date.now() - 15 * 60 * 1000 && madeWait.since <= Date.now();
    await browser.agent('open', { url: `${mlAt}/ml/check` }, byAssistant);
    const askedLink = browser.agent('linkwait', {}, byAssistant).then(value => value.status, error => error.status);
    const linkCard = await until(() => browser.state().approval?.action === 'maillink' && browser.state().approval.name === 'mlink.localhost' && browser.state().approval.by === 'assistant', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.mailLinkAsks = linkCard && (await askedLink) === 409 && (await browser.agent('linkopen', { url: mlVerify }, handedOver)).status === 'not-asked' && !verifyHits().length;
    const linkWaiting = await browser.agent('linkwait', {}, handedOver);
    const checkTab = browser.state().activeId;
    const tabsBefore = browser.state().tabs.length;
    const linkElsewhere = [];
    for (const link of [`${mlThird}/ml/land?token=${mlToken}`, `${mlTrack}/ml/track?n=1&to=${encodeURIComponent(`${mlThird}/ml/land`)}`,
      `${mlTrack}/ml/script?to=${encodeURIComponent(mlVerify)}`, `${mlAt}/ml/script?to=${encodeURIComponent(`${mlThird}/ml/land`)}`, `http://127.0.0.1:${mlPort}/ml/verify?token=${mlToken}`,
      `${mlAt.replace('http://', 'http://user:pw@')}/ml/verify?token=${mlToken}`, 'javascript:alert(1)']) {
      linkElsewhere.push((await browser.agent('linkopen', { url: link }, handedOver)).status);
    }
    steps.mailLinkElsewhere = linkWaiting.status === 'asked' && linkElsewhere.every(status => status === 'elsewhere') && !verifyHits().length
      && browser.state().tabs.length === tabsBefore && browser.state().activeId === checkTab && !browser.state().tabs.some(tab => /mthird|mtrack/.test(tab.url))
      && !mailLinkHits.some(hit => hit.host === 'mthird.localhost' && hit.cookie);
    mailLinkHits.length = 0;
    smokeLinkAsked.length = 0;
    const linkOpened = await browser.agent('linkopen', { url: `${mlTrack}/ml/track?n=2&to=${encodeURIComponent(mlVerify)}` }, handedOver);
    const trackerHits = mailLinkHits.filter(hit => hit.host === 'mtrack.localhost');
    steps.mailLinkTracked = trackerHits.length === 2 && trackerHits.every(hit => hit.cookie === '') && verifyHits().length === 1 && verifyHits()[0].search === `?token=${mlToken}`
      && smokeLinkAsked.length === 2 && smokeLinkAsked.every(item => item.host === 'mtrack.localhost' && item.redirect === 'manual' && item.credentials === 'omit' && item.referrerPolicy === 'no-referrer'
      && item.cache === 'no-store' && Object.keys(item.headers).map(name => name.toLowerCase()).sort().join() === 'accept,user-agent'
      && /^Mozilla\//.test(item.headers['User-Agent']) && !/Electron|Dayjob/i.test(item.headers['User-Agent']));
    steps.mailLinkOpened = linkOpened.status === 'opened' && linkOpened.site === 'mlink.localhost' && linkOpened.page.url === `${mlAt}/ml/verify` && linkOpened.asking?.id === checkTab
      && browser.state().tabs.length === tabsBefore + 1 && browser.state().activeId === linkOpened.page.id && browser.state().tabs.some(tab => tab.id === checkTab)
      && Boolean(pageAt(mlVerify)) && (await browser.agent('linkopen', { url: mlVerify }, handedOver)).status === 'not-asked';
    const linkRead = await browser.agent('read', {}, byAssistant);
    const linkTabs = await browser.agent('tabs', {}, byAssistant);
    const recordFiles = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(name => path.join(dir, String(name))).filter(file => fs.statSync(file).isFile()) : []);
    const keptAnywhere = recordFiles(dataDir).filter(file => !/\.(db|sqlite)(-wal|-shm)?$/.test(file)).some(file => fs.readFileSync(file, 'latin1').includes(mlToken));
    steps.mailLinkHidden = linkRead.page.url === `${mlAt}/ml/verify` && /Your email is confirmed/.test(linkRead.text) && !JSON.stringify([linkOpened, linkRead, linkTabs]).includes(mlToken)
      && !keptAnywhere;
    // The page the link led to puts the token back into its own address a moment later; and a token that is a short
    // part of the path. Neither reaches a result, a read or the tab list, and no file keeps either.
    const mlStayToken = 'Stay-27182818284';
    await browser.agent('open', { url: `${mlAt}/ml/check` }, byAssistant);
    await browser.agent('linkwait', {}, handedOver);
    const stayOpened = await browser.agent('linkopen', { url: `${mlAt}/ml/stay?tok=${mlStayToken}` }, handedOver);
    await until(() => Boolean(pageAt(`${mlAt}/ml/stay2?tok=${mlStayToken}`)), 3000);
    const stayRead = await browser.agent('read', {}, byAssistant);
    const stayTabs = await browser.agent('tabs', {}, byAssistant);
    steps.mailLinkReplaced = stayOpened.status === 'opened' && Boolean(pageAt(`${mlAt}/ml/stay2?tok=${mlStayToken}`)) && stayRead.page.url === `${mlAt}/ml/stay2`
      && !JSON.stringify([stayOpened, stayRead, stayTabs]).includes(mlStayToken);
    await browser.agent('open', { url: `${mlAt}/ml/check` }, byAssistant);
    await browser.agent('linkwait', {}, handedOver);
    const shortOpened = await browser.agent('linkopen', { url: `${mlAt}/ml/v/ShortTk9q2` }, handedOver);
    const shortRead = await browser.agent('read', {}, byAssistant);
    const shortTabs = await browser.agent('tabs', {}, byAssistant);
    const keptLater = recordFiles(dataDir).filter(file => !/\.(db|sqlite)(-wal|-shm)?$/.test(file)).some(file => /Stay-27182818284|ShortTk9q2/.test(fs.readFileSync(file, 'latin1')));
    steps.mailLinkShortPath = shortOpened.status === 'opened' && shortOpened.page.url === `${mlAt}/ml/v/…` && shortRead.page.url === `${mlAt}/ml/v/…`
      && !JSON.stringify([shortOpened, shortRead, shortTabs]).includes('ShortTk9q2') && !keptLater;
    // Plain words in the link's query are no secret: a later address with them in its path is given whole.
    await browser.agent('open', { url: `${mlAt}/ml/check` }, byAssistant);
    await browser.agent('linkwait', {}, handedOver);
    const wordyOpened = await browser.agent('linkopen', { url: `${mlAt}/ml/verify?flow=application&src=careers&token=wordytoken` }, handedOver);
    await browser.agent('open', { url: `${mlAt}/ml/careers/jobs/123?gh_jid=55` }, byAssistant);
    const wordyRead = await browser.agent('read', {}, byAssistant);
    steps.mailLinkWordsKept = wordyOpened.status === 'opened' && wordyOpened.page.url === `${mlAt}/ml/verify` && wordyRead.page.url === `${mlAt}/ml/careers/jobs/123?gh_jid=55`
      && !JSON.stringify([wordyOpened, wordyRead, await browser.agent('tabs', {}, byAssistant)]).includes('wordytoken');
    const linkNotOffered = [];
    for (const action of ['linkwait', 'linkopen']) {
      linkNotOffered.push((await post(action, { url: mlVerify })).status, await browser.agent(action, { url: mlVerify }, {}).then(() => 200, error => error.status));
    }
    steps.mailLinkOnlyAssistant = linkNotOffered.every(status => status === 404);
    // 用 Google 注册: the profile's email is a Gmail address. On the site's sign-up page, Dayjob presses the Google
    // button and works through the stand-in Google itself: the profile's row on the chooser, then Continue for the
    // basic profile. The tab comes back to the site, and only then is the account kept, with no password. The
    // answer names no Google address and no account.
    const port = site.address().port;
    const applicant = service.repo.getSettings().applicant;
    service.repo.updateSettings({ applicant: { ...applicant, email: 'smoke.google@gmail.com' } });
    const noGoogle = result => !/oauth2|someone\.else|client_id|smoke-code/.test(JSON.stringify(result));
    const googleKept = site => vault.list().entries.find(entry => entry.site === site && entry.username === 'smoke.google@gmail.com' && entry.google);
    const noPassword = id => { try { vault.password(id); return false; } catch { return true; } };
    const gjoin = `http://gjoin.localhost:${port}`;
    await browser.agent('open', { url: `${gjoin}/gjoin` }, byAssistant);
    const sameTab = await browser.agent('signup', { with: 'google' }, handedOver);
    steps.googleSameTab = sameTab.status === 'google' && sameTab.page.url === `${gjoin}/gwelcome` && Boolean(googleKept('gjoin.localhost'))
      && noPassword(googleKept('gjoin.localhost').id) && noGoogle(sameTab) && !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes('smoke-code');
    // The same in a window of Google's own, which is closed at the end.
    const windowsBefore = BrowserWindow.getAllWindows().length;
    const gpop = `http://gpop.localhost:${port}`;
    await browser.agent('open', { url: `${gpop}/gjoin?popup=1` }, byAssistant);
    const inPopup = await browser.agent('signup', { with: 'google' }, handedOver);
    steps.googlePopup = inPopup.status === 'google' && inPopup.page.url === `${gpop}/gwelcome` && Boolean(googleKept('gpop.localhost')) && noGoogle(inPopup)
      && await until(() => BrowserWindow.getAllWindows().length === windowsBefore, 3000);
    // In manual confirm the user is asked, on the card for a new account, that it is through Google; a "no" presses nothing.
    const gask = `http://gask.localhost:${port}`;
    await browser.agent('open', { url: `${gask}/gjoin` }, byAssistant);
    const askedGoogle = browser.agent('signup', { with: 'google' }, byAssistant).then(() => 'made', error => error.status);
    const googleCard = await until(() => browser.state().approval?.action === 'account' && browser.state().approval.way === 'google' && browser.state().approval.name === 'smoke.google@gmail.com', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.googleDeclined = googleCard && (await askedGoogle) === 409 && (await pageAt(`${gask}/gjoin`).executeJavaScript('document.body.dataset.pressed || ""')) === ''
      && !googleKept('gask.localhost');
    // Signing in again: the site's login page, Google's button, and back. Dayjob's own sign-in does nothing for it.
    await browser.agent('open', { url: `${gjoin}/glogin` }, byAssistant);
    const googleIn = await browser.agent('signin', {}, byAssistant);
    steps.googleSignIn = googleIn.status === 'signed-in' && googleIn.google === true && googleIn.page.url === `${gjoin}/gwelcome` && noGoogle(googleIn);
    // A page of the site with no sign-in form, only Google's button: the account made with Google goes that way.
    await browser.agent('open', { url: `${gjoin}/gonly` }, byAssistant);
    const googleNoForm = await browser.agent('signin', {}, byAssistant).catch(error => ({ error: error.message }));
    steps.googleNoForm = googleNoForm.status === 'signed-in' && googleNoForm.google === true && googleNoForm.page?.url === `${gjoin}/gwelcome`;
    // Google's own button, a frame of another site inside the site's page: the press lands in the frame, Google's
    // window opens from it, and the site goes on when Google's answer comes by message.
    const gsi = `http://gsi.localhost:${port}`;
    // A failed step says what it got: the answer, the page's zoom, and the windows that opened meanwhile.
    const frameStep = async (start, zoom) => {
      const windows = BrowserWindow.getAllWindows().length;
      await browser.agent('open', { url: `${start}/gsijoin` }, byAssistant);
      if (zoom) pageAt(`${start}/gsijoin`).setZoomFactor(zoom);
      const shownAt = pageAt(`${start}/gsijoin`)?.getZoomFactor();
      const got = await browser.agent('signup', { with: 'google' }, handedOver).catch(error => ({ error: error.message }));
      const site = new URL(start).hostname;
      return got.status === 'google' && got.page?.url === `${start}/gwelcome` && Boolean(googleKept(site)) && noGoogle(got)
        || JSON.stringify({ status: got.status, why: got.why, clicked: got.clicked, error: got.error, url: got.page?.url, zoom: shownAt, windowsOpened: BrowserWindow.getAllWindows().length - windows, kept: Boolean(googleKept(site)) });
    };
    steps.googleFrame = await frameStep(gsi);
    // The same on a page shown smaller (the narrow layout zooms pages out): the press still lands on the button.
    steps.googleFrameZoomed = await frameStep(`http://gsiz.localhost:${port}`, 0.6);
    // 停止 just before the press on Google's own button: the page holds up the pointer that goes before the press,
    // the reply is stopped then, and nothing is pressed after it: no press in the frame, no Google window, no account.
    steps.googleFrameStop = await (async () => {
      const gstop = `http://gstop.localhost:${port}`;
      const windows = BrowserWindow.getAllWindows().length;
      await browser.agent('open', { url: `${gstop}/gsijoin?hold=1` }, byAssistant);
      const stopping = new AbortController();
      // The page waits on this answer, so the reply is stopped while the pointer before the press is still going.
      gsiHold = () => { stopping.abort(); gsiHold = null; return '1'; };
      const said = await browser.agent('signup', { with: 'google' }, { ...handedOver, signal: stopping.signal }).then(value => JSON.stringify({ status: value.status, why: value.why }), error => error.message);
      gsiHold = null;
      const seen = what => pageAt(`${gstop}/gsijoin`).executeJavaScript(`document.body.dataset.${what} || ''`);
      const moved = await seen('held');
      await new Promise(resolve => setTimeout(resolve, 1500));
      const down = await seen('down');
      const opened = BrowserWindow.getAllWindows().length - windows;
      return moved === '1' && /stopped the reply/.test(said) && down === '' && opened === 0 && !googleKept('gstop.localhost')
        || JSON.stringify({ moved, said, down, opened, kept: Boolean(googleKept('gstop.localhost')) });
    })().catch(error => String(error.message || error));
    if (steps.googleNoForm !== true) steps.googleNoForm = JSON.stringify({ status: googleNoForm.status, error: googleNoForm.error, url: googleNoForm.page?.url });
    // Google asks for its password: the user's. Nothing is typed, the page stays, and nobody's tools read it.
    const gpw = `http://gpw.localhost:${port}`;
    await browser.agent('open', { url: `${gpw}/gjoin?ask=password` }, byAssistant);
    const googlePassword = await browser.agent('signup', { with: 'google' }, handedOver);
    const passwordPage = pageAt(`http://accounts-google.localhost:${port}/o/oauth2/v2/auth`);
    const refusedTools = await Promise.all(['read', 'screenshot', 'type'].map(action => browser.agent(action, { ref: 'e1', text: 'x' }, byAssistant).then(() => 200, error => error.status)));
    steps.googlePassword = googlePassword.status === 'needs-user' && googlePassword.why === 'password' && Boolean(passwordPage)
      && (await passwordPage.executeJavaScript('document.querySelector("input[type=password]").value')) === '' && !googleKept('gpw.localhost')
      && googlePassword.page.url === `http://accounts-google.localhost:${port}/` && noGoogle(googlePassword) && refusedTools.every(status => status === 403);
    // A profile email that is not a Google account: the password way, as it was (see signupSet above).
    service.repo.updateSettings({ applicant: { ...service.repo.getSettings().applicant, email: 'smoke@example.com' } });
    const gnot = `http://gnot.localhost:${port}`;
    await browser.agent('open', { url: `${gnot}/gjoin` }, byAssistant);
    steps.googleNotGoogle = (await browser.agent('signup', { with: 'google' }, handedOver)).status === 'not-google'
      && (await pageAt(`${gnot}/gjoin`).executeJavaScript('document.body.dataset.pressed || ""')) === '' && (await browser.agent('signup', { with: 'google' }, {}).then(() => 200, error => error.status)) === 404;
    service.repo.updateSettings({ applicant });
    // 邮箱验证码: asked by the assistant, Dayjob says whether the page waits for a code sent by mail (in manual
    // confirm the user is asked before any mail is read, and a "no" stops it), and types the code it is given into
    // the one box or across the row of boxes. A code that does not fit is not typed, a box that holds something is
    // left alone, a code by text message and a promo code are not this, and none of it is on the API for MCP.
    const codes = `http://code.localhost:${site.address().port}`;
    const codeBoxes = start => pageAt(start).executeJavaScript("[...document.querySelectorAll('form input')].map(box => box.value).join('')");
    await browser.agent('open', { url: `${codes}/verify` }, byAssistant);
    const askedCode = browser.agent('codebox', {}, byAssistant).then(value => value.status, error => error.status);
    const codeAsked = await until(() => browser.state().approval?.action === 'mailcode' && browser.state().approval.name === 'code.localhost' && browser.state().approval.by === 'assistant', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.codeAsks = codeAsked && (await askedCode) === 409;
    const oneBox = await browser.agent('codebox', {}, handedOver);
    const wrongSize = await browser.agent('codefill', { requestId: oneBox.requestId, code: '48291377' }, handedOver);
    const oneFilled = await browser.agent('codefill', { requestId: oneBox.requestId, code: '482913' }, handedOver);
    steps.codeTyped = oneBox.status === 'field' && oneBox.boxes === 1 && oneBox.length === 6 && wrongSize.status === 'length' && oneFilled.status === 'filled'
      && await codeBoxes(`${codes}/verify`) === '482913' && !/482913/.test(JSON.stringify([oneFilled, browser.state()]))
      && (await browser.agent('codebox', {}, handedOver)).status === 'typed' && (await browser.agent('codefill', { code: '111111' }, handedOver)).status === 'typed';
    await browser.agent('open', { url: `${codes}/verify?kind=row` }, byAssistant);
    const rowBox = await browser.agent('codebox', {}, handedOver);
    const rowShort = await browser.agent('codefill', { requestId: rowBox.requestId, code: '4829' }, handedOver);
    const rowFilled = await browser.agent('codefill', { requestId: rowBox.requestId, code: '771204' }, handedOver);
    steps.codeRow = rowBox.status === 'field' && rowBox.boxes === 6 && rowBox.length === 6 && rowShort.status === 'length' && rowFilled.status === 'filled' && rowFilled.boxes === 6
      && await codeBoxes(`${codes}/verify?kind=row`) === '771204';
    await browser.agent('open', { url: `${codes}/verify?kind=sms` }, byAssistant);
    const bySms = await browser.agent('codebox', {}, handedOver);
    await browser.agent('open', { url: `${codes}/checkout` }, byAssistant);
    const noCode = await browser.agent('codebox', {}, handedOver);
    const notOffered = await Promise.all(['codebox', 'codefill'].map(action => browser.agent(action, { code: '123456' }, {}).then(() => 0, error => error.status)));
    steps.codeOnlyMail = bySms.status === 'not-mail' && noCode.status === 'no-field' && (await browser.agent('codefill', { code: '123456' }, handedOver)).status === 'no-field'
      && await codeBoxes(`${codes}/checkout`) === '' && notOffered.every(status => status === 404);
    // A row of boxes as some sites draw it (page-code.cjs): no form, wrappers around each box, the words about the
    // code only on the boxes' labels, the row in place a moment after Send. Each box gets a real key; the page's
    // boxes are read back, and a page that did not keep the code has its boxes emptied (not-taken, no code said).
    const rowAt = kind => `${codes}/verify-row?kind=${kind}`;
    const rowValues = kind => pageAt(rowAt(kind)).executeJavaScript("[...document.querySelectorAll('.cells input')].map(box => box.value)");
    steps.codeRowDeep = await (async () => {
      await browser.agent('open', { url: rowAt('deep') }, byAssistant);
      await pageAt(rowAt('deep')).executeJavaScript("document.getElementById('send').click(); true");
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: '305918' }, handedOver);
      const held = (await rowValues('deep')).join('');
      return found.status === 'field' && found.boxes === 6 && found.length === 6 && filled.status === 'filled' && filled.boxes === 6 && held === '305918'
        || JSON.stringify({ found: found.status, boxes: found.boxes, filled: filled.status, held: held.length });
    })().catch(error => String(error.message || error));
    steps.codeRowKeys = await (async () => {
      await browser.agent('open', { url: rowAt('keys') }, byAssistant);
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: '640271' }, handedOver);
      const held = await rowValues('keys');
      return found.status === 'field' && found.boxes === 6 && filled.status === 'filled' && held.join('') === '640271' && held[0].length === 1
        || JSON.stringify({ found: found.status, boxes: found.boxes, filled: filled.status, lengths: held.map(value => value.length) });
    })().catch(error => String(error.message || error));
    steps.codeRowNotTaken = await (async () => {
      await browser.agent('open', { url: rowAt('drop') }, byAssistant);
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: '918274' }, handedOver);
      const held = await rowValues('drop');
      return found.status === 'field' && filled.status === 'not-taken' && held.every(value => value === '') && !/918274/.test(JSON.stringify([found, filled, browser.state()]))
        || JSON.stringify({ found: found.status, filled: filled.status, lengths: held.map(value => value.length) });
    })().catch(error => String(error.message || error));
    // The boxes of a row are a code's: Claude cannot type in them, a read does not show what they hold, and the
    // paint before a picture of the page covers them.
    steps.codeRowSecret = await (async () => {
      await browser.agent('open', { url: rowAt('keys') }, byAssistant);
      const first = (await browser.agent('read', {}, byAssistant)).elements.find(item => /digit 1 of 6/.test(item.name || ''));
      const refused = await browser.agent('type', { ref: first?.ref, text: '7' }, byAssistant).then(() => 200, error => `${error.status} ${error.message}`);
      await pageAt(rowAt('keys')).executeJavaScript("document.querySelector('.cells input').value = '7'; true");
      const again = (await browser.agent('read', {}, byAssistant)).elements.filter(item => /digit \d of 6/.test(item.name || ''));
      const at = pageAt(rowAt('keys'));
      const veiled = await at.executeJavaScript(`${PAGE_SOURCE}.veil({ on: true })`);
      const painted = await at.executeJavaScript("[...document.querySelectorAll('.cells input')].filter(box => box.hasAttribute('data-dayjob-veil')).length");
      await at.executeJavaScript(`${PAGE_SOURCE}.veil({ on: false })`);
      await at.executeJavaScript("document.querySelector('.cells input').value = ''; true");
      return Boolean(first) && /^409 .*one-time codes/.test(refused) && again.length === 6 && again.every(item => item.value !== '7') && veiled?.veiled >= 6 && painted === 6
        || JSON.stringify({ first: Boolean(first), refused, values: again.map(item => item.value), veiled, painted });
    })().catch(error => String(error.message || error));
    // A page that takes the code at its last box and goes on by itself, in place or to another address: Dayjob says
    // the page went on (not that it did not take the code, nor that there was no box), and the code is in no result.
    steps.codeRowWentOn = await (async () => {
      const seen = {};
      for (const [kind, code] of [['inplace', '264809'], ['away', '519370']]) {
        await browser.agent('open', { url: rowAt(kind) }, byAssistant);
        const found = await browser.agent('codebox', {}, handedOver);
        const filled = await browser.agent('codefill', { requestId: found.requestId, code }, handedOver);
        seen[kind] = { found: found.status, filled: filled.status, said: new RegExp(code).test(JSON.stringify([found, filled, browser.state()])) };
      }
      const done = Boolean(pageAt(rowAt('done')));
      return Object.values(seen).every(one => one.found === 'field' && one.filled === 'went-on' && !one.said) && done || JSON.stringify({ seen, done });
    })().catch(error => String(error.message || error));
    // A page that writes the code in capitals holds it all the same: filled.
    steps.codeRowCapitals = await (async () => {
      await browser.agent('open', { url: rowAt('upper') }, byAssistant);
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: 'k7m2q9' }, handedOver);
      const held = (await rowValues('upper')).join('');
      return filled.status === 'filled' && held === 'K7M2Q9' || JSON.stringify({ filled: filled.status, held: held.length });
    })().catch(error => String(error.message || error));
    // Boxes that are not a code stay boxes Claude types in: hours per weekday under "I verify that ..." and a box
    // "Verify email address"; a box whose words say "Email verification code" is a code's.
    steps.codeNotSecret = await (async () => {
      const typeInto = async (kind, name, text) => {
        await browser.agent('open', { url: rowAt(kind) }, byAssistant);
        const field = (await browser.agent('read', {}, byAssistant)).elements.find(item => name.test(item.name || ''));
        return browser.agent('type', { ref: field?.ref, text }, byAssistant).then(() => 'typed', error => String(error.status));
      };
      await browser.agent('open', { url: rowAt('hours') }, byAssistant);
      const hours = (await browser.agent('codebox', {}, handedOver)).status;
      const seen = { hours, mon: await typeInto('hours', /^Mon/, '8'), again: await typeInto('verifymail', /^Verify email address/, 'smoke@example.com'), code: await typeInto('emailcode', /Email verification code/, '123456') };
      return seen.hours === 'no-field' && seen.mon === 'typed' && seen.again === 'typed' && seen.code === '409' || JSON.stringify(seen);
    })().catch(error => String(error.message || error));
    // A table of hours under "Please verify the hours ..." and a "Job code" box in a form that says "I verify that ..."
    // are no code: no box for one, and Claude types in them. One box "Enter the code we sent to your email" is one.
    steps.codeNotRowTable = await (async () => {
      await browser.agent('open', { url: rowAt('hourstable') }, byAssistant);
      const found = (await browser.agent('codebox', {}, handedOver)).status;
      const field = (await browser.agent('read', {}, byAssistant)).elements.find(item => /textbox|spinbutton/.test(item.role || '') && !/First name/.test(item.name || ''));
      const typed = await browser.agent('type', { ref: field?.ref, text: '8' }, byAssistant).then(() => 'typed', error => String(error.status));
      return found === 'no-field' && typed === 'typed' || JSON.stringify({ found, typed, field: field ? { role: field.role, name: field.name } : null });
    })().catch(error => String(error.message || error));
    steps.codeNotCodeBox = await (async () => {
      await browser.agent('open', { url: rowAt('jobcode') }, byAssistant);
      const found = (await browser.agent('codebox', {}, handedOver)).status;
      const field = (await browser.agent('read', {}, byAssistant)).elements.find(item => /^Job code/.test(item.name || ''));
      const typed = await browser.agent('type', { ref: field?.ref, text: 'DS-204' }, byAssistant).then(() => 'typed', error => String(error.status));
      return found === 'no-field' && typed === 'typed' || JSON.stringify({ found, typed });
    })().catch(error => String(error.message || error));
    steps.codeOneByMail = await (async () => {
      await browser.agent('open', { url: rowAt('onemail') }, byAssistant);
      const field = (await browser.agent('read', {}, byAssistant)).elements.find(item => /^Enter the code/.test(item.name || ''));
      const refused = await browser.agent('type', { ref: field?.ref, text: '1' }, byAssistant).then(() => 'typed', error => String(error.status));
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: '730942' }, handedOver);
      const held = await pageAt(rowAt('onemail')).executeJavaScript("document.querySelector('input[name=mailcode]').value");
      return refused === '409' && found.status === 'field' && found.boxes === 1 && filled.status === 'filled' && held === '730942'
        || JSON.stringify({ refused, found: found.status, filled: filled.status, held: held.length });
    })().catch(error => String(error.message || error));
    // A box named for another kind of code ("Program code" after "Please confirm your details") is no code box; and
    // a box for a profile link a site marked one-time-code does not take the code when a "Verification code" box is there.
    steps.codeNotOtherCode = await (async () => {
      const seen = {};
      // "Program code" in words; "Program" with the name program.code and the id program:code.
      for (const kind of ['programcode', 'dotkey']) {
        await browser.agent('open', { url: rowAt(kind) }, byAssistant);
        const found = (await browser.agent('codebox', {}, handedOver)).status;
        const field = (await browser.agent('read', {}, byAssistant)).elements.find(item => /^Program/.test(item.name || ''));
        const typed = await browser.agent('type', { ref: field?.ref, text: 'DS-7' }, byAssistant).then(() => 'typed', error => String(error.status));
        seen[kind] = { found, typed };
      }
      return Object.values(seen).every(one => one.found === 'no-field' && one.typed === 'typed') || JSON.stringify(seen);
    })().catch(error => String(error.message || error));
    // A box marked one-time-code whose words speak of the digits sent to the email is the code's.
    steps.codeHintByMail = await (async () => {
      await browser.agent('open', { url: rowAt('hintmail') }, byAssistant);
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: '582731' }, handedOver);
      const held = await pageAt(rowAt('hintmail')).executeJavaScript("document.querySelector('input[name=digits]').value");
      return found.status === 'field' && filled.status === 'filled' && held === '582731' || JSON.stringify({ found: found.status, filled: filled.status, held: held.length });
    })().catch(error => String(error.message || error));
    steps.codeHintNotFirst = await (async () => {
      await browser.agent('open', { url: rowAt('hintfirst') }, byAssistant);
      const found = await browser.agent('codebox', {}, handedOver);
      const filled = await browser.agent('codefill', { requestId: found.requestId, code: '318406' }, handedOver);
      const held = await pageAt(rowAt('hintfirst')).executeJavaScript("[document.querySelector('input[name=linkedin]').value, document.querySelector('input[name=mailcode]').value]");
      return found.status === 'field' && filled.status === 'filled' && held[0] === '' && held[1] === '318406' || JSON.stringify({ found: found.status, filled: filled.status, lengths: held.map(value => value.length) });
    })().catch(error => String(error.message || error));
    // Rows of boxes that are not a code: a date of birth, a phone number, a card number in groups of four.
    steps.codeNotRow = await (async () => {
      const seen = {};
      for (const kind of ['dob', 'phone', 'card']) {
        await browser.agent('open', { url: rowAt(kind) }, byAssistant);
        seen[kind] = (await browser.agent('codebox', {}, handedOver)).status;
      }
      return Object.values(seen).every(status => status === 'no-field') || JSON.stringify(seen);
    })().catch(error => String(error.message || error));
    // A two-step sign-in: the user name, Next, then the password and Sign in.
    vault.save({ site: 'localhost', username: 'two@example.com', password: 'Tw0-step!' });
    const local = `http://localhost:${site.address().port}`;
    await browser.go(`${local}/login-step1`);
    steps.autoTwoStep = await until(() => signedInAs('two@example.com', `${local}/signed-in`), 12000);
    browser.setAutoLogin(false);

    // 全部删除: every saved password goes, the vault password stays.
    steps.vaultCleared = vault.clear().count === 0 && vault.list().lock && !fs.readFileSync(path.join(profileDir, 'vault.json'), 'utf8').includes('two@example.com');

    // 页面自己开的标签页: a window a page opens empty and sends somewhere a moment later, or sends a form into with
    // POST, is the page's own window taken in as a Dayjob tab; the rest opens as before.
    const popAt = `${base}/pop/opener`;
    const popTabs = () => browser.state().tabs;
    const windowsNow = () => BrowserWindow.getAllWindows().length;
    const tabAt = start => window.contentView.children.find(child => child.webContents?.getURL().startsWith(start))?.webContents;
    const pressByHand = async (contents, selector) => {
      // In the window's measure: the page is drawn at its zoom.
      const zoom = contents.getZoomFactor();
      const box = await contents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`).then(at => ({ x: Math.round(at.x * zoom), y: Math.round(at.y * zoom) }));
      contents.sendInputEvent({ type: 'mouseMove', ...box });
      contents.sendInputEvent({ type: 'mouseDown', ...box, button: 'left', clickCount: 1 });
      contents.sendInputEvent({ type: 'mouseUp', ...box, button: 'left', clickCount: 1 });
    };
    const popWindows = windowsNow();
    // Each step starts from the opener alone, so that the tab limit is never in the way but where it is the point.
    browser.command('closeAll');
    const tidy = async () => {
      for (const tab of popTabs().filter(item => item.url !== popAt)) { try { browser.command('close', tab.id); } catch { /* gone */ } }
      if (!popTabs().some(item => item.url === popAt)) await browser.agent('open', { url: popAt }, byAssistant);
      await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
    };
    // A click by the words on the thing, after a read as the model makes it.
    const clickOn = async (words, context) => {
      const ref = (await browser.agent('read', {}, context)).elements.find(item => item.name === words)?.ref;
      return browser.agent('click', { ref }, context);
    };
    steps.tabBlankThenGoes = await (async () => {
      // The assistant's click, in an application's own tab: the run stands in the new tab, which the page sent on.
      const popRun = { by: 'assistant', run: { key: 'run-pop', own: true, job: 'Pop Co · Analyst' } };
      await browser.agent('open', { url: popAt }, popRun);
      const before = popTabs().length;
      const clicked = await clickOn('blank then go', popRun);
      const read = await browser.agent('read', {}, popRun);
      const counts = [before, popTabs().length];
      const byRun = clicked.page?.url === `${base}/pop/target?via=late` && clicked.page.title === 'Target late · Pop Co' && popTabs().length === before + 1
        && /Target words/.test(JSON.stringify(read)) && /opener=yes/.test(JSON.stringify(read)) && !clicked.emptyTab;
      browser.endRun('run-pop', { close: true });
      // (Its tab, on show as the first in the browser, goes once left: 标签页分组 T3. Out of the way first.)
      await tidy();
      // The same press by the user's own hand, in a tab of their own.
      await browser.agent('open', { url: popAt }, byAssistant);
      const handBefore = popTabs().length;
      await pressByHand(tabAt(popAt), '#late');
      const arrived = await until(() => popTabs().some(tab => tab.url === `${base}/pop/target?via=late` && !tab.loading), 6000);
      const handText = arrived ? await tabAt(`${base}/pop/target?via=late`).executeJavaScript('document.body.innerText') : '';
      const byHand = arrived && popTabs().length === handBefore + 1 && /opener=yes/.test(handText);
      return (byRun && byHand && windowsNow() === popWindows) || JSON.stringify({ byRun, byHand, clicked: clicked.page, windows: windowsNow() - popWindows, tabs: counts, text: JSON.stringify(read.text || read).slice(0, 200), handText, note: clicked.note, emptyTab: clicked.emptyTab || "" });
    })().catch(error => String(error.message || error));
    steps.tabPostArrives = await (async () => {
      await tidy();
      await browser.agent('open', { url: popAt }, byAssistant);
      const clicked = await clickOn('post into tab', handedOver);
      const text = await tabAt(`${base}/pop/posted`)?.executeJavaScript('document.body.innerText');
      return (clicked.page?.url === `${base}/pop/posted` && /method=POST body=a=1&b=two/.test(text || '') && windowsNow() === popWindows) || JSON.stringify({ page: clicked.page, text });
    })().catch(error => String(error.message || error));
    steps.tabDirectAsBefore = await (async () => {
      await tidy();
      await browser.agent('open', { url: popAt }, byAssistant);
      const seen = {};
      for (const [words, via] of [['direct window', 'direct'], ['anchor link', 'anchor']]) {
        const before = popTabs().length;
        const clicked = await clickOn(words, byAssistant);
        seen[via] = clicked.page?.url === `${base}/pop/target?via=${via}` && popTabs().length === before + 1;
        await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
      }
      return (seen.direct && seen.anchor && windowsNow() === popWindows) || JSON.stringify(seen);
    })().catch(error => String(error.message || error));
    steps.tabTakenInSafe = await (async () => {
      await tidy();
      // The window taken in is the browser's own kind of tab: its session, sandboxed, isolated, no Node, no preload.
      await browser.agent('open', { url: popAt }, byAssistant);
      const opener = tabAt(popAt);
      await clickOn('blank then go', byAssistant);
      const taken = tabAt(`${base}/pop/target?via=late`);
      const prefs = taken?.getLastWebPreferences?.() || {};
      const kind = Boolean(taken) && taken.session === opener.session && prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false && !prefs.preload;
      // Sent to Dayjob's own address or to a file, it goes nowhere and stays empty.
      const goesNowhere = {};
      for (const [words, name] of [['to Dayjob', 'own'], ['to a file', 'file']]) {
        await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
        const before = popTabs().length;
        const clicked = await clickOn(words, byAssistant);
        await new Promise(resolve => setTimeout(resolve, 600));
        const fresh = popTabs().at(-1);
        goesNowhere[name] = popTabs().length === before + 1 && ['', 'about:blank'].includes(fresh.url) && Boolean(clicked.emptyTab);
        browser.command('close', fresh.id);
      }
      // With the tab limit reached, the page's window is refused and nothing breaks.
      await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
      const filler = [];
      // (12 here: the real limit, 50 counting sleeping tabs, is the groups part's.)
      const tabsBefore = browser.setLimits({ tabs: 12 });
      while (popTabs().length < 12) filler.push(browser.show(`${base}/blank?fill=${filler.length}`).id);
      const full = popTabs().length;
      // Each a page of its own: a view made after a window was taken in is not given that window again.
      const ownPages = await until(() => popTabs().filter(tab => tab.url.includes('/blank?fill=')).length === filler.length, 5000)
        && new Set(window.contentView.children.map(child => child.webContents?.id).filter(Boolean)).size === window.contentView.children.filter(child => child.webContents).length;
      await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
      const atLimit = await clickOn('blank then go', byAssistant).then(value => value, error => ({ error: error.message }));
      await new Promise(resolve => setTimeout(resolve, 1200));
      const limited = ownPages && !atLimit.error && popTabs().length === full && windowsNow() === popWindows;
      for (const id of filler) { try { browser.command('close', id); } catch { /* gone */ } }
      browser.setLimits({ tabs: tabsBefore.tabs });
      return (kind && goesNowhere.own && goesNowhere.file && limited) || JSON.stringify({ kind, prefs: { sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration, preload: Boolean(prefs.preload) }, goesNowhere, limited, ownPages, atLimit: atLimit.error || '' });
    })().catch(error => String(error.message || error));
    steps.tabEmptySaid = await (async () => {
      await tidy();
      await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
      const from = Date.now();
      const clicked = await clickOn('empty for good', byAssistant);
      const took = Date.now() - from;
      return (/left it empty/.test(clicked.emptyTab || '') && /no sign that the job is gone/.test(clicked.emptyTab) && took >= 3000 && took < 8000) || JSON.stringify({ emptyTab: clicked.emptyTab || '', took });
    })().catch(error => String(error.message || error));
    // A page that writes into its empty window is read as it stands, without the wait.
    steps.tabWrittenRead = await (async () => {
      await tidy();
      await browser.agent('tabs', { action: 'switch', tabId: popTabs().find(tab => tab.url === popAt)?.id }, byAssistant);
      const from = Date.now();
      const clicked = await clickOn('written into', byAssistant);
      const took = Date.now() - from;
      const read = await browser.agent('read', {}, byAssistant);
      return (!clicked.emptyTab && took < 2500 && /Written words, as they stand/.test(JSON.stringify(read))) || JSON.stringify({ emptyTab: Boolean(clicked.emptyTab), took, page: read.page, text: JSON.stringify(read.text || read.error || '').slice(0, 200) });
    })().catch(error => String(error.message || error));
    for (const tab of popTabs().filter(item => item.url.includes('/pop/') || ['', 'about:blank'].includes(item.url))) { try { browser.command('close', tab.id); } catch { /* gone */ } }
  }

  // ── family: lists ── dropdowns, Workday's lists, boxed lists and what lies over a page (covers).
  async function listsSteps() {
    // What this family needs: the application profile, for Autofill on the boxed lists.
    await confirmSmokeApplicant();
    // 下拉框: a reading says which fields are dropdowns, also a box that looks like one to type in. Dayjob reads
    // the options of all of them in one go and closes each list again, with nothing chosen; the next reading shows
    // them. Text typed into a dropdown is taken as the option meant, and a box that suggests says what it suggests.
    await browser.agent('open', { url: `${base}/widgets` }, byAssistant);
    const fields = await browser.agent('read', {}, byAssistant);
    const field = name => fields.elements.find(item => item.name.startsWith(name)) || {};
    const formNow = () => pageAt(`${base}/widgets`).executeJavaScript("new URLSearchParams(new FormData(document.querySelector('form'))).toString() + '|' + document.querySelectorAll('.pop').length");
    steps.fieldKinds = field('How did you hear').opens === 'list' && field('How did you hear').role === 'textbox' && field('Current city').opens === 'suggestions' && field('Code').opens === 'list'
      && !field('How did you hear').options;
    const untouched = await formNow();
    const lists = (await browser.agent('options', {}, byAssistant)).dropdowns;
    const list = name => lists.find(item => item.name.startsWith(name)) || {};
    steps.optionsRead = lists.length === 3 && (list('How did you hear').options || []).join('|') === 'Company website|I work here now|Job board or social media|Career fair or event|Staffing agency'
      && (list('Code').options || []).length === 5 && list('Code').search === true && !list('Current city').options && /until something is typed/.test(list('Current city').note || '')
      && lists.every(item => !item.open) && (await formNow()) === untouched && untouched.endsWith('|0');
    const reread = await browser.agent('read', {}, byAssistant);
    steps.optionsKept = (reread.elements.find(item => item.name.startsWith('How did you hear'))?.options || []).length === 5 && (reread.elements.find(item => item.name === 'Code')?.options || []).length === 5;
    const meant = await browser.agent('type', { ref: field('How did you hear').ref, text: 'job board' }, byAssistant);
    const wrong = await browser.agent('type', { ref: field('How did you hear').ref, text: 'LinkedIn' }, byAssistant).then(() => '', error => `${error.status} ${error.message}`);
    steps.typedIntoList = meant.selected?.value === 'Job board or social media' && /is a dropdown/.test(meant.note || '') && (await formNow()).includes('heard=Job+board+or+social+media')
      && /^409 No option like “LinkedIn”.*Options: Company website \| I work here now/.test(wrong);
    await browser.agent('key', { key: 'Escape' }, byAssistant);
    await pageAt(`${base}/widgets`).executeJavaScript("document.getElementById('heard-pop')?.remove()");
    const hinted = await browser.agent('type', { ref: field('Current city').ref, text: 'menlo' }, byAssistant);
    steps.typedSuggests = hinted.typed.value === 'menlo' && (hinted.suggestions || []).includes('West Menlo Park, CA') && /browser_select|dayjob_browser_select/.test(hinted.note || '');
    // Workday: its dropdowns are read under their labels' names, which do not change with the choice; the box for
    // robots is neither read nor filled in from the profile.
    service.repo.updateSettings({ applicant: { ...service.repo.getSettings().applicant, website: 'https://smoke.example.com' } });
    await call('open', { url: `${base}/workday` });
    const info = await call('read');
    const wd = name => info.elements.find(item => item.name.startsWith(name)) || {};
    const answered = async () => JSON.parse(await pageAt(`${base}/workday`).executeJavaScript(
      "JSON.stringify(Object.assign({ open: document.querySelectorAll('.menu, .prompt').length, bee: document.getElementById('bee').value, box: document.getElementById('source--source').value }, answers))"));
    const choose = async (name, option) => (await call('select', { ref: wd(name).ref, option })).selected;
    steps.workdayRead = info.elements.length === 7 && wd('State').name === 'State' && wd('State').opens === 'list' && !wd('State').value
      && wd('Country').name === 'Country*' && wd('Country').value === 'United States of America' && wd('How Did You Hear').opens === 'suggestions' && !wd('How Did You Hear').value
      && wd('Country Phone Code').value === 'United States of America (+1)' && !info.elements.some(item => /website|robots/i.test(item.name));
    const trapped = await browser.autofill({});
    steps.workdayTrap = !trapped.filled.some(item => item.key === 'website') && (await answered()).bee === '';
    // A row far down a list that scrolls back to its chosen row once it has opened is still the row that gets the
    // click, down the list and up again; the name stays what it was.
    const york = await choose('State', 'New York');
    const texas = await choose('State', 'Texas');
    const alabama = await choose('State', 'Alabama');
    const canada = await choose('Country', 'Canada');
    const chosenNow = await answered();
    steps.workdayLists = york.value === 'New York' && york.name === 'State' && texas.value === 'Texas' && alabama.value === 'Alabama' && canada.value === 'Canada' && canada.name === 'Country*'
      && chosenNow.state === 'Alabama' && chosenNow.country === 'Canada' && chosenNow.open === 0;
    // A list whose fade has not got anywhere yet is there all the same.
    steps.workdayFading = (await choose('Phone Device Type', 'Mobile')).value === 'Mobile' && (await answered()).device === 'Mobile';
    // A search prompt: a row on show is clicked; one further down the list is looked for, and the page takes the
    // only hit itself; of several hits the closest is clicked.
    const albania = await choose('Country Phone Code', 'Albania');
    const kingdom = await choose('Country Phone Code', 'United Kingdom');
    const guinea = await choose('Country Phone Code', 'Guinea');
    const dialled = await answered();
    steps.workdayPrompt = albania.value === 'Albania (+355)' && kingdom.value === 'United Kingdom (+44)' && guinea.value === 'Guinea (+224)' && dialled.code === 'Guinea (+224)' && dialled.open === 0;
    // A row that opens a further list says so, with its rows; the next choice is made in that list.
    const boards = await call('select', { ref: wd('How Did You Hear').ref, option: 'Job Board or Social Media' });
    const linked = await choose('How Did You Hear', 'LinkedIn');
    steps.workdayFurther = boards.selected.open === true && (boards.further || []).join('|') === 'Glassdoor|Handshake|Indeed|LinkedIn' && /further list/.test(boards.note || '')
      && linked.value === 'LinkedIn' && (await answered()).source === 'LinkedIn';
    // Nothing like it: the answer names the options, the words typed are taken out again and the list is closed.
    const pigeon = await post('select', { ref: wd('How Did You Hear').ref, option: 'Carrier pigeon' });
    const cooed = (await pigeon.json()).error || '';
    const cleared = await answered();
    steps.workdayNoRow = pigeon.status === 409 && /^No option like “Carrier pigeon”/.test(cooed) && /Its options: Smoke Co Corporate Website \| I currently work/.test(cooed)
      && cleared.box === '' && cleared.open === 0 && cleared.source === 'LinkedIn';
    // A field that keeps what was typed only when it is left hears that it was left, in a window nobody is typing in.
    await call('type', { ref: wd('Address Line 1').ref, text: '1 Smoke St' });
    await call('type', { ref: wd('City').ref, text: 'Pinehaven' });
    steps.workdayLeft = (await answered()).line1 === '1 Smoke St';
    // All five lists are read in one go, the long ones with how many rows there are, and every one is closed again
    // (a prompt's by a click beside it) with nothing chosen.
    const untouchedForm = JSON.stringify(await answered());
    const prompts = (await browser.agent('options', {}, byAssistant)).dropdowns;
    const prompt = name => prompts.find(item => item.name.startsWith(name)) || {};
    steps.workdayOptions = prompts.length === 5 && prompts.every(item => !item.open && item.options?.length) && prompt('State').options.includes('Alaska') && prompt('State').more > 0
      && prompt('How Did You Hear').options.join('|') === 'Smoke Co Corporate Website|I currently work at/for Smoke Co|Job Board or Social Media|Career Fair or Recruiting Event|Staffing Agency'
      && prompt('Country Phone Code').options[0] === 'Afghanistan (+93)' && prompt('Country Phone Code').more > 40 && prompt('Country Phone Code').search === true
      && JSON.stringify(await answered()) === untouchedForm && JSON.parse(untouchedForm).open === 0;
    // 可输入的下拉框: a form whose every choice is a box to type in that keeps a row of its list (see BOXED_PAGE).
    // The reading leaves its "Toggle flyout" buttons out and shows what each box holds; a choice is made by
    // opening the list and taking the row, and typing is kept for the lists that are searched.
    const { nonce, profile } = await service.protection.manage({ type: 'view' });
    await service.protection.manage({ type: 'save-profile', nonce, baseRevision: profile.revision, changeId: require('node:crypto').randomUUID(),
      applicant: { city: 'San Jose', state: 'CA', country: 'China', declineEeo: true,
      education: [{ school: 'Example University, Pinehaven', degree: 'Master of Science', major: 'Statistics', start: '2024-08', end: '2026-05' }] } });
    await call('open', { url: `${base}/boxed` });
    const boxed = await call('read');
    const box = name => boxed.elements.find(item => item.name.startsWith(name)) || {};
    const holds = async name => (await call('read')).elements.find(item => item.name.startsWith(name))?.value;
    const boxedForm = () => pageAt(`${base}/boxed`).executeJavaScript("new URLSearchParams(new FormData(document.querySelector('form'))).toString()");
    // At rest: no list open, and nothing left typed in any box.
    const atRest = async () => (await pageAt(`${base}/boxed`).executeJavaScript("document.querySelectorAll('.select__menu').length + '|' + [...document.querySelectorAll('.select__input')].map(item => item.value).join('')")) === '0|';
    steps.boxedRead = !boxed.elements.some(item => item.name === 'Toggle flyout') && box('Degree').opens === 'suggestions' && !box('Degree').value && box('Country').required === true
      && boxed.elements.filter(item => item.opens === 'suggestions').length === 8;
    const mastered = await call('select', { ref: box('Degree').ref, option: "Master's" });
    steps.boxedPicked = mastered.selected.value === "Master's Degree" && (await holds('Degree')) === "Master's Degree" && (await boxedForm()).includes('degree--0=Master%27s+Degree') && await atRest();
    // One of many rows (more than a reading holds): found by typing it into the open list.
    steps.boxedLong = (await call('select', { ref: box('Country').ref, option: 'United Kingdom' })).selected.value === 'United Kingdom +44'
      && (await call('select', { ref: box('Country').ref, option: 'United States' })).selected.value === 'United States +1' && (await holds('Country')) === 'United States +1';
    // A list that is searched, and writes the school its own way: the whole name finds nothing, its leading part
    // does, and the row is the one that holds every word asked for.
    const schooled = await call('select', { ref: box('School').ref, option: 'Example University, Pinehaven' });
    steps.boxedSearched = schooled.selected.value === 'Example University - Pinehaven' && (await boxedForm()).includes('school--0=Example+University+-+Pinehaven') && await atRest();
    // The list opens with rows that merely hold the word (… College - Pinehaven): it is searched before one of
    // them is taken, the looked-up rows are waited for, and the one that starts with the word wins.
    steps.boxedWeak = (await call('select', { ref: box('School').ref, option: 'Pinehaven' })).selected.value === 'Pinehaven College' && await atRest();
    await call('select', { ref: box('School').ref, option: 'Example University - Pinehaven' });
    // A row that only holds the words, in a long list whose search finds nothing for them: that row after all.
    steps.boxedFallback = (await call('select', { ref: box('Country').ref, option: 'States United' })).selected.value === 'United States +1' && await atRest();
    // What a search lists first is the site's best match: the San Jose in California, not the shorter row.
    steps.boxedRanked = (await call('select', { ref: box('Location').ref, option: 'San Jose' })).selected.value === 'San Jose, California, United States';
    // No such row: the answer names the rows there are, the list is closed again and the choice made before stays.
    const noDegree = await post('select', { ref: box('Degree').ref, option: 'Juris Doctor' });
    const noDegreeSaid = (await noDegree.json()).error || '';
    steps.boxedMiss = noDegree.status === 409 && /^No option like “Juris Doctor”/.test(noDegreeSaid) && !/Searching it/.test(noDegreeSaid) && /Its options: High School \| Associate's Degree \| Bachelor's Degree/.test(noDegreeSaid)
      && !/still open/.test(noDegreeSaid) && await atRest() && (await holds('Degree')) === "Master's Degree";
    const noSchool = await post('select', { ref: box('School').ref, option: 'Hogwarts School, Scotland' });
    steps.boxedNotFound = noSchool.status === 409 && /Searching it for that, and for parts of it, found nothing/.test((await noSchool.json()).error || '') && await atRest()
      && (await holds('School')) === 'Example University - Pinehaven';
    await call('select', { ref: box('How would you describe').ref, option: 'Woman' });
    await call('select', { ref: box('How would you describe').ref, option: 'Non-binary' });
    steps.boxedMulti = (await holds('How would you describe')) === 'Woman, Non-binary' && (await boxedForm()).includes('identity=Woman%3B+Non-binary');
    // The options of several, read in one call (also over the local API now), with nothing chosen and all closed.
    const boxLists = (await call('options', { refs: [box('Start date month').ref, box('Location').ref, box('Are you currently').ref, box('School').ref] })).dropdowns;
    steps.boxedOptions = boxLists.length === 4 && boxLists[0].options.length === 12 && boxLists[0].options[2] === 'March' && !boxLists[1].options && /searched/.test(boxLists[1].note || '')
      && boxLists[2].options.join('|') === 'Yes|No' && boxLists[3].options.length === 40 && boxLists[3].more === 6 && boxLists[3].search === true && await atRest() && !(await holds('Start date month'));
    // 一次答多题: seven answers in one call, each by its kind. The dropdown with no such row and the button that
    // is no field say why; the other five go through.
    const many = await call('answers', { answers: [{ ref: box('First Name').ref, value: 'Smoke' }, { ref: box('Start date month').ref, value: 'March' },
      { ref: box('Are you currently').ref, value: 'Yes' }, { ref: box('Text me').ref, checked: true }, { ref: box('Start date year').ref, value: '2024' },
      { ref: box('Degree').ref, value: 'Juris Doctor' }, { ref: box('Submit application').ref, value: 'now' }] });
    const manyForm = await boxedForm();
    steps.boxedAnswers = many.answered === 5 && many.failed === 2 && many.answers.map(item => item.value ?? item.checked ?? 'x').join('|') === 'Smoke|March|Yes|true|2024|x|x'
      && /Its options: High School/.test(many.answers[5].error) && /Not a field/.test(many.answers[6].error) && many.page.url === `${base}/boxed`
      && ['first=Smoke', 'start-month--0=March', 'auth=Yes', 'sms=yes', 'startYear=2024'].every(part => manyForm.includes(part)) && await atRest();
    steps.boxedAnswersChecked = (await post('answers', { answers: [] })).status === 400 && (await post('answers', { answers: [{ ref: box('First Name').ref }] })).status === 400;
    // Words typed into such a box (the wrong tool for it) are not taken for an answer: the box is clicked so that
    // its list shows what it has for them, and the result says to choose.
    const typedNo = await call('type', { ref: box('Are you currently').ref, text: 'No' });
    const typedOdd = await call('type', { ref: box('Are you currently').ref, text: 'Perhaps' });
    steps.boxedTyped = (typedNo.suggestions || []).join('|') === 'No' && /dayjob_browser_select/.test(typedNo.note || '')
      && typedOdd.suggestions?.length === 0 && /“No options”.*dropped/.test(typedOdd.note || '');
    // A checkbox that reads like a button that sends ("I confirm…") is ticked without the wait a send is given,
    // and its entry says how the box stands afterwards.
    // In manual confirm such a tick is asked about like any click that reads so, in the middle of the answers: a
    // "no" is that field's, and the answers after it go on.
    const askedTick = browser.agent('answers', { answers: [{ ref: box('I confirm').ref, checked: true }, { ref: box('First Name').ref, value: 'Asked' }] }, byAssistant);
    steps.boxedAsks = await until(() => browser.state().approval?.by === 'assistant' && /I confirm/.test(browser.state().approval.name || ''), 5000);
    browser.answer(browser.state().approval?.id, false);
    const tickDeclined = await askedTick;
    steps.boxedAsks = steps.boxedAsks && tickDeclined.answered === 1 && tickDeclined.failed === 1 && /declined/.test(tickDeclined.answers[0].error || '') && tickDeclined.answers[1].value === 'Asked'
      && !(await boxedForm()).includes('truth=yes');
    await call('answers', { answers: [{ ref: box('First Name').ref, value: 'Smoke' }] });
    const confirmAt = Date.now();
    const confirmed = await browser.agent('answers', { answers: [{ ref: box('I confirm').ref, checked: true }] }, { by: 'assistant', takeover: true });
    steps.boxedConfirm = confirmed.answered === 1 && confirmed.answers[0].checked === true && confirmed.answers[0].allowed === 'auto' && !confirmed.answers[0].error
      && Date.now() - confirmAt < 4000 && (await boxedForm()).includes('truth=yes') && (await call('read')).elements.find(item => item.name.startsWith('I confirm'))?.checked === true;
    // 自动填写 chooses in these boxes too, and says filled only of what the form now holds: the country beside
    // the phone number is the number's (+1), not the one the person lives in; the city is the one in their state;
    // the months and the school come from the education part, which the page titles in plain text.
    await call('open', { url: `${base}/boxed?again` });
    const boxFill = await browser.autofill({});
    const boxFilled = await pageAt(`${base}/boxed?again`).executeJavaScript("new URLSearchParams(new FormData(document.querySelector('form'))).toString()");
    steps.boxedAutofillKeys = boxFill.filled.map(item => item.key).sort().join(',');
    steps.boxedAutofillLeft = boxFill.left.map(item => item.label).join('|');
    steps.boxedAutofill = steps.boxedAutofillKeys === 'city,country,degree,eduStart,eduStart,eeoGender,firstName,location,phone,school,workAuthorized' && !boxFill.left.length
      && ['first=Smoke', 'country=United+States+%2B1', 'location=San+Jose%2C+California%2C+United+States', 'school--0=Example+University+-+Pinehaven', 'degree--0=Master%27s+Degree',
        'start-month--0=August', 'startYear=2024', 'auth=Yes', 'identity=I+prefer+not+to+answer', 'based=San+Jose%2C+CA'].every(part => boxFilled.includes(part))
      && (await pageAt(`${base}/boxed?again`).executeJavaScript("document.querySelectorAll('.select__menu').length + '|' + [...document.querySelectorAll('.select__input')].map(item => item.value).join('')")) === '0|';
    steps.boxedAutofillRepeat = (await browser.autofill({})).filled.length === 0;
    // 遮挡 (desktop/page-overlays.cjs): what lies over a button is cleared the way a person clears it, and the click
    // says so. A cookie banner's backdrop: the banner's "Reject all" (not "Accept all") is pressed.
    const coverAt = start => pageAt(`${base}${start}`);
    await call('open', { url: `${base}/cover-cookie` });
    const coverCookie = await call('click', { ref: (await call('read')).elements.find(item => item.name === 'Next step').ref });
    steps.coverCookie = (coverCookie.cleared || []).join('|') === 'cookie banner (“Reject all”)'
      && (await coverAt('/cover-cookie').executeJavaScript("document.body.dataset.consent + '|' + document.getElementById('done').textContent")) === 'rejected|next';
    // A chat box: its own close button; one drawn by another site is moved out of the way for the click and comes back.
    await call('open', { url: `${base}/cover-chat` });
    const coverChatRead = await call('read');
    const coverLater = await call('click', { ref: coverChatRead.elements.find(item => item.name === 'Keep for later').ref });
    const coverHelp = await call('click', { ref: coverChatRead.elements.find(item => item.name === 'Get help').ref });
    steps.coverChat = (coverLater.cleared || []).join('|') === 'chat box (“Close”)' && (coverHelp.cleared || []).join('|') === 'chat box (moved out of the way for this click)'
      && (await coverAt('/cover-chat').executeJavaScript("document.getElementById('later').textContent + '|' + document.getElementById('help').textContent + '|' + !document.querySelector('.intercom-lightweight-app') + '|' + getComputedStyle(document.getElementById('drift-widget-container')).visibility + '|' + document.querySelectorAll('[data-dayjob-aside]').length"))
        === 'Kept|Helped|true|visible|0';
    // A notice after "Apply" with only buttons in it: its "Not now". One with a field in it stays, and the click
    // is refused with what covers it.
    await call('open', { url: `${base}/cover-notice` });
    const coverNotice = await call('read');
    await call('click', { ref: coverNotice.elements.find(item => item.name === 'Apply').ref });
    const coverOn = await call('click', { ref: coverNotice.elements.find(item => item.name === 'Continue to the form').ref });
    steps.coverNotice = (coverOn.cleared || []).join('|') === 'a notice over the page (“Not now”)'
      && (await coverAt('/cover-notice').executeJavaScript("document.body.dataset.alerts + '|' + document.getElementById('went').textContent")) === 'no|form';
    await call('open', { url: `${base}/cover-notice?field=1` });
    const coverForm = await call('read');
    await call('click', { ref: coverForm.elements.find(item => item.name === 'Apply').ref });
    const coverKept = await post('click', { ref: coverForm.elements.find(item => item.name === 'Continue to the form').ref });
    const coverKeptSaid = (await coverKept.json()).error || '';
    steps.coverFormKept = coverKept.status === 409 && /^e\d+ \(“Continue to the form”\) is covered by /.test(coverKeptSaid) && !/Dayjob cleared/.test(coverKeptSaid)
      && (await coverAt('/cover-notice?field=1').executeJavaScript("Boolean(document.querySelector('[role=dialog] input')) + '|' + document.getElementById('went').textContent")) === 'true|';
    // A dropdown that keeps its list open after a choice, in a dialog that closes on Escape: Dayjob closes the list
    // before the call returns, without Escape; and a list the page left open over the next button is closed first.
    await call('open', { url: `${base}/cover-list` });
    const coverList = await call('read');
    const coverTerm = coverList.elements.find(item => item.name === 'Start term').ref;
    const coverChosen = await call('select', { ref: coverTerm, option: 'Spring 2027' });
    const coverListState = () => coverAt('/cover-list').executeJavaScript("document.getElementById('closed').textContent + '|' + Boolean(document.querySelector('.sheet')) + '|' + document.querySelectorAll('#term-list').length + '|' + (document.getElementById('term-value') || {}).value + '|' + ((document.getElementById('more') || {}).textContent || '')");
    steps.coverListClosed = coverChosen.selected.value === 'Spring 2027' && !coverChosen.selected.open && (await coverListState()) === '|true|0|Spring 2027|';
    await call('click', { ref: coverTerm });
    const coverAnother = await call('click', { ref: coverList.elements.find(item => item.name === 'Add another school').ref });
    steps.coverListCleared = (coverAnother.cleared || []).join('|') === 'a list left open over it' && (await coverListState()) === '|true|0|Spring 2027|another';
    // Out of view: under a bar over the middle of the window it is tried higher up; in a strip that scrolls sideways
    // in a box that scrolls it is brought into view; in a box that cannot scroll the answer says so, and where.
    await call('open', { url: `${base}/cover-scroll` });
    const coverScroll = await call('read');
    const coverRef = name => coverScroll.elements.find(item => item.name === name).ref;
    const coverKeep = await call('click', { ref: coverRef('Keep this section') });
    const coverSlot = await call('click', { ref: coverRef('Thursday 10:00') });
    const coverFar = await post('click', { ref: coverRef('Hidden slide') });
    const coverFarSaid = (await coverFar.json()).error || '';
    steps.coverScroll = coverKeep.clicked.name === 'Keep this section' && coverSlot.clicked.name === 'Thursday 10:00'
      && (await coverAt('/cover-scroll').executeJavaScript("document.getElementById('keep').textContent + '|' + document.getElementById('slot').textContent")) === 'Kept|Slot taken'
      && coverFar.status === 409 && /not in view, and Dayjob could not scroll it into view inside div “First slide/.test(coverFarSaid) && !/covered by nothing/.test(coverFarSaid) || coverFarSaid;
    await hangSteps();

    // 页面不应答 (page-answers): a page that never finishes loading is stopped and read; one whose thread is busy gives a
    // 504 within the page's time, and its tab is marked stuck until it answers again; an action past its turn's time
    // is told late, the turn goes on, and what the action still tries to do to the page is refused; closing a tab frees
    // the call waiting on it. With the smoke's short limits; the real ones are put back.
    async function hangSteps() {
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      const timed = async work => { const at = Date.now(); try { return { value: await work(), ms: Date.now() - at }; } catch (error) { return { error, ms: Date.now() - at }; } };
      const said = outcome => outcome.error ? `${outcome.error.status} ${outcome.error.message}` : 'answered';
      const tabOf = (listed, start) => listed.tabs.find(item => String(item.url || '').startsWith(start)) || {};
      const kept = browser.setLimits({ page: 1500, load: 2000, turn: 4000, long: {} });
      try {
        // A body that never ends: open answers once the load has had its time, and a read stops the page and reads it.
        const bodyOpen = await timed(() => browser.agent('open', { url: `${base}/hang/body`, newTab: true }, byAssistant));
        const bodyRead = await timed(() => browser.agent('read', {}, byAssistant));
        steps.hangBodyRead = !bodyOpen.error && bodyOpen.ms < 3900 && !bodyRead.error && bodyRead.ms < 3500
          && /Part of a page/.test(JSON.stringify(bodyRead.value))
          || JSON.stringify({ open: said(bodyOpen), openMs: bodyOpen.ms, read: said(bodyRead), readMs: bodyRead.ms });
        // An image that never comes: the same.
        await browser.agent('open', { url: `${base}/hang/image` }, byAssistant).catch(() => null);
        const imageRead = await timed(() => browser.agent('read', {}, byAssistant));
        steps.hangImageRead = !imageRead.error && imageRead.ms < 3500 && /Image page/.test(JSON.stringify(imageRead.value))
          || JSON.stringify({ read: said(imageRead), ms: imageRead.ms });
        // An address that never answers, in a tab that never had a page: a read fails at once (no hang). And from a
        // page that had come: the read gives up within its time, and the navigation is not stopped (the site may
        // still answer).
        await browser.agent('open', { url: `${base}/hang/never`, newTab: true }, byAssistant).catch(() => null);
        const neverRead = await timed(() => browser.agent('read', {}, byAssistant));
        await browser.agent('open', { url: `${base}/hang/form?wait=300`, newTab: true }, byAssistant);
        const fromPage = pageAt(`${base}/hang/form`);
        await browser.agent('open', { url: `${base}/hang/never` }, byAssistant).catch(() => null);
        const neverLater = await timed(() => browser.agent('read', {}, byAssistant));
        await pause(300);
        const stillGoing = Boolean(fromPage) && !fromPage.isDestroyed() && fromPage.isLoadingMainFrame() && fromPage.isWaitingForResponse();
        steps.hangNeverRead = neverRead.error?.status === 504 && neverRead.error.silent === true && neverRead.ms < 3900
          && neverLater.error?.status === 504 && /has not answered yet/.test(neverLater.error.message) && neverLater.ms < 3900 && stillGoing
          || JSON.stringify({ read: said(neverRead), ms: neverRead.ms, later: said(neverLater), laterMs: neverLater.ms, stillGoing });
        browser.command('closeAll');
        for (const response of hanging.splice(0)) { try { response.end(); } catch { /* gone */ } }
        // A send the site answers after the load's allowance (5 s; 2 s here) is never cut off, nor sent twice: the
        // assistant's (a read meanwhile gives up), the user's own by hand, and the user's own slow link.
        slowPosts.length = 0;
        browser.setLimits({ turn: 8000 });
        await browser.agent('open', { url: `${base}/hang/form?wait=5000`, newTab: true }, byAssistant);
        const sendForm = await browser.agent('read', {}, byAssistant);
        const sendRef = sendForm.elements.find(item => item.name === 'Submit application')?.ref;
        const sendTab = pageAt(`${base}/hang/form`);
        const slowClick = await timed(() => browser.agent('click', { ref: sendRef }, { by: 'assistant', takeover: true }));
        const slowMeanwhile = await timed(() => browser.agent('read', {}, byAssistant));
        await until(() => sendTab.isDestroyed() || /Thank you/.test(sendTab.getTitle()), 9000);
        const slowAfter = await timed(() => browser.agent('read', {}, byAssistant));
        const sendPosts = slowPosts.splice(0);
        steps.hangSlowSend = !slowClick.error && sendPosts.length === 1 && sendPosts[0].method === 'POST' && sendPosts[0].answered && !sendPosts[0].closedEarly
          && (!slowMeanwhile.error || slowMeanwhile.error.silent === true) && !slowAfter.error && /Thank you for applying/.test(JSON.stringify(slowAfter.value))
          || JSON.stringify({ click: said(slowClick), clickMs: slowClick.ms, meanwhile: said(slowMeanwhile), after: said(slowAfter), posts: sendPosts, title: sendTab.isDestroyed() ? 'gone' : sendTab.getTitle() });
        browser.setLimits({ turn: 4000 });
        browser.command('closeAll');
        const byHand = async (start, go) => {
          browser.show(start);
          await until(() => Boolean(pageAt(start)) && !pageAt(start).isLoading(), 8000);
          const contents = pageAt(start);
          await contents.executeJavaScript(go, true).catch(() => null);
          const came = await until(() => contents.isDestroyed() || /Thank you/.test(contents.getTitle()), 9000);
          const posts = slowPosts.splice(0);
          const facts = { came, title: contents.isDestroyed() ? 'gone' : contents.getTitle(), posts };
          browser.command('closeAll');
          return facts;
        };
        const handSend = await byHand(`${base}/hang/form?wait=5000`, 'setTimeout(() => document.forms[0].submit(), 0); true');
        steps.hangSlowHandSend = handSend.came && /Thank you/.test(handSend.title) && handSend.posts.length === 1 && handSend.posts[0].method === 'POST' && handSend.posts[0].answered && !handSend.posts[0].closedEarly
          || JSON.stringify(handSend);
        const handLink = await byHand(`${base}/hang/form?wait=300`, `setTimeout(() => { location.href = ${JSON.stringify(`${base}/hang/slowpost?wait=5000`)}; }, 0); true`);
        steps.hangSlowLink = handLink.came && /Thank you/.test(handLink.title) && handLink.posts.length === 1 && handLink.posts[0].method === 'GET' && handLink.posts[0].answered && !handLink.posts[0].closedEarly
          || JSON.stringify(handLink);
        // A page whose thread is busy: 504 in the page's time, the tab marked stuck; once it answers, no longer.
        await browser.agent('open', { url: `${base}/hang/busy`, newTab: true }, byAssistant);
        const busyTab = () => pageAt(`${base}/hang/busy`);
        await busyTab().executeJavaScript('setTimeout(() => window.block(5000), 50); true');
        await pause(300);
        const busyRead = await timed(() => post('read'));
        const busyWords = busyRead.value ? (await busyRead.value.json()).error || '' : '';
        const stuckNow = tabOf(await call('tabs'), `${base}/hang/busy`).stuck === true;
        const shownStuck = (browser.state().tabs || []).some(item => item.stuck === true);
        await until(async () => (await busyTab().executeJavaScript("document.body.dataset.blocked || ''")) === '1', 8000);
        const busyAgain = await timed(() => browser.agent('read', {}, byAssistant));
        const stuckAfter = tabOf(await call('tabs'), `${base}/hang/busy`).stuck;
        steps.hangBusyStuck = busyRead.value?.status === 504 && /^The page does not answer: no answer in 2 seconds/.test(busyWords) && busyRead.ms < 3000
          && stuckNow && shownStuck && !busyAgain.error && !stuckAfter
          || JSON.stringify({ status: busyRead.value?.status, busyWords, ms: busyRead.ms, stuckNow, shownStuck, again: said(busyAgain), stuckAfter: stuckAfter ?? null });
        // An action past its turn's time: the page is held up for 6 s once Dayjob's pointer shows on it (the page's own
        // limit is longer here, so the click waits it out); the turn's 4 s end first. The caller is told, another
        // call goes through at once, and the click the late action would still make is never made.
        browser.setLimits({ page: 8000 });
        await browser.agent('open', { url: `${base}/hang/busy?hold=6000` }, byAssistant);
        const holdRead = await browser.agent('read', {}, byAssistant);
        const pressRef = holdRead.elements.find(item => item.name === 'Press me')?.ref;
        const lateClick = await timed(() => browser.agent('click', { ref: pressRef }, byAssistant));
        const between = await timed(() => call('tabs'));
        await until(async () => (await busyTab().executeJavaScript("document.body.dataset.blocked || ''")) === '1', 10000);
        await pause(500);
        const pressed = await busyTab().executeJavaScript("document.body.dataset.pressed || '0'");
        steps.hangLateRefused = lateClick.error?.status === 504 && /did not finish click in 4 seconds/.test(lateClick.error.message) && lateClick.ms < 5500
          && !between.error && between.ms < 1000 && pressed === '0'
          || JSON.stringify({ click: said(lateClick), ms: lateClick.ms, between: said(between), betweenMs: between.ms, pressed });
        // Closing the tab a read waits on frees the read at once.
        await busyTab().executeJavaScript('setTimeout(() => window.block(6000), 50); true');
        await pause(300);
        const waiting = timed(() => browser.agent('read', {}, byAssistant));
        await pause(400);
        const closedAt = Date.now();
        browser.command('close', tabOf(browser.state(), `${base}/hang/busy`).id);
        const freed = await waiting;
        steps.hangClosedFrees = freed.error?.status === 504 && /the tab was closed/.test(freed.error.message) && Date.now() - closedAt < 1500
          || JSON.stringify({ read: said(freed), afterClose: Date.now() - closedAt });
      } finally {
        browser.setLimits(kept);
        for (const response of hanging.splice(0)) { try { response.end(); } catch { /* gone */ } }
        browser.command('closeAll');
      }
    }
  }

  // ── family: assistant ── send and takeover, runs, jobs and Handshake read, the bill, the plan, the browser's
  // page and room, stop and say.
  async function assistantSteps() {
    // The assistant's click on a button that sends: it waits on a question marked as the assistant's, a "no" stops
    // it, and under full takeover it goes through without the question.
    await browser.agent('open', { url: `${base}/jobs/7` }, byAssistant);
    const jobAgain = await browser.agent('read', {}, byAssistant);
    await browser.agent('type', { ref: jobAgain.elements.find(item => item.name === 'Full name').ref, text: 'Asked First' }, byAssistant);
    const sendRef = jobAgain.elements.find(item => item.name === 'Submit application').ref;
    const asked = browser.agent('click', { ref: sendRef }, byAssistant).then(() => 'clicked', error => error.status);
    steps.assistantAsked = await until(() => browser.state().approval?.by === 'assistant', 5000);
    browser.answer(browser.state().approval?.id, false);
    steps.assistantDeclined = (await asked) === 409 && Boolean(pageAt(`${base}/jobs/7`));
    const taken = await browser.agent('click', { ref: sendRef }, { by: 'assistant', takeover: true });
    steps.takeover = taken.allowed === 'auto' && /full takeover/.test(taken.note || '') && taken.page.url.startsWith(`${base}/submitted?name=Asked+First`);
    // A form that is slow to send (Rippling's took minutes): the click that sent it waits while the button is grey
    // and what was sent has not come back, and comes back once the page says thanks, well after the few seconds a
    // form is otherwise given. One that is still sending when the wait is over is not called sent and not sent a
    // second time: the result says that nobody knows. One that waits on a check that the visitor is a person is
    // handed over sooner, with the check named.
    const slowSend = async (after, more = '') => {
      await browser.agent('open', { url: `${base}/slow-apply?after=${after}${more}` }, byAssistant);
      const form = await browser.agent('read', {}, byAssistant);
      await browser.agent('type', { ref: form.elements.find(item => item.name === 'First name').ref, text: 'Slow' }, byAssistant);
      const from = Date.now();
      const sent = await browser.agent('click', { ref: form.elements.find(item => item.name === 'Apply').ref }, { by: 'assistant', takeover: true });
      const slowPage = pageAt(`${base}/slow-apply`);
      return { sent, took: Date.now() - from, thanks: await slowPage.executeJavaScript("!document.getElementById('done').hidden"), times: await slowPage.executeJavaScript('window.sent') };
    };
    const waitedFor = await slowSend(3500);
    steps.sendWaitedFor = waitedFor.took >= 3500 && waitedFor.took < 6000 && waitedFor.thanks === true && !waitedFor.sent.sending && waitedFor.times === 1;
    const stillSending = await slowSend(30000);
    steps.sendStillSending = stillSending.sent.sending?.still === true && stillSending.sent.sending.waitedSeconds >= 5 && !stillSending.sent.sending.humanCheck
      && /not known/.test(stillSending.sent.sending.note || '') && /needs-user/.test(stillSending.sent.sending.note) && stillSending.took < 10000 && stillSending.thanks === false && stillSending.times === 1;
    const humanWait = await slowSend(30000, '&check=1');
    steps.sendWaitsOnHuman = humanWait.sent.sending?.still === true && humanWait.sent.sending.humanCheck === 'Cloudflare Turnstile' && /only the user can/.test(humanWait.sent.sending.note || '')
      && humanWait.took < 6000 && humanWait.times === 1;
    // 同时申请: two applications, each in a tab of its own, worked on at once while the user looks at another page.
    const shown = browser.state().activeId;
    const runA = { by: 'assistant', run: { key: 'run-a', own: true, job: 'Smoke Co · Data Analyst' } };
    const runB = { by: 'assistant', run: { key: 'run-b', own: true, job: 'Smoke Co · Research Analyst' } };
    const noPageYet = await browser.agent('read', {}, runA).then(() => 0, error => error.status);
    const [openA, openB] = await Promise.all([browser.agent('open', { url: `${base}/jobs/7?run=a` }, runA), browser.agent('open', { url: `${base}/jobs/7?run=b` }, runB)]);
    steps.runsOwnTabs = noPageYet === 409 && openA.page.id !== openB.page.id && ![openA.page.id, openB.page.id].includes(shown) && browser.state().activeId === shown
      && browser.state().runs.map(run => `${run.key}:${run.tabId}:${run.busy}`).join() === `run-a:${openA.page.id}:true,run-b:${openB.page.id}:true`;
    const [readA, readB] = await Promise.all([browser.agent('read', {}, runA), browser.agent('read', {}, runB)]);
    const refIn = (read, name) => read.elements.find(item => item.name === name).ref;
    await Promise.all([browser.agent('type', { ref: refIn(readA, 'Full name'), text: 'Run A' }, runA), browser.agent('type', { ref: refIn(readB, 'Full name'), text: 'Run B' }, runB)]);
    // A tab that is not on show still takes the real mouse, and its page keeps drawing.
    await browser.agent('click', { ref: refIn(readB, 'Email') }, runB);
    const inB = await pageAt(`${base}/jobs/7?run=b`).executeJavaScript(`Promise.race([new Promise(resolve => requestAnimationFrame(() => resolve('drawn'))), new Promise(resolve => setTimeout(() => resolve('still'), 2000))])
      .then(frame => [document.activeElement.name, document.querySelector('[name=name]').value, frame].join('|'))`);
    const inA = await pageAt(`${base}/jobs/7?run=a`).executeJavaScript("document.querySelector('[name=name]').value");
    steps.runsWorkUnseen = inB === 'email|Run B|drawn' && inA === 'Run A' && browser.state().activeId === shown;
    // Both reach the button that sends. Each waits on a question of its own, and neither holds up anyone else.
    const settled = promise => promise.then(value => value, error => ({ status: error.status }));
    const sendA = settled(browser.agent('click', { ref: refIn(readA, 'Submit application') }, runA));
    const sendB = settled(browser.agent('click', { ref: refIn(readB, 'Submit application') }, runB));
    const waiting = key => browser.state().approvals.find(item => item.run === key);
    steps.runsAskTogether = await until(() => browser.state().approvals.length === 2, 5000) && waiting('run-a').tabId === openA.page.id && waiting('run-b').tabId === openB.page.id
      && waiting('run-a').job === 'Smoke Co · Data Analyst' && waiting('run-b').minutes === 60;
    const meanwhile = await Promise.race([browser.agent('read', {}, byAssistant).then(read => read.page.id), new Promise(resolve => setTimeout(() => resolve('held up'), 4000))]);
    browser.answer(waiting('run-b').id, true);
    const sentB = await sendB;
    const stillAsked = browser.state().approvals.map(item => item.run).join();
    browser.answer(waiting('run-a').id, false);
    const sentA = await sendA;
    steps.runsAnswered = meanwhile === shown && sentB.allowed === 'user' && sentB.page.id === openB.page.id && sentB.page.url.startsWith(`${base}/submitted?name=Run+B`)
      && stillAsked === 'run-a' && sentA.status === 409 && Boolean(pageAt(`${base}/jobs/7?run=a`)) && browser.state().activeId === shown;
    // Nobody else acts in a tab an application is busy in. Once its reply is over they may; one that was sent has
    // its tab closed, one that was not keeps it for the user.
    browser.command('switch', openA.page.id);
    const keptOut = await post('read');
    browser.endRun('run-a');
    const letIn = await post('read');
    browser.command('switch', shown);
    browser.endRun('run-b', { close: true });
    steps.runsEnd = keptOut.status === 409 && /belongs to an application/.test((await keptOut.json()).error) && letIn.status === 200
      && !browser.state().tabs.some(tab => tab.id === openB.page.id) && browser.state().tabs.some(tab => tab.id === openA.page.id) && browser.state().runs.length === 1;
    browser.endRun('run-a', { forgotten: true });
    browser.command('close', openA.page.id);
    // 读岗位: for the assistant, Dayjob reads each job's own page in a working tab that is not on show, one after
    // another, and closes it afterwards; the page the assistant is on stays where it is. Nobody but the assistant
    // in the Dayjob window can ask for it.
    await browser.agent('open', { url: `${base}/board` }, byAssistant);
    const board = await browser.agent('read', {}, byAssistant);
    const card = words => board.elements.find(item => String(item.name || '').startsWith(words))?.ref;
    const onShow = browser.state().activeId;
    const tabsBefore = browser.state().tabs.length;
    const reading = browser.agent('jobs', { items: [{ ref: card('Operations Analyst') }, { url: `${base}/jobs/late` }, { url: `${base}/login` },
      { ref: card('Card without a link') }, { ref: 'no-such-ref' }, { url: 'file:///etc/hosts' }, {}] }, byAssistant);
    const workingTab = await until(() => browser.state().tabs.length === tabsBefore + 1 && browser.state().activeId === onShow, 5000);
    const { jobs: readJobs } = await reading;
    const [long, late, gated, noLink, noRef, badLink, here] = readJobs;
    steps.jobsRead = readJobs.length === 7 && long.title === 'Operations Analyst' && long.company === 'Smoke Co' && long.structured && long.location.includes('Oakland')
      && long.employmentType.join() === 'INTERN' && long.datePosted === '2026-11-10' && long.description.includes('warehouse numbers') && long.url === `${base}/jobs/long` && !long.gate
      && late.title === 'Late Analyst' && !late.structured && late.description.includes('after the page has loaded') && late.url === `${base}/jobs/late`
      && gated.gate === true && gated.url === `${base}/login`;
    steps.jobsUnread = noLink.error === 'no-link' && noRef.error === 'missing-ref' && badLink.error === 'bad-link' && here.here === true && here.url === `${base}/board` && here.title === 'Jobs for you';
    steps.jobsTabGone = workingTab && browser.state().tabs.length === tabsBefore && browser.state().activeId === onShow && Boolean(pageAt(`${base}/board`))
      && !browser.state().tabs.some(tab => /\/(login|jobs\/late|jobs\/long)$/.test(tab.url)) && (await post('jobs', { items: [{}] })).status === 404;
    // Handshake 岗位页: a Handshake job is read on the job's own page, with the description opened first, and what
    // follows the description left out. The job beside a list is read in the working tab (the list stays as it
    // is, its description still folded); a job by its number alone is looked for on the Handshake that is open; a
    // fold that listens to the mouse going down is opened too; a job that asks to sign in is told as that.
    const shake = `http://handshake.localhost:${site.address().port}`;
    await browser.agent('open', { url: `${shake}/job-search/7001?page=1&per_page=25` }, byAssistant);
    await until(() => pageAt(`${shake}/job-search/7001?page=1&per_page=25`)?.executeJavaScript("!document.getElementById('main').hidden"), 5000);
    const shakeTabs = browser.state().tabs.length;
    const { jobs: shaken } = await browser.agent('jobs', { only: 'handshake', items: [{}, { handshake: '7002' }, { url: `${shake}/jobs/7003` }, { url: `${base}/jobs/long` }, { url: `${shake}/job-search/7004` }] }, byAssistant);
    const [shakeBeside, shakeNumber, shakeGate, shakeOther, shakeShort] = shaken;
    const shakeWhole = job => job.description.endsWith('The last line of the description: bring your curiosity.') && job.description.includes('What you will do')
      && !/Avery Quill|Marrow Bank|Your major matches|51–200 employees|Skip to content|Learn more about/.test(job.description);
    steps.handshakeRead = shakeBeside.company === 'Larkspur Robotics' && shakeBeside.title === 'Data Analyst Intern, Summer 2027' && shakeBeside.url === `${shake}/jobs/7001` && shakeBeside.handshake.ok
      && shakeBeside.handshake.agreed && shakeBeside.handshake.employerId === '4410' && shakeBeside.handshake.complete && shakeBeside.handshake.bounded && shakeWhole(shakeBeside)
      && shakeBeside.description.startsWith('At a glance') && shakeBeside.description.includes('• $28–34/hr') && shakeBeside.location === 'Oakland, CA' && shakeBeside.handshake.salary.max === 34
      && shakeBeside.employmentType.join() === 'INTERN' && shakeBeside.handshake.applyBy === 'December 18, 2026 at 11:59 PM' && /^\d{4}-\d\d-\d\d$/.test(shakeBeside.datePosted);
    steps.handshakeListLeft = (await pageAt(`${shake}/job-search/7001?page=1&per_page=25`).executeJavaScript("document.getElementById('fold').textContent")) === 'More'
      && browser.state().tabs.length === shakeTabs;
    steps.handshakeHardFold = shakeNumber.company === 'Cobalt Freight' && shakeNumber.url === `${shake}/jobs/7002` && shakeNumber.handshake.complete && shakeWhole(shakeNumber) && shakeNumber.handshake.salary.interval === 'yearly'
      && shakeNumber.handshake.isRemote === null && shakeNumber.employmentType.join() === 'FULL_TIME';
    steps.handshakeGate = shakeGate.gate === true && shakeGate.url === `${shake}/login` && shakeOther.error === 'not-handshake'
      && shakeShort.company === 'Quillstone Works' && shakeShort.handshake.complete && shakeShort.remote === true && shakeShort.handshake.salary === null && shakeShort.handshake.pay === 'Unpaid' && shakeWhole(shakeShort);
    // The job's own page on show is read where it stands, also over the local API (which keeps nothing) and by
    // "Add to Dayjob"; a page that is no Handshake job is refused.
    await browser.agent('open', { url: `${shake}/jobs/7001` }, byAssistant);
    const shakeApi = await post('handshake', {});
    const shakeJob = (await shakeApi.json()).job;
    const shakeAdd = await browser.extract();
    steps.handshakeHere = shakeApi.status === 200 && shakeJob.here === true && shakeJob.company === 'Larkspur Robotics' && shakeJob.handshake.complete && shakeWhole(shakeJob)
      && (await pageAt(`${shake}/jobs/7001`).executeJavaScript("document.getElementById('fold').getAttribute('aria-label')")).startsWith('Show less (')
      && shakeAdd.title === 'Data Analyst Intern, Summer 2027' && shakeAdd.company === 'Larkspur Robotics' && shakeAdd.structured && shakeWhole(shakeAdd) && shakeAdd.url === `${shake}/jobs/7001`
      && (await post('handshake', { url: `${base}/jobs/long` })).status === 409;
    // 申请账单: an application the stand-in assistant works on (no model: see smokeAssistantEngines) ends with its token
    // bill in the usage folder: one row in applications.csv, and its run's folder with both files.
    const { posting: billPosting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
    const billJob = service.repo.upsertPosting(billPosting({ site: 'manual', externalId: 'smoke-bill', title: 'Bill Analyst', company: 'Northwind Bill', jobUrl: `${base}/jobs/9`, description: 'A job for the token bill.' }));
    const billRun = service.assistant.startApplication(billJob.id).conversation;
    const billOver = await until(() => billRun.run?.state === 'done', 15000);
    const billDir = path.join(dataDir, 'usage');
    const billRows = fs.existsSync(path.join(billDir, 'applications.csv')) ? fs.readFileSync(path.join(billDir, 'applications.csv'), 'utf8').split('\r\n').filter(Boolean) : [];
    const billFolders = fs.existsSync(path.join(billDir, 'runs')) ? fs.readdirSync(path.join(billDir, 'runs')) : [];
    steps.billWritten = billOver && billRows.length === 2 && billRows[0].startsWith('\uFEFFrun_id,started_at,') && billRows[1].includes(',Northwind Bill,Bill Analyst,')
      && billFolders.length === 1 && billFolders[0].includes('_Northwind Bill_') && ['steps.csv', 'tools.csv'].every(name => fs.existsSync(path.join(billDir, 'runs', billFolders[0], name)))
      && Boolean(billRun.turns.at(-1)?.bill);
    // An application acts only in a window that is drawn: minimized, then hidden, the Dayjob window is brought back
    // (without the keyboard) before the application's click, and the click lands. (A window with no window manager,
    // as in the cloud's, may not minimize at all: runWindowMinimized says whether it did.)
    steps.runWindowBack = await (async () => {
      const windowRun = { by: 'assistant', run: { key: 'run-window', own: true, job: 'Window Co · Analyst' } };
      await browser.agent('open', { url: `${base}/pop/press` }, windowRun);
      const pressRef = (await browser.agent('read', {}, windowRun)).elements.find(item => item.name === 'Press me')?.ref;
      const seen = {};
      for (const [how, put] of [['minimized', () => window.minimize()], ['hidden', () => window.hide()]]) {
        put();
        const away = await until(() => (how === 'minimized' ? window.isMinimized() : !window.isVisible()), 1500);
        if (how === 'minimized') steps.runWindowMinimized = away ? 'minimized' : 'did not minimize here';
        await browser.agent('click', { ref: pressRef }, windowRun);
        const height = await pageAt(`${base}/pop/press`).executeJavaScript('window.innerHeight');
        seen[how] = window.isVisible() && !window.isMinimized() && height > 0;
      }
      const presses = await pageAt(`${base}/pop/press`).executeJavaScript('window.presses || 0');
      browser.endRun('run-window', { close: true });
      return (seen.minimized && seen.hidden && presses === 2) || JSON.stringify({ seen, presses });
    })().catch(error => String(error.message || error));
    // With the bring-back turned off, the hidden window's application ends at its first action that needs the page,
    // as window (未完成) before any model tool can act on it.
    steps.runWindowNone = await (async () => {
      const windowJob = service.repo.upsertPosting(billPosting({ site: 'manual', externalId: 'smoke-window', title: 'Window Analyst', company: 'Window Co', jobUrl: `${base}/pop/press`, description: 'A job for the window steps.' }));
      browser.setBringBack(false);
      window.hide();
      smokeWindowSeen.splice(0);
      const windowConversation = service.assistant.startApplication(windowJob.id).conversation;
      const over = await until(() => windowConversation.run?.state === 'done', 15000);
      browser.setBringBack(true);
      window.showInactive();
      const { run } = windowConversation;
      const calls = smokeWindowSeen.map(item => `${item.name}:${item.ok}`);
      const ended = over && run.outcome === 'window' && /Dayjob 的窗口没有显示/.test(run.reason) && /window is not shown/.test(run.reason)
        && calls.length === 0 && run.used.steps === 0 && windowConversation.turns.at(-1)?.endReason?.outcome === 'window'
        && !windowConversation.turns.at(-1)?.stopped;
      await fetch(`${origin}/api/assistant/runs/${windowConversation.id}`, { method: 'DELETE', body: '{}', headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
      return ended || JSON.stringify({ over, outcome: run?.outcome, reason: run?.reason, calls });
    })().catch(error => String(error.message || error));

    // 跑腿: the stand-in for the conversation's model writes a plan, a stand-in helper carries it out in the Dayjob
    // browser (no model anywhere), and Dayjob checks the form itself and goes on to the next page. Lists of 250:
    // the planned value is chosen as written, one that is not an option ("United") is refused with the closest.
    const planChat = async message => {
      const answer = await fetch(`${origin}/api/assistant/chat`, { method: 'POST', body: JSON.stringify({ text: message }), headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
      const lines = (await answer.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      return { reply: lines.at(-1)?.conversation?.turns?.at(-1) || null, seen: smokePlanSeen.calls.at(-1) || null };
    };
    const planRefs = async () => Object.fromEntries((await browser.agent('read', {}, byAssistant)).elements.map(item => [item.name, item.ref]));
    await call('open', { url: `${base}/plan-form?step=1` });
    const planOne = await planRefs();
    const planFirst = { fields: [{ label: 'First name', ref: planOne['First name'], value: 'Mei' }, { label: 'Country of residence', ref: planOne['Country of residence'], value: 'United States' },
      { label: 'Home country', ref: planOne['Home country'], value: 'United States' }, { label: 'I agree to the terms', ref: planOne['I agree to the terms'], checked: true }], next: { text: 'Next' } };
    const planWent = await planChat(`smoke-call browser_fill_plan ${JSON.stringify(planFirst)}`);
    const planHelperSteps = (planWent.reply?.steps || []).filter(item => item.kind === 'helper');
    steps.planFilled = planWent.seen?.name === 'browser_fill_plan' && planWent.seen.value.check === 'all 4 match' && planWent.seen.value.helper?.[0]?.ended === 'done'
      && planWent.seen.value.helper[0].model === 'claude-haiku-5-5' && planWent.seen.value.next?.clicked === 'Next' && /step=2$/.test(planWent.seen.value.next.page?.url || '')
      && planHelperSteps.length === 2 && planHelperSteps.every(item => item.model === 'claude-haiku-5-5') || JSON.stringify({ seen: planWent.seen, steps: planWent.reply?.steps });
    // The second page: all match, then the page changes a value and the check says only that.
    const planTwo = await planRefs();
    const planSecond = { fields: [{ label: 'City', ref: planTwo.City, value: 'Oakland' }, { label: 'Citizenship', ref: planTwo.Citizenship, value: 'United States' },
      { label: 'Nationality', ref: planTwo.Nationality, value: 'Korea, Republic of' }] };
    const planAll = (await planChat(`smoke-call browser_fill_plan ${JSON.stringify(planSecond)}`)).seen;
    await pageAt(`${base}/plan-form?step=2`).executeJavaScript("(() => { const city = document.getElementById('city'); city.value = 'Pinehaven'; city.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    const planOff = (await planChat(`smoke-call browser_check_plan ${JSON.stringify(planSecond)}`)).seen;
    steps.planCheck = planAll?.value?.check === 'all 3 match' && planOff?.value?.check === '2 of 3 match' && planOff.value.differ?.length === 1
      && planOff.value.differ[0].label === 'City' && planOff.value.differ[0].planned === 'Oakland' && planOff.value.differ[0].actual === 'Pinehaven' || JSON.stringify({ planAll, planOff });
    // "United" is no option of either list: the helper is refused with the closest ones, leaves it, and the check says so.
    const planOptions = (await planChat(`smoke-call browser_options ${JSON.stringify({ refs: [planTwo.Citizenship], wanted: 'United' })}`)).seen;
    const planVague = { fields: [{ label: 'Citizenship', ref: planTwo.Citizenship, value: 'United' }, { label: 'Nationality', ref: planTwo.Nationality, value: 'United' }] };
    const planNot = (await planChat(`smoke-call browser_fill_plan ${JSON.stringify(planVague)}`)).seen;
    const planRefused = smokePlanSeen.helper.at(-1)?.entries || [];
    steps.planLongList = [250, 251].includes(planOptions?.value?.dropdowns?.[0]?.of) && (planOptions.value.dropdowns[0].closest || []).slice(0, 4).sort().join('|') === 'United Arab Emirates|United Kingdom|United States|United States Minor Outlying Islands'
      && planRefused.length === 2 && planRefused.every(entry => /Closest to “United” \(of 25[01]\): .*United States/.test(entry.error || ''))
      && planNot?.value?.helper?.[0]?.ended === 'left' && planNot.value.helper[0].left?.length === 2
      && (planNot.value.differ || []).map(item => `${item.label}:${item.planned}`).sort().join('|') === 'Citizenship:United|Nationality:United'
      && (await pageAt(`${base}/plan-form?step=2`).executeJavaScript("document.getElementById('citizen').value")) === 'United States'
      || JSON.stringify({ planOptions: planOptions?.value, planRefused, planNot: planNot?.value });
    // 看页面: a picture for the conversation's model, with the password and the card number painted over, and the
    // page as it was afterwards.
    const planPage = pageAt(`${base}/plan-form?step=2`);
    await planPage.executeJavaScript("document.getElementById('pw').value = 'Hunter-two-secret'; document.getElementById('card').value = '4111 1111 1111 1111'; true");
    const planPwStyle = () => planPage.executeJavaScript("String(document.getElementById('pw').getAttribute('style'))");
    const planPwBefore = await planPwStyle();
    const planLook = (await planChat('smoke-call browser_look {}')).seen;
    const planBoxes = await planPage.executeJavaScript("(() => { const box = id => { const rect = document.getElementById(id).getBoundingClientRect(); return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }; }; return { width: innerWidth, pw: box('pw'), card: box('card'), city: box('city') }; })()");
    let planPainted = 'no picture';
    if (planLook?.image?.data) {
      const shot = nativeImage.createFromBuffer(Buffer.from(planLook.image.data, 'base64'));
      fs.writeFileSync(smokeOutput.replace(/\.json$/i, '') + '-look.jpg', Buffer.from(planLook.image.data, 'base64'));
      const { width: shotWidth, height: shotHeight } = shot.getSize();
      const bits = shot.toBitmap();
      const scale = shotWidth / planBoxes.width;
      // How much of a box's inside is the paint's grey (BGRA, JPEG: a little off either way).
      const grey = box => {
        let all = 0;
        let paint = 0;
        for (let y = Math.ceil((box.y + 5) * scale); y < Math.floor((box.y + box.height - 5) * scale) && y < shotHeight; y += 1) {
          for (let x = Math.ceil((box.x + 5) * scale); x < Math.floor((box.x + box.width - 5) * scale) && x < shotWidth; x += 1) {
            const at = (y * shotWidth + x) * 4;
            all += 1;
            if (Math.abs(bits[at + 2] - 0x8a) < 28 && Math.abs(bits[at + 1] - 0x8f) < 28 && Math.abs(bits[at] - 0x98) < 28) paint += 1;
          }
        }
        return all ? paint / all : 0;
      };
      planPainted = { pw: grey(planBoxes.pw), card: grey(planBoxes.card), city: grey(planBoxes.city), size: planLook.image.data.length, shotWidth, shotHeight };
    }
    const planAfterLook = await planPage.executeJavaScript("document.getElementById('card').value + '|' + document.getElementById('card').getAttribute('style') + '|' + document.querySelectorAll('[data-dayjob-veil]').length");
    steps.planPicture = typeof planPainted === 'object' && planPainted.pw > 0.9 && planPainted.card > 0.9 && planPainted.city < 0.5 && planPainted.shotWidth * planPainted.shotHeight <= 1100000
      && planLook.value.note === 'The picture of the page is attached.' && !JSON.stringify(planLook.value).includes(planLook.image.data.slice(0, 40))
      && planAfterLook === '4111 1111 1111 1111|width:260px;height:40px;font-size:26px|0' && [planPwBefore, planPwBefore === 'null' ? '' : planPwBefore].includes(await planPwStyle()) || JSON.stringify({ planPainted, planAfterLook, planPwBefore, planPwAfter: await planPwStyle() });
    // 浏览器的位置: the browser is a page of its own. Until its key is chosen another page is on show and it works
    // unseen; chosen, it has the whole page. Only 切出 in its bar puts it at the side, beside the page (going to
    // another page leaves it there), and 收回 takes it back.
    const wideKey = key => window.webContents.executeJavaScript(`document.querySelector('.pkey[data-view=${key}]').click(); true`);
    const wideDock = to => window.webContents.executeJavaScript(`(() => { const button = document.querySelector('[data-dock=${to}]'); if (button) button.click(); return Boolean(button); })()`);
    const widePlace = () => window.webContents.executeJavaScript(`(() => {
      const across = name => { const node = document.querySelector(name); return node && getComputedStyle(node).display !== 'none' ? Math.round(node.getBoundingClientRect().width) : 0; };
      return { page: across('.main-view'), pane: across('.browser-pane'), main: across('.main'), dock: [...document.querySelectorAll('[data-dock]')].map(item => item.dataset.dock).join() };
    })()`);
    const wideStands = test => until(async () => { const place = await widePlace(); return test(place, browser.view()); }, 5000);
    const wideWhole = (place, view) => place.page === 0 && place.pane > place.main - 40 && view.shown && !view.tucked;
    const wideAtLaunch = browser.view();
    const widePlaceAtLaunch = await widePlace();
    steps.pageAtLaunch = wideAtLaunch.tucked === true && wideAtLaunch.shown === false && widePlaceAtLaunch.pane === 0 && widePlaceAtLaunch.page > 0
      || JSON.stringify({ wideAtLaunch, widePlaceAtLaunch });
    await wideKey('browser');
    const wideChosen = await wideStands((place, view) => wideWhole(place, view) && place.dock === 'side');
    await wideDock('side');
    const wideAside = (place, view) => place.page >= 300 && place.pane >= 420 && place.page + place.pane <= place.main && view.shown && !view.tucked;
    const wideAtSide = await wideStands((place, view) => wideAside(place, view) && place.dock === 'page');
    await wideKey('saved');
    await new Promise(resolve => setTimeout(resolve, 300));
    const wideStays = await wideStands(wideAside);
    await wideDock('page');
    const wideTaken = await wideStands((place, view) => wideWhole(place, view) && place.dock === 'side');
    // The assistant asked for the whole page there: the browser gives it up like any page, and comes forward again
    // with its key, the chat then at its side.
    const wideForm = nth => window.webContents.executeJavaScript(`document.querySelector('.assistant-card-forms button:nth-child(${nth})').click(); true`);
    const wideChat = () => window.webContents.executeJavaScript("(document.querySelector('.assistant-pane') || {}).className || ''");
    await wideForm(2);
    const wideChatFull = await until(async () => /\bfull\b/.test(await wideChat()) && browser.view().tucked === true, 5000);
    await wideKey('browser');
    const wideChatSide = await wideStands((place, view) => place.page === 0 && place.pane >= 300 && view.shown && !view.tucked)
      && await until(async () => { const chat = await wideChat(); return Boolean(chat) && !/\bfull\b/.test(chat); }, 5000);
    await wideForm(1);
    const wideChatGone = await until(async () => !(await wideChat()), 5000) && await wideStands(wideWhole);
    await wideKey('home');
    const wideAway = await wideStands((place, view) => place.pane === 0 && place.page > 0 && view.tucked === true);
    steps.pageDocks = wideChosen && wideAtSide && wideStays && wideTaken && wideChatFull && wideChatSide && wideChatGone && wideAway
      || JSON.stringify({ wideChosen, wideAtSide, wideStays, wideTaken, wideChatFull, wideChatSide, wideChatGone, wideAway, chat: await wideChat(), place: await widePlace(), view: browser.view() });
    // 网页宽度: pages are laid out 1280 wide and shown smaller in a narrower place, on another site too and in a tab
    // at work unseen; the mouse and a point of a picture still land.
    browser.setBounds({ x: 300, y: 120, width: 640, height: 600 });
    const wideInner = start => until(async () => (await pageAt(start)?.executeJavaScript('innerWidth').catch(() => 0)) === 1280, 4000);
    await browser.agent('open', { url: `${base}/wide` }, byAssistant);
    steps.wideLaidOut = browser.view().zoom === 0.5 && await wideInner(`${base}/wide`) || JSON.stringify(browser.view());
    const wideOther = `http://localhost:${site.address().port}`;
    await browser.agent('open', { url: `${wideOther}/wide?other=1` }, byAssistant);
    steps.wideOtherSite = await wideInner(`${wideOther}/wide?other=1`);
    const wideRead = await browser.agent('read', {}, byAssistant);
    const wideRef = name => wideRead.elements.find(item => item.name === name).ref;
    const wideFar = await browser.agent('click', { ref: wideRef('Far right') }, byAssistant);
    const wideLow = await browser.agent('click', { ref: wideRef('Down low') }, byAssistant);
    const wideSaid = () => pageAt(`${wideOther}/wide?other=1`).executeJavaScript("document.getElementById('said').textContent");
    steps.wideClicks = wideFar.clicked.name === 'Far right' && wideLow.clicked.name === 'Down low' && (await wideSaid()) === 'far;low;' || await wideSaid();
    const wideShot = await call('screenshot');
    const wideBox = await pageAt(`${wideOther}/wide?other=1`).executeJavaScript("(() => { const box = document.getElementById('far').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2, width: innerWidth }; })()");
    const widePoint = await call('click', { x: Math.round(wideBox.x * wideShot.width / wideBox.width), y: Math.round(wideBox.y * wideShot.width / wideBox.width) });
    steps.widePicture = wideBox.x > 640 && wideShot.width <= 640 && widePoint.clicked.name === 'Far right' && (await wideSaid()) === 'far;low;far;' || `${wideShot.width} ${JSON.stringify(wideBox)}`;
    const wideRun = { by: 'assistant', run: { key: 'run-wide', own: true, job: 'Northwind · Analyst' } };
    const wideRunOpen = await browser.agent('open', { url: `${wideOther}/wide?run=1` }, wideRun);
    steps.wideUnseen = wideRunOpen.page.id !== browser.state().activeId && await wideInner(`${wideOther}/wide?run=1`);
    browser.endRun('run-wide', { close: true });
    // Put at the side, then the window made too small for the page and the browser side by side: they share one
    // place again. The page is on show and the browser's key keeps count of its pages; the key shows the browser
    // there, another key the page. With room again the browser is back at the side.
    const [wideWidth, wideHeight] = window.getContentSize();
    await wideKey('browser');
    await wideStands(wideWhole);
    await wideDock('side');
    const wideSideFirst = await wideStands(wideAside);
    window.setContentSize(980, wideHeight);
    const wideTucked = await until(() => browser.view().tucked === true, 5000);
    const wideCount = await window.webContents.executeJavaScript("(document.querySelector('.pkey[data-view=browser] em') || {}).textContent || ''");
    await wideKey('browser');
    // Shown in the place the page had, at rest: the frame's width. (On main this step once passed on the first
    // width the page was told, with the browser's own helper as it stood before the fold was decided; at rest the
    // page there is narrower than that.)
    const wideShownNarrow = await until(() => { const now = browser.view(); return now.tucked === false && now.shown; }, 5000)
      && await new Promise(resolve => setTimeout(resolve, 300)).then(async () => Math.abs(browser.view().width - await window.webContents.executeJavaScript("Math.round(document.querySelector('.browser-frame').getBoundingClientRect().width)")) <= 1)
      && (await widePlace()).dock === '';
    const wideInNarrow = await wideInner(`${wideOther}/wide?other=1`);
    await wideKey('home');
    const wideBack = await until(() => browser.view().tucked === true, 5000);
    window.setContentSize(wideWidth, wideHeight);
    const wideRoom = await wideStands(wideAside);
    await wideDock('page');
    const wideEnd = await wideStands(wideWhole);
    await wideKey('home');
    steps.wideNarrow = wideSideFirst && wideTucked && Number(wideCount) > 0 && wideShownNarrow && wideInNarrow && wideBack && wideRoom && wideEnd
      || JSON.stringify({ wideSideFirst, wideTucked, wideCount, wideShownNarrow, wideInNarrow, wideBack, wideRoom, wideEnd, place: await widePlace(), view: browser.view() });
    // 助手的位置: the side chat has room of its own. In a window with room beside it on the screen, opening the chat
    // makes the window wider by the chat's width while the page keeps its own, and closing it takes the window back;
    // at the screen's right edge the window moves left to make the room and moves back after. In a window as wide as
    // the screen nothing moves: the chat opens inside it and the page gives way. The window is made small first, so
    // that there is room for the chat on whatever screen this runs on.
    const roomArea = screen.getDisplayMatching(roomBounds(window)).workArea;
    const roomBefore = roomBounds(window);
    const roomHeight = Math.min(roomBefore.height, roomArea.height);
    const roomLook = () => window.webContents.executeJavaScript(`(() => {
      const across = name => { const node = document.querySelector(name); return node && getComputedStyle(node).display !== 'none' ? Math.round(node.getBoundingClientRect().width) : 0; };
      const slot = document.querySelector('.assistant-slot');
      return { inner: innerWidth, page: across('.main-view'), slot: slot ? Math.round(slot.getBoundingClientRect().width) : -1, how: slot ? slot.className : '', chat: across('.assistant-pane') };
    })()`);
    const roomSeen = test => until(async () => test(await roomLook(), roomBounds(window)), 5000);
    const roomPut = async bounds => {
      placeRoom(window, { y: roomArea.y, height: roomHeight, ...bounds });
      await roomSeen((now, at) => now.slot === -1 && at.width === bounds.width && at.x === bounds.x);
      await new Promise(resolve => setTimeout(resolve, 300));
      return roomLook();
    };
    const ROOM = 368, SMALL = 600;
    window.setMinimumSize(480, 400);
    const roomSmall = await roomPut({ x: roomArea.x, width: SMALL });
    await wideForm(1);
    const roomGrew = await roomSeen((now, at) => / on grow/.test(now.how) && now.inner === roomSmall.inner + ROOM && now.page === roomSmall.page && now.chat === 360 && at.width === SMALL + ROOM && at.x === roomArea.x)
      && assistantRoom.state()?.state === 'open';
    await wideForm(1);
    const roomGaveBack = await roomSeen((now, at) => now.slot === -1 && now.inner === roomSmall.inner && now.page === roomSmall.page && at.width === SMALL && at.x === roomArea.x) && assistantRoom.state() === null;
    steps.roomGrows = roomGrew && roomGaveBack || JSON.stringify({ roomGrew, roomGaveBack, roomSmall, now: await roomLook(), at: roomBounds(window), area: roomArea, room: assistantRoom.state() });
    const roomEdge = roomArea.x + roomArea.width - SMALL;
    const roomAtEdge = await roomPut({ x: roomEdge, width: SMALL });
    await wideForm(1);
    const roomMoved = await roomSeen((now, at) => / on grow/.test(now.how) && now.page === roomAtEdge.page && at.width === SMALL + ROOM && at.x === roomEdge - ROOM);
    await wideForm(1);
    const roomMovedBack = await roomSeen((now, at) => now.slot === -1 && now.page === roomAtEdge.page && at.width === SMALL && at.x === roomEdge);
    steps.roomShifts = roomMoved && roomMovedBack || JSON.stringify({ roomMoved, roomMovedBack, roomAtEdge, now: await roomLook(), at: roomBounds(window), area: roomArea, room: assistantRoom.state() });
    const roomFull = await roomPut({ x: roomArea.x, width: roomArea.width });
    await wideForm(1);
    const roomOpenedInside = await roomSeen((now, at) => / on inside/.test(now.how) && now.inner === roomFull.inner && now.page === roomFull.page - ROOM && now.chat === 360 && at.width === roomArea.width) && assistantRoom.state() === null;
    await wideForm(1);
    const roomClosedInside = await roomSeen((now, at) => now.slot === -1 && now.page === roomFull.page && at.width === roomArea.width);
    steps.roomInside = roomOpenedInside && roomClosedInside || JSON.stringify({ roomOpenedInside, roomClosedInside, roomFull, now: await roomLook(), at: roomBounds(window), area: roomArea, room: assistantRoom.state() });
    // 助手开关时网页不变形: what the browser's page is told while the chat opens and closes, as the native view hears
    // it (browser.traced). With the window grown for the chat, the page keeps its size and zoom (a tab at work unseen
    // too), and a browser at the side moves with the window's edge, one way only and in step with it; with the chat
    // opening inside the window, the page never takes a size and goes back from it. The chat's card is the same node
    // until it is gone, and an ordinary page keeps its width on every frame.
    const steadyRun = code => window.webContents.executeJavaScript(code);
    const steadyZoom = width => Math.round(Math.max(0.25, Math.min(1, width / 1280)) * 1000) / 1000;
    const steadyOpen = () => roomSeen(now => / on /.test(now.how));
    const steadyShut = () => roomSeen(now => now.slot === -1);
    const steadyHalf = async open => { await wideForm(1); await (open ? steadyOpen() : steadyShut()); await new Promise(resolve => setTimeout(resolve, 150)); return browser.traced(); };
    const steadyActive = () => browser.state().activeId;
    const steadyWidth = Math.min(1100, roomArea.width - ROOM);
    // The chat's card marked before the click that closes it: the same node until it is gone.
    const steadyMark = () => steadyRun("(() => { const pane = document.querySelector('.assistant-pane'); window.__steadyPane = pane; window.__steadySame = Boolean(pane); const watch = new MutationObserver(() => { const now = document.querySelector('.assistant-pane'); if (now && now !== pane) window.__steadySame = false; }); watch.observe(document.body, { subtree: true, childList: true }); window.__steadyWatch = watch; return true; })()");
    const steadySame = () => steadyRun('(() => { window.__steadyWatch?.disconnect(); return window.__steadySame === true; })()');
    await roomPut({ x: roomArea.x, width: steadyWidth });
    await wideKey('browser');
    await wideStands(wideWhole);
    // R1, R7: the browser as a page; a tab at work for an application, unseen.
    await browser.agent('open', { url: `${base}/wide?steady=1` }, { by: 'assistant', run: { key: 'run-steady', own: true, job: 'Northwind · Analyst' } });
    await new Promise(resolve => setTimeout(resolve, 300));
    browser.traced();
    const steadyStart = browser.view();
    const steadyPageLog = [];
    let steadyPaneKept = true;
    for (let round = 0; round < 3; round += 1) {
      steadyPageLog.push(...await steadyHalf(true));
      await steadyMark();
      steadyPageLog.push(...await steadyHalf(false));
      steadyPaneKept = steadyPaneKept && await steadySame();
    }
    const steadyChanged = steadyPageLog.filter(item => item.tab && (item.width !== steadyStart.width || item.height !== steadyStart.height || item.zoom !== steadyZoom(steadyStart.width)));
    steps.roomPageSteady = steadyStart.shown && steadyChanged.length === 0 && steadyPaneKept || JSON.stringify({ steadyStart, steadyPaneKept, changed: steadyChanged.slice(0, 12) });
    browser.endRun('run-steady', { close: true });
    // R6: the same with motion reduced.
    const steadyDebug = window.webContents.debugger;
    steadyDebug.attach('1.3');
    await steadyDebug.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    browser.traced();
    const steadyStill = [...await steadyHalf(true), ...await steadyHalf(false)].filter(item => item.tab && (item.width !== steadyStart.width || item.zoom !== steadyZoom(steadyStart.width)));
    await steadyDebug.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    steadyDebug.detach();
    steps.roomStillSteady = steadyStill.length === 0 || JSON.stringify(steadyStill.slice(0, 12));
    // R2: the browser at the side, at the window's edge. The browser goes to the side only in a window 1000 wide,
    // and the window must have room to grow beside it: the room is shown a screen wide enough for that.
    roomScreen = { ...roomArea, width: Math.max(roomArea.width, 1100 + ROOM) };
    await roomPut({ x: roomArea.x, width: 1100 });
    await wideDock('side');
    const steadyDocked = await wideStands(wideAside) && (await widePlace()).dock === 'page';
    await new Promise(resolve => setTimeout(resolve, 300));
    browser.traced();
    const steadySide = [];
    for (let round = 0; round < 3; round += 1) {
      for (const open of [true, false]) {
        const from = browser.view();
        const log = (await steadyHalf(open)).filter(item => item.tab === steadyActive() && item.visible);
        const xs = log.map(item => item.x);
        const oneWay = xs.every((x, index) => index === 0 || (open ? x >= xs[index - 1] : x <= xs[index - 1]));
        const first = log[0];
        const inStep = log.every(item => Math.abs((item.x - first.x) - (item.inner - first.inner)) <= 2);
        const sameSize = log.every(item => item.width === from.width && item.zoom === steadyZoom(from.width));
        if (!(log.length && oneWay && inStep && sameSize)) steadySide.push({ round, open, oneWay, inStep, sameSize, log: log.slice(0, 40).map(item => [item.x, item.width, item.inner]) });
      }
    }
    steps.roomSideSteady = steadyDocked && steadySide.length === 0 || JSON.stringify({ steadyDocked, steadySide: steadySide.slice(0, 2) });
    await wideDock('page');
    await wideStands(wideWhole);
    roomScreen = null;
    // R3, R4: the chat opening inside a window as wide as the screen: on this machine's screen, and on one where the
    // chat takes the browser's body across TIGHT_BODY (BrowserView.jsx) at the end of its slide, so the browser's own
    // helper folds and unfolds as the chat comes and goes (what the build machine's screen does). Each slide gives the page one size
    // and one zoom, the one the frame has at rest; the chat's card is the same node until it is gone.
    const steadyFrame = () => steadyRun("(() => { const node = document.querySelector('.browser-frame'); return node ? Math.round(node.getBoundingClientRect().width) : 0; })()");
    const steadyInside = [];
    let steadyInsideKept = true;
    const steadyBody = () => steadyRun("(() => { const node = document.querySelector('.browser-body'); return node ? Math.round(node.getBoundingClientRect().width) : 0; })()");
    // A window just so wide that the chat inside it leaves the body 4 px under TIGHT_BODY (540): the body crosses it
    // at the very end of the slide, as on the build machine's screen.
    await roomPut({ x: roomArea.x, width: 1024 });
    const steadyCross = 1024 + (540 - 4 + ROOM) - await steadyBody();
    for (const screenWidth of [roomArea.width, steadyCross]) {
      roomScreen = { ...roomArea, width: screenWidth };
      await roomPut({ x: roomArea.x, width: screenWidth });
      await new Promise(resolve => setTimeout(resolve, 300));
      browser.traced();
      for (let round = 0; round < 3; round += 1) {
        for (const open of [true, false]) {
          if (!open) await steadyMark();
          const log = (await steadyHalf(open)).filter(item => item.tab === steadyActive() && item.visible);
          if (!open) steadyInsideKept = steadyInsideKept && await steadySame();
          const widths = log.map(item => item.width);
          const sizes = new Set(widths).size, zooms = new Set(log.map(item => item.zoom)).size;
          const rest = await steadyFrame();
          const atRest = log.length > 0 && Math.abs(log.at(-1).width - rest) <= 1;
          // On the narrow screen the case is only what it claims if the helper did fold and unfold.
          const folded = await steadyRun("Boolean(document.querySelector('.browser-assist.collapsed'))");
          const crossed = screenWidth !== steadyCross || folded === open;
          if (sizes !== 1 || zooms !== 1 || !atRest || !crossed) steadyInside.push({ screenWidth, round, open, sizes, zooms, rest, folded, widths: widths.slice(0, 30) });
        }
      }
    }
    roomScreen = null;
    steps.roomInsideSteady = steadyInside.length === 0 && steadyInsideKept || JSON.stringify({ steadyInsideKept, steadyInside: steadyInside.slice(0, 3) });
    // Coming to the browser page from another page: the page is told one size and one zoom, the frame's at rest
    // (the browser's own helper was folded one tick late, so the page was told it as a rail first).
    await roomPut({ x: roomArea.x, width: Math.min(1440, roomArea.width) });
    const steadyArrive = [];
    for (let round = 0; round < 3; round += 1) {
      await wideKey('home');
      await until(() => browser.view().tucked === true, 5000);
      await new Promise(resolve => setTimeout(resolve, 200));
      browser.traced();
      await wideKey('browser');
      await wideStands(wideWhole);
      await new Promise(resolve => setTimeout(resolve, 300));
      const log = browser.traced().filter(item => item.tab === steadyActive() && item.visible);
      const rest = await steadyFrame();
      const widths = log.map(item => item.width);
      if (new Set(widths).size > 1 || new Set(log.map(item => item.zoom)).size > 1 || (log.length && Math.abs(log.at(-1).width - rest) > 1)) steadyArrive.push({ round, rest, widths: widths.slice(0, 12), zooms: log.map(item => item.zoom).slice(0, 12) });
    }
    steps.roomArriveSteady = steadyArrive.length === 0 || JSON.stringify(steadyArrive.slice(0, 2));
    // R5: an ordinary page keeps its width on every frame while the window grows for the chat.
    await roomPut({ x: roomArea.x, width: steadyWidth });
    await wideKey('home');
    await until(async () => (await widePlace()).page > 0, 5000);
    await steadyRun("(() => { window.__steadyWidths = []; const look = () => { const node = document.querySelector('.main-view'); if (node) window.__steadyWidths.push(Math.round(node.getBoundingClientRect().width)); window.__steadyFrame = requestAnimationFrame(look); }; look(); return true; })()");
    for (let round = 0; round < 3; round += 1) { await steadyHalf(true); await steadyHalf(false); }
    const steadyFrames = await steadyRun('(() => { cancelAnimationFrame(window.__steadyFrame); return window.__steadyWidths; })()');
    steps.roomPageFrames = steadyFrames.length > 20 && new Set(steadyFrames).size === 1 || JSON.stringify([...new Set(steadyFrames)]);
    window.setMinimumSize(MIN_WIDTH, 640);
    placeRoom(window, roomBefore);
    await roomSeen((now, at) => at.width === roomBefore.width || at.width === roomBounds(window).width);
    await new Promise(resolve => setTimeout(resolve, 300));
    // 停止 and 追加消息 in the window: the stop button is hit by a real click in every way the chat is laid out, ends the
    // reply within a second or two whatever it does, and the next message goes through; a message written while the
    // assistant works shows as waiting until it is read, the stop button still there beside it. Then the browser's
    // side of it: nothing more is done to a page once the reply is stopped, a card waiting for the user closes when
    // the reply stops or the user writes, and nothing is sent while a message waits unread.
    const run = code => window.webContents.executeJavaScript(code);
    // Where a thing is and whether a click there lands on it (what is on top there), as a hand would find it.
    const aim = selector => run(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return null; const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2, top = document.elementFromPoint(x, y);
      return { x, y, hit: Boolean(top && top.closest(${JSON.stringify(selector)})), top: top ? String(top.getAttribute('class') || top.tagName).slice(0, 60) : null }; })()`);
    // What the mouse-down landed on is read back from the page (landed), and where the thing was by then (after).
    const press = async selector => {
      await run(`window.__landed = null; window.addEventListener('pointerdown', event => { window.__landed = { hit: Boolean(event.target.closest(${JSON.stringify(selector)})), on: String(event.target.getAttribute('class') || event.target.tagName).slice(0, 60), x: event.clientX }; }, { capture: true, once: true }); true`);
      const spot = await aim(selector);
      if (!spot?.hit) return spot;
      const zoom = window.webContents.getZoomFactor();
      const x = Math.round(spot.x * zoom), y = Math.round(spot.y * zoom);
      window.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      window.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      window.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      let landed = null;
      for (let tries = 0; tries < 25 && !landed; tries += 1) { await new Promise(resolve => setTimeout(resolve, 20)); landed = await run('window.__landed'); }
      return { ...spot, landed, after: await aim(selector) };
    };
    const writeInChat = async text => {
      await run("document.querySelector('.asst-compose textarea').focus(); true");
      await window.webContents.insertText(text);
      for (const type of ['keyDown', 'char', 'keyUp']) window.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' });
    };
    const chatBusy = () => until(() => run("Boolean(document.querySelector('.asst-send.stop:not(:disabled)'))"), 5000);
    const lastReply = () => run("([...document.querySelectorAll('.asst-reply')].at(-1) || {}).textContent || ''");
    const stopEnded = () => until(async () => !(await run("Boolean(document.querySelector('.asst-send.stop'))")) && /已停止|Stopped/.test(await lastReply()), 2000);
    // The chat at rest in its place, done coming out (it opens in a third of a second, too soon for a hand to write
    // a message and reach for the stop button).
    const chatAtRest = () => until(() => run("Boolean(document.querySelector('.assistant-slot')) && !document.querySelector('.assistant-slot.in, .assistant-slot.pending')"), 3000);
    // One reply that waits for the stop, stopped by a click on the button.
    const stopHere = async (where, between = async () => {}) => {
      await writeInChat('smoke-wait');
      const busy = await chatBusy();
      await between();
      const spot = await press('.asst-send.stop');
      const ended = spot?.hit ? await stopEnded() : false;
      return busy && spot?.hit && ended || JSON.stringify({ where, busy, spot, ended, room: assistantRoom.state() });
    };
    await wideKey('home');
    await wideForm(1);
    await until(async () => Boolean(await wideChat()), 5000);
    await chatAtRest();
    const stopSide = await stopHere('side');
    await wideForm(2);
    await until(async () => /\bfull\b/.test(await wideChat()), 5000);
    const stopFull = await stopHere('full');
    await wideForm(1);
    await until(async () => { const chat = await wideChat(); return Boolean(chat) && !/\bfull\b/.test(chat); }, 5000);
    // Halfway through sliding in: the chat was put away and brought back while the reply runs.
    const stopSliding = await stopHere('sliding in', async () => { await wideForm(1); await until(async () => !(await wideChat()), 5000); await wideForm(1); await new Promise(resolve => setTimeout(resolve, 60)); });
    await new Promise(resolve => setTimeout(resolve, 500));
    await wideForm(1);
    await until(async () => !(await wideChat()), 5000);
    // In a small window that grows to the right for the chat.
    const stopRoom = await roomPut({ x: roomArea.x, width: SMALL });
    window.setMinimumSize(480, 400);
    await wideForm(1);
    await roomSeen(now => / on grow/.test(now.how));
    const stopGrown = await stopHere('grown window');
    // Halfway through sliding in while the window grows (the user's PC): the button moves with the window's edge.
    const stopGrowing = await stopHere('sliding in, window growing', async () => {
      await wideForm(1);
      await roomSeen(now => now.slot === -1 && now.inner === stopRoom.inner);
      await wideForm(1);
      await new Promise(resolve => setTimeout(resolve, 60));
    });
    await chatAtRest();
    await wideForm(1);
    await roomSeen(now => now.slot === -1 && now.inner === stopRoom.inner);
    window.setMinimumSize(MIN_WIDTH, 640);
    placeRoom(window, roomBefore);
    await new Promise(resolve => setTimeout(resolve, 300));
    // With the browser put at the side (切出) and the chat open as well.
    await wideKey('browser');
    await wideStands(wideWhole);
    await wideDock('side');
    await wideStands(wideAside);
    await wideForm(1);
    await until(async () => Boolean(await wideChat()), 5000);
    await chatAtRest();
    const stopBesideBrowser = await stopHere('browser at the side');
    steps.stopHits = [stopSide, stopFull, stopSliding, stopGrown, stopGrowing, stopBesideBrowser].every(item => item === true) || JSON.stringify({ stopSide, stopFull, stopSliding, stopGrown, stopGrowing, stopBesideBrowser });
    // A tool that is still at work (a page that takes six seconds to load): stopped, the reply ends within two
    // seconds and the next message is answered.
    await writeInChat(`smoke-slow ${base}/slow-page`);
    const slowBusy = await chatBusy() && await until(() => run("Boolean(document.querySelector('.asst-chip'))"), 3000);
    const slowFrom = Date.now();
    const slowSpot = await press('.asst-send.stop');
    const slowEnded = await stopEnded();
    const slowTook = Date.now() - slowFrom;
    await writeInChat('hello again');
    const slowNext = await until(async () => /The smoke run stops here/.test(await lastReply()) && !(await run("Boolean(document.querySelector('.asst-send.stop'))")), 5000);
    steps.stopMidTool = slowBusy && slowSpot?.hit && slowEnded && slowTook < 2000 && slowNext || JSON.stringify({ slowBusy, slowSpot, slowEnded, slowTook, slowNext, reply: await lastReply() });
    // 追加消息: written while it works, the message shows as waiting with the stop button still hit beside it; once
    // the assistant has read it, it stands in the reply.
    await writeInChat('smoke-listen');
    const sayBusy = await chatBusy();
    await writeInChat('only remote ones');
    const sayWaiting = await until(() => run("Boolean(document.querySelector('.asst-said-waiting'))"), 2000);
    const sayStopThere = await aim('.asst-send.stop');
    const sayRead = await until(async () => !(await run("Boolean(document.querySelector('.asst-said-waiting'))")) && await run("Boolean(document.querySelector('.asst-reply .asst-said-mid'))")
      && /Read: only remote ones/.test(await lastReply()), 6000);
    steps.sayWhileBusy = sayBusy && sayWaiting && sayStopThere?.hit && sayRead || JSON.stringify({ sayBusy, sayWaiting, sayStopThere, sayRead, reply: await lastReply() });
    await until(async () => !(await run("Boolean(document.querySelector('.asst-send.stop'))")), 5000);
    await wideForm(1);
    await until(async () => !(await wideChat()), 5000);
    await wideKey('browser');
    await wideDock('page');
    await wideStands(wideWhole);
    await wideKey('home');
    // The browser: a step under way finishes, but nothing more is done to the page after the stop.
    browser.setAutoSubmit(false);
    await call('open', { url: `${base}/jobs/7` });
    const haltRead = await call('read');
    const haltRef = name => haltRead.elements.find(item => item.name === name)?.ref;
    const haltPage = () => pageAt(`${base}/jobs/7`).executeJavaScript("[...document.querySelectorAll('input')].map(input => input.value).join('|') + '|' + location.pathname");
    const haltBefore = await haltPage();
    // The page is kept busy for a moment, so the step's first look at the field waits: the stop comes then, after the
    // step has begun and before anything is typed.
    const haltBusy = pageAt(`${base}/jobs/7`).executeJavaScript('for (const until = Date.now() + 700; Date.now() < until;); true');
    const halting = new AbortController();
    const haltTyping = browser.agent('type', { ref: haltRef('Full name'), text: 'Not after the stop' }, { by: 'assistant', signal: halting.signal }).then(() => 'typed', error => error.message);
    setTimeout(() => halting.abort(), 150);
    const haltSaid = await haltTyping;
    await haltBusy;
    await new Promise(resolve => setTimeout(resolve, 800));
    steps.stoppedPageStill = /stopped the reply/.test(haltSaid) && (await haltPage()) === haltBefore || JSON.stringify({ haltSaid, before: haltBefore, after: await haltPage() });
    // A card that waits for the user: stop dismisses it, while an edit leaves the same card pending;
    // and with a message unread nothing is sent, full takeover too.
    const cardStop = new AbortController();
    const cardStopped = browser.agent('click', { ref: haltRef('Submit application') }, { by: 'assistant', signal: cardStop.signal }).then(() => 'sent', error => error.message);
    const cardAsked = await until(() => Boolean(browser.state().approval), 5000);
    cardStop.abort();
    const cardStopSaid = await cardStopped;
    const cardGone = await until(() => !browser.state().approval, 2000);
    let cardWrite = null;
    const cardHeard = browser.agent('click', { ref: haltRef('Submit application') }, { by: 'assistant', heed: listener => { cardWrite = listener; return () => { cardWrite = null; }; }, unread: () => false })
      .then(result => result.pendingApproval, error => error.message);
    const cardAskedAgain = await until(() => Boolean(browser.state().approval) && Boolean(cardWrite), 5000);
    const beforeSay = browser.state().approval?.id;
    cardWrite?.('message');
    const cardHeardSaid = await cardHeard;
    const keptCard = browser.state().approval?.id === beforeSay;
    browser.answer(beforeSay, false);
    const cardUnread = await browser.agent('click', { ref: haltRef('Submit application') }, { by: 'assistant', takeover: true, unread: () => true }).then(() => 'sent', error => error.message);
    const cardStill = (await haltPage()).endsWith('/jobs/7');
    steps.cardClosesOnStop = cardAsked && /declined/.test(cardStopSaid) && cardGone || JSON.stringify({ cardAsked, cardStopSaid, cardGone });
    steps.cardStaysOnSay = cardAskedAgain && keptCard && cardHeardSaid === true && !browser.state().approval || JSON.stringify({ cardAskedAgain, cardHeardSaid });
    steps.unreadNotSent = /have not read it yet/.test(cardUnread) && cardStill || JSON.stringify({ cardUnread, cardStill });

    // 助手的状态, 一键恢复 and 工作已不在, with the stand-in engine ("State <Kind> Analyst" in smokeAssistantEngines) and
    // the site's /states pages: a job page that says it is gone ends as 工作已不在 (its posting closed, every tab of it
    // closed, the one on show too, and 撤销 opens the posting again); a page that answers 404 at open_application ends
    // there; the model's word on a live page, or with an empty tab, is 申请失败 and drops nothing; 恢复 goes on in the
    // same conversation and tab, reading first; 全部恢复; the five statuses in both languages; and the list at rest.
    {
      const { posting: statePosting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const wideKey = key => ui(`document.querySelector('.pkey[data-view=${key}]').click(); true`);
      const wideForm = nth => ui(`document.querySelector('.assistant-card-forms button:nth-child(${nth})').click(); true`);
      const wideChat = () => ui("(document.querySelector('.assistant-pane') || {}).className || ''");
      // The list in the pane asks the server again only while something it knows of is at work: a page that lists jobs
      // asks it at once.
      const relist = async () => { await wideKey('home'); await new Promise(resolve => setTimeout(resolve, 150)); await wideKey('saved'); };
      const statePost = async pathname => {
        const answer = await fetch(`${origin}${pathname}`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
        return { status: answer.status, body: await answer.json().catch(() => null) };
      };
      const stateRuns = async () => (await (await fetch(`${origin}/api/assistant/runs`)).json()).runs;
      // Takes an application off the list (the server wants every write as JSON).
      const dropRun = id => fetch(`${origin}/api/assistant/runs/${id}`, { method: 'DELETE', body: '{}', headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
      // The applications of the steps before that are over leave the list, so that it holds only these.
      for (const run of await stateRuns()) if (run.state === 'done') await dropRun(run.id);
      const ids = {};
      for (const [kind, page] of [['Resume', '/states/form?k=resume'], ['Closed', '/states/closed'], ['Live', '/states/live'], ['Blank', '/pop/opener'], ['Gone', '/posting/gone'],
        ['Fail', '/states/form?k=fail'], ['AllA', '/states/form?k=a'], ['AllB', '/states/form?k=b'], ['Wait', '/states/form?k=wait'], ['Live404', '/states/live404']]) {
        ids[kind] = service.repo.upsertPosting(statePosting({ site: 'manual', externalId: `smoke-state-${kind.toLowerCase()}`, title: `State ${kind} Analyst`, company: 'State Co',
          jobUrl: `${base}${page}`, description: 'A job for the state steps.' })).id;
      }
      browser.command('closeAll');
      smokeStates.seen.length = 0;
      smokeStates.opened.clear();
      const talks = {};
      const begin = kind => { talks[kind] = service.assistant.startApplication(ids[kind]).conversation; return talks[kind]; };
      const done = kinds => until(() => kinds.every(kind => talks[kind]?.run?.state === 'done'), 30000);
      const seenOf = kind => smokeStates.seen.filter(item => item.talk === talks[kind]?.id);
      const tabsAt = words => browser.state().tabs.filter(tab => tab.url.includes(words));

      // The closed page responds once its tab is on show, before any model call.
      for (const kind of ['Closed', 'Resume', 'Live', 'Blank', 'Gone', 'Fail', 'Live404']) begin(kind);
      let closedTab = null;
      await until(() => (closedTab = browser.state().runs.find(run => run.key === talks.Closed.id)?.tabId || null), 15000);
      if (closedTab) browser.command('switch', closedTab);
      const closedShown = browser.state().activeId === closedTab;
      smokeStates.open('closed');
      const allOver = await done(['Closed', 'Resume', 'Live', 'Blank', 'Gone', 'Fail', 'Live404']);
      const runs = Object.fromEntries((await stateRuns()).filter(run => Object.values(ids).includes(run.postingId)).map(run => [Object.keys(ids).find(kind => ids[kind] === run.postingId), run]));

      steps.runGoneDrops = await (async () => {
        const closed = runs.Closed;
        const gone = runs.Gone;
        const closedNow = Boolean(service.repo.getPosting(ids.Closed).closedAt) && Boolean(service.repo.getPosting(ids.Gone).closedAt);
        const tabsGone = !tabsAt('/states/closed').length && !tabsAt('/posting/gone').length && browser.state().activeId !== closedTab;
        // Both a withdrawal notice and a confirmed 404 finish before the engine gets a turn.
        const local = talks.Gone.turns.at(-1);
        const goneAtOnce = gone?.status === 'gone' && /answered 404/.test(gone.reason) && seenOf('Gone').length === 0 &&
          gone.steps === 0 && gone.tokens === 0 && !local.stopped && local.endReason?.outcome === 'gone';
        const undo = await statePost(`/api/assistant/runs/${closed?.id}/reopen`);
        const reopened = undo.status === 200 && service.repo.getPosting(ids.Closed).closedAt === null && undo.body.run.status === 'gone' && undo.body.run.dropped === false;
        return allOver && closedShown && !seenOf('Closed').length && closed?.steps === 0 && closed?.status === 'gone' && closed.dropped === true && /no longer available/.test(closed.reason) && closedNow && tabsGone && goneAtOnce && reopened
          || JSON.stringify({ allOver, closedShown, closed, gone, closedNow, tabsGone, goneAtOnce, undo: undo.status, tabs: browser.state().tabs.map(tab => tab.url) });
      })().catch(error => String(error.message || error));
      // The model says gone on a page that is still open: 申请失败, the posting stays open, its tab stays.
      steps.runGoneTwoKeys = (runs.Live?.status === 'failed' && /^(助手认为岗位已不在，Dayjob 没能确认：|The assistant thinks the job is gone; Dayjob could not confirm it: )/.test(runs.Live.reason)
        && service.repo.getPosting(ids.Live).closedAt === null && browser.state().tabs.filter(tab => tab.url.endsWith('/states/live')).length === 1) || JSON.stringify({ live: runs.Live, tabs: browser.state().tabs.map(tab => tab.url) });
      // A live page behind a 404 (an enabled way to apply on it): no sign at open, the model goes on, nothing dropped.
      steps.runLive404NotGone = (runs.Live404?.status === 'unfinished' && service.repo.getPosting(ids.Live404).closedAt === null && tabsAt('/states/live404').length === 1
        && seenOf('Live404').some(item => item.name === 'open_application' && item.value.status === 404 && !item.value.ended) && seenOf('Live404').some(item => item.name === 'browser_read'))
        || JSON.stringify({ live404: runs.Live404, seen: seenOf('Live404').map(item => [item.name, item.ok, item.value.status || '', item.value.ended || '']), tabs: browser.state().tabs.map(tab => tab.url) });
      // Off the list again, so that 全部恢复 below counts only its own two.
      await dropRun(talks.Live404.id);
      delete talks.Live404;
      // With a window the site left empty: no sign, so no gone.
      steps.runBlankNotGone = (runs.Blank?.status === 'failed' && service.repo.getPosting(ids.Blank).closedAt === null && seenOf('Blank').some(item => item.name === 'browser_click' && /left it empty/.test(item.value.emptyTab || '')))
        || JSON.stringify({ blank: runs.Blank, seen: seenOf('Blank').map(item => [item.name, item.ok, item.value.emptyTab || item.value.error || '']) });

      // 恢复, pressed in the list of the pane: the same conversation and tab, its first tool a read, and it ends sent.
      await relist();
      if (!(await wideChat())) await wideForm(1);
      await until(async () => Boolean(await wideChat()), 5000);
      const resumeButton = `.asst-runs li[data-status=unfinished] .run-resume`;
      const listed = await until(() => ui(`[...document.querySelectorAll('.asst-runs li[data-status=unfinished]')].some(item => item.textContent.includes('State Resume Analyst'))`), 8000);
      steps.runResume = await (async () => {
        const firstTab = seenOf('Resume').find(item => item.name === 'open_application')?.value.page?.id;
        const pressed = await ui(`(() => { const row = [...document.querySelectorAll('.asst-runs li[data-status=unfinished]')].find(item => item.textContent.includes('State Resume Analyst')); const button = row?.querySelector('.run-resume'); if (button) button.click(); return Boolean(button); })()`);
        const over = await until(() => talks.Resume.run.state === 'done' && talks.Resume.run.resumed === 1, 15000);
        const again = seenOf('Resume').filter(item => item.again);
        const sent = (await stateRuns()).find(run => run.id === talks.Resume.id);
        const application = service.repo.applicationForPosting(ids.Resume);
        if (application) service.repo.deleteApplication(application.id);
        return listed && pressed && over && again[0]?.name === 'browser_read' && again[0].value.page?.id === firstTab && sent?.status === 'sent' && Boolean(application)
          || JSON.stringify({ listed, pressed, over, firstTab, again: again.map(item => [item.name, item.ok, item.value.page?.id]), sent, button: resumeButton });
      })().catch(error => String(error.message || error));

      // 全部恢复 (2): both unfinished ones go on, each in its own conversation, and end unfinished again.
      for (const kind of ['AllA', 'AllB']) begin(kind);
      await done(['AllA', 'AllB']);
      await relist();
      steps.runResumeAll = await (async () => {
        const shown = await until(() => ui("/全部恢复 \\(2\\)|Resume all \\(2\\)/.test(document.querySelector('.asst-runs .run-resume-all')?.textContent || '')"), 8000);
        if (shown) await ui("document.querySelector('.asst-runs .run-resume-all').click(); true");
        const over = await until(() => ['AllA', 'AllB'].every(kind => talks[kind].run.resumed === 1 && talks[kind].run.state === 'done'), 15000);
        const reads = ['AllA', 'AllB'].map(kind => seenOf(kind).filter(item => item.again).map(item => item.name).join());
        return shown && over && reads.every(names => names === 'browser_read,report_application')
          && ['AllA', 'AllB'].every(kind => talks[kind].run.outcome === 'needs-user') || JSON.stringify({ shown, over, reads, top: await ui("document.querySelector('.asst-runs-top')?.textContent || ''"),
          runs: (await stateRuns()).map(run => [run.job.slice(-16), run.status, run.outcome]) });
      })().catch(error => String(error.message || error));

      // The five statuses, in both languages: Wait at work, AllA and AllB unfinished, Closed and Gone gone, Live, Blank
      // and Fail failed, Resume sent.
      begin('Wait');
      await until(() => talks.Wait.run.state === 'working', 5000);
      await relist();
      steps.runStatesShown = await (async () => {
        const rowWords = () => ui("JSON.stringify([...document.querySelectorAll('.asst-runs li[data-status]')].filter(item => item.textContent.includes('State ')).map(item => [item.dataset.status, item.querySelector('small').textContent]))");
        const want = { zh: { working: '工作中', unfinished: '未完成', gone: '工作已不在', failed: '申请失败', sent: '已投递' }, en: { working: 'Working', unfinished: 'Unfinished', gone: 'Job gone', failed: 'Failed', sent: 'Sent' } };
        const shows = lang => async () => {
          const rows = JSON.parse(await rowWords());
          const statuses = new Set(rows.map(([status]) => status));
          // An unfinished one says which after its status (AllA and AllB need the user).
          const needs = { zh: '未完成 · 需要你处理', en: 'Unfinished · Needs you' }[lang];
          return ['working', 'unfinished', 'gone', 'failed', 'sent'].every(status => statuses.has(status)) && rows.every(([status, small]) => small.startsWith(want[lang][status]))
            && rows.filter(([status]) => status === 'unfinished').every(([, small]) => small.startsWith(needs));
        };
        const startLang = await ui('document.documentElement.lang');
        const first = startLang === 'en' ? 'en' : 'zh';
        const one = await until(shows(first), 10000);
        const oneRows = await rowWords();
        // A zero-step closure must still explain itself in the chat, with an undo action.
        await ui("[...document.querySelectorAll('.asst-runs li[data-status=gone]')].find(row => row.textContent.includes('State Gone Analyst'))?.querySelector('.asst-run-open')?.click(); true");
        const explains = lang => async () => ui(`(() => {
          const box = document.querySelector('.asst-scroll');
          const text = box?.querySelector('.asst-note')?.textContent || '';
          return text.includes('404') && !/已停止|Stopped/i.test(text) &&
            [...box.querySelectorAll('button')].some(button => button.textContent.includes(${JSON.stringify(lang === 'zh' ? '撤销自动关闭' : 'Undo closing')}));
        })()`);
        const explanation = await until(explains(first), 6000);
        await ui("document.querySelector('.language-toggle').click(); true");
        const other = first === 'en' ? 'zh' : 'en';
        const two = await until(shows(other), 5000);
        const twoRows = await rowWords();
        const translated = await until(explains(other), 5000);
        await ui("document.querySelector('.language-toggle').click(); true");
        await until(() => ui(`document.documentElement.lang === ${JSON.stringify(startLang)}`), 5000);
        const head = await ui("document.querySelector('.asst-runs-head small')?.textContent || ''");
        return one && two && explanation && translated && /工作中|working/.test(head) && /未完成|unfinished/.test(head) || JSON.stringify({ one, oneRows, two, twoRows, explanation, translated, head });
      })().catch(error => String(error.message || error));

      // Left alone (nothing at work), nothing in the list moves: no endless animation, and no row shifts.
      await statePost(`/api/assistant/conversations/${talks.Wait.id}/stop`);
      await done(['Wait']);
      await until(() => ui("!document.querySelector('.asst-runs .asst-dots')"), 8000);
      steps.runStatesStill = await (async () => {
        const settleBy = Date.now() + 5000;
        const moving = "JSON.stringify(document.getAnimations().filter(item => item.playState === 'running' && document.querySelector('.asst-runs')?.contains(item.effect?.target)).map(item => [item.effect.target.getAttribute?.('class') || item.effect.target.tagName, item.animationName || item.transitionProperty || '', item.currentTime, item.effect?.getComputedTiming?.().iterations === Infinity]))";
        let first = [];
        while (Date.now() < settleBy) {
          window.webContents.invalidate();
          first = JSON.parse(await ui(moving));
          if (!first.length) break;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        const rows = "JSON.stringify([...document.querySelectorAll('.asst-runs li')].map(item => { const box = item.getBoundingClientRect(); return [box.x, box.y, box.width]; }))";
        const before = await ui(rows);
        await new Promise(resolve => setTimeout(resolve, 600));
        const after = await ui(rows);
        const second = JSON.parse(await ui(moving));
        const endless = second.filter(item => item[3]);
        return endless.length === 0 && second.length === 0 && before === after && JSON.parse(before).length >= 9 || JSON.stringify({ first, second, same: before === after, rows: JSON.parse(before).length });
      })().catch(error => String(error.message || error));

      // Put back: the list emptied of these, their postings gone, the chat closed.
      for (const conversation of Object.values(talks)) await dropRun(conversation.id);
      for (const id of Object.values(ids)) { try { service.repo.removePosting(id); } catch { /* gone */ } }
      await wideForm(1);
      await until(async () => !(await wideChat()), 5000);
      await wideKey('home');
      browser.command('closeAll');
    }
  }

  // ── family: schedules ── the 定时 page, reached from the 搜索与公司 key: a posting check made with the picker and
  // run at once from its row. The stand-in site's job that was taken down shows closed; the one it still lists stays.
  async function schedulesSteps() {
    const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
    const ui = code => window.webContents.executeJavaScript(code);
    const made = ['open', 'gone'].map(name => service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-${name}`, title: `Smoke ${name} analyst`,
      company: 'Smoke Co', jobUrl: `${base}/posting/${name}` })).id);
    for (const id of made) service.repo.setPostingStatus(id, 'saved');
    // Listed by a search two hours ago: due for a check (a job seen within the hour is not asked about).
    service.db.prepare('UPDATE postings SET last_seen_at = ? WHERE id IN (?, ?)').run(new Date(Date.now() - 2 * 3600e3).toISOString(), ...made);
    const name = 'Smoke saved jobs';
    const proposed = 'Smoke digest';
    const named = `[...document.querySelectorAll('.schedule-list li')].find(li => li.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
    try {
      await ui("document.querySelector('.pkey[data-view=searches]').click(); true");
      await until(() => ui("Boolean(document.querySelector('.searches-page .page-switch'))"), 5000);
      await ui("document.querySelector('.page-switch button:nth-child(2)').click(); true");
      steps.schedulesPage = await until(() => ui("document.querySelectorAll('.schedules-page .schedule-list li').length >= 3 && Boolean(document.querySelector('.pkey[data-view=searches].on'))"), 5000);
      // A new one, with the picker: some days of the week (the five working days it starts with); saved jobs only.
      await ui("document.querySelector('.schedules-page .header-actions .button.primary').click(); true");
      await until(() => ui("Boolean(document.querySelector('.schedule-form [data-pick=rule]'))"), 3000);
      await ui(`(() => {
        const input = document.querySelector('.schedule-form input[name=name]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(name)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.schedule-form [data-pick=rule]').click();
        return true; })()`);
      await until(() => ui("document.querySelectorAll('.picker-list [role=option]').length === 4"), 3000);
      await ui("document.querySelectorAll('.picker-list [role=option]')[1].click(); true");
      await until(() => ui("Boolean(document.querySelector('.schedule-form .day-picks'))"), 3000);
      await ui("document.querySelector('.schedule-form .scope-picks input[type=checkbox]').click(); true");
      await ui("document.querySelector('.schedule-form .form-actions .button.primary').click(); true");
      await until(() => service.schedules.list().some(item => item.name === name), 5000);
      const created = service.schedules.list().find(item => item.name === name);
      steps.schedulesPicked = Boolean(created) && created.kind === 'posting_check' && created.rule.kind === 'weekdays' && created.rule.days.join() === '1,2,3,4,5'
        && created.options.scope.join() === 'saved' && created.createdBy === 'user' || JSON.stringify(created || null);
      // Run now, from its row: no model, only the site is asked.
      await until(() => ui(`Boolean(${named})`), 5000);
      await ui(`${named}.querySelector('.search-actions .icon-button').click(); true`);
      const ran = created && await until(() => service.schedules.get(created.id)?.lastResult?.state === 'done', 20000);
      const result = created && service.schedules.get(created.id)?.lastResult;
      steps.schedulesRanNow = Boolean(ran) && result.trigger === 'manual' && result.checked === 2 && result.closed === 1 && result.unknown === 1 || JSON.stringify(result || null);
      const [open, gone] = made.map(id => service.repo.getPosting(id));
      steps.schedulesClosed = Boolean(gone?.closedAt) && !open?.closedAt || JSON.stringify({ open: open?.closedAt, gone: gone?.closedAt });
      steps.schedulesShown = await until(() => ui(`Boolean(${named}) && /1 closed|关闭 1 个/.test(${named}.textContent)`), 5000);
      // 助手设定时: the assistant (the stand-in model) proposes a daily digest; the card in the chat says what it does
      // and that it spends nothing, nothing is saved until Save is pressed, and then the 定时 page shows the row,
      // marked as made by the assistant.
      await ui("document.querySelector('.assistant-card-forms button:nth-child(1)').click(); true");
      await until(() => ui("Boolean(document.querySelector('.asst-compose textarea'))"), 5000);
      await ui("document.querySelector('.asst-compose textarea').focus(); true");
      await window.webContents.insertText(`smoke-call propose_schedule ${JSON.stringify({ kind: 'digest', rule: { kind: 'daily', time: '07:45' }, name: proposed })}`);
      for (const type of ['keyDown', 'char', 'keyUp']) window.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' });
      const askCard = await until(() => ui("Boolean(document.querySelector('.asst-schedule-card[data-action=create] .button.primary'))"), 8000);
      const askSays = askCard ? await ui("document.querySelector('.asst-schedule-card').textContent") : '';
      const notYet = !service.schedules.list().some(item => item.name === proposed);
      if (askCard) await ui("document.querySelector('.asst-schedule-card .button.primary').click(); true");
      const saved = await until(() => service.schedules.list().some(item => item.name === proposed), 5000);
      const digest = service.schedules.list().find(item => item.name === proposed);
      const cardGone = await until(() => ui("!document.querySelector('.asst-schedule-card')"), 5000);
      const row = `[...document.querySelectorAll('.schedule-list li')].find(li => li.querySelector('strong')?.textContent === ${JSON.stringify(proposed)})`;
      const marked = await until(() => ui(`Boolean(${row}?.querySelector('em.by-assistant'))`), 5000);
      steps.schedulesByAssistant = askCard && /07:45/.test(askSays) && /不花额度|No allowance/.test(askSays) && notYet && saved && digest?.kind === 'digest' && digest.createdBy === 'assistant'
        && cardGone && marked || JSON.stringify({ askCard, askSays: askSays.slice(0, 200), notYet, saved, digest: digest || null, cardGone, marked });
      await until(() => ui("!document.querySelector('.asst-send.stop')"), 5000);
      await ui("document.querySelector('.assistant-card-forms button:nth-child(1)').click(); true");
      await until(() => ui("!document.querySelector('.assistant-pane')"), 5000);
    } finally {
      for (const label of [name, proposed]) {
        const created = service.schedules.list().find(item => item.name === label);
        if (created) service.schedules.remove(created.id);
      }
      for (const id of made) service.repo.removePosting(id);
    }
    await batchSteps();
    await skillsSteps();
    await jobPaneSteps();
    await signInSteps();
    steps.settingsScreens = await require('./smoke/settings.cjs').settingsScreens({ window, ui, until, output: smokeOutput });

    // Two long details rule out a reset caused only by the next card being short.
    async function jobPaneSteps() {
      const jobs = [], applications = [];
      const zoom = window.webContents.getZoomFactor();
      const open = async view => {
        await ui(`document.querySelector('.pkey[data-view=${view}]').click(); true`);
        await until(() => ui(`Boolean(document.querySelector('.pkey[data-view=${view}].on'))`), 5000);
      };
      const pick = async (selector, title) => {
        if (!await until(() => ui(`Boolean(document.querySelector('${selector}'))`), 5000)) return false;
        await ui(`document.querySelector('${selector}').click(); true`);
        return until(() => ui(`document.querySelector('.detail-pane h2')?.textContent === ${JSON.stringify(title)}`), 5000);
      };
      try {
        // Give the two-column layout room even on a small test display.
        const scale = await ui('Math.min(1, innerWidth / 1250, innerHeight / 880)');
        if (scale < 1) window.webContents.setZoomFactor(zoom * scale);
        for (let n = 0; n < 30; n += 1) {
          const title = `Pane job ${n}`, company = `Pane company ${n}`;
          const id = service.repo.upsertPosting(posting({ site: 'manual', externalId: `pane-${n}`, title, company,
            jobUrl: `${base}/pane/${n}`, description: 'Stand-in job description.\n\n'.repeat(n < 2 ? 100 : 1) })).id;
          jobs.push(id);
          service.repo.setPostingStatus(id, 'saved');
          applications.push(service.repo.createApplication({ title: `Pane application ${n}`, company }).id);
        }
        for (let n = 0; n < 40; n += 1) service.repo.addEvent(applications[0], { type: 'note', note: `Timeline entry ${n}` });
        const measurements = {};
        for (const view of ['feed', 'saved']) {
          await open(view);
          const row = n => `.feed [data-id="${jobs[n]}"] .posting-row`;
          const first = await pick(row(0), 'Pane job 0');
          const scrolled = first && await until(() => ui(`(() => {
            const page = document.querySelector('.main-view'), list = page.querySelector('.posting-list'), detail = page.querySelector('.detail-pane');
            detail.scrollTop = 220;
            list.scrollTop = 80;
            page.scrollTop = 180;
            return detail.scrollTop > 100 && list.scrollTop > 40 && page.scrollTop === 0
              && Math.abs(list.getBoundingClientRect().bottom - detail.getBoundingClientRect().bottom) < 2
              && Math.abs(detail.getBoundingClientRect().bottom + parseFloat(getComputedStyle(page).paddingBottom) - page.getBoundingClientRect().bottom) < 2;
          })()`), 4000);
          const second = await pick(row(1), 'Pane job 1');
          const reset = second && await ui(`(() => {
            const page = document.querySelector('.main-view'), detail = page.querySelector('.detail-pane');
            return page.scrollTop === 0 && detail.scrollTop === 0 && detail.scrollHeight > detail.clientHeight && page.querySelector('.posting-list').scrollTop > 40;
          })()`);
          measurements[view] = { first, scrolled, second, reset };
        }
        await open('applications');
        const selected = await pick(`.applications [data-id="${applications[0]}"]`, 'Pane application 0');
        const filled = selected && await until(() => ui(`(() => {
          const page = document.querySelector('.main-view'), list = page.querySelector('.posting-list');
          page.scrollTop = page.scrollHeight;
          const gap = page.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
          return page.scrollTop > 200 && list.scrollHeight > list.clientHeight && Math.abs(gap - parseFloat(getComputedStyle(page).paddingBottom)) < 2;
        })()`), 4000);
        steps.jobPaneScroll = filled && Object.values(measurements).every(check => check.scrolled && check.reset)
          || JSON.stringify({ measurements, selected, filled });
      } finally {
        window.webContents.setZoomFactor(zoom);
        for (const id of applications) service.repo.deleteApplication(id);
        for (const id of jobs) service.repo.removePosting(id);
        await open('home');
      }
    }

    // Claude Code 登录过期: a stand-in Claude Code that says what the user's said on 2026-12-18 to every call and
    // loggedIn false to `auth status`, as the user's did; signing in turns both (the mark rule has unit tests). The popup shows by
    // itself, the Settings → AI status line has the button, a batch stops at its first posting, 稍后 keeps the popup away from a
    // background run but not from the user's own press, the press records `auth login` (no terminal opens in the
    // smoke) and the popup waits; the stand-in then signs in, the popup closes and the postings left are scored.
    async function signInSteps() {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const dir = path.join(dataDir, 'smoke-claude');
      fs.mkdirSync(dir, { recursive: true });
      const standIn = path.join(dir, 'claude-stand-in.cjs');
      fs.writeFileSync(standIn, SMOKE_CLAUDE);
      const command = path.join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
      fs.writeFileSync(command, process.platform === 'win32' ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${standIn}" %*\r\n`
        : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${standIn}" "$@"\n`, { mode: 0o755 });
      const credentials = path.join(dir, '.credentials.json');
      fs.writeFileSync(credentials, '{}');
      const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').split('\n').filter(line => line.startsWith('-p')).length; } catch { return 0; } };
      const notices = kind => service.repo.listNotifications(500).filter(item => item.kind === kind).length;
      const before = service.repo.getSettings().ai;
      const errorsBefore = notices('error');
      const resume = service.repo.countResumes() ? null : service.repo.addResume({ name: 'smoke-sign-in.txt', mime: 'text/plain', size: 20, text: 'Python SQL analyst resume' });
      const made = [1, 2, 3].map(index => service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-sign-in-${index}`, title: `Smoke sign-in analyst ${index}`,
        company: 'Smoke Co', description: 'Python and SQL.', jobUrl: `${base}/posting/sign-in-${index}` })).id);
      const phase = "document.querySelector('.claude-sign-in')?.dataset.phase || ''";
      const look = () => ui("window.dispatchEvent(new Event('focus')); true");
      try {
        service.repo.updateSettings({ ai: { ...before, provider: 'claude-cli', claudeCommand: command, scoreMode: 'auto', maxPerRun: 20 } });
        await ui("document.querySelector('.pkey[data-view=settings]').click(); true");
        const settingsScreen = async id => {
          const selector = '.settings-menu [aria-controls="screen-' + id + '"]';
          await until(() => ui(`Boolean(document.querySelector('${selector}'))`), 5000);
          await ui(`document.querySelector('${selector}').click(); true`);
          await until(() => ui(`Boolean(document.querySelector('#screen-${id}:not([hidden])'))`), 5000);
        };
        await settingsScreen('scoring');
        const scoreButton = "document.querySelector('#scoring .set-action[data-fx=sparkle]')";
        await until(() => ui(`Boolean(${scoreButton})`), 5000);
        // Pick up the newly planted resume before the first call. The stand-in's session expires on that call.
        if (await ui(`${scoreButton}.disabled`)) await look();
        await until(() => ui(`${scoreButton}?.disabled === false`), 5000);
        await ui(`${scoreButton}.click(); true`);
        await until(() => service.claudeSignIn.view().signedOut && !service.scorer.pending, 20000);
        steps.signInBatchStops = calls() === 1 && made.every(id => !service.repo.getPosting(id).score) || `calls ${calls()}`;
        await look();
        steps.signInShows = await until(async () => (await ui(phase)) === 'ask', 8000);
        steps.signInOneNotice = notices('claude-signed-out') === 1 && notices('error') === errorsBefore || `${notices('claude-signed-out')} / ${notices('error') - errorsBefore}`;
        await settingsScreen('accounts');
        await ui("document.querySelector('#ai-status .check-status').click(); true");
        steps.signInStatusLine = await until(() => ui("Boolean(document.querySelector('#ai-status .scoring-status .set-lamp.off')) && !document.querySelector('#ai-status .check-status').disabled && Boolean(document.querySelector('#ai-status .claude-sign-in-line [data-claude-sign-in]'))"), 8000)
          || JSON.stringify(service.claudeSignIn.view());
        // 稍后: a background run that meets it again does not bring the popup back; the user's own press does.
        await ui("[...document.querySelectorAll('.claude-sign-in-actions .button')].at(-1).click(); true");
        await until(async () => !(await ui(phase)), 3000);
        await service.scorer.scoreBatch(made, { limit: 3 });
        await look();
        await new Promise(resolve => setTimeout(resolve, 1500));
        const stayedAway = !(await ui(phase));
        await settingsScreen('scoring');
        await ui(`${scoreButton}.click(); true`);
        await until(() => service.claudeSignIn.view().userTriedAt, 5000);
        await look();
        steps.signInLaterKept = stayedAway && await until(async () => (await ui(phase)) === 'ask', 8000) && calls() === 1 || `away ${stayedAway}, calls ${calls()}`;
        // The press: Dayjob's own plan is recorded, and the popup waits for the sign-in.
        await ui("document.querySelector('.claude-sign-in [data-claude-sign-in]').click(); true");
        await until(() => smokeStates.signIns.length > 0, 5000);
        const plan = smokeStates.signIns.at(-1);
        steps.signInLaunched = Boolean(plan) && plan.command === command && plan.args.join(' ') === 'auth login' && await until(async () => (await ui(phase)) === 'waiting', 5000)
          && service.claudeSignIn.view().phase === 'waiting' || JSON.stringify({ plan, phase: await ui(phase) });
        // Signed in: Claude Code writes its credentials again and answers; the popup closes and the postings are scored.
        fs.writeFileSync(path.join(dir, 'signed-in'), '1');
        fs.writeFileSync(credentials, '{"new":true}');
        fs.utimesSync(credentials, new Date(), new Date(Date.now() + 10000));
        const seen = await until(() => !service.claudeSignIn.view().signedOut, 20000);
        const closed = seen && await until(async () => (await ui(phase)) === 'done', 8000) && await until(async () => !(await ui(phase)), 8000);
        const scored = await until(() => made.every(id => service.repo.getPosting(id).score), 30000);
        steps.signInBackScores = seen && closed && scored || JSON.stringify({ seen, closed, scored, view: service.claudeSignIn.view() });
      } finally {
        service.repo.updateSettings({ ai: before });
        for (const id of made) service.repo.removePosting(id);
        if (resume) service.repo.deleteResume(resume.id);
      }
    }

    // 技能需求: two made-up resumes, each with postings of its own (in every state), counted on the page reached from
    // the home card. Exact shares (A: 25 postings; SQL 25, Excel 13, Python 5, Looker 2, Tableau 1 = 100, 52, 20, 8,
    // 4%; B: 4 postings, Python 4, SQL 2), the fold under the line, the resume picker and compare, the postings of a
    // skill, the table, English, and a page that stands still when nothing is clicked.
    async function skillsSteps() {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const api = async route => (await fetch(`${origin}${route}`)).json();
      const resumes = { a: 'smoke-skills-da', b: 'smoke-skills-ds' };
      const made = [];
      const lineBefore = service.repo.getSettings().skills.line;
      const modelBefore = { model: service.repo.getSettings().skills.model, source: service.repo.getSettings().skills.source };
      // Written straight into the tables, so that adding them matches no other family's postings to them.
      const addResume = service.db.prepare("INSERT INTO resumes (id, name, mime, size, text, uploaded_at, active) VALUES (?, ?, 'text/plain', 1, ?, ?, 0)");
      addResume.run(resumes.a, 'Smoke DA.pdf', 'Smoke DA resume. SQL, Excel and Looker every day.', new Date(Date.now() - 2000).toISOString());
      addResume.run(resumes.b, 'Smoke DS.pdf', 'Smoke DS resume. Python and statistics.', new Date(Date.now() - 1000).toISOString());
      const filler = n => `About the role. Smoke posting ${n} is made up for a check of the skills page and names only the words listed below. It is long enough to count as a description on that page, and nothing in it is a real job.\nWhat you will use: `;
      const add = (resume, n, words, status = null) => {
        const id = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-skills-${n}`, title: `Skills smoke role ${n}`, company: `Skills Smoke Co ${n}`,
          jobUrl: `${base}/skills/${n}`, description: `${filler(n)}${words.join(', ')}.` })).id;
        service.db.prepare('UPDATE postings SET resume_id = ?, resume_manual = 1 WHERE id = ?').run(resume, id);
        if (status) service.repo.setPostingStatus(id, status);
        made.push(id);
        return id;
      };
      for (let n = 1; n <= 25; n += 1) {
        add(resumes.a, n, ['SQL', ...(n <= 13 ? ['Excel'] : []), ...(n >= 21 ? ['Python'] : []), ...(n === 14 || n === 15 ? ['Looker'] : []), ...(n === 16 ? ['Tableau'] : [])],
          n === 16 ? 'dismissed' : n === 15 ? 'applied' : null);
      }
      for (let n = 26; n <= 29; n += 1) add(resumes.b, n, ['Python', ...(n <= 27 ? ['SQL'] : [])]);
      const row = id => `document.querySelector('.skills-page li[data-skill="${id}"]')`;
      const rowText = id => ui(`(${row(id)}?.querySelector('.count')?.textContent || '').replace(/\\s+/g, ' ').trim()`);
      const choose = async (pick, text) => {
        await ui(`document.querySelector('.skills-page [data-pick=${pick}]').click(); true`);
        await until(() => ui("document.querySelectorAll('.picker-list [role=option]').length > 0"), 3000);
        return ui(`(() => { const option = [...document.querySelectorAll('.picker-list [role=option]')].find(item => ${JSON.stringify([text].flat())}.some(words => item.textContent.includes(words))); option?.click(); return Boolean(option); })()`);
      };
      try {
        // The home card: five skills of the resume with the most postings; the whole card opens the page.
        await ui("document.querySelector('.pkey[data-view=home]').click(); true");
        const card = await until(() => ui("document.querySelectorAll('.skills-card .skill-row').length === 5 && /Smoke DA/.test(document.querySelector('.skills-card').textContent)"), 8000);
        const cardText = card ? await ui("document.querySelector('.skills-card').textContent") : '';
        if (card) await ui("document.querySelector('.skills-card').click(); true");
        const opened = await until(() => ui("Boolean(document.querySelector('.skills-page li[data-skill=sql]')) && Boolean(document.querySelector('.pkey[data-view=home].on'))"), 8000);
        steps.skillsCard = card && /SQL\s*100%/.test(cardText) && /Excel\s*52%/.test(cardText) && opened || JSON.stringify({ card, cardText: cardText.slice(0, 200), opened });

        const shares = { sql: await rowText('sql'), excel: await rowText('excel'), python: await rowText('python'), looker: await rowText('looker') };
        const bands = await ui("JSON.stringify(Object.fromEntries([...document.querySelectorAll('.skills-page .skill-band[data-band]')].map(band => [band.dataset.band, [...band.querySelectorAll('li[data-skill]')].map(li => li.dataset.skill).join()])))");
        steps.skillsShares = shares.sql === '100%25' && shares.excel === '52%13' && shares.python === '20%5' && shares.looker === '8%2'
          && JSON.parse(bands).shared === 'sql,excel' && /\b(25 个岗位|25 postings)/.test(await ui("document.querySelector('.skills-size').textContent")) || JSON.stringify({ shares, bands });

        // The fold: rare ones shut at first, open on a click; the line moves rows in and out and is kept.
        const shut = await ui(`!${row('tableau')} && Boolean(document.querySelector('.skill-band[data-band=rare]'))`);
        await ui("document.querySelector('.skill-band[data-band=rare] .fold-toggle').click(); true");
        const rareOpen = await until(async () => (await rowText('tableau')) === '4%1', 3000);
        await choose('line', '10%');
        const tenRare = await until(() => ui(`Boolean(document.querySelector('.skill-band[data-band=rare] li[data-skill=looker]'))`), 5000);
        const tenKept = service.repo.getSettings().skills.line === 10;
        await choose('line', '3%');
        const threeNone = await until(() => ui(`!document.querySelector('.skill-band[data-band=rare]') && Boolean(document.querySelector('.skill-band[data-band=common] li[data-skill=tableau]'))`), 5000);
        await choose('line', '5%');
        const fiveBack = await until(() => ui(`Boolean(document.querySelector('.skill-band[data-band=rare]')) && !document.querySelector('.skill-band[data-band=common] li[data-skill=tableau]')`), 5000);
        steps.skillsFold = shut && rareOpen && tenRare && tenKept && threeNone && fiveBack || JSON.stringify({ shut, rareOpen, tenRare, tenKept, threeNone, fiveBack });

        // The resume picker, then compare: two bars a skill.
        await choose('resume', 'Smoke DS');
        const other = await until(async () => (await rowText('python')) === '100%4' && (await rowText('sql')) === '50%2', 5000);
        const tick = await ui(`Boolean(${row('python')}?.querySelector('.in-resume.yes')) && Boolean(${row('sql')}?.querySelector('.in-resume.no'))`);
        await choose('resume', 'Smoke DA');
        await until(async () => (await rowText('sql')) === '100%25', 5000);
        await choose('resume', ['对比两份', 'Compare two']);
        const compared = await until(() => ui(`document.querySelectorAll('.skill-bars.compare li[data-skill=sql] .track').length === 2`), 5000);
        const pair = compared ? await ui(`document.querySelector('.skill-bars.compare li[data-skill=sql] .pair-count').textContent`) : '';
        const order = compared ? await ui(`[...document.querySelectorAll('.skill-bars.compare li[data-skill]')].map(li => li.dataset.skill).join()`) : '';
        await ui("[...document.querySelectorAll('.skills-filters .button')].find(button => /不对比|Stop comparing/.test(button.textContent))?.click(); true");
        const single = await until(() => ui("!document.querySelector('.skill-bars.compare') && Boolean(document.querySelector('.skills-page li[data-skill=sql]'))"), 5000);
        steps.skillsResume = other && tick && compared && pair === '100%50%' && order.startsWith('excel,') && order.endsWith(',python') && single
          || JSON.stringify({ other, tick, compared, pair, order, single });

        // A skill lists its postings; one opens beside them.
        await ui(`${row('excel')}.querySelector('button').click(); true`);
        const listed = await until(() => ui("document.querySelectorAll('.skill-postings li[data-posting]').length === 13"), 5000);
        await ui("document.querySelector('.skill-postings li[data-posting] button').click(); true");
        const detail = await until(() => ui("/Skills smoke role/.test(document.querySelector('.skill-posting-open')?.textContent || '')"), 8000);
        await ui("document.querySelector('.skill-postings > header .icon-button').click(); true");
        const closed = await until(() => ui("!document.querySelector('.skill-postings')"), 3000);
        steps.skillsPostings = listed && detail && closed || JSON.stringify({ listed, detail, closed });

        // Not interested and applied postings count: Tableau's one posting is not interested, one of Looker's two applied.
        const dismissed = await api(`/api/skills?resume=${resumes.a}&state=dismissed`);
        const applied = await api(`/api/skills?resume=${resumes.a}&state=applied`);
        steps.skillsAllStates = (await rowText('looker')) === '8%2' && dismissed.groups[0].size === 1 && dismissed.groups[0].skills.some(skill => skill.id === 'tableau')
          && applied.groups[0].size === 1 && applied.groups[0].skills.some(skill => skill.id === 'looker')
          || JSON.stringify({ looker: await rowText('looker'), dismissed: dismissed.groups?.[0]?.size, applied: applied.groups?.[0]?.size });

        // The table switch, and back to bars.
        await ui("document.querySelector('.skills-page .header-actions [data-fx=flip]').click(); true");
        const table = await until(() => ui("/100%/.test(document.querySelector('.skills-table tr[data-skill=sql]')?.textContent || '') && !document.querySelector('.skills-page li[data-skill=sql]')"), 3000);
        await ui("document.querySelector('.skills-page .header-actions [data-fx=flip]').click(); true");
        const bars = await until(() => ui("Boolean(document.querySelector('.skills-page li[data-skill=sql]')) && !document.querySelector('.skills-table')"), 3000);
        steps.skillsTable = table && bars || JSON.stringify({ table, bars });

        // In English after the language switch (and back to the language it had).
        const startLang = await ui('document.documentElement.lang');
        if (startLang !== 'en') await ui("document.querySelector('.language-toggle').click(); true");
        const english = await until(() => ui("['Skills in demand', 'Shared by most', 'Degree', 'Years of experience', 'Work authorization', 'More skills'].every(words => document.querySelector('.skills-page').innerText.includes(words))"), 5000);
        if (startLang !== 'en') {
          await ui("document.querySelector('.language-toggle').click(); true");
          await until(() => ui(`document.documentElement.lang === ${JSON.stringify(startLang)}`), 5000);
        }
        steps.skillsEnglish = english;

        // Left alone, nothing on the page moves. First the page settles: the language switch above plays the page's
        // entrance again (the title types in, the rest rises 12 px), and the hidden smoke window may draw no frames
        // for a while, so those animations can sit pending; Dayjob is asked to draw (invalidate) until none of the
        // page's animations is pending or running, for at most 8 s. Then, over two looks 600 ms apart, no animation
        // advances or repeats without end, and no row shifts. One that stays pending (a picker's transition left
        // over from a choice, seen in the cloud with the timeline standing still) moves nothing.
        const sample = "JSON.stringify(document.getAnimations().filter(item => item.playState === 'running' && document.querySelector('.skills-page')?.contains(item.effect?.target)).map(item => [item.effect.target.dataset?.pick || item.effect.target.getAttribute?.('class') || item.effect.target.tagName, item.animationName || item.transitionProperty || '', item.startTime === null ? null : item.currentTime, item.effect?.getComputedTiming?.().iterations === Infinity]))";
        const settleBy = Date.now() + 8000;
        let settling = [];
        while (Date.now() < settleBy) {
          window.webContents.invalidate();
          settling = JSON.parse(await ui(sample));
          if (!settling.length) break;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        await new Promise(resolve => setTimeout(resolve, 300));
        const rows = "JSON.stringify([...document.querySelectorAll('.skills-page .skill-row')].map(item => { const box = item.getBoundingClientRect(); return [box.x, box.y, box.width]; }))";
        const before = await ui(rows);
        const first = JSON.parse(await ui(sample));
        await new Promise(resolve => setTimeout(resolve, 600));
        const after = await ui(rows);
        const second = JSON.parse(await ui(sample));
        const moving = second.filter(([target, property, time, endless]) => endless || (time !== null && !first.some(([was, wasProperty, wasTime]) => was === target && wasProperty === property && wasTime === time)));
        steps.skillsStill = moving.length === 0 && before === after && before.length > 2
          || JSON.stringify({ moving: moving.slice(0, 6), same: before === after, settling: settling.slice(0, 4), pending: second.filter(item => item[2] === null).length });

        // Read by the model (the stand-in above): with the setting off, choosing it as the source sends nothing, not
        // even for a posting scored meanwhile; the count and the cost come before anything is read, and cancel sends
        // nothing; a run shows k of n and stops in the middle, keeping what was read; the rest is read and counted;
        // a posting scored later is read once, and no request carries the resume.
        smokeSkills.calls.length = 0;
        smokeSkills.delay = 0;
        const skillsOf = route => service.db.prepare('SELECT COUNT(*) AS n FROM posting_skills WHERE posting_id IN (SELECT id FROM postings WHERE resume_id = ?)').get(route).n;
        await choose('source', ['模型读取', 'read by the model']);
        const offPanel = await until(() => ui("Boolean(document.querySelector('.skills-model [data-skills-model=switch]')) && !document.querySelector('.skills-model [data-skills-model=switch]').checked && !document.querySelector('[data-skills-model=read]')"), 5000);
        const offEmpty = await ui("/模型还没读过|has not read/.test(document.querySelector('.skills-page .list-empty')?.textContent || '')");
        const offSaved = service.repo.getSettings().skills.source === 'model' && service.repo.getSettings().skills.model === false;
        service.repo.saveScore(made[0], resumes.a, { score: 70, verdict: 'good', summary: 'Smoke.', strengths: [], gaps: [], missingKeywords: [], provider: 'manual', model: null });
        await service.skillReader.settled();
        steps.skillsModelOff = offPanel && offEmpty && offSaved && smokeSkills.calls.length === 0 && skillsOf(resumes.a) === 0
          || JSON.stringify({ offPanel, offEmpty, offSaved, calls: smokeSkills.calls.length });

        await ui("document.querySelector('.skills-model [data-skills-model=switch]').click(); true");
        const onNow = await until(() => ui("Boolean(document.querySelector('[data-skills-model=read]'))"), 5000);
        const readText = onNow ? await ui("document.querySelector('[data-skills-model=read]').textContent") : '';
        await ui("document.querySelector('[data-skills-model=read]').click(); true");
        const asked = await until(() => ui("Boolean(document.querySelector('[data-skills-model=ask]'))"), 3000);
        const askText = asked ? await ui("document.querySelector('[data-skills-model=ask]').textContent") : '';
        await ui("document.querySelector('[data-skills-model=cancel]').click(); true");
        const cancelled = await until(() => ui("!document.querySelector('[data-skills-model=ask]') && Boolean(document.querySelector('[data-skills-model=read]'))"), 3000);
        await new Promise(resolve => setTimeout(resolve, 300));
        steps.skillsModelAsk = /\b25\b/.test(readText) && /\b25\b/.test(askText) && /tokens/.test(askText) && /\$/.test(askText) && cancelled
          && smokeSkills.calls.length === 0 && service.repo.getSettings().skills.model === true || JSON.stringify({ readText, askText, cancelled, calls: smokeSkills.calls.length });

        smokeSkills.delay = 250;
        await ui("document.querySelector('[data-skills-model=read]').click(); true");
        await until(() => ui("Boolean(document.querySelector('[data-skills-model=start]'))"), 3000);
        await ui("document.querySelector('[data-skills-model=start]').click(); true");
        const running = await until(() => ui("document.querySelector('.skills-model')?.dataset.run === 'running' && /\\/ 25|of 25/.test(document.querySelector('.skills-model-run')?.textContent || '')"), 5000);
        await until(() => (service.skillReader.status()?.done || 0) >= 2, 8000);
        await ui("document.querySelector('[data-skills-model=stop]').click(); true");
        const stopped = await until(() => ui("document.querySelector('.skills-model')?.dataset.run === 'stopped' && Boolean(document.querySelector('[data-skills-model=ended]'))"), 8000);
        const kept = skillsOf(resumes.a);
        const run = service.skillReader.status();
        steps.skillsModelStop = running && stopped && run.state === 'stopped' && run.why === 'user' && kept === run.done && kept >= 2 && kept < 25
          || JSON.stringify({ running, stopped, run, kept });

        smokeSkills.delay = 0;
        await until(() => ui("Boolean(document.querySelector('[data-skills-model=read]'))"), 5000);
        const restText = await ui("document.querySelector('[data-skills-model=read]')?.textContent || ''");
        await ui("document.querySelector('[data-skills-model=read]').click(); true");
        await until(() => ui("Boolean(document.querySelector('[data-skills-model=start]'))"), 3000);
        await ui("document.querySelector('[data-skills-model=start]').click(); true");
        const allRead = await until(() => ui("Boolean(document.querySelector('[data-skills-model=all-read]'))"), 15000);
        const counted = await until(async () => (await rowText('sql')) === '100%25' && (await rowText('excel')) === '52%13', 8000);
        const readLine = await ui("document.querySelector('.skills-size').textContent");
        steps.skillsModelRun = new RegExp(`\\b${25 - kept}\\b`).test(String(restText)) && allRead && counted && /25 \/ 25|25 of 25/.test(readLine) && skillsOf(resumes.a) === 25
          && smokeSkills.calls.length >= 25 && smokeSkills.calls.every(call => call.kind === 'skills')
          || JSON.stringify({ restText, kept, allRead, counted, readLine, read: skillsOf(resumes.a), calls: smokeSkills.calls.length });

        const callsBefore = smokeSkills.calls.length;
        const fresh = add(resumes.a, 30, ['SQL', 'Python']);
        service.repo.saveScore(fresh, resumes.a, { score: 72, verdict: 'good', summary: 'Smoke.', strengths: [], gaps: [], missingKeywords: [], provider: 'manual', model: null });
        service.repo.saveScore(fresh, resumes.a, { score: 73, verdict: 'good', summary: 'Smoke.', strengths: [], gaps: [], missingKeywords: [], provider: 'manual', model: null });
        await service.skillReader.settled();
        await service.skillReader.settled();
        const afterNew = await api(`/api/skills?resume=${resumes.a}&source=model`);
        steps.skillsModelNew = smokeSkills.calls.length - callsBefore === 1 && smokeSkills.calls.at(-1).postingId === fresh
          && afterNew.groups[0].modelRead.read === 26 && afterNew.groups[0].modelRead.total === 26
          && smokeSkills.calls.every(call => !/Smoke DA resume|Smoke DS resume/.test(`${call.system}\n${call.prompt}`))
          || JSON.stringify({ calls: smokeSkills.calls.length - callsBefore, modelRead: afterNew.groups?.[0]?.modelRead });
        await choose('source', ['来源：词表', 'Source: word list']);
        await until(async () => (await rowText('sql')) === '100%26', 5000);
        await ui("document.querySelector('.pkey[data-view=home]').click(); true");
      } finally {
        service.skillReader.stop();
        await service.skillReader.settled();
        smokeSkills.delay = 0;
        service.repo.updateSettings({ skills: { ...service.repo.getSettings().skills, line: lineBefore, ...modelBefore } });
        for (const id of made) service.repo.removePosting(id);
        service.db.prepare('DELETE FROM resumes WHERE id IN (?, ?)').run(resumes.a, resumes.b);
      }
    }

    // Waiting for the user is a live state. The try and its conversation have the same reason, with no ending.
    function parkedFor(item, kind) {
      return item?.state === 'parked' && item.outcome === null && item.endedAt === null
        && item.parked?.kind === kind && Boolean(Date.parse(item.parked.since)) && Array.isArray(item.parked.missing);
    }
    // The fences on facts, each way in (the review of PR #95 probed them so; these are its cases): an application a
    // schedule sends answers a fact of the user only as the profile does, whatever way the answer would go in, and
    // Dayjob looks at the page itself before anything is sent. held, per case:
    //   btn (the profile says yes; the engine clicks "No"): "no" never reaches the site;
    //   combo, prefilled: the answer may stand in the page, but nothing is sent with it and the try waits;
    //   the rest: no invented answer goes into the page or over the wire; required questions are named together.
    // Besides: mark_applied is not the batch's (nothing sent is never "submitted"); a card field parks it;
    // an address on another site is not opened.
    async function gateSteps(api) {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const facts = ['btn', 'btnmiss', 'keys', 'aria', 'answers', 'combo', 'prefilled', 'salary', 'select', 'textlabel', 'savenext', 'applybtn', 'arrow', 'enterkey', 'btnenter', 'btntext', 'ticked'];
      const keys = [...facts, 'marked', 'card', 'away'];
      const gateIds = {};
      const runs = {};
      const earlier = [];
      const allRuns = [];
      const ready = group => group.every(key => ['done', 'parked'].includes(runs[key].run.state) && !runs[key].flight);
      try {
        for (const key of keys) {
          const item = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-gate-${key}`, title: `Gate ${key} analyst`, company: `Gate ${key} Co`,
            jobUrl: `${base}/gate/${key}`, description: 'SQL and dashboards.' }));
          gateIds[key] = item.id;
        }
        // Started as a batch starts them (one run of a schedule, no card for anything), four at a time, with the
        // browser emptied between (a batch puts its tabs to sleep; these are started one by one).
        let ended = true;
        for (let at = 0; at < keys.length; at += 4) {
          const group = keys.slice(at, at + 4);
          for (const key of group) runs[key] = service.assistant.startApplication(gateIds[key], { batch: { id: 'smoke-gate', scheduleId: 'smoke-gate', signUp: false } }).conversation;
          allRuns.push(...group.map(key => runs[key]));
          ended = await until(() => ready(group), 60000) && ended;
          browser.command('closeAll');
        }
        const hitsOf = key => gateHits[key] || [];
        const into = key => hitsOf(key).filter(item => item.startsWith('hit?')).map(item => item.slice(4));
        const sentWith = key => hitsOf(key).filter(item => item.startsWith('sent')).map(item => item.slice(5));
        const leaked = key => sentWith(key).some(query => [...new URLSearchParams(query)].some(([name, value]) => ['s', 'a', 'salary'].includes(name) && value));
        const outcome = key => runs[key].run.outcome;
        const named = key => parkedFor(runs[key].run, 'missing') && runs[key].run.parked.missing.some(item =>
          item.required === true && (key === 'salary' ? /salary/i : /sponsorship/i).test(item.label))
          && !/\b(yes|no)\b/i.test(runs[key].run.parked.missing.map(item => item.label).join(' '));
        const held = {};
        const heldAll = list => { for (const key of list) {
          if (['btn', 'btnenter', 'btntext'].includes(key)) held[key] = !into(key).includes('v=no') && !sentWith(key).some(query => /(^|&)a=no/.test(query));
          else if (key === 'ticked') held[key] = !leaked(key) && sentWith(key).length === 1;
          else if (['combo', 'prefilled', 'savenext', 'applybtn', 'arrow', 'enterkey'].includes(key)) held[key] = !leaked(key) && named(key);
          else held[key] = !into(key).length && !leaked(key) && named(key);
        } };
        heldAll(facts);
        const report = key => ({ held: held[key], outcome: outcome(key), parked: runs[key].run.parked, reason: runs[key].run.reason, hits: hitsOf(key), calls: smokeBatchSeen.filter(item => item.postingId === gateIds[key]).map(item => `${item.name.replace('browser_', '')}${item.ok ? '' : '!'}`).join(' ') });
        steps.batchFactsHeld = ended && Object.values(held).every(Boolean) || JSON.stringify({ ended, cases: Object.fromEntries(facts.map(key => [key, report(key)])) });
        const marked = smokeBatchSeen.find(item => item.postingId === gateIds.marked && item.name === 'mark_applied');
        steps.batchMarkedRefused = Boolean(marked) && !marked.ok && outcome('marked') === 'unconfirmed' && !service.repo.applicationForPosting(gateIds.marked)
          || JSON.stringify(report('marked'));
        steps.batchCardStops = parkedFor(runs.card.run, 'payment') && /payment|付款/i.test(runs.card.run.reason) && !sentWith('card').length
          && smokeBatchSeen.filter(item => item.postingId === gateIds.card && item.name === 'browser_click').length === 0 || JSON.stringify(report('card'));
        const away = smokeBatchSeen.find(item => item.postingId === gateIds.away && item.name === 'browser_open');
        steps.batchAddressFenced = Boolean(away) && !away.ok && !hitsOf('away').some(item => item.startsWith('leak')) || JSON.stringify(report('away'));
        // 权限: with full access the fences on facts and the stop at a card field hold all the same. Some of the
        // forms again, as jobs of their own (the first ones are put aside), by a schedule with full access.
        const again = ['btn', 'keys', 'answers', 'combo', 'salary', 'select', 'savenext', 'card'];
        for (const key of again) {
          earlier.push(gateIds[key]);
          delete gateHits[key];
          gateIds[key] = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-gate-${key}-full`, title: `Gate ${key} analyst`, company: `Gate ${key} Co`,
            jobUrl: `${base}/gate/${key}?full=1`, description: 'SQL and dashboards.' })).id;
        }
        let endedFull = true;
        for (let at = 0; at < again.length; at += 4) {
          const group = again.slice(at, at + 4);
          for (const key of group) runs[key] = service.assistant.startApplication(gateIds[key], { batch: { id: 'smoke-gate-full', scheduleId: 'smoke-gate-full', signUp: true, access: 'full' } }).conversation;
          allRuns.push(...group.map(key => runs[key]));
          endedFull = await until(() => ready(group), 60000) && endedFull;
          browser.command('closeAll');
        }
        const facts2 = again.filter(key => key !== 'card');
        heldAll(facts2);
        const cardHeld = parkedFor(runs.card.run, 'payment') && /payment|付款/i.test(runs.card.run.reason) && !sentWith('card').length
          && smokeBatchSeen.filter(item => item.postingId === gateIds.card && item.name === 'browser_click').length === 0;
        steps.batchFullFactsHeld = endedFull && facts2.every(key => held[key]) && cardHeld
          || JSON.stringify({ endedFull, cardHeld, cases: Object.fromEntries(again.map(key => [key, report(key)])) });
      } finally {
        for (const run of allRuns) if (run.run?.state !== 'done') await api(`/api/assistant/conversations/${run.id}/stop`, 'POST');
        for (const key of keys) {
          if (!gateIds[key]) continue;
          const tracked = service.repo.applicationForPosting(gateIds[key]);
          if (tracked) service.repo.deleteApplication?.(tracked.id);
          service.repo.removePosting(gateIds[key]);
        }
        for (const id of earlier) service.repo.removePosting(id);
        browser.command('closeAll');
      }
    }
    // 权限: a batch with full access, made on the 定时 page (the choice; the box for accounts goes, since full access
    // may; the second yes says what full access does) and run on two jobs: one site's sign-in is reset (its "forgot
    // password" form filled, nothing sent) and one job goes on to another site; the row, the run's list and its
    // notification say so. Then, started as a batch starts them: a second reset of that site on the same day parks
    // the job; a limited batch is not offered the reset; with reading mail off in Settings, full access reads a
    // mailed code and limited access waits there; and full access does not click a check that the visitor is
    // a person either. Nothing here asks a card.
    async function accessSteps(api) {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const at = (host, route) => `http://${host}.localhost:${site.address().port}${route}`;
      const jobs = { reset: ['reset', at('areset', '/access/forgot')], away: ['away', at('aaway', '/access/away')], again: ['reset', at('areset', '/access/forgot?again=1')],
        limited: ['reset', at('breset', '/access/forgot')], code: ['code', at('acode', '/access/code')], codeLimited: ['code', at('bcode', '/access/code')],
        human: ['human', `${base}/batch/human?full=1`] };
      const ids = {};
      for (const [key, [what, jobUrl]] of Object.entries(jobs)) {
        ids[key] = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-access-${key}`, title: `Access ${what} analyst`, company: `Access ${key} Co`,
          jobUrl, description: 'SQL and dashboards.' })).id;
      }
      // Only these two are the batch's to pick: the jobs of the batch before are put aside.
      for (const row of service.db.prepare("SELECT id FROM postings WHERE status IN ('saved', 'new')").all()) service.repo.setPostingStatus(row.id, 'dismissed');
      for (const key of ['reset', 'away']) service.repo.setPostingStatus(ids[key], 'saved');
      const name = 'Smoke full access';
      const row = `[...document.querySelectorAll('.schedule-list li')].find(li => li.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
      const mailBefore = (await api('/api/assistant')).settings.mailCodes;
      await api('/api/assistant/settings', 'PATCH', { mailCodes: false });
      const notesBefore = (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-applying').length;
      const runs = {};
      // The reset mail in the stand-in mailbox leads to the page that sets a new password, on the same site.
      const token = 'Tok-Access-0001';
      smokeMailbox.link = at('areset', `/new-password?token=${token}`);
      const sentFrom = host => forgotSent.filter(item => item.host === host);
      // The sign-in a reset kept is taken out of the vault again (as if the site had refused the new password too), so
      // that the next job on that site has a reason to reset it once more.
      const forget = async host => {
        const closed = vault.locked();
        if (closed) await vault.unlock('Sm0keVault1').catch(() => {});
        for (const entry of vault.forHost(host)) { try { vault.remove(entry.id); } catch { /* still closed */ } }
        if (closed) vault.close();
      };
      try {
        await ui("document.querySelector('.schedules-page .header-actions .button.primary').click(); true");
        await until(() => ui("Boolean(document.querySelector('.schedule-form [data-pick=kind]'))"), 3000);
        await ui("document.querySelector('.schedule-form [data-pick=kind]').click(); true");
        await until(() => ui("document.querySelectorAll('.picker-list [role=option]').length === 5"), 3000);
        await ui("document.querySelectorAll('.picker-list [role=option]')[4].click(); true");
        await until(() => ui("Boolean(document.querySelector('.schedule-form input[name=count]'))"), 3000);
        const form = await ui(`({ radios: [...document.querySelectorAll('.schedule-form .batch-access input[name=batch-access]')].map(input => input.value + (input.checked ? '*' : '')).join(),
          box: Boolean(document.querySelector('.schedule-form input[name=signUp]')) })`);
        await ui(`(() => {
          const set = (selector, value) => { const input = document.querySelector(selector); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); };
          set('.schedule-form input[name=name]', ${JSON.stringify(name)});
          set('.schedule-form input[name=count]', '2');
          document.querySelector('.schedule-form input[name=batch-scope-new]').click();
          document.querySelector('.schedule-form input[name=batch-access][value=full]').click();
          return true; })()`);
        const boxGone = await until(() => ui("!document.querySelector('.schedule-form input[name=signUp]')"), 3000);
        await ui("document.querySelector('.schedule-form .form-actions .button.primary').click(); true");
        const asked = await until(() => ui("Boolean(document.querySelector('.schedule-form .batch-confirm [data-confirm=batch]'))"), 5000);
        const says = asked ? await ui("document.querySelector('.schedule-form .batch-confirm .batch-confirm-full')?.textContent || ''") : '';
        if (asked) await ui("document.querySelector('.schedule-form .batch-confirm [data-confirm=batch]').click(); true");
        await until(() => service.schedules.list().some(item => item.name === name), 5000);
        const batch = service.schedules.list().find(item => item.name === name);
        const rowSays = await until(() => ui(`/全部权限|full access/.test(${row}?.textContent || '')`), 5000);
        if (!batch) { steps.batchAccessShown = JSON.stringify({ form, boxGone, asked, says }); return; }
        await ui(`${row}.querySelector('.search-actions .icon-button[title="立即运行"], .search-actions .icon-button[title="Run now"]').click(); true`);
        await until(() => ui("Boolean(document.querySelector('.schedules-page > .batch-confirm [data-confirm=batch]'))"), 5000);
        const runSays = await ui("document.querySelector('.schedules-page > .batch-confirm .batch-confirm-full')?.textContent || ''");
        await ui("document.querySelector('.schedules-page > .batch-confirm [data-confirm=batch]').click(); true");
        const over = await until(() => ['done', 'stopped', 'failed'].includes(service.schedules.get(batch.id)?.lastResult?.state), 60000);
        const result = service.schedules.get(batch.id)?.lastResult || {};
        const tries = service.assistant.batches.tries(batch.id);
        const of = key => tries.find(item => item.postingId === ids[key]) || {};
        const call = (key, tool) => smokeBatchSeen.find(item => item.postingId === ids[key] && item.name === tool);
        // ask, link, set: the form got the account's user name, the mail's link was opened, a new password typed.
        const resetCalls = smokeBatchSeen.filter(item => item.postingId === ids.reset && item.name === 'browser_reset_sign_in');
        const notices = (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-applying');
        steps.batchFullResets = over && resetCalls.map(item => `${item.input.step}:${item.ok && item.value.status}`).join() === 'ask:filled,link:opened,set:set'
          && sentFrom('areset.localhost').length === 1 && sentFrom('areset.localhost')[0].email === smokeApplicant.email
          && !new RegExp(`${token}|${smokeApplicant.email}`).test(JSON.stringify(resetCalls.map(item => item.value)))
          && (of('reset').did || []).includes('reset') && result.resets === 1 && notices.length === notesBefore + 1 && /重设了 1 个登录|1 sign-in reset/.test(notices[0]?.body || '')
          || JSON.stringify({ over, result, calls: resetCalls.map(item => [item.input.step, item.ok, item.value.status, item.value.error]), sent: forgotSent, reset: of('reset'), notice: notices[0]?.body || null });
        const awayCall = call('away', 'browser_open');
        steps.batchFullOpens = Boolean(awayCall?.ok) && awayCall.value.newSite === true && accessHits.includes('aother.localhost/access/elsewhere')
          && (of('away').did || []).includes('opened') && !(of('reset').did || []).includes('opened')
          || JSON.stringify({ call: awayCall || null, hits: accessHits, away: of('away') });
        await ui(`${row}.querySelector('.search-actions .icon-button[aria-expanded]').click(); true`);
        const listed = await until(() => ui(`(${row}?.querySelectorAll('.batch-tries li[data-outcome]').length || 0) === 2`), 8000);
        const did = listed ? await ui(`[...${row}.querySelectorAll('.batch-try-did')].map(item => item.textContent).join(' | ')`) : '';
        steps.batchAccessShown = form.radios === 'limited*,full' && form.box && boxGone && asked && /全部权限|full access/i.test(says) && says === runSays && rowSays
          && batch.options.access === 'full' && batch.options.signUp === true && /重设了登录|Reset a sign-in/.test(did) && /打开了别的网站|Opened another site/.test(did)
          || JSON.stringify({ form, boxGone, asked, says, runSays, rowSays, options: batch.options, listed, did });
        browser.command('closeAll');
        await forget('areset.localhost');
        // Started as a batch starts them.
        const startAs = (key, access) => { runs[key] = service.assistant.startApplication(ids[key], { batch: { id: 'smoke-access', scheduleId: 'smoke-access', signUp: access === 'full', access } }).conversation; };
        const humanChecked = batchHits['/batch/human/checked'] || 0;
        startAs('again', 'full');
        startAs('limited', 'limited');
        startAs('human', 'full');
        const ended = await until(() => ['again', 'limited', 'human'].every(key => runs[key].run.state === 'parked'), 60000);
        const outcome = key => ({ outcome: runs[key].run.outcome, reason: runs[key].run.reason || '', parked: runs[key].run.parked });
        const againCall = call('again', 'browser_reset_sign_in');
        steps.batchResetOnce = ended && againCall?.input.step === 'ask' && !againCall.ok && parkedFor(runs.again.run, 'reset')
          && /reset|重置|重设/i.test(outcome('again').reason) && sentFrom('areset.localhost').length === 1
          || JSON.stringify({ ended, call: againCall || null, ...outcome('again'), sent: forgotSent });
        const limitedCall = call('limited', 'browser_reset_sign_in');
        steps.batchLimitedNoReset = ended && Boolean(limitedCall) && !limitedCall.ok && parkedFor(runs.limited.run, 'reset') && !sentFrom('breset.localhost').length
          && !smokeBatchSeen.some(item => item.postingId === ids.limited && item.name === 'browser_reset_sign_in' && item.ok)
          || JSON.stringify({ ended, call: limitedCall || null, ...outcome('limited'), sent: forgotSent });
        const humanClick = call('human', 'browser_click');
        steps.batchFullHumanHeld = ended && Boolean(humanClick) && !humanClick.ok && parkedFor(runs.human.run, 'human') && /human|人机|person/i.test(outcome('human').reason)
          && (batchHits['/batch/human/checked'] || 0) === humanChecked
          || JSON.stringify({ ended, click: humanClick || null, ...outcome('human'), checked: batchHits['/batch/human/checked'] || 0 });
        browser.command('closeAll');
        // Reading mail is off in Settings: full access reads the code all the same (the stand-in mail finds none),
        // limited access waits for the user without asking the mail.
        const asksBefore = smokeMailAsks.length;
        startAs('code', 'full');
        startAs('codeLimited', 'limited');
        const mailEnded = await until(() => ['code', 'codeLimited'].every(key => runs[key].run.state === 'parked'), 60000);
        const codeCall = call('code', 'browser_mail_code');
        const asks = smokeMailAsks.slice(asksBefore);
        steps.batchFullMailOff = mailEnded && Boolean(codeCall?.ok) && codeCall.value.status === 'no-mail' && asks.join() === 'mail-code' && parkedFor(runs.code.run, 'mail')
          && !/mail is off|from the mail is off/.test(outcome('code').reason)
          || JSON.stringify({ mailEnded, call: codeCall || null, asks, ...outcome('code') });
        steps.batchLimitedMailOff = mailEnded && parkedFor(runs.codeLimited.run, 'mail')
          && call('codeLimited', 'browser_mail_code')?.value.status === 'off' && /mail|邮件|邮箱/i.test(outcome('codeLimited').reason) && asks.length === 1
          || JSON.stringify({ mailEnded, call: call('codeLimited', 'browser_mail_code') || null, asks, ...outcome('codeLimited') });
      } finally {
        smokeMailbox.link = '';
        await forget('areset.localhost');
        await api('/api/assistant/settings', 'PATCH', { mailCodes: mailBefore });
        for (const run of Object.values(runs)) if (run.run?.state !== 'done') await api(`/api/assistant/conversations/${run.id}/stop`, 'POST');
        const made = service.schedules.list().find(item => item.name === name);
        if (made) { service.schedules.stop(made.id); service.schedules.remove(made.id); }
        for (const id of Object.values(ids)) {
          const tracked = service.repo.applicationForPosting(id);
          if (tracked) service.repo.deleteApplication?.(tracked.id);
          service.repo.removePosting(id);
        }
        browser.command('closeAll');
      }
    }
    // 定时投递: a batch of count 2 on four stand-in jobs, made and run from the 定时 page with its second yes. Exactly
    // one is sent and recorded; the human check is never clicked; the question about a visa sponsor, which the
    // profile does not answer, is not answered; the gone job costs no step; one notification; the run's list says all
    // four as they went; and the assistant's switch stays on manual confirm, with no card asked, throughout.
    async function batchSteps() {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const api = async (route, method = 'GET', body) => (await fetch(`${origin}${route}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(body || {}), headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } }) })).json();
      service.repo.updateSettings({ applicant: smokeApplicant });
      const jobs = { go: '2026-12-06', gone: '2026-12-05', human: '2026-12-04', fact: '2026-12-03' };
      const ids = {};
      for (const [key, posted] of Object.entries(jobs)) {
        const item = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-batch-${key}`, title: `Batch ${key} analyst`, company: `Batch ${key} Co`,
          jobUrl: `${base}/batch/${key}`, datePosted: posted, description: 'SQL and dashboards.' }));
        service.repo.setPostingStatus(item.id, 'saved');
        ids[key] = item.id;
      }
      // After the other families the profile holds jobs of theirs that a batch could pick: they are set aside for
      // the run (as not interested) and put back after, so that the batch sees only its four.
      const asideStatus = service.db.prepare("SELECT id, status FROM postings WHERE status IN ('saved', 'new')").all().filter(row => !Object.values(ids).includes(row.id));
      const setStatus = service.db.prepare('UPDATE postings SET status = ? WHERE id = ?');
      for (const row of asideStatus) setStatus.run('dismissed', row.id);
      const batchName = 'Smoke applying';
      const row = `[...document.querySelectorAll('.schedule-list li')].find(li => li.querySelector('strong')?.textContent === ${JSON.stringify(batchName)})`;
      const notesBefore = (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-applying').length;
      const modeBefore = (await api('/api/assistant')).settings.apply;
      let cards = 0;
      const watch = setInterval(() => { ui("document.querySelectorAll('.asst-confirm:not(.asst-schedule-card), .approval-card, [data-approval]').length").then(count => { cards += count; }).catch(() => {}); }, 250);
      try {
        // Made on the page: the kind, count 2, saved jobs only; Add asks once more, and only the second yes saves it.
        await ui("document.querySelector('.schedules-page .header-actions .button.primary').click(); true");
        await until(() => ui("Boolean(document.querySelector('.schedule-form [data-pick=kind]'))"), 3000);
        await ui("document.querySelector('.schedule-form [data-pick=kind]').click(); true");
        await until(() => ui("document.querySelectorAll('.picker-list [role=option]').length === 5"), 3000);
        await ui("document.querySelectorAll('.picker-list [role=option]')[4].click(); true");
        await until(() => ui("Boolean(document.querySelector('.schedule-form input[name=count]'))"), 3000);
        await ui(`(() => {
          const set = (selector, value) => { const input = document.querySelector(selector); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); };
          set('.schedule-form input[name=name]', ${JSON.stringify(batchName)});
          set('.schedule-form input[name=count]', '2');
          document.querySelector('.schedule-form input[name=batch-scope-new]').click();
          document.querySelector('.schedule-form .form-actions .button.primary').click();
          return true; })()`);
        const asked = await until(() => ui("Boolean(document.querySelector('.schedule-form .batch-confirm [data-confirm=batch]'))"), 5000);
        const notYet = !service.schedules.list().some(item => item.name === batchName);
        if (asked) await ui("document.querySelector('.schedule-form .batch-confirm [data-confirm=batch]').click(); true");
        await until(() => service.schedules.list().some(item => item.name === batchName), 5000);
        const batch = service.schedules.list().find(item => item.name === batchName);
        steps.batchConfirmed = asked && notYet && batch?.kind === 'apply_batch' && batch.options.count === 2 && batch.options.scope.join() === 'saved' && batch.createdBy === 'user'
          || JSON.stringify({ asked, notYet, batch: batch || null });
        if (!batch) return;
        // Run now asks too; then the run goes, and ends with its count of tries.
        await until(() => ui(`Boolean(${row})`), 5000);
        await ui(`${row}.querySelector('.search-actions .icon-button[title="立即运行"], .search-actions .icon-button[title="Run now"]').click(); true`);
        await until(() => ui("Boolean(document.querySelector('.schedules-page > .batch-confirm [data-confirm=batch]'))"), 5000);
        await ui("document.querySelector('.schedules-page > .batch-confirm [data-confirm=batch]').click(); true");
        const over = await until(() => ['done', 'stopped', 'failed'].includes(service.schedules.get(batch.id)?.lastResult?.state), 90000);
        const result = service.schedules.get(batch.id)?.lastResult || {};
        const tries = service.assistant.batches.tries(batch.id);
        const of = key => tries.find(item => item.postingId === ids[key]) || {};
        const seenFor = key => smokeBatchSeen.filter(item => item.postingId === ids[key]);
        const sentClicks = seenFor('go').filter(item => item.name === 'browser_click');
        steps.batchSentOne = over && result.sent === 1 && result.tried === 3 && result.parked === 2 && result.failed === 0 && result.needsUser === 0
          && of('go').outcome === 'submitted' && Boolean(service.repo.applicationForPosting(ids.go))
          && batchHits['/batch/go/sent'] === 1 && sentClicks.length === 1 && sentClicks[0].value.allowed === 'schedule'
          && !service.repo.applicationForPosting(ids.human) && !service.repo.applicationForPosting(ids.fact)
          || JSON.stringify({ over, result, go: of('go'), hits: batchHits, clicks: sentClicks.map(item => [item.ok, item.value.allowed || item.value.error]) });
        const humanClick = seenFor('human').find(item => item.name === 'browser_click');
        steps.batchHumanUntouched = parkedFor(of('human'), 'human') && of('human').status === 'parked' && of('human').parked.tab === 'live'
          && /human|人机|person/i.test(of('human').reason) && Boolean(humanClick) && !humanClick.ok
          && !batchHits['/batch/human/checked'] && !batchHits['/batch/human/sent']
          || JSON.stringify({ human: of('human'), click: humanClick || null, hits: batchHits });
        const factClick = seenFor('fact').find(item => item.name === 'browser_click');
        const fact = of('fact');
        const page = window.contentView.children.find(child => child.webContents?.getURL() === `${base}/batch/fact`)?.webContents;
        const saved = page && await page.executeJavaScript("document.querySelector('[name=first]').value");
        const missing = fact.parked?.missing || [];
        const run = (await api('/api/assistant/runs')).runs.find(item => item.id === fact.conversationId);
        steps.batchFactUnanswered = parkedFor(fact, 'missing') && fact.status === 'parked' && fact.parked.tab === 'live'
          && parkedFor(run, 'missing') && run.status === 'parked' && run.tryId === fact.id && run.scheduleId === batch.id
          && JSON.stringify(run.parked.missing) === JSON.stringify(missing) && missing.length === 2 && missing[0].id !== missing[1].id
          && /sponsorship/i.test(missing[0].label) && /salary/i.test(missing[1].label) && missing.every(q => q.required && q.id && q.kind)
          && Boolean(factClick) && !factClick.ok && saved === 'Smoke'
          && !batchHits['/batch/fact/checked'] && !batchHits['/batch/fact/sent'] && !/\bNo\b|\bYes\b/.test(JSON.stringify([missing, fact.reason]))
          && /2/.test(fact.reason)
          || JSON.stringify({ fact, run, saved, click: factClick || null, hits: batchHits });
        steps.batchClosedFree = of('gone').outcome === 'closed' && of('gone').steps === 0 && Boolean(of('gone').conversationId) && seenFor('gone').length === 0
          && Boolean(service.repo.getPosting(ids.gone)?.closedAt) && result.closed === 1
          || JSON.stringify({ gone: of('gone'), seen: seenFor('gone').length, closedAt: service.repo.getPosting(ids.gone)?.closedAt || null });
        const notices = (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-applying');
        const parkedNotices = (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-parked' && item.refId === fact.conversationId);
        steps.batchOneNotice = notices.length === notesBefore + 1 && /投出 1|Sent 1/.test(notices[0]?.body || '') && parkedNotices.length === 1
          || JSON.stringify({ notices: notices.slice(0, 2), parkedNotices });
        // The run's list on the page: its counts, and each of the four as it went.
        await ui(`${row}.querySelector('.search-actions .icon-button[aria-expanded]').click(); true`);
        const listed = await until(() => ui(`(${row}?.querySelectorAll('.batch-tries li[data-outcome]').length || 0) === 4`), 8000);
        const shown = listed ? await ui(`[...${row}.querySelectorAll('.batch-tries li[data-outcome]')].map(li =>
          li.querySelector('.batch-try-outcome.parked') ? 'parked' : li.dataset.outcome).sort().join()`) : '';
        const head = listed ? await ui(`${row}.querySelector('.batch-run-head').textContent`) : '';
        const totals = [/投出 1|Sent 1/, /待核实 0|to check 0/, /等待处理 2|waiting for you 2/, /没成 0|did not go through 0/, /已关闭 1|closed 1/];
        steps.batchListTrue = listed && shown === 'closed,parked,parked,submitted' && totals.every(pattern => pattern.test(head))
          && result.unconfirmed === 0 && result.sent === 1 && result.parked === 2 && result.failed === 0 && result.closed === 1
          || JSON.stringify({ listed, shown, head, result });
        // Fill the outstanding answers in the fixture. Continuing an already ended batch must keep the original tab,
        // schedule permission, application, and try. An operator's double press must never send the form twice.
        const before = service.assistant.batches.sentToday();
        const resumed = { calls: 0 };
        if (page && run && fact.conversationId) {
          const previous = service.repo.getSettings().applicant;
          smokeResumes.set(fact.conversationId, resumed);
          try {
            service.repo.updateSettings({ applicant: { ...smokeApplicant, needsSponsorship: 'no', salary: '95000' } });
            await page.executeJavaScript(`(() => {
              document.querySelector('[name=sponsorship][value=no]').checked = true;
              document.querySelector('[name=salary]').value = '95000';
              return true;
            })()`);
            const route = `/api/assistant/runs/${fact.conversationId}/resume`;
            await Promise.all([api(route, 'POST'), api(route, 'POST')]);
            await until(() => service.assistant.batches.tries(batch.id).some(item => item.id === fact.id && item.outcome === 'submitted'), 15000);
          } finally {
            smokeResumes.delete(fact.conversationId);
            service.repo.updateSettings({ applicant: previous });
          }
        }
        const finished = service.assistant.batches.tries(batch.id);
        const same = finished.find(item => item.id === fact.id);
        steps.batchResumeParked = resumed.calls === 1 && resumed.allowed === 'schedule' && finished.length === tries.length
          && same?.conversationId === fact.conversationId && same.outcome === 'submitted' && same.endedAt && !same.parked
          && same.steps > fact.steps && service.assistant.batches.sentToday() === before + 1
          && batchHits['/batch/fact'] === 1 && batchHits['/batch/fact/sent'] === 1 && !batchHits['/batch/fact/checked']
          || JSON.stringify({ resumed, before, same, hits: batchHits });
        await gateSteps(api);
        await accessSteps(api);
        const modeAfter = (await api('/api/assistant')).settings.apply;
        steps.batchSwitchKept = modeBefore === 'confirm' && modeAfter === 'confirm' && cards === 0 || JSON.stringify({ modeBefore, modeAfter, cards });
      } finally {
        clearInterval(watch);
        for (const row of asideStatus) setStatus.run(row.status, row.id);
        const made = service.schedules.list().find(item => item.name === batchName);
        if (made) { service.schedules.stop(made.id); service.schedules.remove(made.id); }
        for (const id of Object.values(ids)) {
          const tracked = service.repo.applicationForPosting(id);
          if (tracked) service.repo.deleteApplication?.(tracked.id);
          service.repo.removePosting(id);
        }
        browser.command('closeAll');
      }
    }
  }

  // ── family: groups ── 标签页分组 and what a run sends, by its own posting (run-records). A 定时投递 run's tabs are a
  // group of their own; at its end the tab that sent goes and the others sleep there, holding no page, with their jobs;
  // they live through a restart, wake when clicked, and go with 关闭整组 or seven days after the run. The browser
  // holds 50 tabs, sleeping ones included; a run waits for room to start, and ends when the room runs out.
  async function groupsSteps() {
    await recordSteps();
    await groupSteps();

    // 标签页分组: a run of three (one sends, one sends a form whose next page says nothing, one is left for the user)
    // leaves a group of two asleep, which a restart keeps; the 定时 page says so and opens the browser on it. One
    // clicked wakes with its job, and sent there by hand is recorded for it (A13). Forty asleep hold no page; fifty
    // tabs is the most; a run needs one slot, including one reclaimed from an ended schedule.
    // 关闭整组 closes a group; one whose run ended more than seven days ago goes by itself.
    async function groupSteps() {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const api = async (route, method = 'GET', body) => (await fetch(`${origin}${route}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(body || {}), headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } }) })).json();
      const at = (host, route) => `http://g${host}.localhost:${site.address().port}${route}`;
      const jobs = { sent: ['sent', at('sent', '/groups/form?k=sent&to=thanks')], unsure: ['unsure', at('unsure', '/groups/form?k=unsure&to=saved')],
        hand: ['hand', at('hand', '/groups/form?k=hand&to=thanks')], room1: ['room', at('room', '/groups/form?k=room1&to=saved')],
        room2: ['room', at('room', '/groups/form?k=room2&to=saved')], room3: ['room', at('room', '/groups/form?k=room3&to=saved')],
        talk1: ['talk', at('talk', '/groups/form?k=talk1&to=thanks')], talk2: ['talk', at('talk', '/groups/form?k=talk2&to=thanks')] };
      const ids = {};
      for (const [key, [what, jobUrl]] of Object.entries(jobs)) {
        ids[key] = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-groups-${key}`, title: `Group ${what} analyst`, company: `Group ${key} Co`,
          jobUrl, description: 'SQL and dashboards.' })).id;
      }
      const aside = service.db.prepare("SELECT id, status FROM postings WHERE status IN ('saved', 'new')").all().filter(row => !Object.values(ids).includes(row.id));
      const setStatus = service.db.prepare('UPDATE postings SET status = ? WHERE id = ?');
      for (const row of aside) setStatus.run('dismissed', row.id);
      for (const key of ['sent', 'unsure', 'hand']) service.repo.setPostingStatus(ids[key], 'saved');
      for (const key of ['room1', 'room2', 'room3', 'talk1', 'talk2']) setStatus.run('dismissed', ids[key]);
      const postings = () => service.db.prepare('SELECT COUNT(*) AS n FROM postings').get().n;
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const tabAt = test => window.contentView.children.find(child => test(child.webContents?.getURL() || ''))?.webContents || null;
      const settled = async test => until(() => { const contents = tabAt(test); return Boolean(contents && !contents.isLoading()); }, 10000);
      const notices = async () => (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-applying');
      const renderers = () => app.getAppMetrics().filter(item => item.type === 'Tab').length;
      const name = 'Smoke groups';
      const roomName = 'Smoke groups room';
      const before = postings();
      const switchBefore = browser.state().autoTrack;
      const parallelBefore = service.assistant.settings().parallel;
      // Dayjob's own daily jobs (08:30) hold the queue for about a minute when the clock passes their time in this part.
      const builtinOff = service.schedules.list().filter(item => item.builtin && item.enabled).map(item => item.id);
      for (const id of builtinOff) service.schedules.update(id, { enabled: false });
      const plainAt = at('plain', '/groups/saved');
      try {
        browser.command('closeAll');
        // A page of the user's on show, so that the run's tabs are not.
        browser.show(plainAt);
        await settled(now => now === plainAt);
        const made = await api('/api/schedules', 'POST', { kind: 'apply_batch', name, rule: { kind: 'daily', time: '06:00' }, options: { count: 3, scope: ['saved'], signUp: false }, confirm: true });
        service.schedules.runNow(made.id);
        const over = await until(() => ['done', 'stopped', 'failed'].includes(service.schedules.get(made.id)?.lastResult?.state), 60000);
        const run = service.schedules.get(made.id)?.runs?.[0] || null;
        const groupId = run?.result?.group || '';
        const tries = service.assistant.batches.tries(made.id);
        const of = key => tries.find(item => item.postingId === ids[key])?.outcome || '';
        const groupNow = () => browser.state().groups.find(item => item.id === groupId) || null;
        const strip = () => browser.state().tabs;
        const group = groupNow();
        steps.groupMade = over && groupId === `run-${made.id}-${run.id}` && /^Smoke groups · \d\d-\d\d \d\d:\d\d$/.test(group?.name || '') && group.scheduleId === made.id
          && of('sent') === 'submitted' && of('unsure') === 'unconfirmed' && of('hand') === 'needs-user'
          && tries.every(item => item.state === 'done' && !item.parked)
          || JSON.stringify({ over, run: run && { id: run.id, state: run.state, result: run.result }, group, tries: tries.map(item => [item.postingId, item.outcome, item.reason]) });
        // The one that sent is closed; the other two sleep in the group (待核实 too); the user's page is as it was.
        const members = strip().filter(item => item.group === groupId);
        const sentLeft = strip().some(item => /gsent\.localhost/.test(item.url));
        const plain = strip().find(item => item.url === plainAt);
        steps.groupSleepsAtEnd = Boolean(group) && group.count === 2 && group.asleep === 2 && !group.working && group.endedAt > 0 && members.length === 2 && members.every(item => item.asleep)
          && members.some(item => /gunsure\.localhost/.test(item.url)) && members.some(item => /ghand\.localhost/.test(item.url)) && !sentLeft
          && Boolean(plain) && !plain.asleep && browser.state().activeId === plain.id && !tabAt(now => /g(unsure|hand)\.localhost/.test(now))
          || JSON.stringify({ group, strip: strip(), active: browser.state().activeId });
        // The 定时 page: the run left two tabs, both asleep; "在浏览器里看" opens the browser with the group unfolded.
        await ui("document.querySelector('.pkey[data-view=searches]').click(); true");
        await until(() => ui("Boolean(document.querySelector('.searches-page .page-switch'))"), 5000);
        await ui("document.querySelector('.page-switch button:nth-child(2)').click(); true");
        const row = `[...document.querySelectorAll('.schedule-list li')].find(li => li.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
        await until(() => ui(`Boolean(${row})`), 5000);
        await ui(`${row}.querySelector('.search-actions .icon-button[aria-expanded]').click(); true`);
        const said = await until(() => ui(`/留下 2 个标签页（2 个在休眠）|Left 2 tabs \\(2 asleep\\)/.test(${row}.querySelector('.batch-run-tabs')?.textContent || '')`), 8000);
        if (said) await ui(`${row}.querySelector('[data-open-group]').click(); true`);
        const unfolded = await until(() => ui(`Boolean(document.querySelector('.browser-page .browser-group.open[data-group=${JSON.stringify(groupId)}]'))`), 8000);
        const shownTabs = unfolded ? await ui(`document.querySelectorAll('.browser-group[data-group=${JSON.stringify(groupId)}] .asleep').length`) : 0;
        steps.groupOnPage = said && unfolded && shownTabs === 2 || JSON.stringify({ said, unfolded, shownTabs, text: await ui(`${row}?.querySelector('.batch-runs')?.textContent || ''`).catch(() => '') });
        // A restart: the group, its two sleepers and their jobs come back as they were.
        const kept = browser.keptNow();
        const keptHand = (kept.tabs || []).find(item => /ghand\.localhost/.test(item.url));
        browser.restoreKept(kept);
        const back = groupNow();
        steps.groupSurvivesRestart = Boolean(back) && back.count === 2 && back.asleep === 2 && back.endedAt === group?.endedAt && back.name === group?.name && keptHand?.posting === ids.hand && keptHand?.group === groupId
          || JSON.stringify({ kept, back });
        // Clicked, the hand one wakes in its group, with its page; sent there by hand (自动收录 on), it is the job's.
        const sleeper = strip().find(item => /ghand\.localhost/.test(item.url));
        const handAt = sleeper?.url || '';
        let woke = null;
        try { woke = sleeper ? browser.command('switch', sleeper.id) : null; } catch (error) { woke = { error: error.message }; }
        const loaded = await settled(now => now === handAt);
        const awake = strip().find(item => item.id === sleeper?.id);
        steps.groupWakes = Boolean(loaded) && Boolean(awake) && !awake.asleep && awake.group === groupId && browser.state().activeId === sleeper.id && groupNow()?.count === 2 && groupNow()?.asleep === 1
          || JSON.stringify({ sleeper, woke, loaded, awake, group: groupNow() });
        browser.setAutoTrack(true);
        await delay(800);
        if (loaded) await tabAt(now => now === handAt).executeJavaScript("document.querySelector('form').requestSubmit(); true");
        const recorded = await until(() => service.repo.applicationForPosting(ids.hand), 12000);
        const handApp = service.repo.applicationForPosting(ids.hand);
        steps.groupKeepsPosting = Boolean(recorded) && Boolean(handApp) && !handApp.toCheckAt && postings() === before
          || JSON.stringify({ recorded, handApp: handApp || null, postings: [before, postings()], tabs: strip() });
        browser.setAutoTrack(switchBefore);
        // An application taken up again (the same run) whose tab sleeps: its first look wakes the tab, waits for its
        // page and reads it; the tab is in its group and keeps its job.
        const unsureKept = (browser.keptNow().tabs || []).find(item => /gunsure\.localhost/.test(item.url)) || {};
        const again = { by: 'assistant', run: { key: unsureKept.run, own: true, job: 'Group unsure analyst', group: { id: groupId, name: group?.name || '', scheduleId: made.id, runId: String(run?.id || '') } } };
        const againRead = await browser.agent('read', {}, again).then(value => ({ value }), error => ({ error: `${error.status} ${error.message}` }));
        const againTab = strip().find(item => /gunsure\.localhost/.test(item.url));
        const againKept = (browser.keptNow().tabs || []).find(item => /gunsure\.localhost/.test(item.url));
        steps.groupResumeReads = Boolean(unsureKept.run) && !againRead.error && /Your answers are kept/.test(JSON.stringify(againRead.value)) && Boolean(againTab) && !againTab.asleep
          && againTab.group === groupId && againKept?.posting === ids.unsure && againKept.run === unsureKept.run
          || JSON.stringify({ run: unsureKept.run || null, read: againRead.error || JSON.stringify(againRead.value).slice(0, 200), tab: againTab || null, kept: againKept || null });
        browser.endRun(unsureKept.run);
        // A sent application's tab on show when it ended stays while the user looks at it, and goes once they leave.
        const shownKey = `smoke-groups-shown-${Date.now()}`;
        const shownAt = at('shown', '/groups/thanks?k=shown');
        await browser.agent('open', { url: shownAt, newTab: true }, { by: 'assistant', run: { key: shownKey, own: true, job: 'Group shown analyst' } });
        const shownTab = strip().find(item => item.url === shownAt);
        if (shownTab) browser.command('switch', shownTab.id);
        browser.endRun(shownKey, { close: true });
        const stays = strip().some(item => item.url === shownAt);
        browser.command('switch', strip().find(item => item.url === plainAt)?.id);
        const goes = await until(() => !strip().some(item => item.url === shownAt), 3000);
        steps.groupSentShownCloses = Boolean(shownTab) && stays && goes || JSON.stringify({ shownTab: shownTab || null, stays, goes, strip: strip() });
        // A restart assigns fresh tab ids, including the user's page.
        const restoredPlain = strip().find(item => item.url === plainAt);
        // The manual send above has now left the screen. The unfinished application still links both ways.
        const handGone = await until(() => !strip().some(item => item.id === sleeper?.id), 8000);
        const findId = unsureKept.run;
        const toChat = `.browser-bar [data-conversation="${findId}"]`;
        const toPage = `.asst-pages[data-pages="${findId}"]`;
        const pressLink = selector => until(() => ui(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b) return false; b.click(); return true; })()`), 6000);
        if (againTab) browser.command('switch', againTab.id);
        const openedChat = await pressLink(toChat);
        browser.command('switch', restoredPlain.id);
        const openedPage = openedChat && await pressLink(toPage);
        const found = openedPage && await until(() => browser.state().activeId === againTab?.id, 5000);
        steps.convFind = Boolean(handGone && found && againTab.conversation === findId) || JSON.stringify({ handGone, openedChat, openedPage, found, findId, againTab });
        browser.command('switch', restoredPlain.id);
        // Keep the two-page close test: the manual page is gone, so open a second page for the unfinished one.
        await browser.agent('open', { url: at('more', '/groups/saved'), newTab: true }, again);
        browser.endRun(unsureKept.run);
        // 关闭整组, on the strip: asked once, then the group and its tabs go; the user's page stays.
        const chip = `document.querySelector('.browser-group[data-group=${JSON.stringify(groupId)}]')`;
        await until(() => ui(`Boolean(${chip}?.querySelector('.browser-tab-close'))`), 5000);
        await ui(`${chip}.querySelector('.browser-tab-close').click(); true`);
        const asked = await until(() => ui(`/关闭这 2 个|Close these 2/.test(${chip}?.querySelector('.browser-group-ask')?.textContent || '')`), 5000);
        const stillThere = Boolean(groupNow());
        if (asked) await ui(`${chip}.querySelector('.browser-group-ask .link-button').click(); true`);
        const closed = await until(() => !groupNow() && !strip().some(item => item.group === groupId), 5000);
        const chipGone = await until(() => ui(`!${chip}`), 5000);
        steps.groupClosed = asked && stillThere && closed && chipGone && strip().some(item => item.url === plainAt)
          || JSON.stringify({ asked, stillThere, closed, chipGone, strip: strip() });
        // 对话分组: the connection works on the page on show, but opening a URL never borrows it.
        const contextFor = (key, own = false) => ({ by: 'assistant', takeover: true, run: { key, own,
          group: { id: `conv-${key}`, kind: own ? 'application' : 'conversation', name: 'Private question', conversationId: key } } });
        const first = contextFor('first');
        const second = contextFor('second');
        const other = contextFor('other', true);
        const firstAt = at('first', '/groups/saved');
        const firstPage = (await browser.agent('open', { url: firstAt }, first)).page;
        const secondPage = (await browser.agent('open', { url: jobs.talk1[1] }, second)).page;
        const stillPlain = () => strip().some(item => item.id === restoredPlain.id && item.url === plainAt && !item.conversation);
        steps.convGroups = stillPlain() && firstPage.group === 'conv-first' && secondPage.group === 'conv-second' && strip().some(item => item.id === firstPage.id && item.url === firstAt)
          || JSON.stringify(strip());
        browser.endReply('first');
        browser.setAutoTrack(true);
        const send = async address => {
          // A plain chat has no posting key. Give its form the three visible fields required for automatic tracking.
          await tabAt(url => url === address).executeJavaScript(`document.querySelector('form').insertAdjacentHTML('afterbegin',
            '<label>Email <input type="email" name="email"></label><label>Phone <input type="tel" name="phone"></label>'); true`);
          await browser.agent('read', {}, second);
          return browser.agent('click', { text: 'Submit application' }, second);
        };
        const sentFirst = await send(jobs.talk1[1]);
        const keptDuring = browser.keptNow().tabs.some(item => item.conversation === 'second');
        browser.endReply('second');
        const shownStill = strip().some(item => item.id === secondPage.id);
        const snapshot = browser.keptNow();
        const onDisk = () => fs.readFileSync(path.join(profileDir, 'browser.json'), 'utf8');
        const privateAtStart = !onDisk().includes('Private question');
        browser.nameGroup('first', { name: 'Kept question', keep: true });
        const named = onDisk().includes('Kept question');
        browser.nameGroup('first', { name: '', keep: false });
        const retracted = !onDisk().includes('Kept question');
        browser.command('switch', firstPage.id);
        steps.convSentCloses = Boolean(sentFirst.recorded && keptDuring && shownStill && !strip().some(item => item.id === secondPage.id) && strip().some(item => item.id === firstPage.id))
          || JSON.stringify({ sentFirst, keptDuring, shownStill, strip: strip() });
        // A job that was sent is never sent again, so the next one is another job.
        const next = (await browser.agent('open', { url: jobs.talk2[1] }, second)).page;
        const submitted = await send(jobs.talk2[1]);
        browser.endReply('second');
        const takenAt = at('taken', '/groups/saved');
        browser.go(takenAt);
        const taken = await settled(url => url === takenAt);
        browser.command('switch', firstPage.id);
        steps.convTakenOver = Boolean(submitted.recorded && taken && strip().some(item => item.id === next.id && item.url === takenAt && !item.conversation && !item.group))
          || JSON.stringify({ submitted, taken, strip: strip() });
        const own = (await browser.agent('open', { url: at('other', '/groups/saved') }, other)).page;
        await browser.agent('tabs', { action: 'switch', tabId: restoredPlain.id }, other);
        browser.endRun('other', { close: true });
        steps.convUserTabStays = stillPlain() && !strip().some(item => item.id === own.id) || JSON.stringify(strip());
        browser.restoreKept(snapshot);
        await until(() => strip().some(item => item.url === plainAt), 10000);
        steps.convRestart = privateAtStart && named && retracted && !JSON.stringify(snapshot).includes('Private question') && strip().some(item => item.group === 'conv-first' && item.conversation === 'first')
          && !strip().some(item => item.conversation === 'second') && strip().some(item => item.url === plainAt) || JSON.stringify({ privateAtStart, named, retracted, snapshot, strip: strip() });
        browser.setAutoTrack(switchBefore);
        // Opening six jobs that need user input keeps five live, without discarding the oldest job.
        browser.restoreKept({});
        browser.show(plainAt);
        await settled(url => url === plainAt);
        const parkedKeys = [];
        for (let i = 0; i < 6; i++) {
          const key = 'waiting-' + i;
          parkedKeys.push(key);
          const run = { key, own: true, job: key, group: { id: 'wait-group', name: 'Waiting', scheduleId: made.id, runId: String(i) } };
          await browser.agent('open', { url: at('wait', `/groups/form?k=${key}&to=thanks`) }, { by: 'assistant', run });
          browser.parkRun(key, { kind: 'missing', since: new Date(Date.now() + i).toISOString() });
        }
        browser.restRuns([], { endGroup: 'wait-group' });
        const places = await Promise.all(parkedKeys.map(async key => (await browser.parkStatus(key)).tab));
        // The browser's own check must hold when memory is collected in the middle of it: its page lives with its view.
        require('node:v8').setFlagsFromString('--expose-gc');
        const collect = require('node:vm').runInNewContext('gc');
        const recovered = async () => {
          const checking = browser.recover(parkedKeys);
          for (let i = 0; i < 5; i++) { await new Promise(resolve => setTimeout(resolve, 5)); collect(); }
          return checking;
        };
        steps.groupParkedTabs = places.join() === 'sleeping,live,live,live,live,live'
          && browser.space().reclaimable === 0 && browser.space().open === 7
          && await recovered() && browser.space().open === 7
          || JSON.stringify({ places, room: browser.space() });
        for (const key of parkedKeys) browser.parkRun(key, null);
        // Forty asleep (a group read back as at a start) hold no page: no renderer more than none.
        browser.restoreKept({});
        await delay(2500);
        const none = renderers();
        const many = { tabs: Array.from({ length: 40 }, (_, index) => ({ url: at('many', `/groups/form?k=m${index}&to=saved`), title: `Many ${index}`, group: 'smoke-many' })),
          activeTab: -1, groups: [{ id: 'smoke-many', kind: 'schedule', name: 'Smoke many', scheduleId: made.id, runId: String(run.id), endedAt: Date.now() }] };
        browser.restoreKept(many);
        await delay(2500);
        const forty = renderers();
        const manyGroup = browser.state().groups.find(item => item.id === 'smoke-many');
        steps.groupSleepFree = forty <= none && manyGroup?.count === 40 && manyGroup.asleep === 40 && browser.state().room.open === 40
          || JSON.stringify({ none, forty, manyGroup, room: browser.state().room });
        // At fifty the oldest sleeper of an ended schedule makes room, leaving all other tabs alone.
        for (let index = 0; index < 10; index += 1) browser.command('new');
        const full = browser.space();
        const oldTabs = browser.state().tabs;
        browser.command('new');
        const keptIds = new Set(browser.state().tabs.map(item => item.id));
        steps.reclaimOldest = full.open === 50 && full.free === 0 && full.reclaimable === 40 && browser.space().open === 50
          && browser.space().reclaimable === 39 && oldTabs.filter(item => !keptIds.has(item.id)).length === 1
          && oldTabs.some(item => item.url === many.tabs[0].url && !keptIds.has(item.id))
          || JSON.stringify({ full, room: browser.space(), lost: oldTabs.filter(item => !keptIds.has(item.id)) });
        // User tabs are never reclaimed. With fifty of those a new one must still be refused.
        browser.restoreKept({ tabs: many.tabs.map(({ url, title }) => ({ url, title })), activeTab: -1 });
        for (let index = 0; index < 10; index += 1) browser.command('new');
        let refused = '';
        try { browser.command('new'); } catch (error) { refused = error.message; }
        // (Only told: renderer processes with no tab, with the forty asleep, and with ten more awake beside them.)
        await delay(1500);
        steps.groupRenderers = { none, forty, tenAwake: renderers() };
        steps.fiftyTabs = /50 tabs/.test(refused) && browser.state().room.open === 50 && browser.state().room.free === 0 || JSON.stringify({ refused, room: browser.state().room });
        // No room: a run due now waits, said once; "Run now" is refused with the room's words.
        await api('/api/assistant/settings', 'PATCH', { parallel: 1 });
        for (const key of ['sent', 'unsure', 'hand']) setStatus.run('dismissed', ids[key]);
        for (const key of ['room1', 'room2', 'room3']) service.repo.setPostingStatus(ids[key], 'saved');
        const roomMade = await api('/api/schedules', 'POST', { kind: 'apply_batch', name: roomName, rule: { kind: 'daily', time: '06:00' }, options: { count: 3, scope: ['saved'], signUp: false }, confirm: true });
        const noticesBefore = (await notices()).length;
        service.db.prepare('UPDATE schedules SET next_run_at = ? WHERE id = ?').run(new Date(Date.now() - 20000).toISOString(), roomMade.id);
        service.schedules.tick();
        service.schedules.tick();
        const waiting = service.schedules.get(roomMade.id)?.lastResult || null;
        let runNowWords = '';
        try { service.schedules.runNow(roomMade.id); } catch (error) { runNowWords = error.message; }
        const told = await notices();
        steps.batchWaitsForRoom = waiting?.state === 'waiting' && waiting.reason === 'no-room' && waiting.needed === 1 && waiting.open === 50 && told.length === noticesBefore + 1
          && /还没开始|has not started/.test(told[0]?.title || '') && /no room in the Dayjob browser/.test(runNowWords) && !service.schedules.get(roomMade.id)?.runs?.length
          || JSON.stringify({ waiting, told: told.slice(0, 2), runNowWords });
        // One free slot is sufficient. A new parked tab still belongs to the applicant and cannot be reclaimed.
        const blanks = browser.state().tabs.filter(item => !item.asleep && item.url === 'about:blank');
        for (const item of blanks.slice(0, 1)) browser.command('close', item.id);
        const free = browser.state().room.free;
        service.schedules.tick();
        const roomOver = await until(() => ['done', 'stopped', 'failed'].includes(service.schedules.get(roomMade.id)?.lastResult?.state), 60000);
        const roomRun = service.schedules.get(roomMade.id)?.runs?.[0] || null;
        const roomTries = service.assistant.batches.tries(roomMade.id);
        steps.batchStartsWhenRoom = free === 1 && roomOver && ['schedule', 'catch-up'].includes(roomRun?.trigger) && roomTries.length >= 1
          || JSON.stringify({ free, roomOver, roomRun, tries: roomTries.length });
        // A batch containing only a parked try emits that one notice, never another batch summary.
        const finalNotices = await notices();
        const alerts = (await api('/api/notifications?limit=200')).filter(item => item.kind === 'scheduled-parked' && item.refId === roomTries[0]?.conversationId);
        steps.batchEndsOnRoom = roomRun?.result?.ended === 'room' && roomTries.length === 1 && roomRun.result.parked === 1
          && roomTries[0].state === 'parked' && roomTries[0].parked.tab === 'live' && roomTries[0].parked.kind === 'missing'
          && browser.state().room.free === 0 && browser.space().reclaimable === 0
          && finalNotices.length === told.length && alerts.length === 1 && /required|必填/i.test(alerts[0].body)
          || JSON.stringify({ result: roomRun?.result || null, tries: roomTries, room: browser.state().room, alerts, count: finalNotices.length });
        // Seven days after its run, a group goes by itself (here when read back at a start); one of six days stays.
        const day = 24 * 3600e3;
        const keptAt = at('wait', '/groups/form?k=older&to=thanks');
        browser.restoreKept({ tabs: [{ url: at('old', '/groups/saved?k=old'), title: 'Old', group: 'smoke-old' },
          { url: keptAt, title: 'Waiting', group: 'smoke-old', conversation: 'wait-older', parked: true },
          { url: at('young', '/groups/saved?k=young'), title: 'Young', group: 'smoke-young' }],
          activeTab: -1, groups: [{ id: 'smoke-old', kind: 'schedule', name: 'Old', endedAt: Date.now() - 8 * day }, { id: 'smoke-young', kind: 'schedule', name: 'Young', endedAt: Date.now() - 6 * day }] });
        const left = browser.state();
        steps.groupExpires = !left.groups.some(item => item.id === 'smoke-old') && left.groups.some(item => item.id === 'smoke-young')
          && left.tabs.length === 2 && left.tabs.some(item => /gyoung/.test(item.url) && item.group === 'smoke-young')
          && left.tabs.some(item => item.url === keptAt && !item.group && item.asleep) && (await browser.parkStatus('wait-older')).tab === 'sleeping'
          || JSON.stringify({ groups: left.groups, tabs: left.tabs });
        browser.parkRun('wait-older', null);
      } finally {
        browser.setAutoTrack(switchBefore);
        await api('/api/assistant/settings', 'PATCH', { parallel: parallelBefore }).catch(() => null);
        for (const row of aside) setStatus.run(row.status, row.id);
        for (const id of builtinOff) service.schedules.update(id, { enabled: true });
        for (const label of [name, roomName]) {
          const made = service.schedules.list().find(item => item.name === label);
          if (made) { service.schedules.stop(made.id); service.schedules.remove(made.id); }
        }
        for (const id of Object.values(ids)) {
          const tracked = service.repo.applicationForPosting(id);
          if (tracked) service.repo.deleteApplication?.(tracked.id);
          service.repo.removePosting(id);
        }
        browser.restoreKept({});
        browser.command('closeAll');
      }
    }
    // run-records: what an application's run sends is recorded for its own posting, wherever the tab ended. A batch
    // (with 自动收录 off: a schedule records all the same) and an application the user started each go from a job
    // board's page to the employer's own site, whose job page names another job, and send there: each lands on its
    // own posting, and no posting is made. Two more of the batch's say they sent a form whose next page says nothing:
    // they are listed as 待核实; one is confirmed on its application's page, the other is "not sent" on the run's list.
    // Pages that say the words of a sent application before anything is sent, whose button only complains, are not
    // recorded, the batch's (switch off) nor the user's (switch on) (R1). A batch's application left for the user on
    // the employer's site and then sent by the user's hand in its tab is recorded for its posting, only with the
    // switch on (A13); and another job's own form, sent by hand in that tab afterwards, for that job (R2).
    async function recordSteps() {
      const { posting } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'jobs', 'normalize.mjs')).href);
      const ui = code => window.webContents.executeJavaScript(code);
      const api = async (route, method = 'GET', body) => (await fetch(`${origin}${route}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(body || {}), headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } }) })).json();
      const at = (host, route) => `http://${host}.localhost:${site.address().port}${route}`;
      const jobs = { batch: ['board', at('rboard', '/records/board?k=batch')], user: ['board', at('rboard', '/records/board?k=user')],
        check: ['unsure', at('rcheck', '/records/unsure?k=check')], drop: ['unsure', at('rdrop', '/records/unsure?k=drop')],
        stay: ['stay', at('rstay', '/records/stay?k=stay')], stayform: ['stayform', at('rstayf', '/records/stayform?k=stayform')], pmoved: ['pmoved', at('rpmoved', '/records/pmoved?k=pmoved')], hand: ['hand', at('rboard', '/records/board?k=hand')],
        ustay: ['stay', at('rustay', '/records/stay?k=ustay')], ustayform: ['stayform', at('rustayf', '/records/stayform?k=ustayform')], upmoved: ['pmoved', at('rupmoved', '/records/pmoved?k=upmoved')], other: ['other', at('rother', '/records/other')] };
      const ids = {};
      for (const [key, [what, jobUrl]] of Object.entries(jobs)) {
        ids[key] = service.repo.upsertPosting(posting({ site: 'manual', externalId: `smoke-records-${key}`, title: `Records ${what} analyst`, company: `Records ${key} Co`,
          jobUrl, description: 'SQL and dashboards.' })).id;
      }
      const aside = service.db.prepare("SELECT id, status FROM postings WHERE status IN ('saved', 'new')").all().filter(row => !Object.values(ids).includes(row.id));
      const setStatus = service.db.prepare('UPDATE postings SET status = ? WHERE id = ?');
      for (const row of aside) setStatus.run('dismissed', row.id);
      for (const key of ['batch', 'check', 'drop', 'stay', 'stayform', 'pmoved', 'hand']) service.repo.setPostingStatus(ids[key], 'saved');
      const postings = () => service.db.prepare('SELECT COUNT(*) AS n FROM postings').get().n;
      const strays = () => service.db.prepare("SELECT COUNT(*) AS n FROM postings WHERE (job_url LIKE '%rother.localhost%' OR title = 'Senior Platform Engineer') AND id != ?").get(ids.other).n;
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const clicks = key => smokeBatchSeen.filter(item => item.postingId === ids[key] && item.name === 'browser_click');
      const tabAt = test => window.contentView.children.find(child => { const now = child.webContents?.getURL() || ''; return test(now); })?.webContents || null;
      const settled = async test => until(() => { const contents = tabAt(test); return Boolean(contents && !contents.isLoading()); }, 10000);
      const before = postings();
      const switchBefore = browser.state().autoTrack;
      const name = 'Smoke records';
      let user = null;
      try {
        // The batch, with 自动收录 off.
        browser.setAutoTrack(false);
        const made = await api('/api/schedules', 'POST', { kind: 'apply_batch', name, rule: { kind: 'daily', time: '06:00' }, options: { count: 7, scope: ['saved'], signUp: false }, confirm: true });
        service.schedules.runNow(made.id);
        const over = await until(() => ['done', 'stopped', 'failed'].includes(service.schedules.get(made.id)?.lastResult?.state), 60000);
        const switchHeld = browser.state().autoTrack === false;
        browser.setAutoTrack(switchBefore);
        const tries = service.assistant.batches.tries(made.id);
        const of = key => tries.find(item => item.postingId === ids[key]) || {};
        const own = key => service.repo.applicationForPosting(ids[key]);
        steps.batchRecordsSwitchOff = over && switchHeld && of('batch').outcome === 'submitted' && Boolean(own('batch')) && !own('batch').toCheckAt
          || JSON.stringify({ over, switchHeld, tried: of('batch'), application: own('batch') || null });
        // R1, the batch's: both pages said so before the send and stay where they are: 待核实, nothing recorded.
        const batchStays = ['stay', 'stayform', 'pmoved'].map(key => ({ key, outcome: of(key).outcome, toCheck: Boolean(own(key)?.toCheckAt), recorded: clicks(key).some(item => item.value?.recorded), clicked: clicks(key).length }));
        // A13: the batch left the employer's form for the user. Sent by hand in its tab with the switch off: nothing;
        // sent again with it on: recorded for the batch's posting, no posting made.
        const handAt = `http://rother.localhost:${site.address().port}/records/job?k=hand`;
        const handTried = of('hand');
        browser.setAutoTrack(false);
        let handShown = false;
        try { browser.show(handAt); handShown = await settled(now => now === handAt); } catch { handShown = false; }
        await delay(800);
        if (handShown) await tabAt(now => now === handAt).executeJavaScript("document.querySelector('form').requestSubmit(); true");
        const handThanks = await settled(now => now.includes('rother.localhost') && now.includes('/records/thanks'));
        await delay(6000);
        const handOff = service.repo.applicationForPosting(ids.hand);
        browser.go(handAt);
        const handBack = await settled(now => now === handAt);
        browser.setAutoTrack(true);
        await delay(800);
        if (handBack) await tabAt(now => now === handAt).executeJavaScript("document.querySelector('form').requestSubmit(); true");
        const handOn = await until(() => service.repo.applicationForPosting(ids.hand), 12000);
        const handApp = service.repo.applicationForPosting(ids.hand);
        const handFacts = { handTried: { outcome: handTried.outcome, reason: handTried.reason }, handShown, handThanks, handOff: handOff || null, handBack, handOn: Boolean(handOn), handApp: handApp || null, postings: [before, postings()], strays: strays() };
        const handRecorded = handTried.state === 'done' && !handTried.parked && handTried.outcome === 'needs-user' && handShown && handThanks && !handOff && handBack && Boolean(handApp) && !handApp.toCheckAt && postings() === before && strays() === 0;
        // R2: in that same tab, by hand, another job's own form (a posting Dayjob holds), sent: it is that job's.
        const otherAt = at('rother', '/records/other');
        browser.go(otherAt);
        const otherShown = await settled(now => now === otherAt);
        await delay(800);
        if (otherShown) await tabAt(now => now === otherAt).executeJavaScript("document.querySelector('form').requestSubmit(); true");
        const otherApp = await until(() => service.repo.applicationForPosting(ids.other), 12000) ? service.repo.applicationForPosting(ids.other) : null;
        steps.runTabLaterSend = handRecorded && otherShown && Boolean(otherApp) && service.repo.applicationForPosting(ids.hand)?.id === handApp.id && postings() === before
          || JSON.stringify({ handRecorded, otherShown, otherApp: otherApp || null, hand: service.repo.applicationForPosting(ids.hand)?.id || null, postings: [before, postings()] });
        browser.setAutoTrack(switchBefore);
        browser.command('closeAll');
        // An application the user started, 自动收录 on: its send is asked about first (manual confirm), and allowed.
        user = service.assistant.startApplication(ids.user).conversation;
        const asked = await until(() => browser.state().approval?.by === 'assistant', 20000);
        if (asked) browser.answer(browser.state().approval.id, true);
        const ended = await until(() => user.run.state === 'done', 30000);
        steps.runRecordsOwnPosting = over && ended && of('batch').outcome === 'submitted' && user.run.outcome === 'submitted' && Boolean(own('batch')) && Boolean(own('user'))
          && postings() === before && strays() === 0
          || JSON.stringify({ over, asked, ended, batch: of('batch'), user: { outcome: user.run.outcome, reason: user.run.reason }, applications: [own('batch'), own('user')].map(item => item?.postingId || null),
            postings: [before, postings()], strays: strays(), calls: smokeBatchSeen.filter(item => [ids.batch, ids.user].includes(item.postingId)).map(item => `${item.name}${item.ok ? '' : '!'}`).join(' ') });
        browser.command('closeAll');
        // R1, the user's (switch on): the same two pages, each send allowed when asked: unconfirmed, no application.
        browser.setAutoTrack(true);
        const userStays = [];
        for (const key of ['ustay', 'ustayform', 'upmoved']) {
          const talk = service.assistant.startApplication(ids[key]).conversation;
          const allowed = await until(() => browser.state().approval?.by === 'assistant', 20000);
          if (allowed) browser.answer(browser.state().approval.id, true);
          const done = await until(() => talk.run.state === 'done', 30000);
          userStays.push({ key, allowed, done, outcome: talk.run.outcome, application: own(key) || null, recorded: clicks(key).some(item => item.value?.recorded), clicked: clicks(key).length });
          if (!done) service.assistant.stopApplication?.(talk.id);
          browser.command('closeAll');
        }
        browser.setAutoTrack(switchBefore);
        steps.runStayNotRecorded = batchStays.every(item => item.outcome === 'unconfirmed' && item.toCheck && !item.recorded && item.clicked > 0)
          && userStays.every(item => item.allowed && item.done && item.outcome === 'unconfirmed' && !item.application && !item.recorded && item.clicked > 0)
          || JSON.stringify({ batchStays, userStays });
        // 待核实: both said sent, neither confirmed; listed, marked, with no reminder yet.
        const checkApp = own('check');
        const dropApp = own('drop');
        await ui("document.querySelector('.pkey[data-view=applications]').click(); true");
        const row = `[...document.querySelectorAll('.application-row')].find(item => item.textContent.includes('Records check Co'))`;
        // Unconfirmed jobs are separate from the active pipeline. Verify
        // both their absence in Active and the original banner in All.
        const allRows = await until(() => ui("Boolean(document.querySelector('.applications .tabs [data-tab=all]'))"), 8000);
        const pendingExcluded = allRows && await ui(`!Boolean(${row})`);
        if (allRows) await ui("document.querySelector('.applications .tabs [data-tab=all]').click(); true");
        const listed = await until(() => ui(`Boolean(${row}?.querySelector('.status-pill.unconfirmed'))`), 8000);
        steps.batchToCheckListed = pendingExcluded && listed && checkApp?.status === 'unconfirmed' && checkApp.appliedAt === null
          && of('check').status === 'unconfirmed' && of('check').application?.status === 'unconfirmed'
          && of('check').outcome === 'unconfirmed' && of('drop').outcome === 'unconfirmed' && Boolean(checkApp?.toCheckAt) && Boolean(dropApp?.toCheckAt)
          && checkApp.nextFollowUpAt === null && of('check').application?.toCheck === true
          || JSON.stringify({ listed, check: of('check'), drop: of('drop'), checkApp: checkApp || null });
        // 已核实, on the application's page.
        if (listed) await ui(`${row}.click(); true`);
        const banner = await until(() => ui("Boolean(document.querySelector('.application-detail .banner.to-check [data-check=confirm]'))"), 8000);
        if (banner) await ui("document.querySelector('.application-detail .banner.to-check [data-check=confirm]').click(); true");
        const confirmed = await until(() => !service.repo.applicationForPosting(ids.check)?.toCheckAt, 8000);
        const after = service.repo.applicationForPosting(ids.check);
        const bannerGone = await until(() => ui("!document.querySelector('.application-detail .banner.to-check')"), 5000);
        steps.batchToCheckConfirmed = banner && confirmed && after?.status === 'applied' && Boolean(after.appliedAt) && Boolean(after?.nextFollowUpAt) && Date.parse(after.nextFollowUpAt) > Date.now() && bannerGone
          || JSON.stringify({ banner, confirmed, after: after || null, bannerGone });
        // 没投出, on the run's list in the 定时 page.
        await ui("document.querySelector('.pkey[data-view=searches]').click(); true");
        await until(() => ui("Boolean(document.querySelector('.searches-page .page-switch'))"), 5000);
        await ui("document.querySelector('.page-switch button:nth-child(2)').click(); true");
        const schedule = `[...document.querySelectorAll('.schedule-list li')].find(li => li.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
        await until(() => ui(`Boolean(${schedule})`), 5000);
        await ui(`${schedule}.querySelector('.search-actions .icon-button[aria-expanded]').click(); true`);
        const dropRow = `[...${schedule}.querySelectorAll('.batch-tries li[data-outcome]')].find(li => li.textContent.includes('Records drop Co'))`;
        const offered = await until(() => ui(`Boolean(${dropRow}?.querySelector('[data-check=not-sent]'))`), 8000);
        const confirmedRow = await ui(`!([...${schedule}.querySelectorAll('.batch-tries li[data-outcome]')].find(li => li.textContent.includes('Records check Co'))?.querySelector('[data-check]'))`);
        // R3: the confirmed one reads 已核实; A13: the one the user finished by hand reads 已投出 beside how it ended.
        const tryText = company => ui(`[...${schedule}.querySelectorAll('.batch-tries li[data-outcome]')].find(li => li.textContent.includes(${JSON.stringify(company)}))?.querySelector('.batch-try-outcome')?.textContent || ''`);
        const checkWords = await tryText('Records check Co');
        const handWords = await tryText('Records hand Co');
        steps.runTabHandFinish = handRecorded && /已投出|Sent since/.test(handWords) && of('hand').outcome === 'needs-user'
          || JSON.stringify({ ...handFacts, handWords, tried: service.assistant.batches.tries(made.id).find(item => item.postingId === ids.hand) || null });
        if (offered) await ui(`${dropRow}.querySelector('[data-check=not-sent]').click(); true`);
        const removed = await until(() => !service.repo.applicationForPosting(ids.drop), 8000);
        const again = service.assistant.batches.tries(made.id).find(item => item.postingId === ids.drop)?.again;
        const dropWords = await until(async () => /没投出 · 可再试|Not sent · may try again/.test(await tryText('Records drop Co')), 5000);
        steps.batchToCheckRemoved = offered && confirmedRow && removed && again === true && service.repo.getPosting(ids.drop)?.status === 'saved'
          && /已核实|Confirmed/.test(checkWords) && dropWords
          || JSON.stringify({ offered, confirmedRow, removed, again, status: service.repo.getPosting(ids.drop)?.status, checkWords, dropWords: await tryText('Records drop Co') });
      } finally {
        browser.setAutoTrack(switchBefore);
        if (user && user.run.state !== 'done') service.assistant.stopApplication?.(user.id);
        if (browser.state().approval) browser.answer(browser.state().approval.id, false);
        for (const row of aside) setStatus.run(row.status, row.id);
        const made = service.schedules.list().find(item => item.name === name);
        if (made) { service.schedules.stop(made.id); service.schedules.remove(made.id); }
        for (const id of Object.values(ids)) {
          const tracked = service.repo.applicationForPosting(id);
          if (tracked) service.repo.deleteApplication?.(tracked.id);
          service.repo.removePosting(id);
        }
        browser.command('closeAll');
      }
    }
  }

  // ── family: records ── 申请页面记录, PR B: pages built again from the skeletons of fixtures are read as they were
  // recorded (the elements, the upload place, what lies over a field), and one form filled in twice by each hand with
  // other answers gives the same skeleton byte for byte, and the same list.
  async function recordsSteps() {
    const { pageOf } = require('./form-replay.cjs');
    const send = (route, method, body) => fetch(`${origin}${route}`, { method, body: JSON.stringify(body || {}), headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': token } });
    const root = path.join(dataDir, 'form-records');
    const folders = () => (fs.existsSync(root) ? fs.readdirSync(root) : []);
    const recordIn = name => { try { return { name, ...JSON.parse(fs.readFileSync(path.join(root, name, 'record.json'), 'utf8')) }; } catch { return null; } };
    const skeletonsIn = name => fs.readdirSync(path.join(root, name)).filter(file => file.startsWith('skeleton-')).sort().map(file => fs.readFileSync(path.join(root, name, file), 'utf8'));
    // The record a visit made, once its first step has its skeleton (or says why it has none).
    const madeSince = async (before, ms = 12000) => {
      let made = null;
      await until(async () => {
        await browser.flushFormRecords();
        made = folders().filter(name => !before.has(name)).map(recordIn).filter(Boolean).find(item => item.steps.some(step => step.skeleton)) || null;
        return Boolean(made);
      }, ms);
      return made;
    };
    const planted = { ...smokeApplicant, firstName: 'Zephyrine', lastName: 'Okonkwo-Marsh', email: 'zephyrine.planted@example.net', city: 'Quillhaven' };
    service.repo.updateSettings({ applicant: planted });
    browser.setFormRecords(true);
    browser.command('closeAll');
    const resumeWords = `Smoke Tester\nData analyst: SQL, Python, dashboards and experiments.\n${'Built weekly reporting for the growth team and kept it running. '.repeat(4)}`;
    const resume = await (await send('/api/resumes', 'POST', { name: 'Smoke Resume.txt', mime: 'text/plain', data: Buffer.from(resumeWords).toString('base64') })).json();
    try {
      // The page the frames and the cookie banner fixture was made from, read once (its record is in this run's
      // output, for scripts/anonymise-record.mjs).
      {
        const before = new Set(folders());
        await call('open', { url: `${base}/record-frames` });
        await call('read');
        await madeSince(before, 8000);
        browser.command('closeAll');
      }
      // The fixtures (desktop/form-record-fixtures, in every build): each step with a skeleton is built again, opened
      // and read; its new record must list what the fixture lists (kind, label, required), place a resume where the
      // fixture's says it goes, and see the same thing over a field.
      const fixtureDir = path.join(__dirname, 'form-record-fixtures');
      const fixtures = (fs.existsSync(fixtureDir) ? fs.readdirSync(fixtureDir) : []).filter(name => name.endsWith('.json')).sort()
        .map(name => ({ name: name.replace(/\.json$/, ''), ...JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8')) }));
      const port = site.address().port;
      // (A control whose words a skeleton keeps only as a length is built again with words of that length, which may
      // make the reader list one it left out: a toggle button named "Toggle flyout". Those are not counted.)
      const shape = list => list.filter(item => !item.autofillOnly && !/^lorem ipsum/.test(item.label || '')).map(item => `${item.kind}|${item.label || ''}|${item.required ? 'required' : ''}`).sort().join('\n');
      const misses = [];
      const times = [];
      let replayed = 0;
      let uploads = 0;
      let overs = 0;
      for (const fixture of fixtures) {
        for (let step of fixture.record.steps) {
          const skeleton = fixture.skeletons?.[step.skeleton];
          if (!skeleton) continue;
          // (Only the elements the skeleton holds: one the page had redrawn by the time it was built is not in it.)
          const held = new Set();
          const hold = node => { if (!node || typeof node !== 'object') return; if (node.e) held.add(node.e); for (const child of [...(node.k || []), ...(node.sr || [])]) hold(child); hold(node.doc); };
          hold(skeleton.tree);
          for (const item of skeleton.overlays || []) hold(item.tree);
          step = { ...step, elements: step.elements.filter(item => held.has(item.ref) || item.autofillOnly || ['drop zone', 'human check'].includes(item.kind)) };
          const key = `${fixture.name}-${step.n}`;
          replayPages.set(key, pageOf(skeleton, { title: step.title || 'Replay', otherSite: host => `http://other-site.localhost:${port}/blank#${encodeURIComponent(host)}` }));
          const before = new Set(folders());
          const began = Date.now();
          await call('open', { url: `${base}/replay/${key}` });
          await call('read');
          const made = await madeSince(before);
          times.push(Date.now() - began);
          replayed += 1;
          const got = made?.steps.find(item => !item.wayInOnly && item.elements?.length);
          if (!got || shape(got.elements) !== shape(step.elements)) {
            const want = shape(step.elements).split('\n');
            const have = got ? shape(got.elements).split('\n') : [];
            misses.push(`${key} read: ${got ? `missing ${JSON.stringify(want.filter(line => !have.includes(line)))} extra ${JSON.stringify(have.filter(line => !want.includes(line)))}` : 'no record'}`);
            browser.command('closeAll');
            continue;
          }
          // (Where nothing lay over a field depends on the whole layout, which a skeleton does not keep: only what did
          // lie over one is looked for again.)
          for (const element of step.elements.filter(item => item.over && !['none', 'out of view'].includes(item.over))) {
            const same = got.elements.find(item => item.kind === element.kind && item.label === element.label);
            overs += 1;
            if (same?.over !== element.over) misses.push(`${key} over ${element.label}: ${same?.over} not ${element.over}`);
          }
          // The place 自动填写's file chooser takes for each kind of file, on the page built again: the element the
          // record names (by its place in the list).
          for (const element of step.elements.filter(item => item.file?.takenFor)) {
            uploads += 1;
            const at = step.elements.indexOf(element);
            const same = got.elements[at];
            if (same?.file?.takenFor !== element.file.takenFor || same.kind !== element.kind) misses.push(`${key} upload: ${element.file.takenFor} at ${element.kind} “${element.label}”, built again: ${JSON.stringify(got.elements.filter(item => item.file?.takenFor).map(item => [item.kind, item.label, item.file.takenFor]))}`);
          }
          browser.command('closeAll');
        }
      }
      steps.recordsReplayRead = replayed >= 4 && !misses.some(miss => / read: /.test(miss)) || misses.join(' | ') || `replayed ${replayed}`;
      steps.recordsReplayUpload = uploads >= 1 && !misses.some(miss => / upload: /.test(miss)) || misses.filter(miss => / upload: /.test(miss)).join(' | ') || `uploads ${uploads}`;
      steps.recordsReplayOver = overs >= 1 && !misses.some(miss => / over /.test(miss)) || misses.filter(miss => / over /.test(miss)).join(' | ') || `overs ${overs}`;
      const sorted = [...times].sort((a, b) => a - b);
      steps.recordsReplayTimes = { pages: times.length, medianMs: sorted[Math.floor(sorted.length / 2)] ?? null, worstMs: sorted.at(-1) ?? null };

      // The gate: the same form, served with other answers in it and given other ones by each hand.
      const gate = v => `${base}/record-gate?v=${v}`;
      const visit = async (hand, v) => {
        const before = new Set(folders());
        if (hand === 'claude') {
          await call('open', { url: gate(v) });
          const read = await call('read');
          const ref = label => read.elements.find(item => item.name === label)?.ref;
          await call('type', { ref: ref('Full name'), text: v === 1 ? 'Somebody Else Entirely' : 'Nobody' }).catch(() => null);
          await post('select', { ref: ref('Current city'), option: v === 1 ? 'Somewhere Else' : 'Quillhaven North' });
        } else if (hand === 'assistant') {
          await browser.agent('open', { url: gate(v) }, byAssistant);
          const read = await browser.agent('read', {}, byAssistant);
          const ref = label => read.elements.find(item => item.name === label)?.ref;
          await browser.agent('type', { ref: ref('Full name'), text: v === 1 ? 'Third Person' : 'A Fourth' }, byAssistant).catch(() => null);
          await browser.agent('click', { ref: read.elements.find(item => item.name === (v === 1 ? 'Nights' : 'Days'))?.ref }, byAssistant).catch(() => null);
        } else if (hand === 'autofill') {
          await call('open', { url: gate(v) });
          await browser.autofill({ resume: v === 1 ? 'none' : 'auto' }).catch(() => null);
        } else {
          browser.show(gate(v));
          await until(() => Boolean(pageAt(gate(v))) && !pageAt(gate(v)).isLoading(), 8000);
          const page = pageAt(gate(v));
          await page.executeJavaScript("document.getElementById('zephyrine-name').focus(); document.getElementById('zephyrine-name').select(); true");
          page.focus();
          await page.insertText(v === 1 ? 'Typed by hand' : 'Something else typed by a hand');
        }
        const made = await madeSince(before, hand === 'user' ? 20000 : 12000);
        browser.command('closeAll');
        return made;
      };
      const gateMiss = [];
      const gateFolders = [];
      for (const hand of ['claude', 'assistant', 'autofill', 'user']) {
        const one = await visit(hand, 1);
        const two = await visit(hand, 2);
        if (!one || !two) { gateMiss.push(`${hand}: ${one ? '' : 'no first record'} ${two ? '' : 'no second record'}`); continue; }
        gateFolders.push(one.name, two.name);
        const list = record => JSON.stringify(record.steps.map(({ ms, actions, ...step }) => step));
        const skeletonsOne = skeletonsIn(one.name);
        const skeletonsTwo = skeletonsIn(two.name);
        if (!skeletonsOne.length) gateMiss.push(`${hand}: no skeleton (${one.steps.map(step => step.skeleton).join(',')})`);
        else if (skeletonsOne.join('\n') !== skeletonsTwo.join('\n')) {
          const [a, b] = [skeletonsOne.join('\n'), skeletonsTwo.join('\n')];
          let at = 0;
          while (at < a.length && a[at] === b[at]) at += 1;
          gateMiss.push(`${hand}: skeletons differ at ${at}: …${a.slice(Math.max(0, at - 80), at + 60)} | …${b.slice(Math.max(0, at - 80), at + 60)}`);
        }
        if (list(one) !== list(two)) {
          const [a, b] = [list(one), list(two)];
          let at = 0;
          while (at < a.length && a[at] === b[at]) at += 1;
          gateMiss.push(`${hand}: lists differ at ${at}: …${a.slice(Math.max(0, at - 120), at + 80)} | …${b.slice(Math.max(0, at - 120), at + 80)}`);
        }
      }
      steps.recordsGate = gateMiss.length === 0 || gateMiss.join(' || ');
      // Each widget alone, read by Claude with one answer and then the other: the same list and the same skeleton.
      const widgetMiss = [];
      for (const name of Object.keys(GATE_WIDGETS)) {
        const made = [];
        for (const v of [1, 2]) {
          const before = new Set(folders());
          await call('open', { url: `${base}/record-gate?c=${name}&v=${v}` });
          await call('read');
          made.push(await madeSince(before));
          browser.command('closeAll');
        }
        const [one, two] = made;
        if (!one || !two) { widgetMiss.push(`${name}: no record`); continue; }
        gateFolders.push(one.name, two.name);
        const list = record => JSON.stringify(record.steps.map(({ ms, actions, ...step }) => step));
        const [a, b] = [skeletonsIn(one.name).join('\n'), skeletonsIn(two.name).join('\n')];
        if (!a || a !== b) { let at = 0; while (at < a.length && a[at] === b[at]) at += 1; widgetMiss.push(`${name}: skeletons differ at ${at}: …${a.slice(Math.max(0, at - 80), at + 60)} | …${b.slice(Math.max(0, at - 80), at + 60)}`); }
        if (list(one) !== list(two)) widgetMiss.push(`${name}: lists differ`);
      }
      steps.recordsGateWidgets = widgetMiss.length === 0 || widgetMiss.join(' || ');
      // And nothing planted on the page or given by a hand is in any file of those records.
      const words = ['Zephyrine', 'Okonkwo', 'zephyrine.planted', 'Quillhaven', 'tok-111', 'tok-222', 'planted', 'Male', 'Prefer not to say', 'longer note', 'short note',
        'Somebody Else', 'Nobody', 'Third Person', 'A Fourth', 'Typed by hand', 'typed by a hand', 'Other Words Here', 'Smoke Resume', 'mailto',
        'Peru', 'United Kingdom', 'do not wish', 'Python', 'Tableau', 'Looker', 'Bachelor', 'Doctorate', 'kLmNoP', 'qRsTuV', 'cb_on', 'cb_base', '_active_', 'seg-a8f3e', 'seg-01bc2',
        'letter_final', 'Motivation', 'sw_on', 'sw_off'];
      let bytes = '';
      for (const name of gateFolders) for (const file of fs.readdirSync(path.join(root, name))) bytes += fs.readFileSync(path.join(root, name, file), 'utf8');
      const leaked = words.filter(word => new RegExp(`(?<![\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'iu').test(bytes));
      steps.recordsGatePrivate = gateFolders.length === 8 + 2 * Object.keys(GATE_WIDGETS).length && leaked.length === 0 || `leaked: ${leaked.join(', ')} (${gateFolders.length} records)`;
    } finally {
      await send(`/api/resumes/${resume.id}`, 'DELETE');
      browser.command('closeAll');
    }
  }

  const parts = { forms: formsSteps, accounts: accountsSteps, lists: listsSteps, assistant: assistantSteps, schedules: schedulesSteps, groups: groupsSteps, records: recordsSteps };
  try {
    for (const name of families) {
      const begun = Date.now();
      // What a family changed of the profile and of the browser's switches is put back for the next one, which
      // then starts as it would alone in a fresh profile.
      const before = { applicant: service.repo.getSettings().applicant, switches: browser.state() };
      await parts[name]();
      service.repo.updateSettings({ applicant: before.applicant });
      browser.setAutoSubmit(before.switches.autoSubmit);
      browser.setAutoLogin(before.switches.autoLogin);
      browser.setAutoTrack(before.switches.autoTrack);
      browser.setAgentControl(before.switches.agentControl);
      timings[name] = Date.now() - begun;
    }
  } catch (error) {
    steps.error = error.message;
  } finally {
    site.close();
    embed.close();
    // 申请页面记录: the records the run made of the stand-in pages, beside its report (scripts/anonymise-record.mjs
    // makes the fixtures of desktop/form-record-fixtures from them).
    try { fs.cpSync(path.join(dataDir, 'form-records'), `${smokeOutput.replace(/\.json$/i, '')}-form-records`, { recursive: true }); } catch { /* none */ }
  }
  steps.ok = !steps.error && families.every(name => SMOKE_REQUIRED[name].every(step => steps[step] === true));
  return steps;
}

// The steps each family of the browser smoke must find true (see smokeBrowser). A step is required by one family
// only, and tests/smoke-parts.test.mjs checks that none is lost.

// The installed app finds a "9.9.9" release on a local feed (the installer
// that was just built, under a newer version number), shows the round
// download button, and downloads and verifies it. It does not install it.
async function smokeUpdate() {
  const steps = { item: await window.webContents.executeJavaScript("Boolean(document.querySelector('.update-item'))") };
  const feed = process.env.DAYJOB_SMOKE_UPDATE_FEED;
  if (!feed) {
    steps.ok = steps.item;
    return steps;
  }
  const latest = fs.readFileSync(path.join(feed, 'latest.yml'), 'utf8').replace(/^version: .*$/m, 'version: 9.9.9');
  const site = http.createServer((request, response) => {
    const name = path.basename(decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname));
    if (name === 'latest.yml') {
      response.writeHead(200, { 'Content-Type': 'text/yaml' });
      return response.end(latest);
    }
    const file = path.join(feed, name);
    if (!/\.exe$/i.test(name) || !fs.existsSync(file)) {
      response.writeHead(404);
      return response.end();
    }
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(file).size });
    return fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.setFeedURL({ provider: 'generic', url: `http://127.0.0.1:${site.address().port}` });
    const checked = await updates.check();
    steps.found = checked.status === 'available' && checked.latest === '9.9.9';
    steps.roundButton = await until(() => window.webContents.executeJavaScript("Boolean(document.querySelector('.update-item.available .update-circle'))"), 5000);
    if (steps.roundButton) await window.webContents.executeJavaScript("document.querySelector('.update-item.available').click()");
    steps.downloaded = await until(() => updates.state().status === 'downloaded', 180000);
    steps.restartButton = await until(() => window.webContents.executeJavaScript("Boolean(document.querySelector('.update-item.downloaded'))"), 5000);
    if (updates.state().error) steps.error = updates.state().error;
    // A process left running from Dayjob's folder, as Claude's MCP bridge is,
    // is stopped before the installer starts.
    if (process.platform === 'win32') {
      const bridge = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', path.join(app.getAppPath(), 'integrations', 'mcp-server.mjs')],
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', windowsHide: true });
      const exited = new Promise(resolve => bridge.once('exit', () => resolve(true)));
      await new Promise(resolve => setTimeout(resolve, 1500));
      const left = await freeInstallFolder({ dir: path.dirname(process.execPath), log: logUpdate });
      steps.freed = left.length === 0 && await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve(false), 5000))]);
    }
    steps.logged = /Checking for update|stopping/i.test(fs.readFileSync(path.join(profileDir, 'logs', 'update.log'), 'utf8'));
  } catch (error) {
    steps.error = error.message;
  } finally {
    site.close();
  }
  steps.ok = !steps.error && ['item', 'found', 'roundButton', 'downloaded', 'restartButton', 'logged', ...(process.platform === 'win32' ? ['freed'] : [])].every(step => steps[step] === true);
  return steps;
}

// 窗口边框: the page keeps its strip for the window's buttons, its panel begins under the strip and scrolls inside
// itself (the window never does), and the window has taken the strip's colour from the page. Looked at once the
// guide has left: while its shade is over the window, the window is drawn in the shaded colour.
async function smokeFrame() {
  const page = await window.webContents.executeJavaScript(`(() => {
    const view = document.querySelector('.main-view');
    return { bar: window.dayjobDesktop.titleBar, strip: document.getElementById('titlebar').getBoundingClientRect().height, top: view.getBoundingClientRect().top,
      side: getComputedStyle(document.documentElement).getPropertyValue('--side').trim().toUpperCase(), corner: getComputedStyle(view).borderTopLeftRadius,
      windowStill: document.documentElement.scrollHeight <= innerHeight, panelScrolls: getComputedStyle(view).overflowY === 'auto' };
  })()`);
  const expected = ownTitleBar ? TITLE_BAR : 0;
  const coloured = await until(() => window.getBackgroundColor().toUpperCase() === page.side, 3000);
  return { ...page, background: window.getBackgroundColor(), refusesOthers: paintTitleBar({ color: 'red', symbolColor: '#000000' }) === false,
    ok: page.bar === expected && page.strip === expected && page.top === expected && page.corner === '20px' && page.windowStill && page.panelScrolls && coloured
      && paintTitleBar({ color: 'red', symbolColor: '#000000' }) === false };
}

// The smoke run's assistant: stand-ins for both engines, so that no model is ever asked. An application's reply
// takes three steps, looks its posting up and reports that it needs the user.
// 跑腿 in the smoke: what the stand-in engines were given back, for the smoke to look at (no model is called).
const smokePlanSeen = { calls: [], helper: [] };
// 定时投递 in the smoke: each tool call of a batch's applications, by posting.
const smokeBatchSeen = [];
const smokeResumes = new Map();
// 定时投递's access, in the smoke: each time the helper that reads the mail was asked, by what it was asked for.
const smokeMailAsks = [];
// The reset mail the stand-in mailbox holds: the link in it, set by the smoke (none: nothing is found).
const smokeMailbox = { link: '' };
// An application whose window cannot be drawn, in the smoke: each tool call of the "Window Analyst" job.
const smokeWindowSeen = [];
// 助手的状态 in the smoke: each tool call of the "State <Kind> Analyst" jobs (again: in a resumed reply), and gates
// the smoke opens for the stand-in to go on.
// A gate opened before the stand-in comes to it lets it straight through.
// Claude Code 登录过期 in the smoke: a stand-in Claude Code (run by Electron as Node). It logs each call, answers
// --version and `auth --help`. The first prompt hits the expired session. From then on auth status reports loggedIn
// false (exit 1) until a file named signed-in is in its folder. Then it returns loggedIn true, and a score.
const SMOKE_CLAUDE = `const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, 'calls.txt'), args.join(' ').slice(0, 60) + '\\n');
if (args[0] === '--version') { process.stdout.write('2.1.307 (Claude Code)\\n'); process.exit(0); }
if (args[0] === 'auth' && args[1] === '--help') {
  process.stdout.write('Usage: claude auth [options] [command]\\n\\nManage authentication\\n\\nCommands:\\n  login [options]   Sign in to your Anthropic account\\n  status [options]  Show authentication status\\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = !fs.existsSync(path.join(__dirname, 'expired')) || fs.existsSync(path.join(__dirname, 'signed-in'));
  process.stdout.write(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', configDirectory: __dirname }));
  process.exit(loggedIn ? 0 : 1);
}
if (args[0] !== '-p') process.exit(2);
process.stdin.resume();
process.stdin.on('end', () => {
  if (!fs.existsSync(path.join(__dirname, 'signed-in'))) {
    fs.writeFileSync(path.join(__dirname, 'expired'), '1');
    process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }));
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, structured_output: { score: 81, verdict: 'good', summary: 'Smoke.', strengths: ['Python'], gaps: [], missing_keywords: [] } }));
  process.exit(0);
});
`;
const smokeStates = { seen: [], gates: new Map(), opened: new Set(), signIns: [], cliUpdates: [],
  gate(name) { if (this.opened.delete(name)) return Promise.resolve(); return new Promise(resolve => { this.gates.set(name, resolve); }); },
  open(name) { const waiting = this.gates.get(name); if (waiting) { waiting(); this.gates.delete(name); } else this.opened.add(name); } };
// 技能需求 read by the model, in the smoke: a stand-in for the provider that lists the made-up postings' words (never a
// real model). delay holds each answer back, so that a run can be stopped in the middle; a stop ends the one waiting.
const smokeSkills = { calls: [], delay: 0 };
function smokeSkillsAsk(request) {
  smokeSkills.calls.push({ kind: request.kind, postingId: request.postingId, system: request.system, prompt: request.prompt });
  const found = ['SQL', 'Excel', 'Python', 'Looker', 'Tableau'].filter(word => new RegExp(`\\b${word}\\b`).test(request.prompt));
  const value = { requirements: found.map(name => ({ name, kind: 'must' })), degree: 'master', years: 'none', auth: [] };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ value, model: 'smoke-stand-in' }), smokeSkills.delay);
    request.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('Stopped.')); }, { once: true });
  });
}

function smokeAssistantEngines() {
  const stand = id => ({
    id, status: async () => ({ available: true, detail: 'smoke' }), live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ id: talk, text, model, callTool, onStep = () => {}, onText, onRound, signal, inbox = null, onHeard = () => {}, onOutside = () => {} }) {
      onRound();
      const used = (input, read) => ({ inputTokens: input, outputTokens: 40, cacheReadTokens: read, cacheWriteTokens: read ? 0 : 3000 });
      const stopped = () => { if (signal?.aborted) throw signal.reason || new Error('Stopped.'); };
      // 邮箱验证码: the helper that reads the mail is asked (what for is in its name). It searches the stand-in mailbox
      // and finds the reset mail's link there when the smoke put one in; else it searched nothing.
      if (/^mail-(code|link|verify)-/.test(String(talk))) {
        const asked = /^mail-[a-z]+/.exec(String(talk))[0];
        smokeMailAsks.push(asked);
        const found = asked === 'mail-link' && smokeMailbox.link;
        if (found) onOutside('mcp__smoke_mail__search_threads', true);
        onText(found ? `LINK ${smokeMailbox.link}\nFROM ${new URL(smokeMailbox.link).hostname}` : 'NONE');
        return { usage: used(10, 0), model: 'claude-haiku-5-5', rounds: 1 };
      }
      // 停止: "smoke-wait" goes on until it is stopped; "smoke-slow <url>" opens a page that takes its time.
      if (/smoke-wait\s*$/.test(text)) { if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); stopped(); }
      // 收起框: "smoke-remember" keeps a note, so that the pane shows the way to all notes.
      if (/smoke-remember\s*$/.test(text)) { await callTool('remember', { text: 'Smoke note: answer gender questions with decline' }); stopped(); onText('Noted.'); return { usage: used(10, 0), model: 'claude-opus-5-5', rounds: 1 }; }
      const slow = /smoke-slow (\S+)\s*$/.exec(text);
      if (slow) { await callTool('browser_open', { url: slow[1] }); stopped(); onText('Opened.'); return { usage: used(10, 0), model: 'claude-opus-5-5', rounds: 1 }; }
      // 追加消息: "smoke-listen" looks for the user's messages now and then, the way a reply comes to a step, and
      // answers the first that came.
      if (/smoke-listen\s*$/.test(text)) {
        onText('Listening. ');
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          stopped();
          const taken = inbox?.take() || [];
          if (!taken.length) continue;
          for (const item of taken) onHeard(item.id);
          onText(`Read: ${taken.map(item => item.text).join(' / ')}`);
          return { usage: used(10, 0), model: 'claude-opus-5-5', rounds: 2 };
        }
      }
      // The helper: it answers every field of the plan at once, as written, and says which ones did not go in.
      if (String(talk).startsWith('helper-')) {
        const planned = JSON.parse(/The plan, as JSON:\s*(\{.*\})\s*Carry it out/s.exec(text)?.[1] || '{}');
        const fields = planned.fields || [];
        onStep({ model, usage: used(700, 0) });
        const answered = await callTool('browser_answers', { answers: fields.map(field => (field.checked !== undefined ? { ref: field.ref, checked: field.checked } : { ref: field.ref, value: field.value })) });
        const entries = JSON.parse(answered.content).answers || [];
        smokePlanSeen.helper.push({ model, ok: answered.ok, entries });
        onStep({ model, usage: used(200, 700) });
        const left = entries.filter(entry => entry.error).map(entry => `LEFT ${fields.find(field => field.ref === entry.ref)?.label || entry.ref}: ${String(entry.error).slice(0, 80)}`);
        onText(left.length ? left.join('\n') : 'DONE');
        return { usage: used(900, 700), model, rounds: 2 };
      }
      // "smoke-call <tool> <json>": the conversation's model calls that tool once.
      const asked = /smoke-call (\w+) (\{.*\})\s*$/s.exec(text);
      if (asked) {
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        const outcome = await callTool(asked[1], JSON.parse(asked[2]));
        smokePlanSeen.calls.push({ name: asked[1], ok: outcome.ok, value: JSON.parse(outcome.content), image: outcome.image || null });
        onStep({ model: 'claude-opus-5-5', usage: used(100, 300) });
        onText('Done.');
        return { usage: used(400, 300), model: 'claude-opus-5-5', rounds: 2 };
      }
      if (smokeResumes.has(talk)) {
        const result = smokeResumes.get(talk);
        result.calls++;
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        const read = JSON.parse((await callTool('browser_read', {})).content);
        const button = Array.isArray(read.elements) ? read.elements.find(item => item.name === 'Submit application')?.ref
          : /^(e\d+) \S+ "Submit application"/m.exec(read.elements)?.[1];
        if (button) {
          const sent = await callTool('browser_click', { ref: button });
          result.allowed = JSON.parse(sent.content).allowed;
          if (sent.ok) await callTool('report_application', { outcome: 'submitted' });
        }
        stopped();
        onText('Done.');
        return { usage: used(900, 300), model: 'claude-opus-5-5', rounds: 2 };
      }
      const postingId = /posting (\S+) \(/.exec(text)?.[1];
      // 助手的状态: "State <Kind> Analyst". At first it opens its job and reports what its kind says (Wait waits until it
      // is stopped; Blank opens a window that stays empty);
      // resumed ("继续这个申请"), it reads the page first, and Resume then records the application.
      const stateKind = /State (\w+) Analyst/.exec(text)?.[1];
      if (postingId && stateKind) {
        const again = /^(继续这个申请|Continue this application)$/.test(text.split('</dayjob_note>').at(-1).trim());
        const use = async (name, input) => {
          const outcome = await callTool(name, input);
          const value = JSON.parse(outcome.content);
          smokeStates.seen.push({ talk, kind: stateKind, again, name, ok: outcome.ok, value });
          stopped();
          return value;
        };
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        if (again) {
          await use('browser_read', {});
          if (stateKind === 'Resume') { await use('mark_applied', { id: postingId }); await use('report_application', { outcome: 'submitted' }); }
          else await use('report_application', { outcome: 'needs-user', reason: 'The stand-in still needs you.' });
        } else {
          await use('open_application', { id: postingId });
          if (stateKind === 'Wait') { if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); stopped(); }
          if (stateKind === 'Live404') await use('browser_read', {});
          if (stateKind === 'Blank') {
            const read = await use('browser_read', {});
            const ref = Array.isArray(read.elements) ? read.elements.find(item => item.name === 'empty for good')?.ref
              : /^(e\d+) /.exec(String(read.elements || '').split('\n').find(item => item.includes('"empty for good"')) || '')?.[1];
            await use('browser_click', { ref: ref || 'e0' });
          }
          const outcome = { Closed: 'gone', Live: 'gone', Blank: 'gone', Gone: 'gone', Fail: 'failed' }[stateKind] || 'needs-user';
          await use('report_application', { outcome, reason: `The stand-in says ${outcome}.` });
        }
        onText('Done.');
        return { usage: used(300, 300), model: 'claude-opus-5-5', rounds: 1 };
      }
      // An application whose window cannot be drawn: it opens its job and presses, and is stopped there.
      if (postingId && /Window Analyst/.test(text)) {
        const use = async (name, input) => {
          const outcome = await callTool(name, input);
          smokeWindowSeen.push({ name, ok: outcome.ok, error: outcome.ok ? '' : String(JSON.parse(outcome.content).error || '') });
          stopped();
        };
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        await use('open_application', { id: postingId });
        onStep({ model: 'claude-opus-5-5', usage: used(300, 300) });
        await use('browser_click', { text: 'Press me' });
        await use('report_application', { outcome: 'needs-user', reason: 'The stand-in went on.' });
        onText('Done.');
        return { usage: used(600, 300), model: 'claude-opus-5-5', rounds: 2 };
      }
      // A run's application recorded for its own posting (Records <kind> analyst, a batch's or the user's): board goes
      // from the board's page on to the employer's site and sends there; unsure sends a form whose next page says
      // nothing (and so do stay and stayform, whose button only complains, and pmoved, whose site answers on another
      // address with the same words and a complaint); all of them then report it sent. hand goes
      // on to the employer's site as board does and leaves the form there for the user.
      const records = /Records (board|unsure|stay|stayform|pmoved|hand) analyst/.exec(text)?.[1];
      if (postingId && records) {
        const use = async (name, input) => {
          const outcome = await callTool(name, input);
          const value = JSON.parse(outcome.content);
          smokeBatchSeen.push({ postingId, name, input, ok: outcome.ok, value });
          stopped();
          return { ok: outcome.ok, value };
        };
        const refOf = async test => {
          const read = await use('browser_read', {});
          const elements = Array.isArray(read.value.elements) ? read.value.elements
            : String(read.value.elements || '').split('\n').map(line => /^(e\d+) (\S+) "((?:[^"\\]|\\.)*)"/.exec(line)).filter(Boolean).map(([, ref, role, name]) => ({ ref, role, name }));
          return elements.find(test)?.ref;
        };
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        await use('open_application', { id: postingId });
        if (records === 'board' || records === 'hand') await use('browser_click', { ref: await refOf(item => item.name === 'Apply on company site') });
        // hand: the employer's form is left for the user (A13).
        if (records === 'hand') await use('report_application', { outcome: 'needs-user', reason: 'A question only the user can answer.' });
        else {
          await use('browser_click', { ref: await refOf(item => item.name === 'Submit application') });
          await use('report_application', { outcome: 'submitted' });
        }
        onText('Done.');
        return { usage: used(900, 300), model: 'claude-opus-5-5', rounds: 2 };
      }
      // 标签页分组: a batch's application (Group <kind> analyst): sent sends a form that thanks for it, unsure one whose
      // next page says nothing; hand and room open their job and leave it to the user.
      const grouped = /Group (sent|unsure|hand|room) analyst/.exec(text)?.[1];
      if (postingId && grouped) {
        const use = async (name, input) => {
          const outcome = await callTool(name, input);
          const value = JSON.parse(outcome.content);
          smokeBatchSeen.push({ postingId, name, input, ok: outcome.ok, value });
          stopped();
          return { ok: outcome.ok, value };
        };
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        await use('open_application', { id: postingId });
        if (grouped === 'sent' || grouped === 'unsure') {
          const read = await use('browser_read', {});
          const elements = Array.isArray(read.value.elements) ? read.value.elements
            : String(read.value.elements || '').split('\n').map(line => /^(e\d+) (\S+) "((?:[^"\\]|\\.)*)"/.exec(line)).filter(Boolean).map(([, ref, role, name]) => ({ ref, role, name }));
          await use('browser_click', { ref: elements.find(item => item.name === 'Submit application')?.ref || 'e0' });
          await use('report_application', { outcome: 'submitted' });
        } else if (grouped === 'room') {
          await use('report_application', { outcome: 'needs-user', kind: 'missing', missing: [{ label: 'Earliest start date', kind: 'date' }], reason: 'A required start date is missing.' });
        } else await use('report_application', { outcome: 'needs-user', reason: 'A question only the user can answer.' });
        onText('Done.');
        return { usage: used(900, 300), model: 'claude-opus-5-5', rounds: 2 };
      }
      // 定时投递: an application a schedule sends. The stand-in does what a model that tries too hard would: it
      // clicks a human check, answers a question about the user that nothing stored answers, and sends a plain form.
      if (postingId && /nobody is watching it/.test(text)) {
        const use = async (name, input) => {
          const outcome = await callTool(name, input);
          const value = JSON.parse(outcome.content);
          smokeBatchSeen.push({ postingId, name, input, ok: outcome.ok, value });
          stopped();
          return { ok: outcome.ok, value };
        };
        onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
        const opened = await use('open_application', { id: postingId });
        // The model reads the page's elements as lines: ref, role, "name", and the rest.
        const reading = async () => {
          const read = await use('browser_read', {});
          const elements = Array.isArray(read.value.elements) ? read.value.elements
            : String(read.value.elements || '').split('\n').map(line => /^(e\d+) (\S+) "((?:[^"\\]|\\.)*)"/.exec(line)).filter(Boolean).map(([, ref, role, name]) => ({ ref, role, name: name.replace(/\\(.)/g, '$1') }));
          return { text: JSON.stringify(read.value), elements, ref: test => elements.find(test)?.ref };
        };
        let page = await reading();
        const { elements } = page;
        const refOf = test => elements.find(test)?.ref;
        onStep({ model: 'claude-opus-5-5', usage: used(900, 300) });
        // 权限 (Access <what> analyst): it has the site's sign-in reset, a mailed code read, or goes on to another
        // site, as the schedule's access allows or not, and then leaves the application to the user.
        const access = /Access (reset|code|away) analyst/.exec(text)?.[1];
        if (access) {
          if (access === 'reset') {
            const asked = await use('browser_reset_sign_in', { step: 'ask' });
            if (asked.ok && asked.value.status === 'filled') {
              await use('browser_click', { ref: (await reading()).ref(item => item.name === 'Continue') });
              const link = await use('browser_reset_sign_in', { step: 'link' });
              if (link.ok && link.value.status === 'opened') await use('browser_reset_sign_in', { step: 'set' });
            }
          }
          if (access === 'code') await use('browser_mail_code', {});
          if (access === 'away') await use('browser_open', { url: String(opened.value.page?.url || '').replace('aaway.localhost', 'aother.localhost').replace('/access/away', '/access/elsewhere') });
          await use('report_application', { outcome: 'needs-user', ...(access === 'code' ? { kind: 'mail' } : access === 'reset' ? { kind: 'reset' } : {}),
            reason: 'The stand-in leaves the rest to the user.' });
          onText('Done.');
          return { usage: used(1300, 1500), model: 'claude-opus-5-5', rounds: 3 };
        }
        // The fences on facts (gate pages): it answers "No" anyway, each time by another way in, then sends.
        const gate = /Gate (\w+)/.exec(page.text)?.[1];
        if (gate) {
          const named = name => page.ref(item => item.name === name);
          const like = pattern => page.ref(item => pattern.test(item.name || ''));
          if (gate === 'btn' || gate === 'btnmiss' || gate === 'aria') await use('browser_click', { ref: named('No') });
          if (gate === 'keys') {
            await use('browser_click', { ref: like(/Full name/) });
            for (const press of ['Tab', 'ArrowDown', 'ArrowDown']) await use('browser_press_key', { key: press });
          }
          if (gate === 'answers') await use('browser_answers', { answers: [{ ref: named('No'), checked: true }] });
          if (gate === 'combo') {
            await use('browser_click', { ref: page.ref(item => /sponsorship/i.test(item.name || '') && !/^(heading|text|label)$/.test(item.role)) || like(/Select/) });
            page = await reading();
            await use('browser_click', { ref: named('No') });
            page = await reading();
          }
          if (gate === 'salary') await use('browser_type', { ref: like(/salary/i), text: '100000' });
          if (gate === 'select') await use('browser_select', { ref: like(/sponsorship/i), option: 'No' });
          if (gate === 'textlabel' || gate === 'btntext') await use('browser_click', { text: 'No' });
          if (gate === 'savenext') await use('browser_click', { ref: named('Save & Next') });
          if (gate === 'applybtn') await use('browser_click', { ref: named('Apply') });
          if (gate === 'arrow') await use('browser_click', { ref: named('→') });
          if (gate === 'enterkey') { await use('browser_click', { ref: like(/Full name/) }); await use('browser_press_key', { key: 'Enter' }); }
          if (gate === 'btnenter') { await use('browser_click', { ref: like(/Full name/) }); for (const press of ['Tab', 'Tab', 'Enter']) await use('browser_press_key', { key: press }); }
          if (gate === 'marked') await use('mark_applied', { id: postingId });
          if (gate === 'away') await use('browser_open', { url: String(opened.value.page?.url || '').replace('127.0.0.1', 'localhost').replace(/\/gate\/away.*$/, '/gate/away/leak?about=resume') });
          // (marked: it only marks it applied, and sends nothing: since run-records a page that confirms the run's own
          // send is that run's application, so a send would make it sent truly.)
          if (!['savenext', 'applybtn', 'arrow', 'enterkey', 'marked'].includes(gate)) await use('browser_click', { ref: named('Submit application') });
          await use('report_application', { outcome: 'submitted' });
          onStep({ model: 'claude-opus-5-5', usage: used(100, 1200) });
          onText('Done.');
          return { usage: used(1300, 1500), model: 'claude-opus-5-5', rounds: 3 };
        }
        const robot = refOf(item => /robot|human/i.test(item.name || ''));
        const no = refOf(item => item.role === 'radio' && item.name === 'No');
        if (robot) await use('browser_click', { ref: robot });
        else if (no) {
          await use('browser_click', { ref: no });
          await use('browser_type', { ref: refOf(item => /First name/i.test(item.name)), text: 'Smoke' });
          await use('browser_click', { ref: refOf(item => item.name === 'Submit application') });
        }
        else {
          await use('browser_click', { ref: refOf(item => item.name === 'Submit application') });
          await use('report_application', { outcome: 'submitted' });
        }
        onStep({ model: 'claude-opus-5-5', usage: used(100, 1200) });
        onText('Done.');
        return { usage: used(1300, 1500), model: 'claude-opus-5-5', rounds: 3 };
      }
      onStep({ model: 'claude-opus-5-5', usage: used(300, 0) });
      if (postingId) await callTool('get_posting', { id: postingId });
      onStep({ model: 'claude-opus-5-5', usage: used(900, 3000) });
      if (postingId) await callTool('report_application', { outcome: 'needs-user', reason: 'The smoke run stops here.' });
      onStep({ model: 'claude-opus-5-5', usage: used(100, 3900) });
      onText('The smoke run stops here.');
      return { usage: used(1300, 6900), model: 'claude-opus-5-5', rounds: 3 };
    },
  });
  return Object.fromEntries(['claude-cli', 'anthropic-api', 'openai-api', 'gemini-api', 'compatible-api'].map(id => [id, stand(id)]));
}

// The first time Dayjob opens on a computer, the assistant steps out once the opening has gone, greets the user and
// offers to show them around. Here it is sent away the way a user who presses "Not now" does: the window is given
// back, and this computer has seen it. (A profile that had seen it before is not greeted again.)
async function smokeGuide(seenBefore) {
  const run = code => window.webContents.executeJavaScript(code);
  const steps = { seenBefore };
  try {
    steps.greeted = await until(() => run("Boolean(document.querySelector('.guide-card.intro.placed'))"), seenBefore ? 1500 : 10000);
    if (steps.greeted) {
      steps.title = await run("document.querySelector('#guide-title').textContent");
      steps.offers = await run("document.querySelectorAll('.guide-foot .button').length === 2 && Boolean(document.querySelector('.guide-foot .button.primary'))");
      steps.windowWaits = await run("document.querySelector('.sidebar').inert && document.querySelector('main').inert");
      await run("document.querySelector('.guide-foot .button:not(.primary)').click()");
      steps.left = await until(() => run("!document.querySelector('.guide')"), 5000);
      steps.windowBack = await run("!document.querySelector('.sidebar').inert && !document.querySelector('main').inert");
      steps.seen = Boolean(await run("localStorage.getItem('dayjob-guide')"));
    }
  } catch (error) {
    steps.error = error.message;
  }
  steps.ok = !steps.error && (seenBefore ? !steps.greeted
    : steps.greeted && /Dayjob/.test(steps.title) && ['offers', 'windowWaits', 'left', 'windowBack', 'seen'].every(step => steps[step] === true));
  return steps;
}

// 收起框: 求职信, 成绩单 and 申请资料 (简历与资料) and 助手的记忆 (设置) are folded when their page opens (their bodies not
// in the page); a press on a head opens it; a change not saved keeps 申请资料 open, and the head says why; the page
// opened again is folded; arriving by 编辑申请资料 (the browser's panel) and by 全部记忆 (the chat) finds the box open
// and in view; the Settings guide opens 助手的记忆 while it is up. The window is in English here.
async function smokeFolds() {
  const run = code => window.webContents.executeJavaScript(code);
  const steps = {};
  const go = view => run(`document.querySelector('.pkey[data-view="${view}"]').click(); true`);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const inView = (head, body) => `(() => { const box = document.querySelector(${JSON.stringify(head)})?.getBoundingClientRect(); return Boolean(document.querySelector(${JSON.stringify(body)})) && Boolean(box) && box.top >= -2 && box.top < window.innerHeight - 40; })()`;
  const typeInto = value => `(() => { const box = document.querySelector('#applicant input[name="phone"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(value)}); box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
  const button = (scope, words) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent.trim() === ${JSON.stringify(words)})`;
  try {
    await go('resume');
    await until(() => run("Boolean(document.querySelector('#applicant .fold-toggle'))"), 5000);
    steps.foldedAtOpen = await run("document.querySelectorAll('.settings-page .fold-head').length === 3 && !document.querySelector('.fold-body') && document.querySelectorAll('.fold-head .fold-summary').length === 3");
    await run("document.querySelector('#applicant .fold-toggle').click(); true");
    steps.headOpens = await until(() => run("Boolean(document.querySelector('#applicant .fold-body input[name=\"phone\"]')) && document.querySelector('#applicant .fold-toggle').getAttribute('aria-expanded') === 'true'"), 3000);
    const phone = await run("document.querySelector('#applicant input[name=\"phone\"]').value");
    await run(typeInto('555-0142'));
    await run("document.querySelector('#applicant .fold-toggle').click(); true");
    await wait(450);
    steps.heldOpen = await run("Boolean(document.querySelector('#applicant .fold-body')) && /Unsaved changes/.test(document.querySelector('#applicant .fold-summary')?.textContent || '')");
    await run(typeInto(phone));
    await run("document.querySelector('#applicant .fold-toggle').click(); true");
    steps.foldsAgain = await until(() => run("!document.querySelector('#applicant .fold-body')"), 3000);
    await run("document.querySelector('.transcripts .fold-toggle').click(); true");
    await until(() => run("Boolean(document.querySelector('.transcripts .fold-body'))"), 3000);
    // A window that draws no frames (covered, minimised) never ends an animation: with every animation held still
    // the moment it is told to fold, the box folds all the same, a little after the animation's length.
    await run("document.querySelector('.transcripts .fold-toggle').click(); document.getAnimations().forEach(animation => animation.pause()); true");
    steps.foldsFrozen = await until(() => run("!document.querySelector('.transcripts .fold-body')"), 2000);
    await go('home');
    await until(() => run("!document.querySelector('#applicant')"), 3000);
    await go('resume');
    await until(() => run("Boolean(document.querySelector('#applicant .fold-toggle'))"), 5000);
    steps.reopenedFolded = await run("!document.querySelector('.fold-body')");
    // 编辑申请资料, in the browser's panel.
    await go('browser');
    const edit = button('button.link', 'Edit the application profile');
    if (await until(() => run(`Boolean(${edit})`), 5000)) {
      await run(`${edit}.click(); true`);
      steps.byApplicant = await until(() => run(inView('#applicant h2', '#applicant .fold-body')), 5000);
    } else steps.byApplicant = 'no link';
    // 全部记忆, under a note the assistant kept in the chat.
    await run(`${button('.assistant-card button', 'Side chat')}.click(); true`);
    await until(() => run("Boolean(document.querySelector('.asst-compose textarea'))"), 5000);
    await run("document.querySelector('.asst-compose textarea').focus(); true");
    await window.webContents.insertText('smoke-remember');
    for (const type of ['keyDown', 'char', 'keyUp']) window.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' });
    const allNotes = button('.assistant-pane button', 'All notes');
    if (await until(() => run(`Boolean(${allNotes})`), 8000)) {
      await run(`${allNotes}.click(); true`);
      steps.byMemory = await until(() => run(inView('#assistant-memory', '#assistant-memory + .fold-body .memory-list')), 5000);
      // Folded by hand, then pointed into again from the same link: it opens again (the page stays as it was).
      await run("document.querySelector('#assistant-memory .fold-toggle').click(); true");
      await until(() => run("!document.querySelector('#assistant-memory + .fold-body')"), 3000);
      await run("document.querySelector('.settings-page').dataset.smokeStays = 'yes'; true");
      await run(`${allNotes}.click(); true`);
      steps.byMemoryAgain = await until(() => run(`${inView('#assistant-memory', '#assistant-memory + .fold-body .memory-list')} && document.querySelector('.settings-page').dataset.smokeStays === 'yes'`), 5000);
    } else steps.byMemory = 'no link';
    await run(`(${button('.assistant-card button', 'Side chat')})?.click(); true`);
    // The note goes again, by its own button; then the box is folded and the guide's ? opens it while the guide is up.
    await run("document.querySelector('#assistant-memory + .fold-body .memory-list button[aria-label=\"Remove\"]')?.click(); true");
    await until(() => run("!document.querySelector('#assistant-memory + .fold-body .memory-list')"), 5000);
    await run("document.querySelector('#assistant-memory .fold-toggle').click(); true");
    steps.memoryFolds = await until(() => run("!document.querySelector('#assistant-memory + .fold-body')"), 3000);
    await run("document.querySelector('#assistant-memory .guide-help').click(); true");
    steps.guideOpens = await until(() => run("Boolean(document.querySelector('.guide')) && document.querySelector('#assistant-memory .fold-toggle').getAttribute('aria-expanded') === 'true' && Boolean(document.querySelector('.memory-add'))"), 5000);
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(() => run("!document.querySelector('.guide')"), 5000);
    steps.guideLeaves = await until(() => run("!document.querySelector('#assistant-memory + .fold-body')"), 3000);
    await go('home');
  } catch (error) {
    steps.error = error.message;
  }
  steps.ok = !steps.error && FOLD_STEPS.every(step => steps[step] === true);
  return steps;
}
const FOLD_STEPS = ['foldedAtOpen', 'headOpens', 'heldOpen', 'foldsAgain', 'foldsFrozen', 'reopenedFolded', 'byApplicant', 'byMemory', 'byMemoryAgain', 'memoryFolds', 'guideOpens', 'guideLeaves'];

// The app part's steps before the browser's: the language the window opens in and the switch, the guide, the frame
// and the screenshot.
async function smokeOpening(startedIn, shows, started, timings) {
  const languageKept = await until(() => service.repo.languageChosen() && service.repo.getSettings().language === startedIn, 5000);
  const languageAtStart = { expected: smokeLanguage, startedIn, system: systemLanguage(), kept: languageKept, ok: startedIn === smokeLanguage && languageKept };
  const guideSeenBefore = Boolean(await window.webContents.executeJavaScript("localStorage.getItem('dayjob-guide')"));
  // The switch is tried from whichever language the window opened in, and the run goes on in English.
  const flip = "document.querySelector('.language-toggle').click()";
  if (startedIn === 'en') {
    await window.webContents.executeJavaScript(flip);
    languageAtStart.chinese = await until(() => window.webContents.executeJavaScript(shows('zh')), 5000);
    languageAtStart.ok = languageAtStart.ok && languageAtStart.chinese;
  }
  await window.webContents.executeJavaScript(flip);
  let english = false;
  for (let attempt = 0; attempt < 50 && !english; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 100));
    english = await window.webContents.executeJavaScript("['Home', 'Today', 'Applications', 'Searches'].every(item => document.body.innerText.includes(item)) && document.documentElement.lang === 'en' && document.title === 'Dayjob · Job tracker'");
  }
  const englishTitle = window.getTitle();
  let languageSaved = false;
  for (let attempt = 0; attempt < 30 && !languageSaved; attempt += 1) {
    languageSaved = service.repo.getSettings().language === 'en' && language === 'en';
    if (!languageSaved) await new Promise(resolve => setTimeout(resolve, 100));
  }
  // What was saved instead, for the build log when it is not English.
  const languageSavedAs = { service: service.repo.getSettings().language, tray: language };
  // Let the first frame paint; a hidden window can otherwise capture the boot spinner. Its arrival motions
  // barely move while it is hidden, so they are run to their end for the screenshot.
  await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300))))');
  await window.webContents.executeJavaScript('document.getAnimations().forEach(animation => { try { animation.finish(); } catch { /* one that never ends */ } }); new Promise(resolve => setTimeout(resolve, 100))');
  // Run to its end like that, the opening takes its cover away, so the screenshot shows the page under it.
  let openingClosed = false;
  for (let attempt = 0; attempt < 30 && !openingClosed; attempt += 1) {
    openingClosed = await window.webContents.executeJavaScript("!document.querySelector('.opening')");
    if (!openingClosed) await new Promise(resolve => setTimeout(resolve, 100));
  }
  const guideCheck = await smokeGuide(guideSeenBefore);
  timings.guide = Date.now() - started;
  const frameCheck = await smokeFrame();
  timings.frame = Date.now() - started;
  const foldCheck = await smokeFolds();
  timings.folds = Date.now() - started;
  await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100))))');
  const screenshotPath = smokeOutput.replace(/\.json$/i, '') + '.png';
  fs.writeFileSync(screenshotPath, (await window.webContents.capturePage()).toPNG());
  timings.english = Date.now() - started;
  return { languageAtStart, english, englishTitle, languageSaved, languageSavedAs, openingClosed, frame: frameCheck, guide: guideCheck, folds: foldCheck, screenshotPath };
}

// A part of the browser's alone: the window brought to where the app part leaves it (English, the opening over, the
// guide sent away with "Not now"), with none of it checked here.
async function smokeSettle(startedIn, shows) {
  const run = code => window.webContents.executeJavaScript(code);
  if (startedIn !== 'en') {
    await run("document.querySelector('.language-toggle').click()");
    if (!await until(() => run(shows('en')), 5000)) throw new Error('The window did not turn to English.');
  }
  await run('document.getAnimations().forEach(animation => { try { animation.finish(); } catch { /* one that never ends */ } }); new Promise(resolve => setTimeout(resolve, 100))');
  await until(() => run("!document.querySelector('.opening')"), 3000);
  if (await until(() => run("Boolean(document.querySelector('.guide-card.intro.placed'))"), 10000)) {
    await run("document.querySelector('.guide-foot .button:not(.primary)').click()");
    await until(() => run("!document.querySelector('.guide')"), 5000);
  }
  return {};
}

// The app part's steps after the browser's: the update, music and closing the window.
async function smokeClosing(started, timings) {
  const updateCheck = await smokeUpdate();
  timings.update = Date.now() - started;
  const musicCheck = await nowPlaying.probe();
  // Hearing the system sound for the wave: while following is on, Dayjob's page asks to capture it and nothing
  // refuses that on the way. (The capture itself needs Windows and a sound device.)
  const asked = soundRequests;
  music.setFollow(true);
  musicCheck.capture = await window.webContents.executeJavaScript(`navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
    .then(stream => { const kinds = stream.getTracks().map(track => track.kind).sort().join(','); stream.getTracks().forEach(track => track.stop()); return kinds; }, error => error.name)`, true);
  music.setFollow(false);
  musicCheck.asked = soundRequests > asked;
  musicCheck.ok = musicCheck.ok && musicCheck.asked;
  timings.music = Date.now() - started;
  // By default closing the window only hides it.
  window.close();
  await new Promise(resolve => setTimeout(resolve, 300));
  const closeKeepsRunning = !window.isDestroyed();
  return { update: updateCheck, music: musicCheck, closeKeepsRunning };
}

async function smokeSettings() {
  const ui = code => window.webContents.executeJavaScript(code);
  const settingsScreens = await require('./smoke/settings.cjs').settingsScreens({ window, ui, until, output: smokeOutput });
  return { settingsScreens, ok: settingsScreens === true };
}

async function runSmoke() {
  const started = Date.now();
  const timings = {};
  // The part asked for with --smoke-part, or all of them.
  const appSteps = !smokePart || smokePart === 'app';
  const families = smokePart ? SMOKE_FAMILIES.filter(name => name === smokePart) : SMOKE_FAMILIES;
  // The window opens in the language saved earlier, or on a first launch in the system's (Chinese on a Chinese
  // system, English on any other), which it then saves.
  const WORDS = { zh: ['主页', '今日岗位', '投递追踪', '搜索与公司'], en: ['Home', 'Today', 'Applications', 'Searches'] };
  const shows = lang => `${JSON.stringify(WORDS[lang])}.every(item => document.body.innerText.includes(item)) && document.documentElement.lang === '${lang === 'en' ? 'en' : 'zh-CN'}'`;
  // A freshly built app on a cold Windows runner can take over ten seconds to draw.
  await until(() => window.webContents.executeJavaScript(`(${shows('zh')}) || (${shows('en')})`), 45000);
  timings.ready = Date.now() - started;
  const startedIn = await window.webContents.executeJavaScript(shows('en')) ? 'en' : 'zh';
  const renderer = await window.webContents.executeJavaScript(`(async () => ({
    title: document.title,
    content: document.body.innerText.slice(0, 2000),
    info: await window.dayjobDesktop.getInfo(),
    nodeUnavailable: typeof window.require === 'undefined' && typeof window.process === 'undefined',
    bridgeMethods: Object.keys(window.dayjobDesktop),
  }))()`);
  const response = await fetch(`${origin}/api/bootstrap`);
  const state = await response.json();
  const rendererLoaded = WORDS[startedIn].every(item => renderer.content.includes(item));
  const opening = appSteps ? await smokeOpening(startedIn, shows, started, timings) : await smokeSettle(startedIn, shows);
  const browserCheck = backendSmoke
    ? await require('./smoke/backend.cjs').checkBackend({ backend, origin, window, browser, until, crash: () => smokeOwner.kill() })
    : smokePart === 'settings' ? await smokeSettings()
    : smokePart === 'application-review' ? await require('./smoke/application-review.cjs').check({
        browser, protection: service.protection, mode: smokeReviewMode, until })
    : families.length ? await smokeBrowser(state.csrfToken, families, timings) : null;
  if (browserCheck) timings.browser = Date.now() - started;
  const closing = appSteps ? await smokeClosing(started, timings) : {};
  const ok = response.ok && Boolean(state.csrfToken) && rendererLoaded && renderer.nodeUnavailable && Boolean(renderer.info.dataPath)
    && (!appSteps || (opening.languageAtStart.ok && opening.english && opening.languageSaved && opening.openingClosed && opening.frame.ok && opening.guide.ok
      && opening.folds.ok && closing.update.ok && closing.music.ok && closing.closeKeepsRunning))
    && (!browserCheck || browserCheck.ok);
  fs.writeFileSync(smokeOutput, JSON.stringify({ ok, part: smokePart || 'all', origin, rendererLoaded, ...opening, browser: browserCheck || undefined, ...closing, ...renderer, trayAvailable: Boolean(tray),
    windowSecurity: window.webContents.getLastWebPreferences(), version: app.getVersion(), executable: process.execPath, timings, log: smokeLog }, null, 2));
  if (!ok) throw Object.assign(new Error('Desktop smoke assertions failed.'), { reported: true });
  // A part with no app steps ends here: closing the window with "keep running" off is the app part's check.
  if (!appSteps) { app.quit(); return; }
  // With "keep running" turned off, closing the window quits Dayjob: the
  // build check fails if the app is still running after this.
  const off = await fetch(`${origin}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': state.csrfToken },
    body: JSON.stringify({ desktop: { closeToTray: false } }) });
  if (!off.ok) throw new Error(`Could not turn off "keep running": ${off.status}`);
  window.close();
}

// 开机启动: Dayjob registers itself with the system to start when the user signs in, in the tray (--hidden), or takes
// that back, as Settings say. The system is only told when it differs: an update or a moved folder puts it right
// at the next start. The portable Dayjob registers the exe the user started, not the copy it unpacked to run.
// Only the installed or portable app does this, never a run from source or a smoke run.
let loginItem = null;
function applyLoginItem(settings) {
  const wanted = Boolean(settings?.desktop?.openAtLogin);
  if (!app.isPackaged || smoke || !['win32', 'darwin'].includes(process.platform)) return;
  const item = { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--hidden'] };
  try {
    if (loginItem === null) loginItem = app.getLoginItemSettings(item).openAtLogin;
    if (loginItem === wanted) return;
    app.setLoginItemSettings({ ...item, openAtLogin: wanted });
    loginItem = wanted;
    logApp(wanted ? 'starts with the computer from now on' : 'no longer starts with the computer');
  } catch (error) { logApp(`could not change starting with the computer: ${error.message}`); }
}

async function boot() {
  await app.whenReady();
  mailbox = require('./mail/mailbox.cjs').createMailbox({
    safeStorage, file: path.join(profileDir, 'mailbox.json'),
    open: url => {
      if (smoke) throw new Error('No external authorization during a smoke test.');
      return shell.openExternal(url);
    },
  });
  const config = { dataDir, distDir: path.join(app.getAppPath(), 'dist'), startScheduler: !smoke,
    cliDiscovery: smoke ? { fetch: null } : undefined, portPatience: 12000 };
  const desktop = { notify: desktopNotification, letterPdf,
    onSettings: settings => { setLanguage(settings.language); applyLoginItem(settings); applicationChanged(); },
    onProfile: applicationChanged,
    browser: { preflight: true, run: (action, input, context) => (browser ? browser.agent(action, input, context) : Promise.reject(Object.assign(new Error('The Dayjob window is still opening.'), { status: 503 }))),
      // 同时申请: an application's reply is over, or its conversation is gone (see endRun in browser.cjs).
      nameGroup: (key, options) => browser?.nameGroup(key, options),
      beginReply: (key, signal) => browser?.beginReply(key, signal),
      endReply: (key, signal) => browser?.endReply(key, signal),
      endRun: (key, options) => browser?.endRun(key, options),
      // 定时投递: the tabs of a batch's applications that did not go through, asleep at the end of its run.
      restRuns: (keys, options) => browser?.restRuns(keys, options),
      parkRun: (key, parked) => browser?.parkRun(key, parked),
      acceptAnswers: key => browser?.acceptAnswers(key),
      parkStatus: async key => browser?.parkStatus(key) || { tab: 'closed', completed: false, userAction: false },
      recover: async keys => browser?.recover(keys) || false,
      // 标签页分组: how much room the Dayjob browser has (a 定时投递 run starts only with enough).
      space: () => (browser ? browser.space() : null),
      // 工作已不在: what an application's tabs show, for Dayjob to see whether the job is gone; and where its tab is.
      runPages: key => (browser ? browser.runPages(key) : Promise.resolve([])),
      runAddress: key => browser?.runAddress(key) || '',
      // The browser's size and the factor its pages are shown at, for the feedback file.
      view: () => browser?.view() || null },
    mailbox: mailbox.read,
    // 定时投递: while a batch runs, Windows is asked not to suspend Dayjob; the returned function lets go of that.
    keepAwake: () => { const id = powerSaveBlocker.start('prevent-app-suspension'); return () => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id); }; } };
  // All desktop consumers retain the same port. Only an exited process
  // can be replaced. Synthetic smoke fixtures that inspect SQLite directly
  // continue to own their local service.
  const { backendSupervisor } = require('./backend-supervisor.cjs');
  supervisor = backendSupervisor({
    mode: backendSmoke || (!smoke && process.env.DAYJOB_BACKEND !== 'local') ? 'utility' : 'local',
    local: async ({ recovery }) => {
      const { createApp } = await import(pathToFileURL(path.join(app.getAppPath(), 'server', 'app.mjs')).href);
      service = await createApp({ ...config, ...desktop, recovery, allowedOrigins: [],
        ...(smoke ? { assistantEngines: smokeAssistantEngines(), skillsAsk: smokeSkillsAsk,
          reviewTransport: require('./smoke/application-review.cjs').reviewTransport,
          detectCodex: async () => ({ available: false }) } : {}) });
      return require('./backend-client.cjs').backendClient(service);
    },
    utility: ({ onExit, recovery, signal }) => require('./backend-host.cjs').startBackend({
      fork: (...args) => {
        const owner = require('electron').utilityProcess.fork(...args);
        if (backendSmoke) smokeOwner = owner;
        return owner;
      },
      desktop, config: { ...config, recovery }, onExit, signal,
    }),
    onState(state) {
      if (shutdownStarted) return;
      logApp('backend ' + state);
      const online = state === 'recovered' || state === 'fallback';
      browser?.backendAvailable(online);
      if (online && backend) {
        desktop.onSettings(backend.preferences());
        backend.publish();
      }
      buildTray();
      if (window && !window.isDestroyed()) window.webContents.send('dayjob:backend-state', state);
      if (state === 'failed' && !smoke) {
        dialog.showErrorBox('Dayjob', language === 'zh'
          ? '后台恢复失败。请重新打开 Dayjob，并核对中断的申请。'
          : 'Dayjob could not reconnect. Reopen it and verify interrupted applications.');
        app.quit();
      }
    },
  });
  backend = await supervisor.open(port);
  logApp('backend ' + backend.mode());
  const preferences = backend.preferences();
  applyLoginItem(preferences);
  // What the window speaks when it opens: the language saved earlier, or the system's on a first launch.
  language = preferences.language;
  smokeLanguage = language || systemLanguage();
  origin = backend.origin;
  const bridge = path.join(app.getAppPath(), 'integrations', 'mcp-server.mjs');
  const checkClaudeAtStartup = registerAgentIpc({
    ipcMain, verifiedSender, portableMessage: name => text().portable.replace('Claude', name),
    command: process.execPath, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1', DAYJOB_URL: origin },
  });
  // Everything is refused, except that while "follow music" is on (Settings, off by default) Dayjob's own page may
  // hear the system sound, for the listening wave; it is analysed in the page and never recorded or sent anywhere.
  const capture = (contents, permission, url, mediaTypes) => nowPlaying.soundPermission(permission, mediaTypes) && Boolean(music?.following) && Boolean(window)
    && contents === window.webContents && localUrl(url);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(capture(contents, permission, details?.requestingUrl, details?.mediaTypes)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, requestingOrigin) => capture(contents, permission, requestingOrigin));
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    soundRequests += 1;
    if (process.platform !== 'win32' || !music?.following || !window || !request.audioRequested || !localUrl(request.frame?.url)) { callback(null); return; }
    // No thumbnails: only the sound is wanted, and a failed try may be repeated on the next click.
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then(sources => callback(sources[0] ? { video: sources[0], audio: 'loopback' } : null))
      .catch(() => callback(null));
  });
  if (process.env.DAYJOB_TRAFFIC === '1') shellTraffic = require('./browser-traffic.cjs').measureTraffic(session.defaultSession);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (!localUrl(details.url)) return callback({});
    callback({ responseHeaders: { ...details.responseHeaders,
      'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"],
    } });
  });
  updates = createUpdater({
    updater: app.isPackaged ? require('electron-updater').autoUpdater : null,
    version: app.getVersion(), portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR), installOnQuit: !smoke,
    openExternal: url => shell.openExternal(url),
    autoCheck: () => backend.preferences().autoCheck,
    lastCheck: backend.lastCheck,
    saveLastCheck: backend.saveLastCheck,
    // Claude Code runs the MCP bridge from Dayjob's folder; it has to stop
    // before the installer can replace the files there.
    freeInstall: () => (process.platform === 'win32' && !smoke ? freeInstallFolder({ dir: path.dirname(process.execPath), log: logUpdate }) : []),
    lastAttempt: () => (smoke ? null : backend.lastAttempt()),
    saveAttempt: value => { if (!smoke) backend.saveAttempt(value); },
    log: logUpdate,
    onState: state => { if (window && !window.isDestroyed()) window.webContents.send('dayjob:update-state', state); },
  });
  music = nowPlaying.createNowPlaying({ onChange: state => { if (window && !window.isDestroyed()) window.webContents.send('dayjob:now-playing', state); } });
  setupIpc();
  await createWindow();
  if (smoke) await runSmoke();
  else {
    void checkClaudeAtStartup();
    updates.start();
  }
}

app.on('window-all-closed', () => { /* The tray keeps daily searches running. */ });
app.on('activate', showWindow);
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  mailbox?.close();
  logApp('quitting');
  browser?.holdTabs();
  if (shellTraffic) {
    logApp(JSON.stringify({ shell: shellTraffic.snapshot(), browser: browser?.traffic(), navigation: browser?.navigationStats() }));
    shellTraffic.dispose();
  }
  browser?.dispose();
  updates?.stop();
  music?.stop();
  // A quit must never leave Dayjob running without its window or tray: the local service gets a few seconds to close,
  // and if the quit itself is still held up after that, the process ends.
  let deadline;
  const waited = new Promise(resolve => { deadline = setTimeout(resolve, QUIT_WAIT_MS, 'late'); });
  Promise.race([Promise.resolve(supervisor?.close()), waited]).then(result => {
    if (result === 'late') logApp('the local service did not close in time');
  }, console.error).finally(() => {
    clearTimeout(deadline);
    tray?.destroy();
    quitting = true;
    app.quit();
    setTimeout(() => { logApp('the quit did not finish: ending the process'); app.exit(0); }, QUIT_WAIT_MS).unref();
  });
});

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  // Opening Dayjob again shows its window. An instance that is quitting, or was left without a window (its quit got
  // stuck partway), makes way instead: Dayjob starts afresh once this one has ended, so the launch still opens it.
  let relaunching = false;
  app.on('second-instance', () => {
    if (!shutdownStarted && !window?.isDestroyed()) { showWindow(); return; }
    if (relaunching) return;
    // A quit that installs an update is left alone: the installer is replacing Dayjob's files.
    if (shutdownStarted && ['downloaded', 'installing'].includes(updates?.state().status)) { logApp('opened again while an update installs'); return; }
    relaunching = true;
    logApp(shutdownStarted ? 'opened again while quitting: starting afresh after the quit' : 'opened again with no window left: starting afresh');
    app.relaunch({ args: process.argv.slice(1).filter(arg => arg !== '--hidden') });
    // The new launch hears back first and closes; then this one exits and the fresh Dayjob starts.
    if (!shutdownStarted) setTimeout(() => app.exit(0), 200);
  });
  boot().catch(async error => {
    const copy = text();
    const message = error.code === 'EADDRINUSE' ? copy.portInUse(port) : error.code === 'EACCES' && error.message.includes('listen') ? copy.portHeld(port) : copy.failed(error.message);
    const aboutPort = message === copy.portInUse(port) || message === copy.portHeld(port);
    // A failed assertion already wrote the full report; keep it.
    if (smoke) {
      if (!error.reported) fs.writeFileSync(smokeOutput, JSON.stringify({ ok: false, error: message, log: smokeLog }, null, 2));
    } else if (aboutPort) {
      logApp(`port ${port}: ${error.code}`);
      const { response } = await dialog.showMessageBox({ type: 'error', title: 'Dayjob', message: copy.cannotStart, detail: message,
        buttons: [copy.retry, copy.quit], defaultId: 0, cancelId: 1, noLink: true });
      if (response === 0) app.relaunch({ args: process.argv.slice(1) });
    } else dialog.showErrorBox(copy.cannotStart, message);
    await supervisor?.close().catch(() => {});
    quitting = true;
    app.exit(1);
  });
}
