import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Archive, ArchiveRestore, ArrowUp, BookOpen, Check, ChevronRight, FoldVertical, Globe, History, Maximize2, PanelRight, Pin, PinOff, Search, ShieldCheck, Square, SquarePen, Trash2, TriangleAlert, Undo2, X, Zap } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { relativeDay } from '../format.js';
import { Markdown } from '../Markdown.jsx';
import { serverText, reasonText } from '../server-text.js';
import { LOGIN, serviceProblem } from '../service-problem.js';
import { ASSISTANT_NAMES } from '../../../server/jobs/scoring/models.mjs';
import { connectMail, needsConnecting } from './agent-mail.js';
import { holdToConfirm } from '../groove/fx.js';
import { cue, reducedMotion } from '../groove/sound.js';
import { APPLY_STEPS, applyRun, stepStates } from './apply.js';
import { Gramophone } from './Gramophone.jsx';
import { guide } from '../guide/store.js';
import { pageOf, pagesOf } from './pages.js';
import { endText, resultTurn } from './end-reason.js';
import { ResumeLine, RunsStrip, StepUsage, runStatus } from './Runs.jsx';
import { isParked, parkedText } from './parked.js';
import { ScheduleCard } from './ScheduleCard.jsx';
import { assistant, useAssistant } from './store.js';
import { ClaudeSignInButton } from '../ClaudeSignIn.jsx';

const desktopBrowser = typeof window !== 'undefined' ? window.dayjobDesktop?.browser : undefined;

