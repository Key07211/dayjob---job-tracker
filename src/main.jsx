import { pollAfter } from './requests/read-queue.js';
import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Bell, Bookmark, BriefcaseBusiness, FileUser, Globe, Inbox, LayoutDashboard, Pause, Play, Search, Settings, Volume2, VolumeX } from 'lucide-react';
import { api, setToken, invalidateReads, settingsChannel, backendChanged } from './api.js';
import { advance, toolTopic, versionFor } from './requests/topics.js';
import { I18nProvider, LanguageSwitch, currentLanguage, tr, useI18n } from './i18n.jsx';
import { inOrder } from './dayjob/in-order.js';
import { formatDay } from './dayjob/format.js';
import { HomeView } from './dayjob/HomeView.jsx';
import { FeedView } from './dayjob/FeedView.jsx';
import { ApplicationsView } from './dayjob/ApplicationsView.jsx';
import { SearchesView } from './dayjob/SearchesView.jsx';
import { SchedulesView } from './dayjob/SchedulesView.jsx';
import { SkillsView } from './dayjob/SkillsView.jsx';
import { ResumeView } from './dayjob/ResumeView.jsx';
import { SettingsView } from './dayjob/SettingsView.jsx';
import { paneLimits, panesFor } from './dayjob/panes.js';
import { ClaudeSignIn } from './dayjob/ClaudeSignIn.jsx';
import { NotificationsPanel } from './dayjob/NotificationsPanel.jsx';
import { BrowserView, hasBrowser, useBrowserState } from './dayjob/BrowserView.jsx';
import { UpdateItem, useUpdateState } from './dayjob/UpdateButton.jsx';
import { AssistantCard } from './dayjob/assistant/AssistantCard.jsx';
import { AssistantPane } from './dayjob/assistant/AssistantPane.jsx';
import { runResult } from './dayjob/run-outcome.js';
import { assistant, onAssistantEffect, useAssistant } from './dayjob/assistant/store.js';
import { canGrow, roomClass, useAssistantRoom, widthFor } from './dayjob/assistant/room.js';
import { Guide } from './dayjob/guide/Guide.jsx';
import { guide, useGuide } from './dayjob/guide/store.js';
import { PianoNav } from './dayjob/groove/PianoNav.jsx';
import { BeatLoader, BrandMark, Wordmark } from './dayjob/groove/BrandMark.jsx';
import { Opening, openingPlays } from './dayjob/groove/Opening.jsx';
import { Turntable } from './dayjob/groove/Turntable.jsx';
import { Metronome } from './dayjob/groove/Metronome.jsx';
import { emit, useGroove } from './dayjob/groove/bus.js';
import { prefs, usePrefs, useTheme } from './dayjob/groove/prefs.js';
import { BEAT, cue, playBatchEnd, playHello, playKey, playLift, playNeedle, playScore } from './dayjob/groove/sound.js';
import { flyTo, installClickFx, pop, rings, wiggle } from './dayjob/groove/fx.js';
import { appName, setFollow, useNowPlaying } from './dayjob/groove/music.js';
import { startThemeClock } from './dayjob/theme.js';
import '@fontsource-variable/nunito/wght.css';
import './dayjob/fonts/fonts.css';
import './dayjob/dayjob.css';
import './dayjob/application/review.css';
import './dayjob/application/tiers.css';
import './dayjob/groove/groove.css';
import './dayjob/groove/keys.css';
import './dayjob/groove/fx.css';
import './dayjob/groove/picker.css';
import './dayjob/settings/settings.css';
import './dayjob/groove/rail.css';
import './dayjob/groove/opening.css';
import './dayjob/assistant/assistant.css';
import './dayjob/guide/guide.css';
import './dayjob/frame.css';

// note: the page's key, 0–7 from the top, so its phrase stays the same with or without the browser.
const VIEWS = [
  { id: 'home', label: ['主页', 'Home'], icon: LayoutDashboard, note: 0 },
  { id: 'feed', label: ['今日岗位', 'Today'], icon: Inbox, note: 1 },
  { id: 'saved', label: ['已收藏', 'Saved'], icon: Bookmark, note: 2 },
  { id: 'applications', label: ['投递追踪', 'Applications'], icon: BriefcaseBusiness, note: 3 },
  ...(hasBrowser ? [{ id: 'browser', label: ['浏览器', 'Browser'], icon: Globe, note: 4 }] : []),
  { id: 'searches', label: ['搜索与公司', 'Searches'], icon: Search, note: 5 },
  { id: 'resume', label: ['简历与资料', 'Resume & profile'], icon: FileUser, note: 6 },
  { id: 'settings', label: ['设置', 'Settings'], icon: Settings, note: 7 },
];
// Pages without a key of their own, and the key that brings them up (定时 is reached from 搜索与公司's page, 技能需求
// from the home page's card).
const UNDER = { schedules: 'searches', skills: 'home' };
const read = (storage, key) => { try { return storage.getItem(key); } catch { return null; } };
const keep = (storage, key, value) => { try { storage.setItem(key, value); } catch { /* optional */ } };

