import { useEffect, useRef, useState } from 'react';
import { CircleStop, MessageSquare, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { formatDay } from './format.js';
import { serverText } from './server-text.js';
import { KIND_NAMES, SCOPE_NAMES, resultText, ruleText, scheduleName, taskLimitsText } from './schedule-text.js';
import { cue } from './groove/sound.js';
import { leave } from './groove/fx.js';
import { ListenWave } from './groove/ListenWave.jsx';
import { DateField, Select, TimeField } from './groove/Picker.jsx';
import { ViewDate } from './ViewDate.jsx';
import { Tip } from './Tip.jsx';
import { assistant } from './assistant/store.js';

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
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const own = useRef(null);
  const close = () => leave(own.current, 'up', onCancel);
  const setPart = (key, value) => setRule(current => ({ ...current, [key]: value }));
  const toggleDay = day => setPart('days', rule.days.includes(day) ? rule.days.filter(item => item !== day) : [...rule.days, day].sort((a, b) => a - b));
  const toggleScope = item => setScope(current => (current.includes(item) ? current.filter(value => value !== item) : [...current, item]));
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const body = { name, rule: ruleOf(rule), ...(kind === 'posting_check' ? { options: { scope, limit: Number(limit) } } : kind === 'assistant_task' ? { options: { task } } : {}) };
    try {
      const saved = await api(existing ? `/api/schedules/${encodeURIComponent(initial.id)}` : '/api/schedules',
        { method: existing ? 'PATCH' : 'POST', body: existing ? body : { ...body, kind } });
      onSaved(saved);
    } catch (failure) { setError(serverText(failure.message)); } finally { setBusy(false); }
  }
  return (
    <form className="panel-form schedule-form" ref={own} onSubmit={submit}>
      <div className="form-head"><h3>{existing ? t('修改定时', 'Edit schedule') : t('新建定时', 'New schedule')}</h3><button type="button" className="icon-button" title={t('关闭', 'Close')} onClick={close}><X size={16} /></button></div>
      <div className="form-grid">
        {existing ? null : (
          <label>{t('做什么', 'What it does')}
            <Select value={kind} onChange={event => setKind(event.target.value)} name="kind" data-pick="kind">
              {['posting_check', 'search', 'digest', 'assistant_task'].map(item => <option key={item} value={item}>{t(...KIND_NAMES[item])}</option>)}
            </Select>
            <Tip>{t(`岗位还在吗：去招聘网站看收藏和投递的岗位是否已经下线，不用 AI，不花额度。每日抓取：按“搜索与公司”里的搜索抓新岗位并打分；打分用“简历与 AI”里设的 AI，会消耗额度（打分设为“只在我点的时候打分”则不会）。每日摘要：发一条通知，写新岗位、关闭的岗位和该跟进的申请各有几个，不用 AI。助手定时任务：到时间让助手在后台做你写的一件事，做完发通知，对话可以打开看；会消耗额度，它不会提交申请、注册账号、改定时、改记忆和申请资料，需要确认的一步 30 分钟没人回答就停下。${taskLimitsText('zh')}`,
              `Are the jobs still open: asks the job sites whether saved and applied jobs have been taken down, with no AI and no allowance spent. Daily search: looks for new jobs with your searches under Searches, and scores them; scoring uses the AI set under Resume & AI and spends your allowance (unless scoring is set to “Only when I ask”). Daily digest: a notification with how many new jobs, closed jobs and follow-ups there are, with no AI. Assistant task: at its time the assistant does the one thing you wrote, in the background, and tells you when it is done; you can open the conversation. It spends your allowance; it never sends an application, creates an account, changes a schedule or changes the memory or the profile, and a step that needs your OK stops it when nobody answers in 30 minutes. ${taskLimitsText('en')}`)}</Tip>
          </label>
        )}
        {(initial?.kind || kind) === 'assistant_task' ? (
          <label className="schedule-task-field">{t('让助手做什么', 'What the assistant does')}
            <input name="task" value={task} onChange={event => setTask(event.target.value)} maxLength={300} required
              placeholder={t('例如：看看我关注的公司有没有新的数据分析岗位，告诉我最合适的三个', 'For example: look for new data analyst jobs at the companies I follow and tell me the best three')} />
            <Tip>{t('一句话。到时间助手按这句话在后台做，用“设置”里选的引擎和模型。', 'One line. At its time the assistant does it in the background, with the engine and model chosen in Settings.')}</Tip>
          </label>
        ) : null}
        <label>{t('名称（可选）', 'Name (optional)')}<input name="name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder={t(...(KIND_NAMES[initial?.kind || kind] || KIND_NAMES.posting_check))} /></label>
        <label>{t('什么时候', 'When')}
          <Select value={rule.kind} onChange={event => setPart('kind', event.target.value)} name="rule" data-pick="rule">
            {RULE_KINDS.map(([value, words]) => <option key={value} value={value}>{t(...words)}</option>)}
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
      </div>
      <p className="hint rule-preview">{ruleText(ruleOf(rule), lang)}</p>
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="button" onClick={close}>{t('取消', 'Cancel')}</button>
        <button className="button primary" disabled={busy}>{existing ? t('保存', 'Save') : t('添加', 'Add')}</button>
      </div>
    </form>
  );
}

export function SchedulesView({ setView, dataVersion }) {
  const { t, lang } = useI18n();
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const load = () => api('/api/schedules').then(setData).catch(failure => setError(serverText(failure.message)));
  useEffect(() => { void load(); }, [dataVersion]);
  // While something runs or waits its turn, the page follows it closely; otherwise now and then, for "next run".
  const busy = Boolean(data?.schedules.some(item => item.running || item.queued));
  useEffect(() => {
    const timer = setInterval(() => { void load(); }, busy ? 2000 : 30000);
    return () => clearInterval(timer);
  }, [busy]);
  const act = async (work, sound) => {
    setError('');
    try { const next = await work(); if (next?.schedules) setData(next); else await load(); if (sound) cue(sound); }
    catch (failure) { setError(serverText(failure.message)); }
  };
  const run = item => act(() => api(`/api/schedules/${item.id}/run`, { method: 'POST' }), 'note');
  const stop = item => act(() => api(`/api/schedules/${item.id}/stop`, { method: 'POST' }));
  const toggle = item => act(() => api(`/api/schedules/${item.id}`, { method: 'PATCH', body: { enabled: !item.enabled } }));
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
                  {item.lastResult?.conversationId ? <button className="icon-button" title={t('打开上次的对话', 'Open the last conversation')}
                    onClick={() => { assistant.setOpen(true); void assistant.openKept(item.lastResult.conversationId); }}><MessageSquare size={15} /></button> : null}
                  {item.builtin ? null : <button className="icon-button" title={t('移除', 'Remove')} onClick={() => remove(item)}><Trash2 size={15} /></button>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </section>
  );
}