// 出现: the side chat does not just appear. Its card comes out with the window (room.js); the gramophone's horn
// swells once (Gramophone.jsx); and what is on the card rises into place, one part after another, a sixteenth apart on
// the app's beat: the title, then the conversation, then the starters, then the box to write in.
const RISE = [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }];
const RISE_MS = 234, RISE_FROM = 156, RISE_GAP = 78;
function playArrival(pane) {
  if (!pane || reducedMotion()) return;
  const all = selector => [...pane.querySelectorAll(selector)];
  const empty = pane.querySelector('.asst-empty');
  const groups = [
    all('.asst-title, .asst-head .icon-button'),
    [...all('.asst-main > :not(.asst-head):not(.asst-scroll):not(.asst-mode):not(.asst-compose)'), ...(empty ? all('.asst-empty > :not(.asst-starters)') : all('.asst-scroll > *').slice(-12))],
    all('.asst-starters'),
    // A reply in progress must expose Stop immediately, without the delayed rise.
    all('.asst-mode, .asst-compose:not(:has(.asst-send.stop))'),
  ];
  groups.forEach((group, index) => group.forEach(node => node.animate?.(RISE, { duration: RISE_MS, delay: RISE_FROM + index * RISE_GAP, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' })));
}
// In a short window the gramophones are drawn one size smaller, so the conversation keeps the room.
const SHORT_WINDOW = '(max-height: 760px)';
const watchShort = notify => { const query = window.matchMedia(SHORT_WINDOW); query.addEventListener('change', notify); return () => query.removeEventListener('change', notify); };
const useShortWindow = () => useSyncExternalStore(watchShort, () => window.matchMedia(SHORT_WINDOW).matches, () => false);

const STARTERS = [
  ['今天有哪些高分的新岗位？', 'Which new jobs score highest today?'],
  ['哪些投递该跟进了？', 'Which applications need a follow-up?'],
  ['这周我投了多少份，离目标还差多少？', 'How many did I apply to this week, and how far from my goal?'],
  ['按简历填写我的申请资料', 'Fill in my application profile from my resume'],
];
const APPLY_STARTER = ['帮我投今天分数最高的那个岗位', 'Apply to today\'s best-scoring job for me'];
// What went wrong, in the user's language; anything not listed shows the server's own words.
const ERRORS = {
  'needs-workspace': ['这把 Anthropic API key 可在各个工作区使用，需要一个工作区 ID。到“设置 → AI → 账号与花费 → API key”里，点这把 key 旁边的“检查”。', 'This Anthropic API key works in every workspace, so it needs a workspace ID. Press Check beside the key under Settings → AI → Accounts & spending → API key.'],
  'bad-workspace': ['和 Anthropic API key 一起保存的工作区 ID 没有被接受。请到“设置 → AI → 账号与花费 → API key”里检查。', 'The workspace ID saved with the Anthropic API key was not accepted. Check it under Settings → AI → Accounts & spending → API key.'],
  'cut-off': ['回答太长被截断了，换个小一点的问题再问一次。', 'The reply was cut off. Ask again in a smaller piece.'],
  'too-many-steps': ['这件事步骤太多了，拆成几句小的再说。', 'That took too many steps. Ask again in smaller pieces.'],
  'context-full': ['这段对话太长，模型放不下了。再发一次：助手会从摘要接着来。', 'This conversation grew too long for the model. Send the message again: the assistant will go on from a summary.'],
  'no-summary': ['助手这次没有写出摘要，上文没有压缩。再试一次。', 'The assistant did not write a summary, so nothing was compacted. Try again.'],
  internal: ['助手出了点问题，再试一次。', 'The assistant ran into a problem. Try again.'],
  'busy-ask': ['助手还在回答这段对话。等它说完，或者先点停止，再点一次。', 'The assistant is still answering here. Wait for it, or stop it, then press again.'],
  'stop-slow': ['助手 5 秒内没有停下来。面板已经放开它，可以继续输入；如果它还在动，再点一次停止。', 'The assistant did not stop within 5 seconds. The pane has let go of it and you can write again; if it still moves, press Stop once more.'],
  'say-early': ['助手正在开始，稍等一下再发。消息已经放回输入框。', 'The assistant is just starting. Send it again in a moment; the message is back in the box.'],
  'busy-here': ['助手还在回答这段对话。等它说完，或者先点停止，再去看那个申请。', 'The assistant is still answering here. Wait for it, or stop it, before opening that application.'],
};
// The same for what the chosen service itself ran into, with its name in it.
const SERVICE_ERRORS = {
  'no-cli': (name, t) => t(`没有找到 ${name}。请先安装并登录，或者在“设置 → AI → 账号与花费”填写路径。`, `${name} was not found. Install it and sign in, or set its path under Settings → AI → Accounts & spending.`),
  'old-cli': (name, t) => t(`这个 ${name} 版本太旧，助手用不了。到“设置 → AI → 账号与花费 → 命令行更新”更新后再试。`, `This version of ${name} is too old for the assistant. Update it under Settings → AI → Accounts & spending → Command line updates, then try again.`),
  'signed-out': (name, t) => t(`${name} 登录已过期，需要重新登录。`, `${name}'s sign-in has expired. Sign in again.`),
  quiet: (name, t) => t(`${name} 很久没有回应，这次先停下了。再发一次试试。`, `${name} stopped responding, so this reply was ended. Send it again.`),
  'mcp-failed': (name, t) => t(`${name} 没能连上 Dayjob 的工具。再发一次试试。`, `${name} could not connect to Dayjob's tools. Send it again.`),
  'cli-exit': (name, t) => t(`${name} 中途退出了，已填的内容还在页面上。再发一次就接着做。`, `${name} closed unexpectedly. What was filled in is still on the page. Send a message to go on.`),
};
// '' when the pane has no words of its own. A service other than Claude Code says how to sign in to it.
export function errorWords(code, engine, t) {
  if (ERRORS[code]) return t(...ERRORS[code]);
  // Claude Code says with which code it stopped, and why: those words are shown as they are.
  if (!SERVICE_ERRORS[code] || (code === 'cli-exit' && engine !== 'codex-cli')) return '';
  if (code === 'signed-out' && engine !== 'claude-cli' && LOGIN[engine]) return serviceProblem(engine, { available: false, reason: 'signed-out' }, t);
  return SERVICE_ERRORS[code](ASSISTANT_NAMES[engine] || 'Claude Code', t);
}

// "/compact", alone or followed by what the summary should keep an eye on, compacts the conversation, as in Claude Code.
const COMPACT_COMMAND = /^\/compact(?:\s+([\s\S]*))?$/i;
// The meter above the box shows once the conversation has reached this share of the size it is compacted at.
const METER_FROM = 0.5;
const thousands = tokens => (tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));

// One thing the assistant did. A change carries its undo; a lookup, or a step in the browser, is just a quiet line.
// A cover letter it wrote can be read here.
function ToolChip({ tool, busy, openItem }) {
  const { t } = useI18n();
  const [working, setWorking] = useState(false);
  const [reading, setReading] = useState(false);
  if (tool.running) return <span className="asst-chip running"><i className="asst-dots" aria-hidden="true"><b /><b /><b /></i>{t('正在操作…', 'Working…')}</span>;
  if (!tool.ok) return <span className="asst-chip failed" ><TriangleAlert size={13} />{t('没做成：', 'Did not work: ')}{serverText(tool.error)}</span>;
  const changed = tool.tier === 'undoable';
  async function undo() {
    setWorking(true);
    await assistant.undo(tool.id);
    setWorking(false);
  }
  const chip = (
    <span className={`asst-chip${changed ? ' changed' : ''}${tool.undone ? ' undone' : ''}${tool.detail ? ' readable' : ''}`}>
      {changed ? <Check size={13} /> : tool.tier === 'browser' ? <Globe size={13} /> : <Search size={13} />}
      <span>{tool.label ? t(...tool.label) : tool.name}</span>
      {tool.undone ? <em>{t('已撤销', 'Undone')}</em> : null}
      {tool.undoable ? <button type="button" disabled={working || busy} onClick={undo}><Undo2 size={12} />{t('撤销', 'Undo')}</button> : null}
      {tool.detail ? <button type="button" aria-expanded={reading} onClick={() => setReading(value => !value)}>{reading ? t('收起', 'Hide') : t('查看', 'Read')}</button> : null}
      {needsConnecting(tool.mail) ? <button type="button" data-mail-connect="" onClick={async () => { if (!await connectMail().catch(() => false)) openItem?.('settings', 'assistant'); }}>{t('去连接邮箱', 'Connect mailbox')}</button> : null}
      {openItem && (tool.name === 'remember' || tool.name === 'forget') ? <button type="button" onClick={() => openItem('settings', 'assistant-memory')}>{t('全部记忆', 'All notes')}</button> : null}
    </span>
  );
  if (!tool.detail || !reading) return chip;
  return <>{chip}<div className="asst-letter">{tool.detail}</div></>;
}

const STEP_NAMES = { open: ['打开', 'Open'], login: ['登录', 'Sign in'], fill: ['填写', 'Fill'], resume: ['简历', 'Resume'], questions: ['问题', 'Answer'], confirm: ['确认', 'Confirm'], record: ['记录', 'Record'] };

// Where the application being worked on stands: seven steps, the done ones filled in and the current one lit.
function ApplySteps({ run, asking, busy }) {
  const { t } = useI18n();
  const steps = stepStates(run, { asking, busy });
  const done = steps.filter(item => item.state === 'done').length;
  return (
    <div className="asst-steps" role="group" aria-label={t(`投递进度：${done}/${APPLY_STEPS.length}`, `Application progress: ${done} of ${APPLY_STEPS.length}`)}>
      {run.job || run.site ? <small title={run.job || run.site}>{run.job || run.site}</small> : null}
      <ol>
        {steps.map(({ step, state }) => <li key={step} className={state} aria-current={state === 'now' ? 'step' : undefined}><i aria-hidden="true" /><span>{t(...STEP_NAMES[step])}</span></li>)}
      </ol>
    </div>
  );
}

// The question before something is sent, with what is about to go. Allowing takes a held press, so a stray click
// never sends an application; it is the same question the browser shows above the page, and either place answers it.
// onShow: brings the page the question is about into view (an application of its own works in a tab that need not be on show).
function ConfirmCard({ approval, run, onShow = null }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const card = useRef(null);
  const hold = useRef(() => {});
  useEffect(() => { card.current?.scrollIntoView({ block: 'nearest' }); return () => hold.current(); }, []);
  const answer = allowed => {
    setBusy(true);
    desktopBrowser?.answer(approval.id, allowed).catch(() => {});
  };
  const startHold = event => {
    if (busy || (event.type === 'keydown' && (event.repeat || (event.key !== 'Enter' && event.key !== ' ')))) return;
    if (event.type === 'keydown') event.preventDefault();
    hold.current();
    hold.current = holdToConfirm(event.currentTarget, () => { hold.current = () => {}; cue('success'); answer(true); });
  };
  const stopHold = () => { hold.current(); hold.current = () => {}; };
  // An application is being sent when its form was filled in before this click; anything else is just a step.
  // 注册新账户 is its own question, whatever the application has reached.
  const account = approval.action === 'account';
  // 邮箱验证码 too: reading the mail for a code is asked about by itself.
  const mail = approval.action === 'mailcode';
  // 重设登录 too: having a site reset a refused sign-in is asked about by itself, once for the whole of it.
  const reset = approval.action === 'reset';
  // 邮件里的验证链接 too: reading the mail for a link and opening it.
  const mailLink = approval.action === 'maillink';
  const sending = !account && !mail && !reset && !mailLink && Boolean(run && run.reached >= APPLY_STEPS.indexOf('fill'));
  const heading = account ? t('注册新账户？', 'Create this account?') : mail ? t('读取邮箱验证码？', 'Fetch the code from your mail?') : reset ? t('重设这个登录的密码？', 'Reset this sign-in?') : mailLink ? t('打开邮件里的验证链接？', 'Open the link from your mail?') : sending ? t('确认投递', 'Send this application?') : t('确认这一步', 'Allow this step?');
  const site = approval.site || t('这个网站', 'this site');
  const facts = !sending ? [] : [
    run.resume ? t(`简历：${run.resume}`, `Resume: ${run.resume}`) : t('没有附简历', 'No resume attached'),
    run.filled ? t(`填好 ${run.filled} 项`, `${run.filled} ${run.filled === 1 ? 'field' : 'fields'} filled`) : '',
    run.answered ? t(`替你回答 ${run.answered} 处`, `${run.answered} ${run.answered === 1 ? 'answer' : 'answers'} written for you`) : '',
    run.letter ? t('附了求职信', 'Cover letter included') : '',
  ].filter(Boolean);
  return (
    <div className="asst-confirm" ref={card} role="alertdialog" aria-live="assertive" aria-label={heading}>
      <strong>{heading}</strong>
      {sending && run.job ? <p className="asst-confirm-job">{run.job}</p> : null}
      <p>{account && approval.way === 'google'
        ? t(`在 ${site} 用 Google 账号 ${approval.name} 注册一个新账户。Dayjob 会点网页上的 Google 按钮，在 Google 的页面上只选这个账号、只同意分享基本资料；Google 会把你的姓名、邮箱地址和头像交给这个网站。不设密码，Dayjob 也不在 Google 的页面上输入任何东西。`,
          `Create a new account on ${site} with the Google account ${approval.name}. Dayjob presses the page's Google button and, on Google's pages, only picks this account and allows the basic profile; Google gives this site your name, email address and picture. No password is made, and Dayjob types nothing on Google's pages.`)
        : approval.action === 'account'
        ? t(`在 ${site} 用 ${approval.name} 注册一个新账户。密码由 Dayjob 在这台电脑上生成、填进网页并存进密码保管，助手看不到它。`,
          `Create a new account on ${site} for ${approval.name}. Dayjob makes the password up on this computer, puts it into the page and keeps it in the vault; the assistant never sees it.`)
        : reset ? t(`${site} 拒绝了保存的登录，而账号是存在的。Dayjob 在“忘记密码”里填上账号，从已连接的邮箱读重置邮件、自己打开里面的链接，再生成一个新密码填进网页并存进密码保管。助手看不到邮件、链接和密码。`,
          `${site} refused the saved sign-in of an account that is there. Dayjob fills the account into the “Forgot password” form, reads the reset mail from the connected mailbox, opens its link itself, then makes a new password up, types it into the page and keeps it in the vault. The assistant sees neither the mail, the link nor the password.`)
        : mailLink ? t(`${site} 发了一封带链接的邮件，要你确认邮箱或激活账户。Dayjob 从已连接的邮箱读最近的那封邮件，只在链接通向 ${site} 时在新标签页打开它（跳转链接先只解析地址、不打开）；你现在的标签页保持不动。助手看不到邮件和链接。`,
          `${site} mailed you a link to confirm your email or activate the account. Dayjob reads that recent mail from the connected mailbox and opens the link in a new tab only when it leads to ${site} (a tracking link is only resolved first, never opened); the tab you are on stays as it is. The assistant sees neither the mail nor the link.`)
        : mail ? t(`${site} 把验证码发到了你的邮箱。Dayjob 从已连接的邮箱读最近 15 分钟内的那封邮件，把验证码填进网页；只读，助手看不到验证码。`,
          `${site} sent a verification code to your email. Dayjob reads that mail among the last 15 minutes from the connected mailbox and types the code into the page. It only reads, and the assistant never sees the code.`)
        : approval.action === 'enter' ? t(`在 ${site} 的“${approval.name}”里按回车。`, `Press Enter in “${approval.name}” on ${site}.`) : t(`在 ${site} 上点击“${approval.name}”。`, `Click “${approval.name}” on ${site}.`)}</p>
      {approval.retryId && <p>{t(`上次提交 #${approval.retryId} 尚未确认。要再次提交吗？`, `Submission #${approval.retryId} is unconfirmed. Send again?`)}</p>}
      {approval.changed && <p>{t('这些问题或答案已更改。', 'These questions or answers changed.')} {approval.changed.join(' · ')}</p>}
      {approval.warnings?.length ? <p className="asst-confirm-facts"><strong>{t('请在发送前核对以下答案。', 'Check these answers before sending.')} {approval.reviewIssues?.length
          ? approval.reviewIssues.map(issue => [issue.label, reasonText(issue.code, t)].join(' — ')).join(' · ')
          : approval.warnings.join(' · ')}</strong></p> : null}
      {facts.length ? <p className="asst-confirm-facts">{facts.join(' · ')}</p> : null}
      <div className="asst-confirm-actions">
        <button type="button" className="button primary" disabled={busy} onPointerDown={startHold} onPointerUp={stopHold} onPointerLeave={stopHold} onKeyDown={startHold} onKeyUp={stopHold}>
          {sending ? t('按住投递', 'Hold to send') : t('按住允许', 'Hold to allow')}</button>
        <button type="button" className="button" disabled={busy} onClick={() => answer(false)}>{sending ? t('先别投', 'Not yet') : t('不允许', 'Deny')}</button>
        {onShow ? <button type="button" className="button" onClick={onShow}><Globe size={14} />{t('看页面', 'See the page')}</button> : null}
      </div>
      <small>{t(`可以先看一眼页面上填好的内容。${approval.minutes || 10} 分钟没有回答，就什么都不发。`, `Check what is filled in on the page first. With no answer in ${approval.minutes || 10} minutes, nothing is sent.`)}</small>
    </div>
  );
}

// Beside the box you type in: whether an application waits for you before it is sent, or the assistant sends it.
// Handing it over asks once more, in place.
export function ApplySwitch({ mode, bare = false }) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const takeover = mode === 'takeover';
  function choose(next) {
    if (next === 'takeover' && !takeover) { setAsking(true); return; }
    setAsking(false);
    if (next !== mode) void assistant.saveSettings({ apply: next });
  }
  return (
    <div className={`asst-mode${takeover ? ' takeover' : ''}`}>
      {bare ? null : <span>{t('投递时', 'When applying')}</span>}
      <div className="segmented" role="group" aria-label={t('投递时由谁按提交', 'Who sends an application')}>
        <button type="button" className={takeover ? '' : 'active'} aria-pressed={!takeover} onClick={() => choose('confirm')}><ShieldCheck size={13} />{t('手动确认', 'Ask me first')}</button>
        <button type="button" className={takeover ? 'active' : ''} aria-pressed={takeover} onClick={() => choose('takeover')}><Zap size={13} />{t('全权接管', 'Full takeover')}</button>
      </div>
      {asking ? (
        <div className="asst-mode-ask" role="alertdialog" aria-label={t('交给助手全权接管？', 'Hand applications over to the assistant?')}>
          <p>{t('全权接管后，助手会自己点“提交”把申请投出去，不再等你确认。碰到真人验证、付款，或只有你知道答案的问题，它还是会停下来问你。随时可以在这里改回手动确认。',
            'With full takeover the assistant clicks “Submit” itself and the application goes out without waiting for you. It still stops and asks at a captcha, a payment, or a question only you can answer. You can switch back here at any time.')}</p>
          <div>
            <button type="button" className="button small primary" autoFocus onClick={() => { setAsking(false); void assistant.saveSettings({ apply: 'takeover' }); }}>{t('交给助手', 'Hand it over')}</button>
            <button type="button" className="button small" onClick={() => setAsking(false)}>{t('还是手动确认', 'Keep asking me')}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// While a reply is still arriving, a "**" that has not met its partner yet would show as two stars; it waits offstage.
const settled = text => ((text.match(/\*\*/g) || []).length % 2 ? text.slice(0, text.lastIndexOf('**')) + text.slice(text.lastIndexOf('**') + 2) : text);

// Opens a job again that Dayjob closed by itself because its page was gone. It goes away once the store says so.
function ReopenButton({ onUndo }) {
  const { t } = useI18n();
  const [working, setWorking] = useState(false);
  async function undo() {
    setWorking(true);
    try { await onUndo(); } catch { assistant.fail(t('没能重新打开这个岗位，再试一次。', 'The job could not be opened again. Try once more.')); } finally { setWorking(false); }
  }
  return <button type="button" className="button small" disabled={working} title={t('撤销：把这个岗位重新打开', 'Undo: open this job again')} onClick={undo}><Undo2 size={13} />{t('撤销自动关闭', 'Undo closing')}</button>;
}

// Why a reply, or the application it worked on, ended without the user stopping it (end-reason.js), as plain text.
function EndNote({ ended, onUndo = null }) {
  const { t } = useI18n();
  const failed = ended.outcome === 'error';
  return (
    <>
      <p className={`asst-note${failed ? ' error' : ''}`} style={{ overflowWrap: 'anywhere' }}>{failed ? <TriangleAlert size={14} /> : null}{endText(ended, t)}</p>
      {onUndo ? <ReopenButton onUndo={onUndo} /> : null}
    </>
  );
}

// A reply: its text with each tool call shown where it happened. ended: why it ended by itself, when it did.
function Reply({ turn, ended = null, onUndo = null, busy, openItem }) {
  const { t } = useI18n();
  const tools = turn.tools || [];
  // 追加消息: what the user wrote while this reply ran stands where the assistant read it, among its words and tools.
  const marks = [...tools.map(tool => ({ at: tool.offset ?? turn.text.length, tool })), ...(turn.said || []).map(said => ({ at: said.offset ?? turn.text.length, said }))]
    .sort((a, b) => a.at - b.at);
  const parts = [];
  let from = 0;
  marks.forEach((mark, index) => {
    const at = Math.min(Math.max(mark.at, from), turn.text.length);
    if (at > from) parts.push({ text: turn.text.slice(from, at) });
    from = at;
    const last = parts[parts.length - 1];
    if (mark.said) parts.push({ said: mark.said, key: `said-${index}` });
    else if (last?.tools) last.tools.push(mark.tool); else parts.push({ tools: [mark.tool], key: `tools-${index}` });
  });
  if (turn.text.length > from) parts.push({ text: turn.text.slice(from) });
  const waiting = turn.writing && !turn.text && !tools.length;
  const known = turn.errorCode ? errorWords(turn.errorCode, turn.engine, t) : '';
  // An error is told once: in its own words when there are any, otherwise as the reason it ended.
  const failed = ended?.outcome === 'error';
  const ownError = Boolean(turn.error && (known || !failed || !ended.reason));
  return (
    <div className="asst-reply">
      {parts.map((part, index) => (part.tools
        ? <div key={part.key} className="asst-chips">{part.tools.map(tool => <ToolChip key={tool.id} tool={tool} busy={busy} openItem={openItem} />)}</div>
        : part.said ? <div key={part.key} className="asst-said asst-said-mid"><p>{part.said.text}</p></div>
        : <Markdown key={`text-${index}`} text={turn.writing ? settled(part.text) : part.text} />))}
      {waiting ? <i className="asst-dots" role="status" aria-label={t('正在想', 'Thinking')}><b /><b /><b /></i> : null}
      {ended ? (failed && ownError ? null : <EndNote ended={ended} onUndo={onUndo} />) : turn.stopped ? <p className="asst-note">{t('已停止', 'Stopped')}</p> : null}
      {ownError ? <p className="asst-note error"><TriangleAlert size={14} />{known || serverText(turn.error)}</p> : null}
      {turn.errorCode === 'signed-out' && (turn.engine || 'claude-cli') === 'claude-cli' ? <ClaudeSignInButton className="button small" /> : null}
      <StepUsage turn={turn} />
    </div>
  );
}

// Where the conversation was compacted. What is above this line stays on screen for the user, but the assistant
// now works from the summary it wrote, which can be read here.
function Compacted({ turn }) {
  const { t } = useI18n();
  const [reading, setReading] = useState(false);
  const sizes = turn.before && turn.after ? t(`${thousands(turn.before)} → ${thousands(turn.after)} tokens`, `${thousands(turn.before)} → ${thousands(turn.after)} tokens`)
    : turn.before ? t(`压缩前 ${thousands(turn.before)} tokens`, `${thousands(turn.before)} tokens before`) : '';
  return (
    <div className="asst-compact">
      <div className="asst-compact-line" role="separator" aria-label={t('上文已压缩', 'Conversation compacted')}>
        <span title={sizes || undefined}><FoldVertical size={13} />{turn.trigger === 'manual' ? t('上文已压缩', 'Conversation compacted') : t('上文已自动压缩', 'Compacted automatically')}</span>
        {turn.summary ? <button type="button" aria-expanded={reading} onClick={() => setReading(value => !value)}>{reading ? t('收起摘要', 'Hide summary') : t('看摘要', 'Read summary')}</button> : null}
      </div>
      {reading ? (
        <div className="asst-compact-summary">
          <small>{t('从这里起，助手按这份摘要接着聊；上面的内容还留在这里给你看，但不再逐字发给模型。', 'From here on the assistant works from this summary. What is above stays here for you to read, but is no longer sent to the model word for word.')}{sizes ? ` ${sizes}` : ''}</small>
          <Markdown text={turn.summary} />
        </div>
      ) : null}
    </div>
  );
}

// Delete asks once more: the first click turns the button into the question, and looking away takes it back.
function DeleteButton({ id }) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return <button type="button" className="button small danger-fill" autoFocus onBlur={() => setConfirming(false)}
      onClick={() => { setConfirming(false); void assistant.remove(id); }}>{t('确认删除', 'Delete')}</button>;
  }
  return <button type="button" className="icon-button" title={t('删除这段对话', 'Delete this conversation')} aria-label={t('删除这段对话', 'Delete this conversation')} onClick={() => setConfirming(true)}><Trash2 size={15} /></button>;
}

function ArchiveButton({ id, archived }) {
  const { t } = useI18n();
  const label = archived ? t('取消归档', 'Take out of the archive') : t('归档这段对话', 'Archive this conversation');
  return <button type="button" className="icon-button" title={label} aria-label={label} onClick={() => assistant.archive(id, !archived)}>{archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}</button>;
}

// The kept conversations, and under a fold the ones put away in the archive. Each can be opened, archived or deleted.
function HistoryList({ kept, currentId, onPick }) {
  const { t } = useI18n();
  const [showArchived, setShowArchived] = useState(false);
  const active = kept.filter(item => !item.archivedAt);
  const archived = kept.filter(item => item.archivedAt);
  const rows = items => (
    <ul className="asst-history-list">
      {items.map(item => (
        <li key={item.id} className={item.id === currentId ? 'current' : ''}>
          <button type="button" className="asst-history-open" onClick={() => onPick(item.id)}>
            <strong>{item.title || t('（没有标题）', '(untitled)')}</strong>
            <small>{relativeDay(item.updatedAt)} · {t(`${Math.ceil(item.turns / 2)} 轮`, `${Math.ceil(item.turns / 2)} ${Math.ceil(item.turns / 2) === 1 ? 'exchange' : 'exchanges'}`)}</small>
          </button>
          <ArchiveButton id={item.id} archived={Boolean(item.archivedAt)} />
          <DeleteButton id={item.id} />
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {active.length ? rows(active) : (
        <p className="asst-history-empty">{archived.length ? t('保留的对话都在归档里。', 'Every kept conversation is in the archive.')
          : t('还没有保留的对话。对话默认不保存；想留下来的，点“保留这段对话”或归档。', 'No kept conversations yet. Conversations are not saved unless you choose “Keep” or archive one.')}</p>
      )}
      {archived.length ? (
        <>
          <button type="button" className={`asst-history-fold${showArchived ? ' open' : ''}`} aria-expanded={showArchived} onClick={() => setShowArchived(value => !value)}>
            <ChevronRight size={14} />{t(`已归档 ${archived.length}`, `Archived ${archived.length}`)}
          </button>
          {showArchived ? rows(archived) : null}
        </>
      ) : null}
    </>
  );
}

// The assistant: a gramophone you talk with. form "side" docks it at the right of the page (left of the browser while that is open);
// form "full" gives it the whole page, with the kept conversations in a column of their own. browser is the Dayjob
// browser's state, for the question it asks before something is sent.
// arrival: counts the times the side chat came into view with its entrance (0: none); it plays when this changes.
export function AssistantPane({ form = 'side', arrival = 0, onForm, onClose, openItem, browser = null }) {
  const { t } = useI18n();
  const { info, conversation, busy, stopping, phase, failure, draft, runs } = useAssistant();
  const short = useShortWindow();
  const [showHistory, setShowHistory] = useState(false);
  const scroller = useRef(null);
  const field = useRef(null);
  const pinned = useRef(true);
  const pane = useRef(null);
  const full = form === 'full';
  useLayoutEffect(() => { if (arrival) playArrival(pane.current); }, [arrival]);
  const turns = conversation?.turns || [];
  const engine = info?.settings.engine;
  const engineState = engine ? info.engines[engine] : null;
  const keptCount = (info?.kept || []).filter(item => !item.archivedAt).length;
  const archived = Boolean(conversation?.archivedAt);
  // The question that belongs to this conversation. Several can wait at once, one for each application; one that no
  // application asked (nobody in the list) is this conversation's when it is not an application itself.
  const approvals = (browser?.approvals || (browser?.approval ? [browser.approval] : [])).filter(item => item.by === 'assistant');
  const approval = approvals.find(item => item.run && item.run === conversation?.id) || (conversation?.run ? null : approvals.find(item => !runs.some(entry => entry.id === item.run))) || null;
  const queued = conversation?.run?.state === 'queued' && !busy;
  const count = pagesOf(browser, conversation?.id).length;
  const pageLabel = t(`浏览器里有 ${count} 个网页`, `${count} ${count === 1 ? 'page' : 'pages'} in the browser`);
  const showPages = id => {
    const tab = pageOf(browser, id);
    if (!tab || !desktopBrowser) return;
    openItem('browser');
    // BrowserView always unfolds the active tab's group.
    desktopBrowser.command('switch', tab.id).catch(() => {});
  };
  const showPage = approval?.tabId && desktopBrowser ? () => { desktopBrowser.command('switch', approval.tabId).catch(() => {}); openItem('browser'); } : null;
  const run = applyRun(turns);
  const showRun = run && run.turn >= turns.length - 3;
  const setDraft = assistant.setDraft;
  // How the application this conversation is ended, as the list has it now, and the reply that tells it. A question
  // asked afterwards is a reply of its own and does not take the result away.
  const listed = (conversation?.id && runs.find(item => item.id === conversation.id)) || null;
  const current = listed || conversation?.run || null;
  const result = current ? { ...conversation.run, ...listed } : null;
  const runEnd = result?.state === 'done' && result.outcome && result.outcome !== 'submitted' ? result : null;
  const resultAt = runEnd ? resultTurn(turns, runEnd) : -1;
  const undoRun = runEnd && runStatus(current) === 'gone' && current.dropped ? () => assistant.reopenRun(conversation.id) : null;
  const resumable = Boolean(listed && listed.state === 'done' && ['unfinished', 'unconfirmed'].includes(runStatus(listed)));
  const endOf = (turn, index) => turn.endReason || (index === resultAt && !(turn.stopped && runEnd.outcome === 'stopped') ? runEnd : null);
  const undoOf = (turn, index) => {
    if (result) return index === resultAt ? undoRun : null;
    const { canUndo, postingId } = turn.endReason || {};
    return canUndo && postingId ? () => assistant.reopenPosting(postingId) : null;
  };

  useEffect(() => { void assistant.refresh(); }, []);
  useEffect(() => { field.current?.focus(); }, [conversation?.id]);
  // Follows the reply down the page unless the user has scrolled up to read.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  });
  // The box grows with what is typed, up to a few lines.
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  }, [draft]);

  function compact(focus = '') {
    if (busy) return;
    if (!conversation?.compactable) { assistant.fail(t('还没有可以压缩的内容。', 'There is nothing to compact yet.')); return; }
    pinned.current = true;
    setShowHistory(false);
    void assistant.compact(focus);
  }
  // While the assistant works, a message goes to it as it works (追加消息); /compact waits until it is done.
  function send(text = draft) {
    if (!text.trim() || stopping) return;
    const command = COMPACT_COMMAND.exec(text.trim());
    if (command && busy) return;
    setDraft('');
    if (command) { compact((command[1] || '').trim()); return; }
    pinned.current = true;
    setShowHistory(false);
    if (busy) void assistant.say(text); else void assistant.send(text);
  }
  function onKeyDown(event) {
    // Enter sends; Shift+Enter is a new line. An Enter that only confirms a Chinese input candidate is left alone.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  }
  const pick = id => { setShowHistory(false); pinned.current = true; void assistant.openKept(id); };
  const fresh = () => { setShowHistory(false); void assistant.reset(); };
  const asks = conversation?.asks || [];
  const status = approval || asks.length ? t('等你确认', 'Waiting for you') : phase === 'thinking' ? t('在想…', 'Thinking…') : phase === 'speaking' ? t('在回答…', 'Answering…') : phase === 'tool' ? t('在操作…', 'Working…')
    : phase === 'compacting' ? t('在压缩上文…', 'Compacting…') : '';
  // How full the conversation is, against the size at which it is compacted by itself.
  const context = conversation?.context;
  const share = context?.limit ? Math.min(1, context.tokens / context.limit) : 0;
  const compactTitle = context ? t(`压缩上文（现在约 ${thousands(context.tokens)} tokens）`, `Compact the conversation (about ${thousands(context.tokens)} tokens now)`) : t('压缩上文', 'Compact the conversation');
  const failureText = failure?.code ? errorWords(failure.code, engine, t) || serverText(failure.message) : serverText(failure);
  const starters = info?.browser ? [...STARTERS, APPLY_STARTER] : STARTERS;

  return (
    <aside ref={pane} className={`assistant-pane${full ? ' full' : ''}`} aria-label={t('助手', 'Assistant')}>
      {full ? (
        <nav className="asst-side" aria-label={t('保留的对话', 'Kept conversations')}>
          <button type="button" className="button block" disabled={!turns.length && !conversation?.run} onClick={fresh}><SquarePen size={15} />{t('新对话', 'New conversation')}</button>
          <h2>{t('保留的对话', 'Kept conversations')}</h2>
          <HistoryList kept={info?.kept || []} currentId={conversation?.id} onPick={pick} />
        </nav>
      ) : null}
      <div className="asst-main">
        <header className="asst-head">
          <Gramophone key={full && !short ? 'full' : 'side'} phase={phase === 'compacting' ? 'thinking' : phase} scale={full && !short ? 3 : 2} strip greet={arrival} label={t('助手留声机', 'Assistant gramophone')} />
          <div className="asst-title">
            <strong>{t('助手', 'Assistant')}</strong>
            <small aria-live="polite">{status}</small>
          </div>
          <button type="button" className="icon-button asst-new" title={t('新对话', 'New conversation')} aria-label={t('新对话', 'New conversation')} disabled={!turns.length && !conversation?.run} onClick={fresh}><SquarePen size={17} /></button>
          <button type="button" className="icon-button asst-compact-now" title={compactTitle} aria-label={t('压缩上文', 'Compact the conversation')} disabled={busy || !conversation?.compactable} onClick={() => compact()}><FoldVertical size={17} /></button>
          <button type="button" className={`icon-button asst-history-toggle${showHistory ? ' on' : ''}`} title={t('保留的对话', 'Kept conversations')} aria-label={t('保留的对话', 'Kept conversations')} aria-expanded={showHistory}
            onClick={() => { setShowHistory(value => !value); if (!showHistory) void assistant.refresh(); }}><History size={17} />{keptCount ? <em>{keptCount}</em> : null}</button>
          {full
            ? <button type="button" className="icon-button" title={t('收到侧边', 'Dock at the side')} aria-label={t('收到侧边', 'Dock at the side')} onClick={() => onForm('side')}><PanelRight size={17} /></button>
            : <button type="button" className="icon-button" title={t('全屏', 'Full page')} aria-label={t('全屏', 'Full page')} onClick={() => onForm('full')}><Maximize2 size={16} /></button>}
          <button type="button" className="icon-button" title={t('收起助手', 'Close the assistant')} aria-label={t('收起助手', 'Close the assistant')} onClick={onClose}><X size={18} /></button>
        </header>
        {count ? <button type="button" className="asst-pages" title={pageLabel} aria-label={pageLabel} data-pages={conversation.id} onClick={() => showPages(conversation.id)}>
          <Globe size={14} /><span>{pageLabel}</span></button> : null}
        {showHistory ? (
          <div className="asst-history">
            <HistoryList kept={info?.kept || []} currentId={conversation?.id} onPick={pick} />
          </div>
        ) : null}
        <RunsStrip browser={browser} showPages={showPages} approvals={approvals} currentId={conversation?.id || null} />
        {showRun ? <ApplySteps run={run} asking={Boolean(approval)} busy={busy} /> : null}
        {turns.length ? (
          <div className={`asst-keep${archived ? ' archived' : conversation.kept ? ' kept' : ''}`}>
            {archived ? <Archive size={14} /> : conversation.kept ? <Pin size={14} /> : <PinOff size={14} />}
            <span>{archived ? t('这段对话已归档', 'This conversation is archived') : conversation.kept ? t('这段对话保留在这台电脑上', 'Kept on this computer')
              : t('这段对话不保存，新开对话或退出后就没了', 'Not saved: gone once you start a new one or quit')}</span>
            {archived ? <button type="button" className="button small" onClick={() => assistant.archive(conversation.id, false)}>{t('取消归档', 'Unarchive')}</button>
              : <button type="button" className="button small" disabled={!conversation.id} onClick={() => assistant.keep(!conversation.kept)}>{conversation.kept ? t('不再保留', 'Stop keeping') : t('保留这段对话', 'Keep')}</button>}
            {conversation.id ? (
              <>
                {archived ? null : <ArchiveButton id={conversation.id} archived={false} />}
                <DeleteButton id={conversation.id} />
              </>
            ) : null}
          </div>
        ) : null}
        <div className="asst-scroll" ref={scroller} onScroll={event => { const node = event.currentTarget; pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48; }}>
          {turns.length ? turns.map((turn, index) => (turn.role === 'compact' ? <Compacted key={`compact-${turn.at}`} turn={turn} />
            : turn.role === 'user' ? <div key={index} className="asst-said"><p>{turn.text}</p></div>
              : <Reply key={index} turn={turn} ended={endOf(turn, index)} onUndo={undoOf(turn, index)} busy={busy} openItem={openItem} />)) : conversation?.run ? (
            <div className="asst-empty">
              <Gramophone key={short ? 'short' : 'tall'} scale={short ? 2 : 3} label={t('助手留声机', 'Assistant gramophone')} />
              <p><strong>{conversation.run.job}</strong></p>
              <p>{queued ? t('这个申请在排队。前面的做完一个，它就自己开始。', 'This application is waiting in line. It starts by itself when one before it is done.')
                : isParked(result) ? parkedText(result.parked, t)
                : result.state !== 'done' ? t('马上开始…', 'Starting…')
                  : result.outcome === 'submitted' ? t('助手已投递这个申请。', 'The assistant sent this application.')
                    : result.outcome === 'interrupted' && resumable ? t('Dayjob 关闭时这个申请还没做完。按“恢复”，助手接着申请。', 'Dayjob was closed before this application was done. Press Resume and the assistant goes on with it.')
                      : result.outcome === 'stopped' && listed && !listed.steps ? t('这个申请没有开始就停下了。', 'This application was stopped before it started.') : endText(result, t)}</p>
              {resumable && result.outcome !== 'interrupted' ? <p>{t('按“恢复”，助手接着申请。', 'Press Resume and the assistant goes on with it.')}</p> : null}
              {undoRun ? <ReopenButton onUndo={undoRun} /> : null}
            </div>
          ) : (
            <div className="asst-empty">
              <Gramophone key={short ? 'short' : 'tall'} scale={short ? 2 : 3} label={t('助手留声机', 'Assistant gramophone')} />
              <p>{info?.browser
                ? t('查岗位、记一笔投递、改搜索条件，或者让我替你投一个岗位：我在 Dayjob 的浏览器里打开投递页、填表、附上合适的简历、写求职信。提交之前先问你，除非你把下面的开关拨到“全权接管”。',
                  'Look up jobs, record an application, change a search, or have me apply to a job for you: I open the application page in the Dayjob browser, fill in the form, attach the resume that fits and write the cover letter. I ask before anything is sent, unless you set the switch below to full takeover.')
                : t('查岗位、记一笔投递、改搜索条件、开始抓取，都可以用一句话交给我。我改动的每一处都能一键撤销。', 'Look up jobs, record an application, change a search or start one: say it in a sentence. Every change I make can be undone in one click.')}</p>
              <div className="asst-starters">
                {starters.map(([zh, en]) => <button key={en} type="button" className="button small" disabled={busy} onClick={() => send(t(zh, en))}>{t(zh, en)}</button>)}
                {/* Not a message: the written guide, which needs no model. */}
                <button type="button" className="button small asst-tour" onClick={() => guide.start()}><BookOpen size={14} />{t('带我看一遍 Dayjob', 'Show me around Dayjob')}</button>
              </div>
            </div>
          )}
          {runEnd && turns.length && resultAt < 0 ? <div className="asst-reply"><EndNote ended={runEnd} onUndo={undoRun} /></div> : null}
          {conversation?.localOnly && <p className="asst-note">{t('后台已重启。上面的消息只保留在本窗口，发送消息会开始新对话。', 'The backend restarted. Earlier messages remain in this window. Sending a message starts a new conversation.')}</p>}
          {(conversation?.pending || []).map(item => (
            <div key={item.id} className="asst-said asst-said-waiting"><p>{item.text}</p><small>{t('等助手读到', 'Waiting for the assistant to read it')}</small></div>
          ))}
          {phase === 'compacting' ? <p className="asst-note asst-compacting" role="status"><i className="asst-dots" aria-hidden="true"><b /><b /><b /></i>{t('正在把上文压缩成摘要…', 'Compacting the conversation into a summary…')}</p> : null}
          {approval ? <ConfirmCard key={approval.id} approval={approval} run={showRun ? run : null} onShow={showPage} /> : null}
          {asks.map(ask => <ScheduleCard key={ask.id} ask={ask} />)}
        </div>
        {failure ? <p className="notice error asst-failure" role="alert">{failureText}<button type="button" className="icon-button" aria-label={t('关闭', 'Dismiss')} onClick={() => assistant.clearFailure()}><X size={14} /></button></p> : null}
        {failure?.code === 'signed-out' && engine === 'claude-cli' ? <ClaudeSignInButton className="button small" /> : null}
        {engineState && !engineState.available && !engineState.unchecked ? (
          <p className="asst-engine-off"><TriangleAlert size={14} />
            <span>{serviceProblem(engine, engineState, t)}</span>
            <button type="button" className="asst-link" onClick={() => openItem('settings', engine?.endsWith('-cli') ? 'ai-status' : 'api-keys')}>{t('去设置', 'Open Settings')}</button>
          </p>
        ) : null}
        {share >= METER_FROM && !busy ? (
          <p className="asst-context">
            <span className="asst-context-bar" aria-hidden="true"><i style={{ width: `${Math.round(share * 100)}%` }} /></span>
            <span>{t(`上下文已用 ${Math.round(share * 100)}%，满了会自动压缩`, `Context ${Math.round(share * 100)}% full; it compacts by itself when full`)}</span>
            <button type="button" className="asst-link" onClick={() => compact()}>{t('现在压缩', 'Compact now')}</button>
          </p>
        ) : null}
        {/* 一键恢复: the application this conversation is, as the list has it now, when it is unfinished. */}
        {!busy ? <ResumeLine run={listed} onPage={listed && pageOf(browser, listed.id) ? () => showPages(listed.id) : null} /> : null}
        {info?.browser ? <ApplySwitch mode={info.settings.apply} /> : null}
        <form className="asst-compose" onSubmit={event => { event.preventDefault(); send(); }}>
          <textarea ref={field} rows={1} value={draft} maxLength={8000} disabled={queued} placeholder={queued ? t('轮到这个申请后才能说话', 'You can write once this application has started') : t('问点什么，或让它帮你做', 'Ask something, or hand it a job')} title={t('输入 /compact 可以压缩上文', 'Type /compact to compact the conversation')} aria-label={t('给助手的消息', 'Message to the assistant')}
            onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} />
          {/* While it works, both: a message goes to it as it works (追加消息), and the stop button stays beside it. */}
          {busy ? <button type="button" className={`asst-send stop${stopping ? ' stopping' : ''}`} title={stopping ? t('正在停止…', 'Stopping…') : t('停止', 'Stop')}
            aria-label={stopping ? t('正在停止…', 'Stopping…') : t('停止', 'Stop')} disabled={stopping} onClick={() => assistant.stop()}>{stopping ? <span className="asst-stopping">{t('正在停止…', 'Stopping…')}</span> : <Square size={14} />}</button> : null}
          {!busy || !stopping ? <button type="submit" className="asst-send" title={busy ? t('发给正在工作的助手', 'Send to the assistant while it works') : t('发送', 'Send')}
            aria-label={busy ? t('发给正在工作的助手', 'Send to the assistant while it works') : t('发送', 'Send')} disabled={!draft.trim() || queued}><ArrowUp size={17} /></button> : null}
        </form>
      </div>
    </aside>
  );
}
