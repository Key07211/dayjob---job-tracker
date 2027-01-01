import { pollAfter } from '../requests/read-queue.js';
import { useEffect, useRef, useState } from 'react';
import { CircleStop, Layers, List, MessageSquare, Pencil, Play, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { formatDay } from './format.js';
import { serverText } from './server-text.js';
import { BATCH_DID_WORDS, BATCH_SCOPE_NAMES, KIND_NAMES, SCOPE_NAMES, batchCounts, batchFullText, batchLimitsText, batchText, resultText, ruleText, scheduleName, taskLimitsText } from './schedule-text.js';
import { BATCH_DEFAULTS, BATCH_OPTIONS, BATCH_RULE_KINDS } from '../../server/jobs/schedule-rules.mjs';
import { STATUS_WORDS } from '../../server/assistant/run-status.mjs';
import { cue } from './groove/sound.js';
import { leave } from './groove/fx.js';
import { ListenWave } from './groove/ListenWave.jsx';
import { DateField, Select, TimeField } from './groove/Picker.jsx';
import { ViewDate } from './ViewDate.jsx';
import { Tip } from './Tip.jsx';
import { assistant } from './assistant/store.js';
import { isParked, missingLabels, parkedText } from './assistant/parked.js';
import { emit } from './groove/bus.js';

// 定时: everything Dayjob runs by itself, one row each: what it does, when (the rule in words), when it runs next,
// how its last run went, its switch, and run now (stop while it runs). A page of its own; the 搜索与公司 key brings
// it up through the switch at the top of both pages (PageSwitch).

// The switch between 搜索与公司 and 定时, at the top of both.
export function PageSwitch({ current, setView }) {
  const { t } = useI18n();
  return (
    <div className="segmented page-switch" role="tablist">
      <button type="button" role="tab" aria-selected={current === 'searches'} className={current === 'searches' ? 'active' : ''} onClick={() => current !== 'searches' && setView('searches')}>{t('搜索与公司', 'Searches')}</button>
      <button type="button" role="tab" aria-selected={current === 'schedules'} className={current === 'schedules' ? 'active' : ''} onClick={() => current !== 'schedules' && setView('schedules')}>{t('定时', 'Schedules')}</button>
    </div>
  );
}

const pad = n => String(n).padStart(2, '0');
const clock = value => { const date = new Date(value); return `${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const whenText = (value, t) => {
  if (!value) return null;
  const date = new Date(value);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = date.toDateString() === new Date().toDateString() ? t('今天', 'today') : date.toDateString() === tomorrow.toDateString() ? t('明天', 'tomorrow') : formatDay(value);
  return `${day} ${clock(value)}`;
};
const dayText = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const today = () => dayText(new Date());
// A new one-time rule starts on tomorrow: its time has to be ahead when it is saved.
const nextDay = () => { const date = new Date(); date.setDate(date.getDate() + 1); return dayText(date); };
const RULE_KINDS = [['daily', ['每天', 'Every day']], ['weekdays', ['每周某几天', 'Some days of the week']], ['every', ['每隔几小时', 'Every few hours']], ['once', ['某天一次', 'Once']]];
const DAYS = [[1, ['一', 'Mon']], [2, ['二', 'Tue']], [3, ['三', 'Wed']], [4, ['四', 'Thu']], [5, ['五', 'Fri']], [6, ['六', 'Sat']], [7, ['日', 'Sun']]];
const HOURS = [1, 2, 3, 4, 6, 8, 12, 24];

// The rule as the form holds it: every field of every kind, so switching kinds keeps what was typed.
const draftOf = rule => ({
  kind: rule?.kind || 'daily',
  time: rule?.time || '09:00',
  days: rule?.days || [1, 2, 3, 4, 5],
  hours: rule?.hours || 6,
  date: rule?.at ? rule.at.slice(0, 10) : nextDay(),
  at: rule?.at ? rule.at.slice(11) : '09:00',
});
// 定时投递: what a batch's options are while the form holds them (numbers as typed).
const batchDraftOf = options => ({ ...BATCH_DEFAULTS, ...(options || {}), access: options?.access === 'full' ? 'full' : 'limited' });
const batchOptionsOf = draft => ({ count: Number(draft.count), scope: draft.scope, minScore: Number(draft.minScore), perCompany: Number(draft.perCompany),
  budget: Number(draft.budget), perApplication: Number(draft.perApplication), signUp: Boolean(draft.signUp), access: draft.access === 'full' ? 'full' : 'limited' });
// The words of a try's outcome on a run's list.
const OUTCOME_WORDS = { submitted: ['投出', 'Sent'], unconfirmed: ['待核实', 'To check'], 'needs-user': ['需要你', 'Needs you'], failed: ['没成', 'Did not go through'],
  closed: ['已关闭', 'Closed'], stopped: ['已停止', 'Stopped'], limit: ['到了上限', 'Hit a limit'], error: ['出错', 'Error'], skipped: ['跳过', 'Skipped'], unclear: ['没成', 'Did not go through'],
  gone: ['岗位已不在', 'Job gone'], window: ['窗口没显示', 'Window not shown'], interrupted: ['被关闭打断', 'Interrupted'] };
// 助手的状态 (run-status.mjs), with the outcome beside it where the status alone does not say it. A 待核实 try says
// how the user settled it (已核实; 没投出 · 可再试), and a try that ended without sending but whose job has an
// application since (the user finished it by hand in its tab, A13) says so too; its outcome stays as it was.
const tryWords = (item, t) => {
  if (isParked(item)) return t(...STATUS_WORDS.parked);
  if (!item.outcome) return t(...STATUS_WORDS.working);
  if (item.outcome === 'unconfirmed' && item.application && !item.application.toCheck) return t('已核实', 'Confirmed');
  if (item.outcome === 'unconfirmed' && !item.application && item.again) return t('没投出 · 可再试', 'Not sent · may try again');
  const status = STATUS_WORDS[item.status] || STATUS_WORDS.unfinished;
  const outcome = OUTCOME_WORDS[item.outcome] || [item.outcome, item.outcome];
  const words = item.status === 'unfinished' || item.status === 'failed' ? `${t(...status)} · ${t(...outcome)}` : t(...status);
  return item.outcome !== 'submitted' && item.outcome !== 'unconfirmed' && item.application && !item.application.toCheck ? `${words} · ${t('已投出', 'Sent since')}` : words;
};

// 定时投递: the second yes, in the page, before a batch is saved or may do more (B14). What it will do, that it sends
// without asking, and its limits.
export function BatchConfirm({ options, onYes, onNo, busy }) {
  const { t, lang } = useI18n();
  return (
    <div className="batch-confirm notice" role="alertdialog" aria-label={t('确认定时投递', 'Confirm scheduled applying')}>
      <strong>{t('确认定时投递？', 'Confirm scheduled applying?')}</strong>
      {options ? <p>{batchText(options, lang)}</p> : null}
      {options?.access === 'full' ? <p className="batch-confirm-full">{batchFullText(lang)}</p> : null}
      <p>{t('到时间 Dayjob 会以你的名义直接提交申请，不再逐个问你，也没有人在旁边看；不管助手的“手动确认 / 全权接管”开关怎么设。遇到人机验证、测评、学校或公司的单点登录、付款、或者资料里没有答案的必填问题，就先放在一边等你处理，接着投下一个；你处理完，它自己接着投。',
        'At its time Dayjob sends applications in your name without asking you about each one, with nobody watching, whatever the assistant\'s “Ask me / Full takeover” switch says. A human check, an assessment, a school\'s or a company\'s single sign-on, a payment, or a required question your profile does not answer waits for you while it goes on with the next job; once you have dealt with it, it goes on with that one.')}</p>
      <p className="hint">{batchLimitsText(lang)}</p>
      <div className="form-actions">
        <button type="button" className="button" onClick={onNo}>{t('取消', 'Cancel')}</button>
        <button type="button" className="button primary" disabled={busy} onClick={onYes} data-confirm="batch">{t('确认，以我的名义投递', 'Yes, apply in my name')}</button>
      </div>
    </div>
  );
}

// 定时投递: a schedule's runs, each with its counts, and under each the applications it tried: the job, how it
// ended and why, the conversation of one that needs the user, and "try again" for one a batch may pick once more.
function BatchRuns({ schedule, browserGroups = [], setView = null }) {
  const { t, lang } = useI18n();
  const [runs, setRuns] = useState(null);
  const [tries, setTries] = useState([]);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');
  const load = () => Promise.all([api(`/api/schedules/${encodeURIComponent(schedule.id)}`), api(`/api/schedules/${encodeURIComponent(schedule.id)}/tries`)])
    .then(([full, list]) => { setRuns(full.runs.filter(run => run.state !== 'skipped' && run.state !== 'missed')); setTries(list.tries); setOpen(current => current ?? full.runs[0]?.id ?? null); })
    .catch(failure => setError(serverText(failure.message)));
  useEffect(() => { void load(); }, [schedule.lastResult?.finishedAt, schedule.running]);
  // One that waits for the user goes on by itself once the step is done, also after its run is over.
  const waiting = tries.some(isParked);
  useEffect(() => (waiting ? pollAfter(load, 15000) : undefined), [waiting]);
  const again = async item => {
    try { await api(`/api/schedules/tries/${item.id}/again`, { method: 'POST' }); await load(); } catch (failure) { setError(serverText(failure.message)); }
  };
  // 待核实: the application of an unconfirmed try, checked on the site by the user (Confirmed, or Not sent: it goes,
  // and a batch may try the job again).
  const checked = async (item, how) => {
    try { await api(`/api/applications/${encodeURIComponent(item.application.id)}/${how}`, { method: 'POST', body: {} }); await load(); } catch (failure) { setError(serverText(failure.message)); }
  };
  // 继续: one that waited for a step of the user's goes on where it stood.
  const goOn = async item => { await assistant.resumeRun(item.conversationId); await load(); };
  const openConversation = async id => { assistant.setOpen(true); await assistant.refreshRuns?.(); void assistant.openRun(id); };
  // 标签页分组: a run's group in the browser (desktop/browser.cjs; its id from batch.mjs), while it has tabs.
  const groupLeft = run => browserGroups.find(group => group.id === (run.result?.group || `run-${schedule.id}-${run.id}`)) || null;
  if (error) return <p className="notice error">{error}</p>;
  if (!runs) return null;
  if (!runs.length) return <p className="hint batch-runs-empty">{t('还没有运行过。', 'It has not run yet.')}</p>;
  return (
    <ul className="batch-runs">
      {runs.map(run => {
        const mine = tries.filter(item => item.runId === run.id);
        const result = run.result || {};
        return (
          <li key={run.id} className={open === run.id ? 'open' : ''}>
            <button type="button" className="link batch-run-head" aria-expanded={open === run.id} onClick={() => setOpen(open === run.id ? null : run.id)}>
              {whenText(run.startedAt, t)} · {run.state === 'running' ? t('正在运行', 'Running') : result.sent !== undefined ? batchCounts(result, lang) : resultText({ ...result, state: run.state }, lang)}
            </button>
            {open === run.id && groupLeft(run) ? (
              // 标签页分组: the tabs this run left in the browser, in its group; the browser opens on them.
              <p className="batch-run-tabs">
                <Layers size={13} />
                <span>{t(`留下 ${groupLeft(run).count} 个标签页（${groupLeft(run).asleep} 个在休眠）`, `Left ${groupLeft(run).count} ${groupLeft(run).count === 1 ? 'tab' : 'tabs'} (${groupLeft(run).asleep} asleep)`)}</span>
                {setView ? <button type="button" className="link-button" data-open-group={groupLeft(run).id} onClick={() => { setView('browser'); emit('browser-group', { id: groupLeft(run).id }); }}>{t('在浏览器里看', 'Show in the browser')}</button> : null}
              </p>
            ) : null}
            {open === run.id ? (
              <ul className="batch-tries">
                {mine.length ? mine.map(item => (
                  <li key={item.id} data-outcome={item.outcome || (isParked(item) ? 'parked' : 'running')}>
                    <span className="batch-try-job">{item.job || item.site}</span>
                    <em className={`batch-try-outcome ${item.outcome || (isParked(item) ? 'parked' : 'running')} ${item.status || ''}`}>{tryWords(item, t)}</em>
                    {isParked(item) ? <small>{[parkedText(item.parked, t), ...missingLabels(item.parked)].join(' · ')}</small> : item.reason ? <small>{item.reason}</small> : null}
                    {item.did?.length ? <small className="batch-try-did">{item.did.map(word => t(...(BATCH_DID_WORDS[word] || [word, word]))).join(t('，', ', '))}</small> : null}
                    {item.outcome === 'unconfirmed' && item.application?.toCheck ? (
                      <span className="batch-try-check">
                        <button type="button" className="button small" data-check="confirm" onClick={() => checked(item, 'confirm')}>{t('已核实', 'Confirmed')}</button>
                        <button type="button" className="button small" data-check="not-sent" onClick={() => checked(item, 'not-sent')}>{t('没投出', 'Not sent')}</button>
                      </span>
                    ) : null}
                    <span className="batch-try-actions">
                      {isParked(item) && item.conversationId ? <button className="icon-button" data-go-on={item.id} title={t('继续：让助手接着申请', 'Continue: have the assistant go on applying')} onClick={() => goOn(item)}><Play size={14} /></button> : null}
                      {item.conversationId && item.outcome !== 'closed' ? <button className="icon-button" title={t('打开这个申请', 'Open this application')} onClick={() => openConversation(item.conversationId)}><MessageSquare size={14} /></button> : null}
                      {item.outcome && item.outcome !== 'submitted' && item.outcome !== 'unconfirmed' && !item.again && !item.application
                        ? <button className="icon-button" title={t('让定时投递以后再试这个岗位', 'Let scheduled applying try this job again')} onClick={() => again(item)}><RotateCcw size={14} /></button> : null}
                    </span>
                  </li>
                )) : <li className="hint">{t('这次没有试任何岗位。', 'It tried no job this time.')}</li>}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

const ruleOf = draft => ({ daily: { kind: 'daily', time: draft.time }, weekdays: { kind: 'weekdays', days: draft.days, time: draft.time },
  every: { kind: 'every', hours: Number(draft.hours) }, once: { kind: 'once', at: `${draft.date}T${draft.at}` } }[draft.kind]);

function ScheduleForm({ initial, onSaved, onCancel }) {
  const { t, lang } = useI18n();
  const existing = Boolean(initial?.id);
  const [kind, setKind] = useState(initial?.kind || 'posting_check');
  const [name, setName] = useState(initial?.name || '');
  const [rule, setRule] = useState(() => draftOf(initial?.rule));
  const [scope, setScope] = useState(initial?.options?.scope || ['applied', 'saved']);
  const [limit, setLimit] = useState(initial?.options?.limit || 60);
  const [task, setTask] = useState(initial?.options?.task || '');
  const [batch, setBatch] = useState(() => batchDraftOf(initial?.kind === 'apply_batch' ? initial.options : null));
  // 定时投递: the body waiting for the second yes (the server asked for it).
  const [asking, setAsking] = useState(null);
  const setBatchPart = (key, value) => setBatch(current => ({ ...current, [key]: value }));
  const toggleBatchScope = item => setBatchPart('scope', batch.scope.includes(item) ? batch.scope.filter(value => value !== item) : [...batch.scope, item]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const own = useRef(null);
  const close = () => leave(own.current, 'up', onCancel);
  const setPart = (key, value) => setRule(current => ({ ...current, [key]: value }));
  const toggleDay = day => setPart('days', rule.days.includes(day) ? rule.days.filter(item => item !== day) : [...rule.days, day].sort((a, b) => a - b));
  const toggleScope = item => setScope(current => (current.includes(item) ? current.filter(value => value !== item) : [...current, item]));
  const kindNow = initial?.kind || kind;
  async function send(body) {
    setBusy(true);
    setError('');
    try {
      const saved = await api(existing ? `/api/schedules/${encodeURIComponent(initial.id)}` : '/api/schedules',
        { method: existing ? 'PATCH' : 'POST', body: existing ? body : { ...body, kind } });
      setAsking(null);
      onSaved(saved);
    } catch (failure) {
      // 定时投递: saved only after the second yes.
      if (failure.status === 409 && failure.detail?.confirm) setAsking(body);
      else setError(serverText(failure.message));
    } finally { setBusy(false); }
  }
  async function submit(event) {
    event.preventDefault();
    const options = kindNow === 'posting_check' ? { options: { scope, limit: Number(limit) } } : kindNow === 'assistant_task' ? { options: { task } }
      : kindNow === 'apply_batch' ? { options: batchOptionsOf(batch) } : {};
    await send({ name, rule: ruleOf(rule), ...options });
  }
  return (
    <form className="panel-form schedule-form" ref={own} onSubmit={submit}>
      <div className="form-head"><h3>{existing ? t('修改定时', 'Edit schedule') : t('新建定时', 'New schedule')}</h3><button type="button" className="icon-button" title={t('关闭', 'Close')} onClick={close}><X size={16} /></button></div>
      <div className="form-grid">
        {existing ? null : (
          <label>{t('做什么', 'What it does')}
            <Select value={kind} onChange={event => { setKind(event.target.value); if (event.target.value === 'apply_batch' && !BATCH_RULE_KINDS.includes(rule.kind)) setPart('kind', 'daily'); }} name="kind" data-pick="kind">
              {['posting_check', 'search', 'digest', 'assistant_task', 'apply_batch'].map(item => <option key={item} value={item}>{t(...KIND_NAMES[item])}</option>)}
            </Select>
            <Tip>{t(`岗位还在吗：去招聘网站看收藏和投递的岗位是否已经下线，不用 AI，不花额度。每日抓取：按“搜索与公司”里的搜索抓新岗位并打分；打分用“设置 → AI → 模型”里设的 AI，会消耗额度（打分设为“只在我点的时候打分”则不会）。每日摘要：发一条通知，写新岗位、关闭的岗位和该跟进的申请各有几个，不用 AI。助手定时任务：到时间让助手在后台做你写的一件事，做完发通知，对话可以打开看；会消耗额度，它不会提交申请、注册账号、改定时、改记忆和申请资料，需要确认的一步 30 分钟没人回答就停下。${taskLimitsText('zh')} 定时投递：到时间 Dayjob 自己挑岗位（不用 AI 挑：先收藏的，再按匹配度挑新的），每个岗位像你点“申请”一样由助手去填，并且直接提交、不再问你；会消耗额度。${batchLimitsText('zh')}`,
              `Are the jobs still open: asks the job sites whether saved and applied jobs have been taken down, with no AI and no allowance spent. Daily search: looks for new jobs with your searches under Searches, and scores them; scoring uses the AI set under Settings → AI → Models and spends your allowance (unless scoring is set to “Only when I ask”). Daily digest: a notification with how many new jobs, closed jobs and follow-ups there are, with no AI. Assistant task: at its time the assistant does the one thing you wrote, in the background, and tells you when it is done; you can open the conversation. It spends your allowance; it never sends an application, creates an account, changes a schedule or changes the memory or the profile, and a step that needs your OK stops it when nobody answers in 30 minutes. ${taskLimitsText('en')} Scheduled applying: at its time Dayjob picks jobs itself (with no AI: saved ones first, then new ones by score) and the assistant applies to each as when you press Apply, and sends it without asking you; it spends your allowance. ${batchLimitsText('en')}`)}</Tip>
          </label>
        )}
        {(initial?.kind || kind) === 'assistant_task' ? (
          <label className="schedule-task-field">{t('让助手做什么', 'What the assistant does')}
            <input name="task" value={task} onChange={event => setTask(event.target.value)} maxLength={300} required
              placeholder={t('例如：看看我关注的公司有没有新的数据分析岗位，告诉我最合适的三个', 'For example: look for new data analyst jobs at the companies I follow and tell me the best three')} />
            <Tip>{t('一句话。到时间助手按这句话在后台做，用“设置 → AI → 模型”里选的助手引擎和模型。', 'One line. At its time the assistant does it in the background, with the assistant engine and model chosen under Settings → AI → Models.')}</Tip>
          </label>
        ) : null}
        <label>{t('名称（可选）', 'Name (optional)')}<input name="name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder={t(...(KIND_NAMES[initial?.kind || kind] || KIND_NAMES.posting_check))} /></label>
        <label>{t('什么时候', 'When')}
          <Select value={rule.kind} onChange={event => setPart('kind', event.target.value)} name="rule" data-pick="rule">
            {RULE_KINDS.filter(([value]) => kindNow !== 'apply_batch' || BATCH_RULE_KINDS.includes(value)).map(([value, words]) => <option key={value} value={value}>{t(...words)}</option>)}
          </Select>
          <Tip>{t('按这台电脑的时间。电脑关着错过的，下次打开 Dayjob 只补一次。最多每小时一次。', 'In this computer\'s time. A run missed while the computer was off is made up once when Dayjob opens. At most once an hour.')}</Tip>
        </label>
        {rule.kind === 'weekdays' ? (
          <div className="field-group day-picks" role="group" aria-label={t('星期', 'Days')}>
            {DAYS.map(([day, words]) => (
              <label key={day} className={`day-pick${rule.days.includes(day) ? ' on' : ''}`}><input type="checkbox" checked={rule.days.includes(day)} onChange={() => toggleDay(day)} />{t(...words)}</label>
            ))}
          </div>
        ) : null}
        {rule.kind === 'daily' || rule.kind === 'weekdays' ? <label>{t('时间', 'Time')}<TimeField value={rule.time} onChange={event => setPart('time', event.target.value)} /></label> : null}
        {rule.kind === 'every' ? (
          <label>{t('间隔', 'Every')}
            <Select value={String(rule.hours)} onChange={event => setPart('hours', Number(event.target.value))}>
              {HOURS.map(hours => <option key={hours} value={String(hours)}>{t(`${hours} 小时`, `${hours} ${hours === 1 ? 'hour' : 'hours'}`)}</option>)}
            </Select>
          </label>
        ) : null}
        {rule.kind === 'once' ? (
          <>
            <label>{t('日期', 'Date')}<DateField value={rule.date} min={today()} onChange={event => setPart('date', event.target.value)} /></label>
            <label>{t('时间', 'Time')}<TimeField value={rule.at} onChange={event => setPart('at', event.target.value)} /></label>
          </>
        ) : null}
        {(initial?.kind || kind) === 'posting_check' ? (
          <>
            <div className="field-group scope-picks" role="group" aria-label={t('检查范围', 'What to check')}>
              <span className="field-label">{t('检查范围', 'What to check')}</span>
              {Object.entries(SCOPE_NAMES).map(([item, words]) => (
                <label key={item} className="check-line"><input type="checkbox" checked={scope.includes(item)} onChange={() => toggleScope(item)} />{t(...words)}</label>
              ))}
              <Tip>{t('最久没查的先查。一小时内查过、或刚出现在搜索结果里的岗位这次跳过。只有网站明确说已下线才算关闭；超时、被限流、要求登录都算“不确定”，岗位保持原样。Handshake、Workday 这类要登录才能看的网站无法自动确认。',
                'The ones not checked for longest go first. A job checked within the hour, or just seen in a search, is skipped this time. Only a site saying plainly that a job is gone closes it; a timeout, a refusal or a sign-in page counts as “unknown” and leaves the job as it was. Sites that need a sign-in, such as Handshake and Workday, cannot be checked.')}</Tip>
            </div>
            <label>{t('每次最多', 'At most per run')}<input type="number" min={10} max={200} value={limit} onChange={event => setLimit(event.target.value)} /><Tip>{t('10 到 200 个。请求之间会随机停一两秒，查得越多用时越长。', '10 to 200. Dayjob waits a second or two between requests, so more takes longer.')}</Tip></label>
          </>
        ) : null}
        {kindNow === 'apply_batch' ? (
          <>
            <label>{t('每次投出', 'Send per run')}<input type="number" name="count" min={BATCH_OPTIONS.count.least} max={BATCH_OPTIONS.count.most} value={batch.count} onChange={event => setBatchPart('count', event.target.value)} />
              <Tip>{t(`${BATCH_OPTIONS.count.least} 到 ${BATCH_OPTIONS.count.most} 个。投出（含“待核实”）够这个数就停；最多试这个数的三倍，已关闭、跳过和出错的不算。`,
                `${BATCH_OPTIONS.count.least} to ${BATCH_OPTIONS.count.most}. It stops once this many are sent (“to check” ones count too); it tries at most three times as many, not counting closed, skipped and broken ones.`)}</Tip></label>
            <div className="field-group scope-picks" role="group" aria-label={t('从哪些岗位里挑', 'Which jobs it picks from')}>
              <span className="field-label">{t('从哪些岗位里挑', 'Which jobs it picks from')}</span>
              {Object.entries(BATCH_SCOPE_NAMES).map(([item, words]) => (
                <label key={item} className="check-line"><input type="checkbox" name={`batch-scope-${item}`} checked={batch.scope.includes(item)} onChange={() => toggleBatchScope(item)} />{t(...words)}</label>
              ))}
              <Tip>{t('先挑收藏的，再挑新抓到的；同一类里匹配度高的、发布晚的先。已关闭、重复、没有链接、已经有申请记录、正在申请、或者定时投递试过的岗位都不挑（试过的在运行记录里可以点“再试”放回来）。',
                'Saved ones first, then new ones; within each, the higher score and the newer posting first. A job that is closed, a duplicate, has no link, already has an application, is being applied to, or was tried by a batch before is never picked (a tried one can be let back in from the run\'s list).')}</Tip>
            </div>
            <label>{t('新岗位最低匹配度', 'Lowest score for new jobs')}<input type="number" name="minScore" min={BATCH_OPTIONS.minScore.least} max={BATCH_OPTIONS.minScore.most} value={batch.minScore} onChange={event => setBatchPart('minScore', event.target.value)} />
              <Tip>{t('0 到 100。没打分的新岗位不会被挑；收藏的不看分数。', '0 to 100. A new job with no score is never picked; saved ones go whatever their score.')}</Tip></label>
            <label>{t('每家公司最多', 'At most per company')}<input type="number" name="perCompany" min={BATCH_OPTIONS.perCompany.least} max={BATCH_OPTIONS.perCompany.most} value={batch.perCompany} onChange={event => setBatchPart('perCompany', event.target.value)} />
              <Tip>{t('一次运行里同一家公司最多投几个。', 'How many jobs of one company in a run.')}</Tip></label>
            <label>{t('每次预算（美元）', 'Budget per run (dollars)')}<input type="number" name="budget" min={BATCH_OPTIONS.budget.least} max={BATCH_OPTIONS.budget.most} value={batch.budget} onChange={event => setBatchPart('budget', event.target.value)} />
              <Tip>{t(`${BATCH_OPTIONS.budget.least} 到 ${BATCH_OPTIONS.budget.most}。正在填的申请花的也算；到了就不再开始新的。Claude Code 按 API 价格计入预算。预算无法限制价格未知的助手或跑腿调用。`,
                `${BATCH_OPTIONS.budget.least} to ${BATCH_OPTIONS.budget.most}. What the ones under way spend counts too; once it is reached no new one starts. Claude Code counts at API prices. The budget cannot limit assistant or helper calls with unknown prices.`)}</Tip></label>
            <label>{t('每个岗位最多花（美元）', 'At most per job (dollars)')}<input type="number" name="perApplication" step="0.5" min={BATCH_OPTIONS.perApplication.least} max={BATCH_OPTIONS.perApplication.most} value={batch.perApplication} onChange={event => setBatchPart('perApplication', event.target.value)} />
              <Tip>{t(`${BATCH_OPTIONS.perApplication.least} 到 ${BATCH_OPTIONS.perApplication.most}。一个岗位花到这个数就停下，接着投下一个。`,
                `${BATCH_OPTIONS.perApplication.least} to ${BATCH_OPTIONS.perApplication.most}. A job that has used this much is stopped and the next one starts.`)}</Tip></label>
            <div className="field-group batch-access" role="radiogroup" aria-label={t('权限', 'Access')}>
              <span className="field-label">{t('权限', 'Access')}</span>
              {[['limited', ['限制', 'Limited']], ['full', ['全部', 'Full']]].map(([value, words]) => (
                <label key={value} className="check-line"><input type="radio" name="batch-access" value={value} checked={batch.access === value} onChange={() => setBatchPart('access', value)} />{t(...words)}</label>
              ))}
              <Tip>{t('限制：不重设密码；邮箱只在设置里“邮箱验证码”开着时读；只打开去过的网站。全部：还会重设网站不接受的登录、不管那个开关都读邮件里的验证码和链接、注册账号、打开任何网址。两种都不会替你回答资料里没有的问题，也不碰人机验证、单点登录、测评和付款。',
                'Limited: no password reset; the mailbox is read only when Codes by mail is on in Settings; it opens only sites it has been on. Full: it also resets a sign-in a site refuses, reads mailed codes and links whatever that switch says, creates accounts and opens any address. Neither answers a question your profile does not, nor touches a human check, single sign-on, assessment or payment.')}</Tip>
            </div>
            {batch.access === 'full' ? null : <label className="check-line"><input type="checkbox" name="signUp" checked={batch.signUp} onChange={event => setBatchPart('signUp', event.target.checked)} />{t('网站要求时可以注册账号', 'May create an account where a site asks for one')}
              <Tip>{t('关掉时，要先注册的网站就停下留给你。重置密码从不自动做。网站把验证码发到邮箱时：“设置 → 助手与投递 → 助手 → 邮箱验证码”开着就直接去取，不弹卡片；关着就停下留给你。网站发来要点的验证链接时：这一项和“邮箱验证码”都开着才去读、在新标签页打开；否则停下留给你。',
                'Off: a site that needs an account first is left for you. A password reset is never done by itself. A code a site mails: read with no card when Settings → Assistant & applications → Assistant → Codes by mail is on; left for you when it is off. A link a site mails to confirm the email: followed in a new tab only when this and Codes by mail are both on; otherwise left for you.')}</Tip></label>}
          </>
        ) : null}
      </div>
      <p className="hint rule-preview">{ruleText(ruleOf(rule), lang)}</p>
      {error ? <p className="notice error">{error}</p> : null}
      {asking ? <BatchConfirm options={asking.options || initial?.options} busy={busy} onNo={() => setAsking(null)} onYes={() => send({ ...asking, confirm: true })} /> : null}
      <div className="form-actions">
        <button type="button" className="button" onClick={close}>{t('取消', 'Cancel')}</button>
        <button className="button primary" disabled={busy}>{existing ? t('保存', 'Save') : t('添加', 'Add')}</button>
      </div>
    </form>
  );
}

export function SchedulesView({ setView, dataVersion, browserGroups = [] }) {
  const { t, lang } = useI18n();
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  // 定时投递: what waits for the second yes on the list ({ item, body } to resume, { item, run: true } to run now).
  const [asking, setAsking] = useState(null);
  const [shownRuns, setShownRuns] = useState(null);
  const load = () => api('/api/schedules').then(setData).catch(failure => setError(serverText(failure.message)));
  useEffect(() => { void load(); }, [dataVersion]);
  // While something runs or waits its turn, the page follows it closely; otherwise now and then, for "next run".
  const busy = Boolean(data?.schedules.some(item => item.running || item.queued));
  useEffect(() => {
    return pollAfter(load, busy ? 2000 : 30000);
  }, [busy]);
  const act = async (work, sound, item = null) => {
    setError('');
    try { const next = await work(); setAsking(null); if (next?.schedules) setData(next); else await load(); if (sound) cue(sound); }
    catch (failure) {
      if (failure.status === 409 && failure.detail?.confirm && item) setAsking({ item, body: { enabled: true } });
      else setError(serverText(failure.message));
    }
  };
  const runNow = item => act(() => api(`/api/schedules/${item.id}/run`, { method: 'POST' }), 'note');
  // 定时投递: run now sends applications, so the page asks once more first.
  const run = item => (item.kind === 'apply_batch' ? setAsking({ item, run: true }) : runNow(item));
  const stop = item => act(() => api(`/api/schedules/${item.id}/stop`, { method: 'POST' }));
  const toggle = item => act(() => api(`/api/schedules/${item.id}`, { method: 'PATCH', body: { enabled: !item.enabled } }), null, item);
  const confirmAsked = () => (asking.run ? runNow(asking.item)
    : act(() => api(`/api/schedules/${asking.item.id}`, { method: 'PATCH', body: { ...asking.body, confirm: true } })));
  const remove = item => {
    if (!window.confirm(t(`移除定时“${scheduleName(item, lang)}”？`, `Remove the schedule “${scheduleName(item, lang)}”?`))) return;
    void act(() => api(`/api/schedules/${item.id}`, { method: 'DELETE' }));
  };
  const list = data?.schedules || [];
  const full = data && list.length >= data.max;
  return (
    <section className="settings-page schedules-page">
      <header className="view-header">
        <ListenWave />
        <div className="title-block"><ViewDate /><h1>{t('定时', 'Schedules')}</h1></div>
        <div className="header-actions">
          <PageSwitch current="schedules" setView={setView} />
          <button className="button primary" disabled={full} title={full ? t('最多 20 个定时', 'At most 20 schedules') : undefined}
            onClick={() => (editing === 'new' ? leave(document.querySelector('.schedules-page > .panel-form'), 'up', () => setEditing(null)) : setEditing('new'))}><Plus size={15} />{t('新建定时', 'New schedule')}</button>
          <Tip>{t('Dayjob 开着（或在托盘里）时按这里的时间自己运行。同一时间到的几个按顺序一个接一个跑。',
            'While Dayjob is open (or in the tray) these run by themselves at their times. Several due at once run one after another.')}</Tip>
        </div>
      </header>
      {editing ? (
        <ScheduleForm initial={editing === 'new' ? null : editing} onCancel={() => setEditing(null)}
          onSaved={async () => { setEditing(null); cue('note'); await load(); }} />
      ) : null}
      {error ? <p className="notice error">{error}</p> : null}
      {asking ? <BatchConfirm options={asking.item.options} onNo={() => setAsking(null)} onYes={confirmAsked} /> : null}
      <section className="card-section">
        <ul className="search-list schedule-list">
          {list.map(item => {
            const last = resultText(item.lastResult, lang);
            return (
              <li key={item.id} className={item.enabled ? '' : 'disabled'} data-kind={item.kind}>
                <div className="search-main">
                  <strong>{scheduleName(item, lang)}</strong>
                  <span>{ruleText(item.rule, lang, { atStart: item.options?.atStart })}{item.kind === 'posting_check' ? ` · ${(item.options.scope || []).map(scope => t(...SCOPE_NAMES[scope])).join(t('、', ', '))}` : ''}</span>
                  {item.kind === 'assistant_task' ? <span className="schedule-task">{item.options.task}</span> : null}
                  {item.kind === 'apply_batch' ? <span className="schedule-task">{batchText(item.options, lang)}</span> : null}
                  <span className="chips">
                    {item.builtin ? <em>{t('Dayjob 自带', 'Came with Dayjob')}</em> : null}
                    {item.createdBy === 'assistant' ? <em className="by-assistant">{t('由助手创建', 'Made by the assistant')}</em>
                      : item.changedBy === 'assistant' ? <em className="by-assistant">{t('助手改过', 'Changed by the assistant')}</em> : null}
                    {item.usesAllowance ? <em className="costs">{t('会消耗额度', 'Uses your allowance')}</em> : null}
                  </span>
                  <small className="schedule-times">
                    {item.running ? t('正在运行', 'Running now') : item.queued ? t('排队中', 'Waiting its turn')
                      : item.enabled && item.nextRunAt ? t(`下次 ${whenText(item.nextRunAt, t)}`, `Next ${whenText(item.nextRunAt, t)}`) : item.enabled ? t('不再运行', 'Will not run again') : t('已暂停', 'Paused')}
                    {last ? <span className={`last-result ${item.lastResult.state}`}>{t(`上次 ${whenText(item.lastResult.at, t)}：${last}`, `Last ${whenText(item.lastResult.at, t)}: ${last}`)}</span> : null}
                  </small>
                </div>
                <div className="search-actions">
                  <label className="switch"><input type="checkbox" checked={item.enabled} onChange={() => toggle(item)} />{item.enabled ? t('开', 'On') : t('暂停', 'Paused')}</label>
                  {item.running
                    ? <button className="icon-button playing" title={t('停止', 'Stop')} onClick={() => stop(item)}><CircleStop size={15} /></button>
                    : <button className="icon-button" title={t('立即运行', 'Run now')} disabled={item.queued} onClick={() => run(item)}><Play size={15} /></button>}
                  <button className="icon-button" data-fx="wiggle" title={t('修改', 'Edit')} onClick={() => setEditing(item)}><Pencil size={15} /></button>
                  {item.kind === 'apply_batch' ? <button className="icon-button" title={t('运行记录', 'Runs')} aria-expanded={shownRuns === item.id}
                    onClick={() => setShownRuns(shownRuns === item.id ? null : item.id)}><List size={15} /></button> : null}
                  {item.lastResult?.conversationId ? <button className="icon-button" title={t('打开上次的对话', 'Open the last conversation')}
                    onClick={() => { assistant.setOpen(true); void assistant.openKept(item.lastResult.conversationId); }}><MessageSquare size={15} /></button> : null}
                  {item.builtin ? null : <button className="icon-button" title={t('移除', 'Remove')} onClick={() => remove(item)}><Trash2 size={15} /></button>}
                </div>
                {shownRuns === item.id ? <BatchRuns schedule={item} browserGroups={browserGroups} setView={setView} /> : null}
              </li>
            );
          })}
        </ul>
      </section>
    </section>
  );
}