// The sidebar holds its keys, the assistant's card and the record in smaller forms as it gets shorter (groove.css,
// assistant.css). What counts is the room those have: the window's height less what the lines under the record take
// (a search's result, the paused line, the pause button), which come and go. Each step is a class on the sidebar.
const SIDE_STEPS = [909, 879, 729, 690, 599];
const EXTRA_GAP = 8;
function useSidebarRoom() {
  const [extra, setExtra] = useState(null);
  const [room, setRoom] = useState(() => window.innerHeight);
  useLayoutEffect(() => {
    const measure = () => setRoom(window.innerHeight - (extra ? extra.offsetHeight + EXTRA_GAP : 0));
    measure();
    window.addEventListener('resize', measure);
    const watch = extra && typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    watch?.observe(extra);
    return () => { window.removeEventListener('resize', measure); watch?.disconnect(); };
  }, [extra]);
  return { room, extraRef: setExtra, steps: SIDE_STEPS.filter(step => room <= step).map(step => ` h${step}`).join('') };
}

function nextRunText(value) {
  if (!value) return tr('点唱片开始抓取', 'Click the record to search');
  const date = new Date(value);
  if (date - Date.now() < 90 * 1000) return tr('马上开始每日抓取', 'Daily search starts shortly');
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = date.toDateString() === new Date().toDateString() ? tr('今天', 'today') : date.toDateString() === tomorrow.toDateString() ? tr('明天', 'tomorrow') : formatDay(value);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return tr(`下次 ${day} ${time}`, `Next ${day} ${time}`);
}

// The language is also a server setting, so notifications and the tray follow it.
// One save after another: two quick switches must not overtake each other on the way, or the language clicked
// first would be the one the next launch opens in.
const saveLanguage = inOrder(language => api('/api/settings', { method: 'PATCH', body: { language } }));

