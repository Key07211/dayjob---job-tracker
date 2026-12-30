import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, CircleCheck, CircleSlash, FileText, FolderOpen, Globe, Hourglass, RotateCcw, ShieldAlert, Square, TriangleAlert, Undo2, X } from 'lucide-react';
import { api } from '../../api.js';
import { useI18n } from '../../i18n.jsx';
import { Select } from '../groove/Picker.jsx';
import { assistant, useAssistant } from './store.js';
import { pageOf } from './pages.js';
import { Gramophone } from './Gramophone.jsx';
import { Tip } from '../Tip.jsx';
import { billLine } from './bill.js';
import { RUN_STATUSES, STATUS_WORDS, runStatus as statusOf } from '../../../server/assistant/run-status.mjs';

// 同时申请: the applications that have a conversation of their own, as the window shows them. A button at the top of
// a job's details starts one; the pane lists them and looks in on any of them; a reply shows what each of its steps
// used; and Settings has how many run at once and the feedback file.

const desktop = typeof window !== 'undefined' ? window.dayjobDesktop : undefined;

// 助手的状态 (server/assistant/run-status.mjs, the one place it is decided): 工作中, 未完成, 工作已不在, 申请失败 or
// 已投递. Under 工作中 the small print says which: waiting its turn (排队中), at work (申请中), or waiting for the user's
// answer before something is sent (等你确认, which stands out). Under the others, the reason is the title.
// approvals: the questions the Dayjob browser has open, each with the conversation (run) it belongs to.
export function runStatus(run) {
  return run.status || statusOf(run);
}
export function runPhase(run, approvals = []) {
  if (run.state === 'queued') return 'queued';
  if (run.state === 'working') return approvals.some(item => item.run === run.id) ? 'asking' : 'working';
  return null;
}
const PHASES = { queued: ['排队中', 'Waiting'], working: ['申请中', 'Applying'], asking: ['等你确认', 'Confirm'] };
// What the window shows for an application: its status (and the class it is drawn with), and the words, the phase's
// under 工作中.
export function runLook(run, approvals = []) {
  const status = runStatus(run);
  const phase = runPhase(run, approvals);
  return { status, phase, look: phase || status, words: phase ? PHASES[phase] : STATUS_WORDS[status] || STATUS_WORDS.unfinished };
}
export const RUN_STATUS = { ...STATUS_WORDS, ...PHASES };
const OUTCOMES = { unconfirmed: ['助手说已提交，但没有看到确认页（待核实）', 'It says it was sent, but no confirmation page was seen (to check)'], 'needs-user': ['需要你来处理', 'It needs you'], failed: ['失败了', 'It failed'], skipped: ['跳过了', 'Skipped'],
  stopped: ['你停止了它', 'You stopped it'], error: ['助手出错了', 'The assistant ran into an error'], unclear: ['没有投出去', 'It was not sent'], limit: ['到了上限', 'It reached its limit'],
  window: ['Dayjob 的窗口没有显示', 'The Dayjob window was not shown'], interrupted: ['Dayjob 关闭时还没做完', 'Dayjob was closed before it finished'], gone: ['岗位已关闭或撤下', 'The job is closed or removed'] };
// The reason, as the title of what shows the status: how it ended, and why. Dayjob's own reasons of interrupted and
// window only say the outcome again, so those show the outcome's words alone.
const OWN_WORDS = new Set(['interrupted', 'window']);
const whyOf = (run, t) => (run.state === 'done' && run.outcome !== 'submitted'
  ? [t(...(OUTCOMES[run.outcome] || OUTCOMES.unclear)), OWN_WORDS.has(run.outcome) ? '' : run.reason].filter(Boolean).join(t('：', ': ')) : '');
// Which unfinished (or skipped) it is, after the status in a row's small print, as the schedule's rows say it.
const SHORT = { unconfirmed: ['待核实', 'To check'], 'needs-user': ['需要你处理', 'Needs you'], stopped: ['已停止', 'Stopped'], interrupted: ['被关闭打断', 'Interrupted'],
  window: ['窗口没显示', 'Window not shown'], limit: ['到了上限', 'Hit a limit'], error: ['出错', 'Error'], unclear: ['没投出去', 'Not sent'], skipped: ['已跳过', 'Skipped'] };
