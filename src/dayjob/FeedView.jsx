import { RemoteImage } from './RemoteImage.jsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, BookmarkMinus, CircleCheck, EyeOff, Globe, Inbox, RefreshCw, RotateCcw, Send, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { api, query } from '../api.js';
import { label, recentTime, relativeDay, salaryText } from './format.js';
import { feedNote } from './run-outcome.js';
import { SourceNotes } from './SourceNotes.jsx';
import { lowScoreBatch, matchOptions } from './low-score.js';
import { scoreBatchFor } from './score-batch.js';
import { useI18n } from '../i18n.jsx';
import { ScoreBadge } from './ScoreBadge.jsx';
import { PostingDetail } from './PostingDetail.jsx';
import { JobMenu } from './JobMenu.jsx';
import { hasBrowser, openInBrowser } from './BrowserView.jsx';
import { ViewDate } from './ViewDate.jsx';
import { ListenWave } from './groove/ListenWave.jsx';
import { useGroove } from './groove/bus.js';
import { BEAT, cue, reducedMotion } from './groove/sound.js';
import { E8, Q, flipList, flyTo, keyBump } from './groove/fx.js';
import { Hit, Roll } from './groove/Fx.jsx';
import { BeatLoader } from './groove/BrandMark.jsx';
import { Select } from './groove/Picker.jsx';
import { RunChip } from './assistant/Runs.jsx';
import { assistant, useAssistant } from './assistant/store.js';

const SORTS = [{ id: 'posted', label: ['最新发布', 'Newest posted'] }, { id: 'score', label: ['匹配度', 'Best match'] }, { id: 'seen', label: ['最新抓取', 'Newest found'] }, { id: 'company', label: ['公司', 'Company'] }];
const SINCE = [{ id: '', label: ['全部时间', 'Any time'] }, { id: '1', label: ['今天抓取', 'Found today'] }, { id: '3', label: ['近 3 天', 'Last 3 days'] }, { id: '7', label: ['近 7 天', 'Last 7 days'] }];

// The newest search's note on Today is put away per run: the id of the run whose note was last closed.
const RUN_NOTE = 'dayjob-run-note';
const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* optional */ } };

