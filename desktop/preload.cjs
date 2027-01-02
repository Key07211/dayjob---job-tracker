const { contextBridge, ipcRenderer } = require('electron');

const getAgentStatus = agent => ipcRenderer.invoke('dayjob:agent-status', agent);
const checkAgent = agent => ipcRenderer.invoke('dayjob:check-agent', agent);
const connectAgent = (agent, client) => ipcRenderer.invoke('dayjob:connect-agent', agent, client);
const disconnectAgent = (agent, client) => ipcRenderer.invoke('dayjob:disconnect-agent', agent, client);

const listen = (channel, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('dayjobDesktop', Object.freeze({
  onApplicationState: callback => listen('dayjob:application-state', callback),
  applicationSettings: input => ipcRenderer.invoke('dayjob:application-settings',input),
  getInfo: () => ipcRenderer.invoke('dayjob:get-info'),
  onBackendState: callback => listen('dayjob:backend-state', callback),
  // 窗口边框: how tall a strip the page keeps at its top for the window's three buttons (0 where the system's own
  // title bar stays, on macOS), and the colours those buttons are drawn in. The same number is in desktop/main.cjs.
  titleBar: process.platform === 'darwin' ? 0 : 32,
  setTitleBar: colors => ipcRenderer.invoke('dayjob:title-bar', { color: String(colors?.color || ''), symbolColor: String(colors?.symbolColor || '') }),
  // 助手的位置: the window makes room at its right for the side chat (true) or takes it back (false). Gives back how
  // much wider the window gets (0: it stays as it is) and how long the move takes (desktop/assistant-room.cjs).
  assistantRoom: (open, options) => ipcRenderer.invoke('dayjob:assistant-room', open === true, { instant: options?.instant === true, color: typeof options?.color === 'string' ? options.color : '' }),
  openDataFolder: what => ipcRenderer.invoke('dayjob:open-data-folder', ['feedback', 'usage', 'cover-letters', 'transcripts', 'form-records', 'search-reports'].includes(what) ? what : undefined),
  openSearchReport: day => ipcRenderer.invoke('dayjob:open-search-report', day),
  openCoverLetter: id => ipcRenderer.invoke('dayjob:open-cover-letter', String(id)),
  // 投递留档: an application's pages kept as PDFs (before and after it was sent).
  hasRecord: id => ipcRenderer.invoke('dayjob:has-record', String(id)),
  openRecord: id => ipcRenderer.invoke('dayjob:open-record', String(id)),
  mailboxSettings: input => ipcRenderer.invoke('dayjob:mailbox', input),
  getAgentStatus, checkAgent, connectAgent, disconnectAgent,
  getClaudeStatus: () => getAgentStatus('claude'),
  checkClaude: () => checkAgent('claude'),
  connectClaude: () => connectAgent('claude'),
  updateCli: id => ipcRenderer.invoke('dayjob:update-cli', id),
  // Claude Code 登录过期: opens a terminal on `claude auth login` (nothing is sent: the command is Dayjob's own), and
  // the notification's click asking for the popup.
  claudeSignIn: () => ipcRenderer.invoke('dayjob:claude-sign-in'),
  onClaudeSignInAsk: callback => listen('dayjob:claude-sign-in-ask', callback),
  browser: Object.freeze({
    getState: () => ipcRenderer.invoke('dayjob:browser-state'),
    onState: callback => listen('dayjob:browser-state', callback),
    onReveal: callback => listen('dayjob:browser-reveal', callback),
    onFocusAddress: callback => listen('dayjob:browser-focus-address', callback),
    setBounds: rect => ipcRenderer.invoke('dayjob:browser-bounds', rect),
    // 助手在窗口里展开: a still of the page on show, which stands in for it while the chat slides (null: none).
    still: () => ipcRenderer.invoke('dayjob:browser-still'),
    open: url => ipcRenderer.invoke('dayjob:browser-open', url),
    go: url => ipcRenderer.invoke('dayjob:browser-go', url),
    command: (name, id) => ipcRenderer.invoke('dayjob:browser-command', name, id),
    answer: (id, allowed) => ipcRenderer.invoke('dayjob:browser-answer', id, allowed),
    setAgentControl: value => ipcRenderer.invoke('dayjob:browser-agent-control', value),
    setAutoSubmit: value => ipcRenderer.invoke('dayjob:browser-auto-submit', value),
    autofill: options => ipcRenderer.invoke('dayjob:browser-autofill', options),
    // The resume that goes with the open page ('auto', or a resume's id), and attaching its file to the form.
    resumeFor: choice => ipcRenderer.invoke('dayjob:browser-resume-for', choice),
    uploadResume: choice => ipcRenderer.invoke('dayjob:browser-upload-resume', choice),
    uploadTranscript: id => ipcRenderer.invoke('dayjob:browser-upload-transcript', id),
    extract: () => ipcRenderer.invoke('dayjob:browser-extract'),
    clearData: () => ipcRenderer.invoke('dayjob:browser-clear'),
    fillLogin: id => ipcRenderer.invoke('dayjob:browser-login-fill', id),
    answerOffer: answer => ipcRenderer.invoke('dayjob:browser-login-offer', answer),
    // 自动登录: on or off, and after a sign-in that did not go through, try again or let it be.
    setAutoLogin: value => ipcRenderer.invoke('dayjob:browser-auto-login', value),
    setAutoTrack: value => ipcRenderer.invoke('dayjob:browser-auto-track', value),
    setFormRecords: value => ipcRenderer.invoke('dayjob:browser-form-records', value),
    setGoogleWay: value => ipcRenderer.invoke('dayjob:browser-google-way', value),
    answerApplied: answer => ipcRenderer.invoke('dayjob:browser-applied-answer', answer),
    retryLogin: () => ipcRenderer.invoke('dayjob:browser-login-retry'),
    dismissLogin: () => ipcRenderer.invoke('dayjob:browser-login-dismiss'),
  }),
  // Saved passwords: in to be kept; the list has sites and user names only, and the passwords come out only when the
  // open vault is asked to show them in Settings.
  vault: Object.freeze({
    list: () => ipcRenderer.invoke('dayjob:vault-list'),
    save: entry => ipcRenderer.invoke('dayjob:vault-save', entry),
    remove: id => ipcRenderer.invoke('dayjob:vault-delete', id),
    clear: () => ipcRenderer.invoke('dayjob:vault-clear'),
    reveal: () => ipcRenderer.invoke('dayjob:vault-reveal'),
    // The vault's own password: open, close, set or change, take off, or (forgotten) empty the vault.
    unlock: password => ipcRenderer.invoke('dayjob:vault-unlock', password),
    close: () => ipcRenderer.invoke('dayjob:vault-close'),
    setLock: input => ipcRenderer.invoke('dayjob:vault-set-lock', input),
    removeLock: current => ipcRenderer.invoke('dayjob:vault-remove-lock', current),
    reset: () => ipcRenderer.invoke('dayjob:vault-reset'),
    // A browser's password export: Dayjob asks for the file and reads it; only the counts come back.
    importCsv: () => ipcRenderer.invoke('dayjob:vault-import'),
    trashImport: () => ipcRenderer.invoke('dayjob:vault-trash-import'),
    onChanged: callback => listen('dayjob:vault-changed', callback),
  }),
  music: Object.freeze({
    // Following music reads the Windows media controls, so it exists only on Windows.
    supported: process.platform === 'win32',
    setFollow: value => ipcRenderer.invoke('dayjob:music-follow', value),
    getState: () => ipcRenderer.invoke('dayjob:music-state'),
    onNowPlaying: callback => listen('dayjob:now-playing', callback),
  }),
  updates: Object.freeze({
    getState: () => ipcRenderer.invoke('dayjob:update-state'),
    onState: callback => listen('dayjob:update-state', callback),
    check: () => ipcRenderer.invoke('dayjob:update-check'),
    download: () => ipcRenderer.invoke('dayjob:update-download'),
    install: () => ipcRenderer.invoke('dayjob:update-install'),
  }),
}));