const shortOf = (run, status) => (run.state === 'done' && (status === 'unfinished' || (status === 'failed' && run.outcome === 'skipped')) ? SHORT[run.outcome] || SHORT.unclear : null);
const StatusIcon = ({ look, size = 13 }) => (look === 'queued' ? <Hourglass size={size} /> : look === 'working' ? <i className="asst-dots" aria-hidden="true"><b /><b /><b /></i>
  : look === 'asking' || look === 'unfinished' ? <ShieldAlert size={size} /> : look === 'sent' ? <CircleCheck size={size} /> : look === 'gone' ? <CircleSlash size={size} /> : <TriangleAlert size={size} />);

export const compact = tokens => (tokens >= 1e6 ? `${(tokens / 1e6).toFixed(tokens >= 1e7 ? 0 : 1)}M` : tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens || 0));
const grouped = value => Math.round(value || 0).toLocaleString('en-US');
export const dollars = cost => (typeof cost === 'number' ? `$${cost >= 0.995 ? cost.toFixed(2) : cost.toFixed(3)}` : '');

// The gramophone on the button plays while its application is at work, and takes no notes from other conversations.
const silent = () => () => {};

// 恢复: takes an unfinished application up again. small: the round button of a row.
export function ResumeButton({ run, small = false }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const press = async event => { event.stopPropagation(); setBusy(true); try { await assistant.resumeRun(run.id); } finally { setBusy(false); } };
  return small
    ? <button type="button" className="icon-button run-resume" disabled={busy} title={t('恢复：让助手接着申请', 'Resume: have the assistant go on applying')} aria-label={t(`恢复：${run.job}`, `Resume: ${run.job}`)} onClick={press}><RotateCcw size={13} /></button>
    : <button type="button" className="button run-resume" disabled={busy} onClick={press} aria-label={t(`恢复：${run.job}`, `Resume: ${run.job}`)}><RotateCcw size={14} />{t('恢复', 'Resume')}</button>;
}

// At the top of a job's details, beside its title: has the assistant apply to it. Once started it says how the
// application stands, and a press opens its conversation; an unfinished one has 恢复 beside it. approvals: see
// runLook. onError: where a refusal is shown.
export function ApplyButton({ item, approvals = [], onError = () => {} }) {
  const { t } = useI18n();
  const { runs } = useAssistant();
  const [starting, setStarting] = useState(false);
  const run = runs.find(entry => entry.postingId === item.id);
  const job = [item.company, item.title].filter(Boolean).join(' · ');
  async function start() {
    setStarting(true);
    onError('');
    try { await assistant.apply(item.id); } catch (failure) { onError(failure.message); } finally { setStarting(false); }
  }
  if (run) {
    const { status, look, words } = runLook(run, approvals);
    const why = whyOf(run, t);
    return (
      <span className="detail-apply-wrap">
        <button type="button" className={`detail-apply ${look}`} onClick={() => assistant.openRun(run.id)}
          title={why || t('打开这次申请的对话', 'Open this application\'s conversation')} aria-label={t(`${job}：${words[0]}，打开对话`, `${job}: ${words[1]}, open the conversation`)}>
          <Gramophone phase={look === 'working' ? 'thinking' : 'idle'} scale={1} live={look === 'working'} voice={silent} />
          <span className="detail-apply-text"><small>{status === 'working' ? t('助手 · 工作中', 'Assistant · Working') : t('助手', 'Assistant')}</small><strong><StatusIcon look={look} size={14} />{t(...words)}</strong></span>
        </button>
        {status === 'unfinished' ? <ResumeButton run={run} /> : null}
      </span>
    );
  }
  return (
    <button type="button" className="detail-apply" disabled={starting} onClick={start}
      title={t('让助手在 Dayjob 浏览器里申请这个岗位，可以同时让它申请几个', 'Have the assistant apply to this job in the Dayjob browser; several can run at once')} aria-label={t(`让助手申请：${job}`, `Have the assistant apply: ${job}`)}>
      <Gramophone scale={1} />
      <span className="detail-apply-text"><strong>{t('让助手申请', 'Apply for me')}</strong></span>
    </button>
  );
}

// On a job in the list, once the assistant has an application for it: how it stands. A press opens its conversation.
export function RunChip({ item, approvals = [] }) {
  const { t } = useI18n();
  const { runs } = useAssistant();
  const run = runs.find(entry => entry.postingId === item.id);
  if (!run) return null;
  const { look, words } = runLook(run, approvals);
  const job = [item.company, item.title].filter(Boolean).join(' · ');
  const why = whyOf(run, t);
  return (
    <button type="button" className={`row-apply ${look}`} onClick={() => assistant.openRun(run.id)}
      title={why || t('打开这次申请的对话', 'Open this application\'s conversation')} aria-label={t(`${job}：${words[0]}，打开对话`, `${job}: ${words[1]}, open the conversation`)}>
      <StatusIcon look={look} /><span>{t(...words)}</span>
    </button>
  );
}