function useDebounced(value, delay) {
  const [current, setCurrent] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setCurrent(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return current;
}

// browser: the Dayjob browser's state, for the questions the assistant's applications wait on.
export function FeedView({ mode, boot, dataVersion, setView, refreshStatus, focus = null, lastRun = null, browser = null, sourceStates = null, searchReport = null }) {
  const { t } = useI18n();
  // Today says where the jobs of the newest search went when not all of them were new (most often: Dayjob had them
  // already), so a search that "found 32" and added none is explained where the user looks for them.
  const [noteClosed, setNoteClosed] = useState(() => recall(RUN_NOTE));
  const runNote = mode === 'active' && lastRun && lastRun.id !== noteClosed ? feedNote(lastRun, t, recentTime(lastRun.finishedAt)) : '';
  const closeRunNote = () => { keep(RUN_NOTE, lastRun.id); setNoteClosed(lastRun.id); };
  const [filters, setFilters] = useState({ q: '', site: '', minScore: '', sort: focus ? 'score' : mode === 'saved' ? 'seen' : 'posted', sinceDays: '', searchId: '', includeClosed: mode === 'saved' });
  // In a narrow view the filters fold behind 筛选; the number on it is how many of them narrow the list just now.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const narrowing = [filters.minScore, filters.sinceDays, filters.site, filters.searchId].filter(Boolean).length;
  const [result, setResult] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(focus);
  const [reloadKey, setReloadKey] = useState(0);
  const [scoringMessage, setScoringMessage] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  // What can be undone: jobs just moved to Not interested, with the bar that offers it rising at the bottom.
  const [movingJobs, setMovingJobs] = useState(false);
  const [undo, setUndo] = useState(null);
  const [noneLow, setNoneLow] = useState(null);
  // Rows on their way out (low scores, folded from the bottom up) or back (undone, from the top down), by id: their place in the wave.
  const [folding, setFolding] = useState({});
  const [returning, setReturning] = useState({});
  // Refreshing deals the rows in again, an eighth note apart.
  const [wave, setWave] = useState(0);
  // The right-click menu on a row, and what it asks of the detail pane: to load the job again, or to open 我已投递.
  const [menu, setMenu] = useState(null);
  const [detailVersion, setDetailVersion] = useState(0);
  const [applyAsk, setApplyAsk] = useState(null);
  const list = useRef(null);
  const flip = useMemo(() => flipList({ get children() { return list.current?.children; } }), []);
  // Ripples behind a job row: a soft ring when its score lands, three yellow rings when it is applied to.
  const [ripples, setRipples] = useState({});
  const [landed, setLanded] = useState(() => new Set());
  const [leaving, setLeaving] = useState({});
  const uid = useRef(0);
  const text = useDebounced(filters.q, 250);
  const lowScore = mode === 'active' ? boot.settings.ai.lowScore : null;
  // A selected low-score filter follows edits made in another window.
  const minScore = filters.minScore === 'low' ? String(lowScore) : filters.minScore;
  const scoreMode = boot.settings.ai.scoreMode || 'auto';
  const hasResume = boot.resumes.length > 0;
  // Outside "score everything", the user ticks the jobs worth a Claude call.
  const picking = scoreMode !== 'auto' && hasResume;
  const scoreAllShown = scoreMode === 'auto' || (scoreMode === 'saved' && mode === 'saved');
  // A changed sort or filter: rows that stay slide to their new place instead of jumping.
  const set = (key, value) => { flip.measure(); setFilters(current => ({ ...current, [key]: value })); };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const controller = new AbortController();
    api(`/api/postings${query({ status: mode, q: text, site: filters.site, minScore, sort: filters.sort,
      sinceDays: filters.sinceDays, searchId: filters.searchId, includeClosed: filters.includeClosed ? undefined : '0', limit: 200 })}`, { signal: controller.signal })
      .then(value => {
        if (cancelled) return;
        setResult(value);
        setError('');
        setSelected(current => (current && value.items.some(item => item.id === current) ? current : value.items[0]?.id || null));
      })
      .catch(failure => { if (!cancelled) setError(failure.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; controller.abort(); };
  }, [mode, text, filters.site, minScore, filters.sort, filters.sinceDays, filters.searchId, filters.includeClosed, dataVersion, reloadKey]);

  useLayoutEffect(() => { flip.play(); }, [result, flip]);
  useEffect(() => {
    if (!undo?.auto) return undefined;
    const timer = setTimeout(() => setUndo(current => (current === undo ? null : current)), 8000);
    return () => clearTimeout(timer);
  }, [undo]);
  // A finished or paused batch refreshes the data; its "scoring started" note is then out of date.
  useEffect(() => { setScoringMessage(''); }, [dataVersion]);
  const sites = useMemo(() => [...new Set(result.items.map(item => item.site))], [result.items]);
  const batch = scoreBatchFor(result.items, picked, boot.settings.ai.maxPerRun, t);
  const low = useMemo(() => lowScore == null ? null : lowScoreBatch(result.items, lowScore), [result.items, lowScore]);
  useEffect(() => {
    setPicked(current => {
      const still = new Set(result.items.filter(item => current.has(item.id) && !item.score).map(item => item.id));
      return still.size === current.size ? current : still;
    });
  }, [result.items]);
  const togglePick = id => setPicked(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  function ripple(id, kind) {
    if (reducedMotion()) return;
    const ring = { id: ++uid.current, kind };
    setRipples(current => ({ ...current, [id]: [...(current[id] || []), ring].slice(-3) }));
    setTimeout(() => setRipples(current => ({ ...current, [id]: (current[id] || []).filter(item => item.id !== ring.id) })), BEAT * 2);
  }
  // A score landing while the list is open: the row's badge drops in and a ring spreads behind it.
  useGroove('score', ({ id, score, verdict }) => {
    if (!result.items.some(item => item.id === id)) return;
    setResult(current => ({ ...current, items: current.items.map(item => (item.id === id ? { ...item, score: { ...(item.score || {}), score, verdict } } : item)) }));
    setLanded(current => new Set(current).add(id));
    ripple(id, 'note');
  });
  useGroove('apply', ({ postingId }) => { if (postingId) ripple(postingId, 'chord'); });

  function onChanged(updated, { removed, applied, restored, keepSelection } = {}) {
    // A job taken back from Not interested slides back into its place from the left.
    if (restored) {
      setReturning(current => ({ ...current, [updated.id]: 0 }));
      setTimeout(() => setReturning(current => { const next = { ...current }; delete next[updated.id]; return next; }), BEAT * 2);
    }
    if (removed && updated.status === 'dismissed') setUndo({ ids: [updated.id], auto: true, text: ['已移到“不感兴趣”。', 'Moved to Not interested.'] });
    if (removed) {
      const index = result.items.findIndex(item => item.id === updated.id);
      const rest = result.items.filter(item => item.id !== updated.id);
      if (!keepSelection) setSelected(rest[Math.min(index, rest.length - 1)]?.id || null);
      // The row slides out first; an application lets its rings play for a beat and a half.
      setLeaving(current => ({ ...current, [updated.id]: applied ? 'leaving applied' : 'leaving' }));
      setTimeout(() => {
        setResult(current => ({ items: current.items.filter(item => item.id !== updated.id), total: Math.max(0, current.total - 1) }));
        setLeaving(current => { const next = { ...current }; delete next[updated.id]; return next; });
      }, reducedMotion() ? 0 : applied ? BEAT * 1.5 : BEAT * 0.75);
    } else {
      setResult(current => ({ ...current, items: current.items.map(item => (item.id === updated.id ? { ...item, ...updated, description: undefined } : item)) }));
    }
    void refreshStatus();
  }

  async function scoreJobs() {
    setScoringMessage('');
    try {
      const { started, paused } = await api('/api/scores', { method: 'POST', body: { postingIds: batch.ids, limit: batch.ids.length } });
      if (paused) {
        setScoringMessage(t('AI 打分已暂停。点左下角的“继续打分”后，会给这些岗位打分。', 'AI scoring is paused. These jobs are scored once you click “Resume scoring” at the bottom left.'));
        setPicked(new Set());
        void refreshStatus();
        return;
      }
      if (!started) {
        setScoringMessage(t('正在给别的岗位打分，完成后再试。', 'Other jobs are being scored. Try again when that is done.'));
        return;
      }
      setScoringMessage(t('已开始为这些岗位打分，完成后会自动刷新。', 'Scoring started. The list refreshes when it is done.'));
      setPicked(new Set());
      void refreshStatus();
    } catch (failure) { setScoringMessage(failure.message); }
  }
  // The low rows fold away one by one from the bottom up, an eighth note apart, then the undo bar rises.
  async function removeLow() {
    if (movingJobs || !low?.ids.length) return;
    setMovingJobs(true);
    setScoringMessage('');
    setNoneLow(null);
    cue('removeLow');
    const lows = low.ids;
    if (!reducedMotion()) {
      setFolding(Object.fromEntries([...lows].reverse().map((id, index) => [id, Math.min(index, 12)])));
      await new Promise(resolve => setTimeout(resolve, Math.min(lows.length, 12) * E8 + Q * 1.25));
    }
    try {
      const { batchId, count, visibleDismissed } = await api('/api/postings/dismiss-low', { method: 'POST', body: low.body });
      if (count) setUndo({ batchId, ids: visibleDismissed, text: [`已把全部岗位中低于 ${lowScore} 分的 ${count} 个新岗位移到“不感兴趣”。`, `Moved ${count} new ${count === 1 ? 'job' : 'jobs'} scoring under ${lowScore} across all pages to Not interested.`] });
      else setNoneLow(lowScore);
      setReloadKey(key => key + 1);
      void refreshStatus();
    } catch (failure) { setScoringMessage(failure.message); } finally { setFolding({}); setMovingJobs(false); }
  }
  // Like rewinding: what was just taken away comes back in the reverse order, from the top down.
  async function undoRemove() {
    if (movingJobs) return;
    setMovingJobs(true);
    try {
      const body = undo.batchId ? { batchId: undo.batchId, visibleIds: undo.ids } : { ids: undo.ids };
      const restored = await api('/api/postings/restore', { method: 'POST', body });
      const ids = restored.visibleRestored ?? restored.restored;
      const skipped = restored.skippedByReason?.changed;
      if (skipped) setScoringMessage(t(`已恢复 ${restored.restoredCount} 项，另有 ${skipped} 项已变更，保留现状。`, `Restored ${restored.restoredCount}. Kept later changes to ${skipped} jobs.`));
      setUndo(current => current === undo ? null : current);
      setReturning(Object.fromEntries(ids.map((id, index) => [id, Math.min(index, 12)])));
      setTimeout(() => setReturning({}), BEAT * 2 + Math.min(ids.length, 12) * E8);
      setReloadKey(key => key + 1);
      void refreshStatus();
    } catch (failure) { setScoringMessage(failure.message); } finally { setMovingJobs(false); }
  }

  // 收藏, 取消收藏 and 删去 from the right-click menu, as the buttons in the detail pane do them.
  async function setStatus(item, status) {
    setScoringMessage('');
    const row = list.current?.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
    try {
      const updated = await api(`/api/postings/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { status } });
      if (status === 'saved') flyTo(row, 'saved');
      else if (item.status === 'saved') keyBump('saved');
      onChanged(updated, { removed: status === 'dismissed' || (mode === 'saved' && status !== 'saved') });
      setDetailVersion(value => value + 1);
    } catch (failure) { setScoringMessage(failure.message); }
  }
  function openMenu(event, item) {
    event.preventDefault();
    const row = event.currentTarget;
    // From the keyboard (the menu key or Shift+F10) there is no pointer: the menu opens under the row's title.
    const keyboard = !event.clientX && !event.clientY;
    const box = row.getBoundingClientRect();
    setSelected(item.id);
    setMenu(current => ({ n: (current?.n || 0) + 1, item, row, at: keyboard ? { x: box.left + 56, y: box.top + 34 } : { x: event.clientX, y: event.clientY } }));
  }
  // 让助手申请: for every job not applied to yet, where there is a Dayjob browser to do it in. The button is
  // at the top of the job's details and in this menu; a row shows only how an application the assistant has stands.
  const { runs } = useAssistant();
  const approvals = browser?.approvals || [];
  const canApply = item => hasBrowser && !item.application && Boolean(item.jobUrl);
  const applying = item => canApply(item) && runs.some(run => run.postingId === item.id);
  useEffect(() => { if (hasBrowser) void assistant.refreshRuns(); }, []);
  const menuItems = item => {
    if (item.application) return [{ id: 'track', icon: <CircleCheck size={15} />, label: t('查看投递追踪', 'View tracking'), run: () => setView('applications') }];
    const saved = item.status === 'saved';
    return [
      saved ? { id: 'unsave', icon: <BookmarkMinus size={15} />, label: t('取消收藏', 'Unsave'), run: () => { cue('unfav'); setStatus(item, 'new'); } }
        : { id: 'save', icon: <Bookmark size={15} />, label: t('收藏', 'Save'), run: () => { cue('fav'); setStatus(item, 'saved'); } },
      { id: 'apply', icon: <CircleCheck size={15} />, label: t('我已投递…', 'I applied…'), hint: t('在右边填投递日期后确认', 'Confirm with the date on the right'),
        run: () => { setSelected(item.id); setApplyAsk(current => ({ id: item.id, n: (current?.n || 0) + 1 })); } },
      ...(canApply(item) ? [runs.some(run => run.postingId === item.id && run.state !== 'done')
        ? { id: 'assistant-run', icon: <Send size={15} />, label: t('看助手的申请进度', 'See the assistant\'s application'), run: () => assistant.openRun(runs.find(run => run.postingId === item.id).id) }
        : { id: 'assistant-apply', icon: <Send size={15} />, label: item.closedAt ? t('重新检查并申请', 'Check again and apply') : t('让助手申请', 'Have the assistant apply'), hint: t('助手在 Dayjob 浏览器里替你申请，可以同时申请几个', 'The assistant applies in the Dayjob browser; several can run at once'),
          run: () => { setScoringMessage(''); assistant.apply(item.id).catch(failure => setScoringMessage(failure.message)); } }] : []),
      { id: 'open', icon: <Globe size={15} />, label: t('打开原帖', 'Open posting'), fx: 'open',
        run: () => (hasBrowser ? openInBrowser(item.jobUrl, setView) : window.open(item.jobUrl, '_blank', 'noreferrer')) },
      '-',
      { id: 'dismiss', icon: <EyeOff size={15} />, label: t('删去', 'Remove'), note: t('移到不感兴趣', 'to Not interested'), danger: true,
        hint: t('移到“不感兴趣”，可以撤销', 'Moves it to Not interested; it can be undone'), run: () => { cue('dismiss'); setStatus(item, 'dismissed'); } },
    ];
  };

  const empty = !loading && !result.items.length;
  return (
    <section className="feed">
      <header className="view-header">
        <ListenWave />
        <div className="title-block">
          <ViewDate />
          <h1>{mode === 'saved' ? t('已收藏', 'Saved') : t('今日岗位', 'Today')}</h1>
        </div>
        <div className="header-actions">
          {batch.ids.length && picked.size ? <button className="button primary" data-fx="sparkle" onClick={scoreJobs} title={batch.title}><Sparkles size={15} />{t('给选中的 ', 'Score ')}<Roll value={batch.ids.length} />{t(' 个岗位打分', batch.ids.length === 1 ? ' picked job' : ' picked jobs')}</button>
            : batch.ids.length && hasResume && scoreAllShown ? <button className="button" data-fx="sparkle" onClick={scoreJobs} title={batch.title}><Sparkles size={15} />{batch.label}</button> : null}
          {low?.ids.length ? <button className="button" disabled={movingJobs} onClick={removeLow} title={t(`把所有低于 ${lowScore} 分的新岗位移到“不感兴趣”，已收藏的不动`, `Move every new job scoring under ${lowScore} to Not interested. Saved jobs stay.`)}>
            <EyeOff size={15} />{t(`剔除低于 ${lowScore} 分的岗位`, `Remove jobs under ${lowScore}`)}</button> : null}
          <button className="icon-button" data-fx="refresh" title={t('刷新', 'Refresh')} onClick={() => { setWave(value => value + 1); setReloadKey(key => key + 1); }}><RefreshCw size={16} /></button>
        </div>
      </header>
      {scoringMessage ? <p className="notice">{scoringMessage}</p> : null}
      {runNote ? <p className="notice run-note">{runNote}<button className="link" onClick={() => setView('searches')}>{t('看抓取记录', 'See the run')}</button>
        <button className="link" onClick={closeRunNote}>{t('知道了', 'OK')}</button></p> : null}
      {mode === 'active' ? <SourceNotes states={sourceStates} searches={boot.searches} report={searchReport} setView={setView} /> : null}
      {noneLow && noneLow === lowScore ? <p className="notice">{t(`没有低于 ${lowScore} 分的新岗位。`, `No new jobs score under ${lowScore}.`)}<button className="link" onClick={() => setNoneLow(null)}>{t('知道了', 'OK')}</button></p> : null}
      {/* The page is a container (for its own layout), so the bar is placed on the window itself to sit at its bottom. */}
      {undo ? createPortal(
        <div className="undo-bar" role="status">
          <span>{t(...undo.text)}</span>
          <button className="button small" data-fx="undo" disabled={movingJobs} onClick={undoRemove}><RotateCcw size={14} />{t('撤销', 'Undo')}</button>
          <button className="icon-button" title={t('知道了', 'OK')} onClick={() => setUndo(null)}><X size={15} /></button>
        </div>, document.body) : null}
      {!hasResume && mode === 'active' ? (
        <p className="notice">{t('还没有上传简历，岗位不会被打分。', 'No resume yet, so jobs are not scored.')}<button className="link" onClick={() => setView('resume')}>{t('上传简历', 'Upload a resume')}</button></p>
      ) : null}
      <div className={`filters${filtersOpen ? ' open' : ''}`}>
        <input className="search-input" placeholder={t('搜索职位、公司或地点', 'Search title, company or location')} value={filters.q} onChange={event => set('q', event.target.value)} />
        <button type="button" className="button filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(open => !open)}>
          <SlidersHorizontal size={15} />{t('筛选', 'Filters')}{narrowing ? <b>{narrowing}</b> : null}</button>
        <div className="filters-more">
        <Select value={filters.sort} onChange={event => set('sort', event.target.value)} aria-label={t('排序', 'Sort')}>
          {SORTS.map(option => <option key={option.id} value={option.id}>{t(...option.label)}</option>)}
        </Select>
        <Select value={minScore} onChange={event => set('minScore', event.target.value === String(lowScore) ? 'low' : event.target.value)} aria-label={t('匹配度', 'Match')}>
          {matchOptions(lowScore, t).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Select>
        <Select value={filters.sinceDays} onChange={event => set('sinceDays', event.target.value)} aria-label={t('时间', 'Time')}>
          {SINCE.map(option => <option key={option.id} value={option.id}>{t(...option.label)}</option>)}
        </Select>
        <Select value={filters.site} onChange={event => set('site', event.target.value)} aria-label={t('来源', 'Source')}>
          <option value="">{t('全部来源', 'All sources')}</option>
          {[...new Set([...sites, filters.site].filter(Boolean))].map(site => <option key={site} value={site}>{label('site', site)}</option>)}
        </Select>
        {boot.searches.length > 1 ? (
          <Select value={filters.searchId} onChange={event => set('searchId', event.target.value)} aria-label={t('搜索', 'Search')}>
            <option value="">{t('全部搜索', 'All searches')}</option>
            {boot.searches.map(search => <option key={search.id} value={search.id}>{search.name}</option>)}
          </Select>
        ) : null}
        <label className="check"><input type="checkbox" checked={filters.includeClosed} onChange={event => set('includeClosed', event.target.checked)} />{t('显示已关闭', 'Show closed')}</label>
        </div>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
      {menu ? <JobMenu key={menu.n} at={menu.at} title={[menu.item.title, menu.item.company].filter(Boolean).join(' · ')} items={menuItems(menu.item)} returnFocus={menu.row}
        onClose={() => setMenu(current => (current?.n === menu.n ? null : current))} /> : null}
      <div className="feed-room"><div className="split">
        <div className="posting-list" role="list" ref={list}>
          {loading && !result.items.length ? <div className="list-empty"><BeatLoader /></div> : null}
          {empty ? (
            <div className="list-empty">
              <Inbox size={28} />
              {mode === 'saved' ? <p>{t('还没有收藏的岗位。', 'No saved jobs yet.')}</p> : boot.searches.length || boot.companies.length
                ? <p>{t('没有符合条件的岗位。点左下角“立即抓取”获取最新岗位。', 'No jobs match. Click “Search now” at the bottom left to fetch the latest.')}</p>
                : <><p>{t('先添加一个搜索，比如“Data Scientist · San Francisco”。', 'Start by adding a search, such as “Data Scientist · San Francisco”.')}</p><button className="button primary" onClick={() => setView('searches')}>{t('添加搜索', 'Add a search')}</button></>}
            </div>
          ) : null}
          {result.items.map((item, index) => (
            <div key={`${item.id}-${wave}`} data-id={item.id} role="listitem"
              className={`posting-item ${item.id in returning ? 'returning' : item.id in folding ? 'folding' : 'enter'}${picking ? ' picking' : ''}${selected === item.id ? ' selected' : ''}${leaving[item.id] ? ` ${leaving[item.id]}` : ''}${applying(item) && !picking ? ' has-run' : ''}`}
              style={leaving[item.id] ? undefined : { animationDelay: `${(folding[item.id] ?? returning[item.id] ?? Math.min(index, 12)) * E8}ms` }}>
              {ripples[item.id]?.length ? <span className="ripples" aria-hidden="true">{ripples[item.id].map(ring => (ring.kind === 'chord'
                ? [0, 1, 2].map(k => <i key={`${ring.id}-${k}`} className="rp chord" style={{ animationDelay: `${k * (BEAT / 8)}ms` }} />)
                : [<i key={`${ring.id}-w`} className="rp wash" />, <i key={`${ring.id}-r`} className="rp note" />]))}</span> : null}
              {picking ? (
                <span className="pick">
                  {!item.score ? <input type="checkbox" data-fx="pick" checked={picked.has(item.id)} onChange={() => togglePick(item.id)}
                    title={t('勾选后一起打分', 'Tick to score it')} aria-label={t(`勾选“${item.title}”来打分`, `Pick “${item.title}” for scoring`)} /> : null}
                </span>
              ) : null}
              <button className={`posting-row${selected === item.id ? ' selected' : ''}${item.closedAt ? ' closed' : ''}${menu?.item.id === item.id ? ' menu-open' : ''}`} data-fx="select"
                onClick={() => setSelected(item.id)} onContextMenu={event => openMenu(event, item)}>
                <div className="logo">{item.companyLogo ? <RemoteImage src={item.companyLogo} lazy fallback={<span>{(item.company || item.title).slice(0, 1).toUpperCase()}</span>} /> : <span>{(item.company || item.title).slice(0, 1).toUpperCase()}</span>}</div>
                <div className="row-main">
                  <strong><Hit text={item.title} q={text} /></strong>
                  <span className="row-company"><Hit text={item.company} q={text} />{item.location ? ` · ${item.location}` : ''}</span>
                  <span className="row-meta">
                    {item.datePosted ? <span>{t(`${relativeDay(item.datePosted)}发布`, `Posted ${relativeDay(item.datePosted)}`)}</span>
                      : <span>{t(`${relativeDay(item.firstSeenAt)}抓取`, `Found ${relativeDay(item.firstSeenAt)}`)}</span>}
                    <span>{label('site', item.site)}</span>
                    {salaryText(item.salary) ? <span>{salaryText(item.salary)}</span> : null}
                    {item.isRemote ? <span>{t('远程', 'Remote')}</span> : null}
                    {item.closedAt ? <span className="tag-closed">{t('已关闭', 'Closed')}</span> : null}
                    {item.status === 'new' && mode === 'active' ? <span className="tag-new">{t('新', 'New')}</span> : null}
                    {item.status === 'saved' && mode === 'active' ? <span className="tag-saved"><Bookmark size={11} />{t('已收藏', 'Saved')}</span> : null}
                  </span>
                </div>
                <ScoreBadge score={item.score} compact landed={landed.has(item.id)} />
              </button>
              {applying(item) && !picking ? <RunChip item={item} approvals={approvals} /> : null}
            </div>
          ))}
          {result.total > result.items.length ? <p className="list-more">{t(`显示前 ${result.items.length} 个，共 ${result.total} 个。用筛选缩小范围。`, `Showing ${result.items.length} of ${result.total}. Use the filters to narrow it down.`)}</p> : null}
        </div>
        <div className="detail-pane">
          {selected ? <PostingDetail id={selected} onChanged={onChanged} setView={setView} hasResume={hasResume} mode={mode} scoreMode={scoreMode} ai={boot.settings.ai} version={detailVersion} applyAsk={applyAsk} approvals={approvals} />
            : <div className="detail-empty">{t('选择左侧的岗位查看详情', 'Pick a job on the left to see it here')}</div>}
        </div>
      </div></div>
    </section>
  );
}