function App() {
  const { t, setLang } = useI18n();
  const groove = usePrefs();
  const theme = useTheme();
  const nowPlaying = useNowPlaying();
  const [boot, setBoot] = useState(null);
  const [error, setError] = useState('');
  const [recovery, setRecovery] = useState('');
  const [view, setView] = useState(() => {
    const saved = read(sessionStorage, 'dayjob-view');
    return saved !== 'browser' && (VIEWS.some(item => item.id === saved) || UNDER[saved]) ? saved : 'home';
  });
  // The desktop app's browser is there from the start: it is not opened or put away. It is a page like the others,
  // as large as the page, chosen with its key in the sidebar.
  const [browserOpen, setBrowserOpen] = useState(() => hasBrowser);
  // 切出: the user put the browser at the side, beside the page (its button in the browser's bar), until they take
  // it back. Never by itself, and not kept for the next launch.
  const [browserDocked, setBrowserDocked] = useState(false);
  // As a page (or at the side of a window with no room for both) the browser shares one place with the page: the
  // page is on show (true) and the browser works unseen, or the browser is (false). See panes.js.
  const [browserFolded, setBrowserFolded] = useState(true);
  const [paneWidth, setPaneWidth] = useState(() => Number(read(localStorage, 'dayjob-browser-width')) || null);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [resizing, setResizing] = useState(false);
  // A job or application picked on Home or in the browser, for its view to
  // open with; any other way of changing views clears it. "browser" shows the
  // browser: in the page's place, unless it is at the side.
  // focus: what openItem pointed at ({ view, id, at }); at counts each pointing, so that pointing at the same thing
  // again (a folded box) still opens it, without the page being made again.
  const [focus, setFocus] = useState(null);
  const pointings = useRef(0);
  // Going to a page while the assistant has the whole one: the page comes forward and the chat docks at the side.
  const dockAssistant = () => { if (assistant.get().form === 'full') assistant.setForm('side'); };
  // The browser shares the page's place (panes.js, tight): it is a page of its own, or at the side with no room.
  const shares = useRef(true);
  // The browser, asked for by the user (its key in the sidebar): it takes the page's place, unless it is at the side.
  // Like any page it comes forward of an assistant that has the whole page, and the chat docks at the side.
  const showBrowser = useCallback(() => { setBrowserOpen(true); setBrowserFolded(false); if (shares.current) dockAssistant(); }, []);
  // Its place: at the side, beside the page (切出), or back as a page of its own, which it then shows.
  const dockBrowser = useCallback(side => { setBrowserDocked(Boolean(side)); if (!side) { setBrowserFolded(false); dockAssistant(); } }, []);
  // Claude or the assistant started on a page: nothing pops up or moves. The browser is in the window already; as a
  // page it works unseen while another page is on show, and its key in the sidebar says so.
  const revealBrowser = useCallback(() => {}, []);
  // Going to a page brings it forward: a browser that had its place gives it back and works on unseen.
  const goTo = useCallback(target => {
    if (target === 'browser') { showBrowser(); return; }
    setFocus(null);
    setView(target);
    setBrowserFolded(true);
    dockAssistant();
  }, [showBrowser]);
  const openItem = useCallback((target, id) => {
    if (target === 'browser') { showBrowser(); return; }
    pointings.current += 1;
    setFocus({ view: target, id, at: pointings.current });
    setView(target);
    setBrowserFolded(true);
    dockAssistant();
  }, [showBrowser]);
  const chat = useAssistant();
  // Who stands where (panes.js): the page or the browser in its place, then the assistant's side chat, then the
  // browser when it is at the side. The assistant as a full page stands where the view does; when the browser takes
  // the page instead, the chat goes to the side so it stays in sight.
  // 助手的位置 (assistant/room.js): the side chat's room is the window's, not the page's. With the window grown for
  // it, everything else is laid out as in the window without it, so nothing folds or changes size as it comes and goes.
  const layout = across => panesFor({ windowWidth: across, browserOpen, browserDocked, browserFolded, chatOpen: chat.open, chatForm: chat.form, paneWidth });
  const sideOpen = layout(windowWidth).assistantOpen;
  const { room, moving } = useAssistantRoom(sideOpen, () => setWindowWidth(window.innerWidth), chat.busy);
  const { assistantFull, assistantOpen, beside, canSide, docked, tight, folded, wide, width, minPane, maxPane } = layout(widthFor({ windowWidth, room, sideOpen, hopeful: canGrow() }));
  // Going away, the chat stays in its place until it is out of sight; not when it only moved to the whole page.
  const chatLeaving = room?.phase === 'out' && !chat.open;
  // A browser at the side lost its room (the window was made smaller, or the chat opened): the page is on show and
  // the browser works on unseen. One the user brings forward, or takes back from the side, stays forward.
  const before = useRef({ tight: false, open: browserOpen, docked: browserDocked });
  useLayoutEffect(() => {
    if (tight && !before.current.tight && before.current.open && before.current.docked === browserDocked) setBrowserFolded(true);
    before.current = { tight, open: browserOpen, docked: browserDocked };
  }, [tight, browserOpen, browserDocked]);
  shares.current = tight;
  // The assistant asked for the whole page while the browser has it: the browser gives the place up, as any page
  // does, and works on unseen.
  const formBefore = useRef(chat.form);
  useLayoutEffect(() => {
    if (chat.form === 'full' && formBefore.current !== 'full' && tight) setBrowserFolded(true);
    formBefore.current = chat.form;
  }, [chat.form, tight]);
  const [status, setStatus] = useState(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [runMessage, setRunMessage] = useState('');
  const side = useSidebarRoom();
  // On the Settings page the sidebar steps back: its keys draw in to a rail of icons, so that the settings' own menu
  // beside it leads. The button in that menu lets the keys out again, for as long as the window is open.
  const [keysOut, setKeysOut] = useState(false);
  const settingsShown = Boolean(boot) && view === 'settings' && !wide && !assistantFull;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (settingsShown) root.dataset.settings = keysOut ? 'keys' : 'rail'; else delete root.dataset.settings;
    return () => { delete root.dataset.settings; };
  }, [settingsShown, keysOut]);
  // Stopping a search: while it winds down, then what it kept, for a few seconds under the record.
  const [stopping, setStopping] = useState(false);
  const [deckNote, setDeckNote] = useState('');
  const startedAt = useRef(0);
  const [versions, setVersions] = useState({});
  const dataVersion = versionFor(versions, view);
  const refreshData = useCallback((topic = 'all') => {
    invalidateReads(topic);
    setVersions(before => advance(before, topic));
  }, []);
  const wasRunning = useRef(false);
  const wasTracking = useRef(false);
  const wasSearching = useRef(false);
  const adopted = useRef(false);
  // Scores that landed since the last poll play one per beat, so a batch sounds like a melody, not a chord.
  const feed = useRef({ seq: null, queue: [], timer: 0, batch: 0, busy: false });
  const [pending, setPending] = useState(0);
  const browser = useBrowserState(revealBrowser);
  const update = useUpdateState();
  // The user guide. The first time Dayjob opens on this computer, once the opening has given way and the first
  // data is here, the assistant steps out and shows the user around; later it comes only when asked for.
  const tour = useGuide();
  // The Settings guide keeps a column at the right of the window for its card, and the page gets narrower.
  const tourDocked = tour.on && tour.tour === 'settings';
  const [opened, setOpened] = useState(() => !openingPlays());
  const openingEnded = useCallback(() => setOpened(true), []);
  const booted = Boolean(boot);
  useEffect(() => (booted && opened ? guide.firstTime(BEAT / 2) : undefined), [booted, opened]);
  useEffect(() => { if (tour.on) setShowNotifications(false); }, [tour.on]);

  const reload = useCallback(async () => {
    try {
      const value = await api('/api/bootstrap');
      setToken(value.csrfToken);
      // A language saved earlier wins. Before one has been, the window already speaks the system's (i18n.jsx); it is
      // saved here as the choice, so the tray and the notifications speak it too.
      if (!adopted.current) {
        if (value.languageChosen) setLang(value.settings.language, { adopt: true });
        else setLang(currentLanguage());
      }
      adopted.current = true;
      setBoot(value);
      setStatus({ stats: value.stats, scheduler: value.scheduler, scoring: value.scoring, claude: value.claude, runs: value.runs });
      setError('');
      return value;
    } catch (failure) { setError(failure.message); return null; }
  }, [setLang]);

  useEffect(() => { void reload(); }, [reload]);
  const refreshConnection = useCallback(async state => {
    const latest = await reload();
    if (!latest) { setRecovery('retry'); return; }
    refreshData();
    void assistant.refresh();
    setRecovery(state);
  }, [reload, refreshData]);
  useEffect(() => window.dayjobDesktop?.onBackendState?.(state => {
    if (state === 'offline') assistant.backendLost();
    backendChanged(state);
    setRecovery('offline');
    if (state === 'recovered' || state === 'fallback') void refreshConnection(state);
  }), [refreshConnection]);
  useEffect(() => {
    // A write in another window also matters if we visit Settings later.
    // Re-read on focus as well when a form or the resume summary is open.
    const updateSettings = async event => {
      invalidateReads('all');
      if (view === 'settings' || assistant.get().open) void assistant.refresh();
      const latest = await reload();
      if (event.data === 'language' && latest) setLang(latest.settings.language, { adopt: true });
    };
    if (view === 'settings' || view === 'resume') window.addEventListener('focus', updateSettings);
    settingsChannel?.addEventListener('message', updateSettings);
    return () => {
      window.removeEventListener('focus', updateSettings);
      settingsChannel?.removeEventListener('message', updateSettings);
    };
  }, [view, reload, setLang]);
  useEffect(() => { keep(sessionStorage, 'dayjob-view', view); }, [view]);
  useEffect(() => {
    // While the window moves to make the chat's room or take it back, its width is not the page's business.
    const resize = () => { if (!moving.current) setWindowWidth(window.innerWidth); };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [moving]);

  // Poll quickly while a run is in progress, slowly otherwise.
  const busy = Boolean(status?.scheduler?.running || status?.scheduler?.scoringBatch || status?.scheduler?.scoringPending);
  useEffect(() => {
    if (!boot) return undefined;
    return pollAfter(async live => {
      const next = await api('/api/status', { low: true });
      if (live()) setStatus(next);
    }, busy || status?.scheduler?.tracking?.running ? 3000 : 30000);
  }, [boot, busy, status?.scheduler?.tracking?.running]);
  // A separate tracking run updates applications, never the search result banner.
  useEffect(() => {
    const tracking = Boolean(status?.scheduler?.tracking?.running);
    if (wasTracking.current && !tracking) refreshData('applications');
    wasTracking.current = tracking;
  }, [status?.scheduler?.tracking?.running, refreshData]);
  useEffect(() => {
    if (!boot) return undefined;
    let disposed = false;
    const visible = () => {
      if (document.hidden) return;
      refreshData();
      api('/api/status').then(next => { if (!disposed) setStatus(next); }).catch(() => {});
    };
    document.addEventListener('visibilitychange', visible);
    return () => { disposed = true; document.removeEventListener('visibilitychange', visible); };
  }, [boot, refreshData]);
  useEffect(() => {
    if (wasRunning.current && !busy) {
      refreshData(wasSearching.current ? 'all' : 'score');
      // Only a search has a result to report; a scoring batch just refreshes the list.
      const run = wasSearching.current ? status?.runs?.[0] : null;
      if (run) setRunMessage(runResult(run, tr));
    }
    wasRunning.current = busy;
    wasSearching.current = Boolean(status?.scheduler?.running);
  }, [busy, status]);

  // A search was just asked for, here or on the Searches page. It can be over before the next look at the status (a
  // short one ends within seconds); noted here, it still ends with its result said and the lists read again.
  const runStarted = useCallback(async () => {
    wasRunning.current = true;
    wasSearching.current = true;
    const next = await api('/api/status');
    setStatus(next);
    return next;
  }, []);

  const finishBatch = useCallback(() => {
    const f = feed.current;
    if (f.busy || f.queue.length || f.timer) return;
    // A whole batch scored: the cadence and the bell, once, when at least two scores landed.
    if (f.batch >= 2) { emit('batch-end', { scored: f.batch }); playBatchEnd(); }
    f.batch = 0;
  }, []);
  const drain = useCallback(() => {
    const f = feed.current;
    if (f.timer) return;
    const step = () => {
      const next = f.queue.shift();
      setPending(f.queue.length);
      if (!next) { f.timer = 0; finishBatch(); return; }
      f.batch += 1;
      emit('score', next);
      playScore(next.score);
      f.timer = setTimeout(step, BEAT);
    };
    step();
  }, [finishBatch]);
  useEffect(() => {
    const landed = status?.scoring?.landed;
    const f = feed.current;
    if (!f.busy && busy) f.batch = 0;
    f.busy = busy;
    if (landed) {
      const top = landed.reduce((max, item) => Math.max(max, item.seq), 0);
      // What landed before the window opened is not played again.
      if (f.seq === null) f.seq = top;
      if (top < f.seq || (landed.length && landed[0].seq > f.seq + 1)) {
        f.seq = top;
        f.queue.length = 0;
        setPending(0);
        refreshData();
      }
      const fresh = landed.filter(item => item.seq > f.seq).sort((a, b) => a.seq - b.seq);
      if (fresh.length) {
        f.seq = top;
        f.queue.push(...fresh);
        setPending(f.queue.length);
        drain();
      }
    }
    finishBatch();
  }, [status, busy, drain, finishBatch]);
  useEffect(() => () => { clearTimeout(feed.current.timer); feed.current.timer = 0; }, []);
  // An application anywhere: the week bars catch up. It makes no sound of its own: the row's rings show it.
  useGroove('apply', () => {
    api('/api/status').then(setStatus).catch(() => {});
  });
  // 自动收录: an application the Dayjob browser saw go through is recorded by Dayjob itself. The lists catch up, and it
  // shows like any other; they catch up again when the note is taken back.
  const appliedNote = browser?.applied?.state === 'recorded' ? browser.applied : null;
  const appliedSeen = useRef(null);
  useEffect(() => {
    const id = appliedNote?.id || null;
    if (id === appliedSeen.current) return;
    appliedSeen.current = id;
    refreshData('applications');
    if (id) emit('apply', { postingId: appliedNote.postingId });
    else api('/api/status').then(setStatus).catch(() => {});
  }, [appliedNote?.id]);
  useEffect(() => installClickFx(), []);
  // What the assistant does shows in the window: a note flies from the gramophone's horn to the page's key, which sounds;
  // lists catch up with a change; and "show me" brings the page forward.
  useEffect(() => onAssistantEffect(({ tool, changed, applied, ui, undone }) => {
    const key = tool?.ok ? VIEWS.find(item => item.id === (UNDER[tool.view] || tool.view)) : null;
    if (key) {
      flyTo(document.querySelector('.assistant-pane .asst-head .gram-mouth') || document.querySelector('.assistant-card .gramophone'), key.id);
      playKey(key.note, theme);
    }
    if (changed) {
      refreshData(applied ? 'applications' : toolTopic(tool?.name));
      api('/api/status').then(setStatus).catch(() => {});
    }
    if (applied) emit('apply', {});
    if (ui?.open) openItem(ui.open, ui.id);
    // Schedule changes can also update the daily search and tracking switches.
    const settingsChanged = ui?.settings || undone || (changed && ['update_profile', 'change_schedule', 'remove_schedule'].includes(tool?.name));
    if (settingsChanged) void reload();
    if (settingsChanged || ui?.memory) settingsChannel?.postMessage('changed');
  }), [theme, openItem, reload]);
  // A new notification rings the bell once.
  const bell = useRef(null);
  const unread = (status?.stats || boot?.stats)?.unreadNotifications || 0;
  const lastUnread = useRef(unread);
  useEffect(() => {
    if (unread > lastUnread.current) wiggle(bell.current, 18);
    lastUnread.current = unread;
  }, [unread]);
  // The clock in each header, and the theme turning by it.
  useEffect(() => startThemeClock(), []);
  // Following music was turned on before: start listening again (the sound itself waits for a first click).
  useEffect(() => { if (prefs.get().followMusic) setFollow(true); }, []);

  // Pausing stops the job being scored right away; resuming scores what was left.
  async function setScoringPaused(pause) {
    setRunMessage('');
    cue(pause ? 'pause' : 'resume');
    try {
      await api(`/api/scoring/${pause ? 'pause' : 'resume'}`, { method: 'POST', body: {} });
      setStatus(await api('/api/status'));
      if (!pause) refreshData('score');
    } catch (failure) { setRunMessage(failure.message); }
  }

  useEffect(() => {
    if (!deckNote) return undefined;
    const timer = setTimeout(() => setDeckNote(''), 6000);
    return () => clearTimeout(timer);
  }, [deckNote]);

  async function runNow() {
    setRunMessage('');
    setDeckNote('');
    startedAt.current = Date.now();
    playNeedle();
    emit('fetch');
    try {
      await api('/api/runs', { method: 'POST', body: {} });
      await runStarted();
    } catch (failure) { setRunMessage(failure.message); }
  }

  // Clicking the record again while it searches stops the search, keeping what it found. A click within a second
  // of starting is taken as the second half of a double click.
  async function stopRun() {
    if (stopping || Date.now() - startedAt.current < 1000) return;
    setStopping(true);
    playLift();
    try {
      const result = await api('/api/runs/cancel', { method: 'POST', body: {} });
      setStatus(await api('/api/status'));
      if (result.run) setDeckNote(t(`已停止，留下 ${result.run.newCount} 个新岗位`, `Stopped; kept ${result.run.newCount} new ${result.run.newCount === 1 ? 'job' : 'jobs'}`));
    } catch (failure) { setRunMessage(failure.message); }
    finally { setStopping(false); }
  }

  // The opening plays over the page when the window first shows. It is the first child of the root div in both trees
  // below, so it carries on when the first data arrives.
  const opening = <Opening ready={Boolean(boot)} failed={Boolean(error) && !boot} onEnd={openingEnded} />;
  if (!boot) {
    return (
      <div className="boot-screen">
        {opening}
        {error ? <><p>{error}</p><button className="button primary" onClick={reload}>{t('重试', 'Retry')}</button></> : <BeatLoader />}
      </div>
    );
  }

  const stats = status?.stats || boot.stats;
  const scheduler = status?.scheduler || boot.scheduler;
  const scoring = status?.scoring || boot.scoring;
  const scoringNow = !scoring.paused && (scheduler.running ? scheduler.phase === 'score' : scheduler.scoringBatch);
  const scoreShare = scoring.progress?.total ? Math.min(1, scoring.progress.done / scoring.progress.total) : 0;
  const searchShare = scheduler.searchProgress?.total ? Math.min(1, scheduler.searchProgress.done / scheduler.searchProgress.total) : 0;
  // The stylus tracks the whole run: most of it is the search, then scoring, then the application check.
  const deckProgress = scheduler.running ? (scheduler.phase === 'search' ? 0.7 * searchShare : scheduler.phase === 'score' ? 0.7 + 0.25 * scoreShare : 0.95) : scoreShare;
  const deckBusy = scheduler.running || scoringNow;
  const step = scoringNow && scoring.progress?.total ? `${Math.min(scoring.progress.done + 1, scoring.progress.total)}/${scoring.progress.total}` : '';
  const halting = scheduler.running && (stopping || scheduler.stopping);
  const runText = halting ? t('正在停止…', 'Stopping…') : scoringNow ? t(`AI 正在打分 ${step}`, `AI is scoring ${step}`)
    : scheduler.running ? (scheduler.phase === 'track' ? t('正在更新投递状态…', 'Updating applications…') : t(`正在抓取 ${Math.round(deckProgress * 100)}%`, `Fetching ${Math.round(deckProgress * 100)}%`)) : '';
  const track = groove.followMusic ? nowPlaying.track : null;
  const trackSub = track ? [track.artist, appName(track.app, t)].filter(Boolean).join(' · ') : '';
  const openApplications = ['applied', 'oa', 'interview', 'offer'].reduce((sum, key) => sum + (stats.applications[key] || 0), 0);
  const browserPages = (browser?.tabs || []).filter(tab => tab.url && tab.url !== 'about:blank').length;
  // The browser's key carries what is going on in a browser that is not on show: a step waiting for the user (never
  // out of sight), how many pages it has open, and Claude at work.
  const badges = { feed: stats.newPostings, saved: stats.savedPostings, applications: openApplications, browser: browser?.approval ? '!' : folded && browserPages ? browserPages : null };
  const shared = { boot, sourceStates: status?.sourceStates || boot?.sourceStates || null, searchReport: status?.searchReport || boot?.searchReport || null, reload, setView: goTo, dataVersion, refreshStatus: async () => setStatus(await api('/api/status')), runStarted };
  const focusFor = target => (focus?.view === target ? focus.id : null);
  const focusAt = target => (focus?.view === target ? focus.at : 0);
  const assistantForm = assistantFull ? 'full' : assistantOpen ? 'side' : 'closed';
  // A question from the assistant waits for the user (several can, one for each application it works on).
  const asking = (browser?.approvals || (browser?.approval ? [browser.approval] : [])).some(item => item.by === 'assistant');
  const pianoKeys = VIEWS.map(item => ({
    id: item.id, icon: item.icon, label: t(...item.label), note: item.note, alert: item.id === 'browser' && Boolean(browser?.approval),
    active: item.id === 'browser' ? browserOpen && !folded : (view === item.id || UNDER[view] === item.id) && !wide && !assistantFull,
    badge: badges[item.id] ? (badges[item.id] > 999 ? '999+' : badges[item.id]) : null,
    busy: item.id === 'browser' && folded && Boolean(browser?.agentBusy) ? t('Agent 正在操作', 'An agent is working') : null,
    // The browser's key brings the browser forward; it never puts it away.
    onSelect: () => (item.id === 'browser' ? showBrowser() : goTo(item.id)),
  }));
  // On: sound waves grow out of the button and it turns yellow. Off: the waves draw back.
  function toggleSound(event) {
    const next = !groove.sound;
    prefs.set({ sound: next });
    if (next) { playHello(); rings(event.currentTarget, { count: 2, tone: 'yellow', scale: 2.4 }); }
    pop(event.currentTarget.querySelector('svg'), next ? 1.25 : 0.8);
  }
  // Dragging the divider: the page (a native view) is hidden meanwhile so it
  // does not swallow the pointer.
  function startResize(event) {
    event.preventDefault();
    setResizing(true);
    let last = width;
    // The browser is at the window's edge: its width is what lies right of the pointer.
    const move = moved => {
      const [low, high] = paneLimits(window.innerWidth - beside);
      last = Math.min(high, Math.max(low, window.innerWidth - moved.clientX));
      setPaneWidth(last);
    };
    const stop = () => {
      setResizing(false);
      keep(localStorage, 'dayjob-browser-width', String(last));
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }
  function nudge(event) {
    const step = { ArrowLeft: 40, ArrowRight: -40 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = Math.min(maxPane, Math.max(minPane, width + step));
    setPaneWidth(next);
    keep(localStorage, 'dayjob-browser-width', String(next));
  }

  return (
    <div className={`app-shell${tour.on ? ' guiding' : ''}`}>
      {opening}
      {recovery && <div className="backend-notice notice" role="status">
        {recovery === 'offline' ? t('正在恢复本地服务…', 'Reconnecting to Dayjob…')
          : recovery === 'retry' ? t('本地服务暂时无法连接。', 'The local service is unavailable.')
          : recovery === 'fallback' ? t('已切回同进程模式。请核对中断的申请。', 'Running in the main process. Check interrupted applications.')
          : t('后台已恢复。请先核对中断的申请，系统不会自动重发。', 'Reconnected. Check interrupted applications. Nothing was resubmitted.')}
        {recovery === 'retry' ? <button className="link" onClick={() => refreshConnection('recovered')}>{t('重试', 'Retry')}</button>
          : recovery !== 'offline' && <button className="link" onClick={() => setRecovery('')}>{t('知道了', 'Dismiss')}</button>}
      </div>}
      <aside className={`sidebar${side.steps}${settingsShown && !keysOut ? ' rail' : ''}`} inert={tour.on}>
        <div className="brand">
          <BrandMark label={t('回到主页', 'Back to Home')} onClick={() => goTo('home')} />
          <Wordmark />
          <button type="button" className={`sound-button${groove.sound ? ' on' : ''}`} onClick={toggleSound} aria-pressed={groove.sound}
            title={groove.sound ? t('关闭提示音', 'Turn sounds off') : t('打开提示音', 'Turn sounds on')} aria-label={t('提示音', 'Sounds')}>
            {groove.sound ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </button>
          <LanguageSwitch compact />
        </div>
        <PianoNav items={pianoKeys} theme={theme} label={t('主导航', 'Main navigation')} />
        <div className="sidebar-foot">
          <UpdateItem state={update} />
          <AssistantCard form={assistantForm} asking={asking} onForm={assistant.setForm} large={side.room > 729} />
          <button ref={bell} className={`nav-item${showNotifications ? ' active' : ''}`} data-fx="bell" title={t('通知', 'Notifications')} onClick={() => setShowNotifications(value => !value)}>
            <Bell size={18} /><span>{t('通知', 'Notifications')}</span>{stats.unreadNotifications ? <em key={stats.unreadNotifications}>{stats.unreadNotifications}</em> : null}
          </button>
          <Turntable busy={deckBusy} disabled={halting} progress={deckProgress} playing={Boolean(track)} onStart={scheduler.running ? stopRun : runNow}
            label={scheduler.running ? (halting ? t('正在停止…', 'Stopping…') : t('再点一下停止抓取', 'Click again to stop the search')) : t('点唱片开始抓取', 'Click the record to search now')}
            title={track ? track.title : t('每日推荐', 'Daily picks')}
            sub={runText || deckNote || trackSub || nextRunText(scheduler.nextRunAt)} dim={scoring.paused && !deckBusy}
            onSub={!runText && !deckNote && !trackSub && scheduler.nextRunAt ? () => goTo('schedules') : null} subTitle={t('打开定时', 'Open Schedules')} />
          {scoring.paused || runMessage || scoringNow ? (
            <div className="run-extra" ref={side.extraRef}>
              {scoring.paused ? <p className="run-paused"><Pause size={14} />{scoring.held ? t(`AI 打分已暂停，${scoring.held} 个岗位等着打分`, `AI scoring is paused; ${scoring.held} ${scoring.held === 1 ? 'job is' : 'jobs are'} waiting`) : t('AI 打分已暂停', 'AI scoring is paused')}</p> : null}
              {runMessage ? <p className="run-message" title={runMessage}>{runMessage}</p> : null}
              {scoringNow ? <button className="button block" data-fx="morph" title={t('暂停打分', 'Pause scoring')} onClick={() => setScoringPaused(true)}><Pause size={15} />{t('暂停打分', 'Pause scoring')}</button>
                : scoring.paused ? <button className="button block" data-fx="morph" title={t('继续打分', 'Resume scoring')} onClick={() => setScoringPaused(false)}><Play size={15} />{t('继续打分', 'Resume scoring')}</button> : null}
            </div>
          ) : null}
        </div>
      </aside>
      <Metronome active={scoringNow} done={scoring.progress?.done || 0} total={scoring.progress?.total || 0} />
      <ClaudeSignIn claude={status?.claude} onChanged={shared.refreshStatus} />
      {showNotifications ? <NotificationsPanel onClose={() => setShowNotifications(false)} onChanged={shared.refreshStatus} setView={goTo} openItem={openItem} signedOut={Boolean(status?.claude?.signedOut)} /> : null}
      <main inert={tour.on} className={`main${browserOpen ? ` with-browser${wide ? ' wide' : ''}${folded ? ' folded' : ''}` : ''}${assistantOpen ? ' with-assistant' : ''}${assistantFull ? ' assistant-full' : ''}${tourDocked ? ' with-guide' : ''}`}>
        <div className="main-view">
          {assistantFull ? <AssistantPane form="full" onForm={assistant.setForm} onClose={() => assistant.setForm('closed')} openItem={openItem} browser={browser} /> : (
            <>
              {view === 'home' ? <HomeView {...shared} openItem={openItem} goalsVersion={versionFor(versions, 'goals')} skillsVersion={versionFor(versions, 'skills')} /> : null}
              {view === 'feed' ? <FeedView key={`feed-${focusFor('feed')}`} mode="active" focus={focusFor('feed')} {...shared} browser={browser} lastRun={status?.runs?.find(run => run.finishedAt) || null} /> : null}
              {view === 'saved' ? <FeedView key={`saved-${focusFor('saved')}`} mode="saved" focus={focusFor('saved')} {...shared} browser={browser} /> : null}
              {view === 'applications' ? <ApplicationsView key={`applications-${focusFor('applications')}`} focus={focusFor('applications')} {...shared} /> : null}
              {view === 'searches' ? <SearchesView {...shared} status={status} /> : null}
              {view === 'schedules' ? <SchedulesView {...shared} browserGroups={browser?.groups || []} /> : null}
              {view === 'skills' ? <SkillsView {...shared} openItem={openItem} browser={browser} /> : null}
              {view === 'resume' ? <ResumeView focus={focusFor('resume')} focusAt={focusAt('resume')} {...shared} openItem={openItem} /> : null}
              {view === 'settings' ? <SettingsView focus={focusFor('settings')} focusAt={focusAt('settings')} browser={browser} {...shared} status={status} openItem={openItem} update={update} keysOut={keysOut} onKeys={setKeysOut} /> : null}
            </>
          )}
        </div>
        {/* The side chat stands left of a browser at the side: that browser is the one at the window's edge. Its place
            is a slot of its own, which the chat comes out into and goes back from (assistant/room.js). */}
        {assistantOpen || room?.phase === 'out' ? (
          <div className={`assistant-slot${roomClass(room)}`} style={room?.base ? { '--room-base': `${room.base}px` } : undefined}>
            {assistantOpen || chatLeaving ? <AssistantPane form="side" arrival={room?.came || 0} onForm={assistant.setForm} onClose={() => assistant.setForm('closed')} openItem={openItem} browser={browser} /> : null}
          </div>
        ) : null}
        {browserOpen ? (
          <>
            {!wide && !folded ? <div className="pane-resizer" role="separator" aria-orientation="vertical" aria-label={t('拖动调整浏览器宽度', 'Drag to resize the browser')} tabIndex={0}
              onPointerDown={startResize} onKeyDown={nudge} onDoubleClick={() => { setPaneWidth(null); keep(localStorage, 'dayjob-browser-width', ''); }} /> : null}
            <div className={`browser-pane${folded ? ' folded' : ''}`} style={wide || folded ? undefined : { width }}>
              <BrowserView state={browser} covered={showNotifications || resizing || tour.on} folded={folded} boot={boot} dataVersion={versionFor(versions, 'browser')} openItem={openItem}
                docked={docked} canSide={canSide} onDock={dockBrowser} onClose={null} sliding={Boolean(room && room.extra === 0 && room.phase !== 'on')} />
            </div>
          </>
        ) : null}
        {tourDocked ? <div className="guide-dock" aria-hidden="true" /> : null}
      </main>
      {tour.on ? <Guide views={VIEWS} startView={view} goTo={goTo} openItem={openItem} theme={theme} hasBrowser={hasBrowser} /> : null}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><I18nProvider onChange={saveLanguage}><App /></I18nProvider></StrictMode>);