// In the conversation of an unfinished application, over the box to write in: why it stopped, and 恢复.
export function ResumeLine({ run }) {
  const { t } = useI18n();
  if (!run || runStatus(run) !== 'unfinished' || run.state !== 'done') return null;
  return (
    <div className="asst-resume-line" role="status">
      <ShieldAlert size={14} />
      <span title={run.reason || undefined}>{t('未完成：', 'Unfinished: ')}{whyOf(run, t)}</span>
      <ResumeButton run={run} />
    </div>
  );
}

// In the pane: every application, with how it stands and what it has used. A press opens its conversation; one at
// work or waiting can be stopped, one that is over taken off the list, an unfinished one resumed (全部恢复 when two
// or more are), and one whose job was found gone has 撤销, which opens the posting again.
export function RunsStrip({ browser, showPages, approvals = [], currentId = null }) {
  const { t } = useI18n();
  const { runs } = useAssistant();
  const [folded, setFolded] = useState(false);
  if (!runs.length) return null;
  const looks = runs.map(run => ({ run, ...runLook(run, approvals) }));
  const count = status => looks.filter(item => item.status === status).length;
  const asking = looks.filter(item => item.look === 'asking').length;
  const parts = [asking ? t(`${asking} 个等你确认`, `${asking} to confirm`) : '',
    ...RUN_STATUSES.filter(status => count(status)).map(status => t(`${count(status)} 个${STATUS_WORDS[status][0]}`, `${count(status)} ${STATUS_WORDS[status][1].toLowerCase()}`))].filter(Boolean);
  const unfinished = count('unfinished');
  return (
    <section className={`asst-runs${asking ? ' asking' : ''}`} aria-label={t('助手正在做的申请', 'Applications the assistant is working on')}>
      <div className="asst-runs-top">
        <button type="button" className={`asst-runs-head${folded ? '' : ' open'}`} aria-expanded={!folded} onClick={() => setFolded(value => !value)}>
          <ChevronRight size={14} /><strong>{t(`申请 ${runs.length}`, `Applications ${runs.length}`)}</strong>{parts.length ? <small>{parts.join(' · ')}</small> : null}
        </button>
        {unfinished >= 2 ? <button type="button" className="button run-resume-all" onClick={() => assistant.resumeAll()}><RotateCcw size={13} />{t(`全部恢复 (${unfinished})`, `Resume all (${unfinished})`)}</button> : null}
      </div>
      {folded ? null : (
        <ul>
          {looks.map(({ run, status, look, words }) => {
            const used = run.steps ? t(`${run.steps} 步 · ${compact(run.tokens)}`, `${run.steps} ${run.steps === 1 ? 'step' : 'steps'} · ${compact(run.tokens)}`) + (' · ' + (dollars(run.cost) || t('费用未知', 'Cost unknown'))) : '';
            const over = run.state === 'done';
            const short = shortOf(run, status);
            const small = status === 'working' ? `${t(...STATUS_WORDS.working)} · ${t(...words)}` : short ? `${t(...words)} · ${t(...short)}` : t(...words);
            return (
              <li key={run.id} className={`${look}${run.id === currentId ? ' current' : ''}`} data-status={status}>
                <button type="button" className="asst-run-open" onClick={() => assistant.openRun(run.id)} title={whyOf(run, t) || run.job}>
                  <StatusIcon look={look} />
                  <span className="asst-run-job">{run.job}</span>
                  <small>{small}{used ? ` · ${used}` : ''}</small>
                </button>
                {pageOf(browser, run.id) ? <button type="button" className="icon-button" title={t('在浏览器里看', 'Show in the browser')} data-run-pages={run.id}
                  onClick={() => showPages(run.id)}><Globe size={14} /></button> : null}
                {status === 'unfinished' && over ? <ResumeButton run={run} small /> : null}
                {status === 'gone' && run.dropped ? <button type="button" className="icon-button run-reopen" title={t('撤销：把这个岗位重新打开', 'Undo: open this job again')} aria-label={t(`撤销：${run.job}`, `Undo: ${run.job}`)} onClick={() => assistant.reopenRun(run.id)}><Undo2 size={13} /></button> : null}
                {over ? <button type="button" className="icon-button" title={t('从列表里拿掉', 'Take off the list')} aria-label={t(`从列表里拿掉：${run.job}`, `Take off the list: ${run.job}`)} onClick={() => assistant.dismissRun(run.id)}><X size={14} /></button>
                  : <button type="button" className="icon-button" title={t('停止这个申请', 'Stop this application')} aria-label={t(`停止：${run.job}`, `Stop: ${run.job}`)} onClick={() => assistant.stopRun(run.id)}><Square size={12} /></button>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Under a reply: what it used, and, unfolded, each step by itself (a step is one request to the model, with the
// tools it then ran). Claude Code runs on a subscription, so its dollars are only what the tokens would have cost.
// A step of the helper model (跑腿) says so, with its model: claude-haiku-5-5 is "Haiku 5.5".
const modelName = id => String(id || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/^\w/, letter => letter.toUpperCase());
export function StepUsage({ turn }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const list = useRef(null);
  useEffect(() => { if (open) list.current?.scrollIntoView({ block: 'nearest' }); }, [open]);
  const steps = turn.steps || [];
  if (!steps.length) return null;
  const sum = key => steps.reduce((total, step) => total + (step[key] || 0), 0);
  const input = sum('inputTokens') + sum('cacheReadTokens') + sum('cacheWriteTokens');
  const priced = steps.filter(step => typeof step.cost === 'number');
  const cost = priced.length && priced.length === steps.length ? priced.reduce((total, step) => total + step.cost, 0) : null;
  const plan = turn.engine === 'claude-cli' || steps.some(step => step.provider === 'claude-cli');
  const money = (value, subscription = plan) => (dollars(value) ? `${subscription ? '≈ ' : ''}${dollars(value)}` : t('费用未知', 'Cost unknown'));
  return (
    <div className="asst-usage">
      <button type="button" className={open ? 'open' : ''} aria-expanded={open} onClick={() => setOpen(value => !value)}
        title={plan ? t('Claude Code 走订阅，金额是按 API 价格折算的参考数', 'Claude Code runs on a subscription; the dollars are what it would cost at API prices') : undefined}>
        <ChevronRight size={12} />
        {t(`${steps.length} 步 · 输入 ${compact(input)}（读缓存 ${compact(sum('cacheReadTokens'))}）· 输出 ${compact(sum('outputTokens'))}`,
          `${steps.length} ${steps.length === 1 ? 'step' : 'steps'} · in ${compact(input)} (${compact(sum('cacheReadTokens'))} cached) · out ${compact(sum('outputTokens'))}`)}{money(cost) ? ` · ${money(cost)}` : ''}
      </button>
      {open ? (
        <ol className="asst-usage-steps" ref={list} aria-label={t('每一步的 token', 'Tokens for each step')}>
          {steps.map(step => (
            <li key={step.n}>
              <b>{step.n}</b>
              <span>{step.kind === 'compact' ? t('压缩上文', 'Compacting') : step.kind === 'helper' ? `${t('跑腿', 'Helper')} · ${modelName(step.model)}${step.tools?.length ? ` · ${step.tools.join(', ')}` : ''}`
                : (step.tools || []).join(', ') || t('只回答', 'Answer only')}</span>
              <i>{money(step.cost, (step.provider || turn.engine) === 'claude-cli')}</i>
              <small>{t(`输入 ${grouped(step.inputTokens)} · 读缓存 ${grouped(step.cacheReadTokens)} · 写缓存 ${grouped(step.cacheWriteTokens)} · 输出 ${grouped(step.outputTokens)}`,
                `in ${grouped(step.inputTokens)} · cache read ${grouped(step.cacheReadTokens)} · cache write ${grouped(step.cacheWriteTokens)} · out ${grouped(step.outputTokens)}`)}</small>
            </li>
          ))}
        </ol>
      ) : null}
      {turn.bill ? <BillLine bill={turn.bill} /> : null}
    </div>
  );
}

// 申请账单: one line once Dayjob has written the bill of the application this reply worked on, and the bills' folder.
function BillLine({ bill }) {
  const { t } = useI18n();
  const plan = bill.engine === 'claude-cli';
  return (
    <p className="asst-bill" title={plan ? t('Claude Code 走订阅，金额是按 API 价格折算的参考数', 'Claude Code runs on a subscription; the dollars are what it would cost at API prices') : undefined}>
      <span>{billLine(bill, t)}</span>
      {desktop?.openDataFolder ? <button type="button" className="icon-button" data-fx="folder" title={t('打开账单文件夹', 'Open the bills folder')} aria-label={t('打开账单文件夹', 'Open the bills folder')}
        onClick={() => desktop.openDataFolder('usage').catch(() => {})}><FolderOpen size={13} /></button> : null}
    </p>
  );
}

// Settings → Assistant: how many applications run at once, and the feedback file Dayjob keeps about them.
export function ApplyingSettings() {
  const { t } = useI18n();
  const { info } = useAssistant();
  const [feedback, setFeedback] = useState(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const load = () => api('/api/assistant/feedback').then(setFeedback).catch(failure => setError(failure.message));
  useEffect(() => { void load(); }, []);
  if (!info?.browser) return null;
  const { min, max } = info.parallel || { min: 1, max: 5 };
  const choices = Array.from({ length: max - min + 1 }, (_, index) => min + index);
  return (
    <>
      <div className="option-row" data-guide="assistant">
        <span>{t('同时申请', 'At the same time')}</span>
        <Select value={String(info.settings.parallel)} onChange={event => assistant.saveSettings({ parallel: Number(event.target.value) })} aria-label={t('助手同时进行几个申请', 'How many applications the assistant works on at once')}>
          {choices.map(count => <option key={count} value={count}>{t(`${count} 个`, String(count))}</option>)}
        </Select>
        <Tip>{t('岗位详情右上角的“让助手申请”各开一个自己的对话和浏览器标签页。同时进行的不超过这个数，多出来的排队。每个申请都在单独花 token，数越大花得越快。',
          '“Apply for me” at the top of a job’s details gives it a conversation and a browser tab of its own. No more than this many run at once; the rest wait in line. Each application spends tokens of its own, so a higher number spends them faster.')}</Tip>
      </div>
      <div className="option-row feedback-row" data-guide="assistant">
        <span>{t('问题反馈文件', 'Feedback file')}</span>
        <div className="form-actions">
          <button type="button" className="button" aria-expanded={reading} onClick={() => { if (!reading) void load(); setReading(value => !value); }}><FileText size={15} />{reading ? t('收起', 'Hide') : feedback ? t(`查看（${feedback.entries} 条）`, `Read (${feedback.entries})`) : t('查看', 'Read')}</button>
          {desktop?.openDataFolder && feedback?.folder ? <button type="button" className="button" data-fx="folder" onClick={() => desktop.openDataFolder('feedback').catch(failure => setError(failure.message))}><FolderOpen size={15} />{t('打开文件夹', 'Open folder')}</button> : null}
        </div>
        <Tip>{t('助手每做完一次申请，Dayjob 自动在这个文件里记一条：结果、停在哪一步、为什么没投成、过程中遇到的问题、用了多少 token。不记密码，也不记表单里填的内容。',
          'After each application the assistant works on, Dayjob adds an entry to this file: how it ended, where it stopped, why it was not sent, the problems on the way, and the tokens it used. No passwords, and nothing that was typed into a form.')}</Tip>
        {error ? <p className="notice error" onClick={() => setError('')}>{error}</p> : null}
        {reading && feedback ? (feedback.text
          ? <pre className="feedback-text" tabIndex={0} aria-label={t('问题反馈文件的内容', 'What the feedback file says')}>{feedback.cut ? t('（文件很长，这里是最后一部分）\n\n', '(The file is long; this is its last part.)\n\n') : ''}{feedback.text}</pre>
          : <p className="hint"><Check size={14} />{t('还没有记录。助手做完第一次申请后，这里就会有内容。', 'Nothing yet. There will be an entry after the first application the assistant works on.')}</p>) : null}
      </div>
      {desktop?.openDataFolder && info.usage?.folder ? (
        <div className="option-row" data-guide="assistant">
          <span>{t('申请账单', 'Token bills')}</span>
          <div className="form-actions">
            <button type="button" className="button" data-fx="folder" onClick={() => desktop.openDataFolder('usage').catch(failure => setError(failure.message))}><FolderOpen size={15} />{t('打开文件夹', 'Open folder')}</button>
          </div>
          <Tip>{t('助手每做完一次申请，Dayjob 自动记一份 token 账单（CSV，Excel 可以打开）：applications.csv 是总表，一行一次申请，有公司、总花费和最费的三个工具；runs 文件夹里每次申请一个文件夹，steps.csv 是每一步，tools.csv 是每个工具。工具的花费是估算。',
            'After each application the assistant works on, Dayjob writes a token bill (CSV files that Excel opens): applications.csv is the summary, one row per application with the company, the total and the three dearest tools; in runs, each application has a folder with steps.csv (each step) and tools.csv (each tool). What a tool cost is an estimate.')}</Tip>
        </div>
      ) : null}
    </>
  );
}
