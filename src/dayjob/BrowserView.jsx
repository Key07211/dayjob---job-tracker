import { ReviewStatus } from './application/ReviewSettings.jsx';
import { RemoteImage } from './RemoteImage.jsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Bookmark, Bot, BriefcaseBusiness, ChevronsLeft, ChevronsRight, CircleCheck, ExternalLink, FileUp, Globe, Hourglass, KeyRound, Layers, Moon, LoaderCircle, Lock, LockOpen, Maximize2,
  MessageSquare, PanelRightOpen, Plus, RotateCw, ShieldAlert, Square, WandSparkles, X } from 'lucide-react';
import { assistant, useAssistant } from './assistant/store.js';
import { conversationPlace, groupLabel, orderedStrip } from './assistant/pages.js';
import { api } from '../api.js';
import { formatDay } from './format.js';
import { useI18n } from '../i18n.jsx';
import { serverText, reasonText } from './server-text.js';
import { emit, useGroove } from './groove/bus.js';
import { cue, reducedMotion } from './groove/sound.js';
import { Q, flyTo, holdToConfirm, leave, shake } from './groove/fx.js';
import { BeatLoader } from './groove/BrandMark.jsx';
import { Select } from './groove/Picker.jsx';

const desktop = typeof window !== 'undefined' ? window.dayjobDesktop?.browser : undefined;
const vaultBridge = typeof window !== 'undefined' ? window.dayjobDesktop?.vault : undefined;
export const hasBrowser = Boolean(desktop);

const START = [
  { name: 'LinkedIn Jobs', url: 'https://www.linkedin.com/jobs/' },
  { name: 'Indeed', url: 'https://www.indeed.com/' },
  { name: 'Glassdoor', url: 'https://www.glassdoor.com/Job/' },
  { name: 'Handshake', url: 'https://app.joinhandshake.com/' },
];
const JOB_TYPES = { FULL_TIME: 'fulltime', PART_TIME: 'parttime', INTERN: 'internship', INTERNSHIP: 'internship', CONTRACTOR: 'contract', CONTRACT: 'contract', TEMPORARY: 'temporary' };

// An address, a bare domain, or words to search for.
export function addressUrl(value) {
  const text = value.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (!/\s/.test(text) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(text)) return `https://${text}`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}
const hostOf = url => { try { return new URL(url).host; } catch { return ''; } };

// Opens a job page in the Dayjob browser, and shows the browser, when the
// desktop app has one.
export function openInBrowser(url, setView) {
  if (!desktop) { window.open(url, '_blank', 'noopener'); return; }
  desktop.open(url).catch(() => window.open(url, '_blank', 'noopener'));
  setView('browser');
}
const read = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* optional */ } };
// The desktop bridge's errors read "Error invoking remote method '…': Error: <message>".
const bridgeMessage = failure => String(failure?.message || '').replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');

export function useBrowserState(setView) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!desktop) return undefined;
    let live = true;
    desktop.getState().then(value => { if (live) setState(value); }).catch(() => {});
    const stopState = desktop.onState(value => setState(value));
    // Claude opened or is using a page: show it.
    const stopReveal = desktop.onReveal(() => setView('browser'));
    return () => { live = false; stopState(); stopReveal(); };
  }, [setView]);
  return state;
}

export function AutoTrack({ state }) {
  const { t } = useI18n();
  return (
    <label className="check assist-switch" title={t('你或助手在这里投出一份申请、网页显示已收到后，Dayjob 自己把它记进投递追踪并开始追踪，可以一键撤销。关闭后，投出后要自己点“标记已投递”。',
      'Once you or the assistant send an application here and the page says it was received, Dayjob adds it to Applications by itself and starts tracking; one click takes it back. While off, mark an application as applied yourself after sending it.')}>
      <input type="checkbox" checked={state.autoTrack !== false} onChange={event => desktop.setAutoTrack(event.target.checked).catch(() => {})} />
      {t('投出后自动收录', 'Record applications by itself')}
    </label>
  );
}

export function AutoSubmit({ state }) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (state.autoSubmit) setConfirming(false); }, [state.autoSubmit]);
  function setAutoSubmit(value) {
    setConfirming(false);
    desktop.setAutoSubmit(value).catch(() => {});
  }
  return (
    <>
      <label className="check assist-switch">
        <input type="checkbox" checked={state.autoSubmit} onChange={event => (event.target.checked ? setConfirming(true) : setAutoSubmit(false))} />
        {t('自动提交', 'Auto-submit')}
      </label>
      {confirming ? (
        <div className="assist-confirm" role="alertdialog">
          <p>{t('开启后，自动填写会在必填项都填好时直接点提交；agent 点提交时也不再先问你。每次打开 Dayjob 都会恢复为关闭。',
            'When on, autofill clicks submit as soon as every required field is filled, and agents no longer ask before submitting. It turns off again every time Dayjob opens.')}</p>
          <div className="form-actions">
            <button className="button small" onClick={event => leave(event.currentTarget.closest('.assist-confirm'), 'up', () => setConfirming(false))}>{t('取消', 'Cancel')}</button>
            <button className="button small primary" onClick={() => setAutoSubmit(true)}>{t('开启', 'Turn on')}</button>
          </div>
        </div>
      ) : state.autoSubmit ? <small>{t('已开启：填好就提交，agent 提交时也不再询问。', 'On: forms are submitted once filled, and agents no longer ask first.')}</small> : null}
    </>
  );
}

export function AgentControl({ state }) {
  const { t } = useI18n();
  return (
    <label className="check assist-switch" title={t('连接 Dayjob 的 agent 可以打开网页、读取内容、帮你填写；密码始终由你来。简历由 Dayjob 附到申请表里，agent 只知道文件名，拿不到文件。关闭后它们不能打开或操作这个浏览器。',
      'Agents connected to Dayjob can open and read pages and help fill them in; passwords are always yours. The resume is attached by Dayjob: an agent learns its file name, never the file. When off, they cannot open or use this browser.')}>
      <input type="checkbox" checked={state.agentControl} onChange={event => desktop.setAgentControl(event.target.checked)} />
      {t('允许 agent 使用', 'Let agents use it')}
    </label>
  );
}

// elsewhere: the question is about a page in another tab than the one on show (an application the assistant works
// on in a tab of its own); the bar then says which job it is for and offers to go there.
function Approval({ approval, elsewhere = false }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const bar = useRef(null);
  // Allowed: a ✓ pops and the bar folds away. Denied: the bar shakes a little first.
  const answer = allowed => {
    setBusy(true);
    const send = () => desktop.answer(approval.id, allowed).catch(() => {});
    if (allowed) { cue('success'); leave(bar.current, 'up', send); return; }
    shake(bar.current);
    setTimeout(() => leave(bar.current, 'up', send), reducedMotion() ? 0 : Q * 2.4);
  };
  const site = approval.site || t('这个网站', 'this site');
  return (
    <div className="browser-approval" ref={bar} role="alertdialog" aria-live="assertive">
      <ShieldAlert size={18} />
      <p>
        <strong>{approval.by === 'assistant' ? t('助手想先征得你同意', 'The assistant is asking first') : t('Agent 想先征得你同意', 'An agent is asking first')}</strong>
        {approval.action === 'account' && approval.way === 'google'
          ? t(`在 ${site} 用 Google 账号 ${approval.name} 注册一个新账户。Dayjob 会点网页上的 Google 按钮，在 Google 的页面上只选这个账号、只同意分享基本资料；Google 会把你的姓名、邮箱地址和头像交给这个网站。不设密码，Dayjob 也不在 Google 的页面上输入任何东西。`,
            `Create a new account on ${site} with the Google account ${approval.name}. Dayjob presses the page's Google button and, on Google's pages, only picks this account and allows the basic profile; Google gives this site your name, email address and picture. No password is made, and Dayjob types nothing on Google's pages.`)
          : approval.action === 'account'
          ? t(`在 ${site} 用 ${approval.name} 注册一个新账户。密码由 Dayjob 在这台电脑上生成、填进网页并存进密码保管，助手看不到它。`,
            `Create a new account on ${site} for ${approval.name}. Dayjob makes the password up on this computer, puts it into the page and keeps it in the vault; the assistant never sees it.`)
          : approval.action === 'reset'
            ? t(`${site} 拒绝了保存的登录，而账号是存在的。Dayjob 在“忘记密码”里填上账号，用 Claude Code 里的 Gmail 连接器读重置邮件、自己打开里面的链接，再生成一个新密码填进网页并存进密码保管。助手看不到邮件、链接和密码。`,
              `${site} refused the saved sign-in of an account that is there. Dayjob fills the account into the “Forgot password” form, reads the reset mail through the Gmail connector in Claude Code, opens its link itself, then makes a new password up, types it into the page and keeps it in the vault. The assistant sees neither the mail, the link nor the password.`)
          : approval.action === 'maillink'
            ? t(`${site} 发了一封带链接的邮件，要你确认邮箱或激活账户。Dayjob 用 Claude Code 里的 Gmail 连接器读最近的那封邮件，只在链接通向 ${site} 时在新标签页打开它（跳转链接先只解析地址、不打开）；你现在的标签页保持不动。助手看不到邮件和链接。`,
              `${site} mailed you a link to confirm your email or activate the account. Dayjob reads that recent mail through the Gmail connector in Claude Code and opens the link in a new tab only when it leads to ${site} (a tracking link is only resolved first, never opened); the tab you are on stays as it is. The assistant sees neither the mail nor the link.`)
          : approval.action === 'mailcode'
            ? t(`${site} 把验证码发到了你的邮箱。Dayjob 用 Claude Code 里的 Gmail 连接器读最近 15 分钟内的那封邮件，把验证码填进网页；只读，助手看不到验证码。`,
              `${site} sent a verification code to your email. Dayjob reads that mail among the last 15 minutes through the Gmail connector in Claude Code and types the code into the page. It only reads, and the assistant never sees the code.`)
          : approval.action === 'enter'
            ? t(`在 ${site} 的“${approval.name}”里按回车，这可能会提交表单。`, `Press Enter in “${approval.name}” on ${site}. This may submit the form.`)
            : t(`在 ${site} 上点击“${approval.name}”，这可能会提交或发送内容。`, `Click “${approval.name}” on ${site}. This may submit or send something.`)}
        {approval.job ? <span>{elsewhere ? t(`这是另一个标签页里的申请：${approval.job}。`, `This is for an application in another tab: ${approval.job}.`) : t(`申请：${approval.job}。`, `Application: ${approval.job}.`)}</span> : null}
        {approval.retryId && <strong>{t(`上次提交 #${approval.retryId} 尚未确认。要再次提交吗？`, `Submission #${approval.retryId} is unconfirmed. Send again?`)}</strong>}
        {approval.changed && <strong>{t('这些问题或答案已更改。', 'These questions or answers changed.')} {approval.changed.join(' · ')}</strong>}
        {approval.warnings?.length ? <strong>{t('请在发送前核对以下答案。', 'Check these answers before sending.')} {approval.reviewIssues?.length
          ? approval.reviewIssues.map(issue => [issue.label, reasonText(issue.code, t)].join(' — ')).join(' · ')
          : approval.warnings.join(' · ')}</strong> : null}
        <span>{t('允许前可以先看一下页面上填写的内容。', 'You can check what is filled in on the page first.')}</span>
      </p>
      <div className="form-actions">
        {elsewhere ? <button className="button" onClick={() => desktop.command('switch', approval.tabId).catch(() => {})} disabled={busy}>{t('看那一页', 'Go to that page')}</button> : null}
        <button className="button" onClick={() => answer(false)} disabled={busy}>{t('拒绝', 'Deny')}</button>
        <button className="button primary" data-fx="pop" onClick={() => answer(true)} disabled={busy}><CircleCheck size={15} />{t('允许', 'Allow')}</button>
      </div>
    </div>
  );
}

// 自动收录, over the page. Recorded: Dayjob saw an application go through here and tracks it now; the line says for
// which job, with a way to open it and to take it back. Asked: the page never said which job it was, so the user
// names it, or says it was not an application.
function AppliedStrip({ applied, openItem }) {
  const { t } = useI18n();
  const bar = useRef(null);
  const [form, setForm] = useState({ title: applied.title || '', company: applied.company || '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => leave(bar.current, 'up', () => desktop.answerApplied(null).catch(() => {}));
  const failed = failure => { setError(serverText(bridgeMessage(failure))); shake(bar.current); setBusy(false); };
  if (applied.state === 'recorded') {
    const undo = () => {
      setBusy(true);
      setError('');
      api(`/api/applications/${applied.applicationId}`, { method: 'DELETE' }).then(close).catch(failed);
    };
    const who = applied.by === 'assistant' ? t('助手投的', 'sent by the assistant') : applied.by === 'claude' ? t('agent 投的', 'sent by an agent') : '';
    return (
      <div className="browser-offer browser-applied" ref={bar} role="status">
        <CircleCheck size={18} />
        <p><strong>{t('已自动记为已投递', 'Recorded as applied')}</strong>{applied.company} · {applied.title}{who ? <span>{who}</span> : null}</p>
        <div className="form-actions">
          <button className="button" onClick={undo} disabled={busy}>{t('撤销', 'Undo')}</button>
          <button className="button" onClick={() => { openItem('applications', applied.applicationId); desktop.answerApplied(null).catch(() => {}); }} disabled={busy}>{t('查看', 'View')}</button>
          <button className="icon-button" title={t('知道了', 'OK')} aria-label={t('知道了', 'OK')} onClick={close} disabled={busy}><X size={15} /></button>
        </div>
        {error ? <p className="notice error">{error}</p> : null}
      </div>
    );
  }
  const record = event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    desktop.answerApplied(form).then(() => cue('success')).catch(failed);
  };
  return (
    <form className="browser-offer browser-applied ask" ref={bar} onSubmit={record} autoComplete="off">
      <BriefcaseBusiness size={18} />
      <p><strong>{t('刚才提交的是一份申请吗？', 'Was that an application?')}</strong>{t('网页显示申请已收到，但没说是哪个岗位。填上职位和公司，Dayjob 就记下并开始追踪。', 'The page says an application was received, but not for which job. Enter the title and the company and Dayjob starts tracking it.')}</p>
      <input value={form.title} onChange={event => setForm(current => ({ ...current, title: event.target.value }))} maxLength={240} placeholder={t('职位', 'Job title')} aria-label={t('职位', 'Job title')} required />
      <input value={form.company} onChange={event => setForm(current => ({ ...current, company: event.target.value }))} maxLength={160} placeholder={t('公司', 'Company')} aria-label={t('公司', 'Company')} required />
      <div className="form-actions">
        <button type="button" className="button" onClick={close} disabled={busy}>{t('不是申请', 'Not an application')}</button>
        <button type="submit" className="button primary" data-fx="pop" disabled={busy}><BriefcaseBusiness size={15} />{t('记为已投递', 'Record it')}</button>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
    </form>
  );
}

function SaveForm({ draft, apply, onCancel, onSaved }) {
  const { t } = useI18n();
  const [form, setForm] = useState({ title: draft.title || '', company: draft.company || '', location: draft.location || '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const own = useRef(null);
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const jobType = draft.employmentType.map(item => JOB_TYPES[String(item).toUpperCase()]).find(Boolean);
      const day = /^\d{4}-\d\d-\d\d/.exec(draft.datePosted || '')?.[0];
      const saved = await api('/api/postings', { method: 'POST', body: {
        title: form.title, company: form.company, location: form.location || undefined, jobUrl: draft.url,
        description: draft.description || undefined, datePosted: day || undefined, jobType, isRemote: draft.remote || undefined, status: 'saved',
      } });
      const application = apply ? await api(`/api/postings/${saved.id}/apply`, { method: 'POST', body: {} }) : null;
      if (application) emit('apply', { postingId: saved.id });
      // The page shrinks to a card and flies into the sidebar key it now belongs to.
      flyTo(own.current.querySelector('[type="submit"]'), application ? 'applications' : 'saved', 'page');
      cue('fav');
      onSaved(saved, application);
    } catch (failure) { setError(failure.message); setBusy(false); }
  }
  return (
    <form className="browser-save" ref={own} onSubmit={save}>
      <label>{t('职位', 'Title')}<input value={form.title} maxLength={240} required onChange={event => set('title', event.target.value)} /></label>
      <label>{t('公司', 'Company')}<input value={form.company} maxLength={160} required onChange={event => set('company', event.target.value)} /></label>
      <label>{t('地点', 'Location')}<input value={form.location} maxLength={160} onChange={event => set('location', event.target.value)} /></label>
      <p className="hint">{draft.structured
        ? t(`已从网页读取岗位信息和 ${draft.description.length} 字的职位描述，保存后可以 AI 打分和追踪。`, `Read the job details and a ${draft.description.length}-character description from the page. Once saved, Dayjob can score and track it.`)
        : t('这个网页没有标准的岗位数据，请确认职位和公司；职位描述取自网页正文。', 'This page has no standard job data, so check the title and company. The description is taken from the page text.')}</p>
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="button small" onClick={() => leave(own.current, 'up', onCancel)}>{t('取消', 'Cancel')}</button>
        <button type="submit" className="button small primary" disabled={busy}>
          {apply ? <><CircleCheck size={14} />{t('保存并标记已投递', 'Save and mark applied')}</> : <><Bookmark size={14} />{t('收藏到 Dayjob', 'Save to Dayjob')}</>}
        </button>
      </div>
    </form>
  );
}

const STATUS = { new: ['新岗位', 'New'], saved: ['已收藏', 'Saved'], dismissed: ['已忽略', 'Dismissed'], unconfirmed: ['待核实', 'To check'], applied: ['已投递', 'Applied'] };
const APPLICATION = { unconfirmed: ['待核实', 'To check'], applied: ['已投递', 'Applied'], oa: ['测评', 'Assessment'], interview: ['面试', 'Interview'], offer: ['Offer', 'Offer'], accepted: ['已接受', 'Accepted'],
  rejected: ['被拒', 'Rejected'], withdrawn: ['已撤回', 'Withdrawn'], ghosted: ['无回音', 'Ghosted'] };

// A password the user just typed on a site, offered for the vault in a strip over the page, so it is seen even
// with the side panel folded away. It asks for the user name when the page never showed one, and for the
// vault password while the vault is locked. The password itself never comes here.
function SaveOffer({ offer, locked, onKept }) {
  const { t } = useI18n();
  const bar = useRef(null);
  const [username, setUsername] = useState('');
  const [unlock, setUnlock] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function answer(event, keep) {
    event?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await desktop.answerOffer({ keep, username, unlock });
      if (keep) { cue('success'); onKept(offer.site); }
    } catch (failure) {
      setError(serverText(bridgeMessage(failure)));
      setUnlock('');
      shake(bar.current);
      setBusy(false);
    }
  }
  return (
    <form className="browser-offer" ref={bar} role="alertdialog" aria-live="polite" onSubmit={event => answer(event, true)} autoComplete="off">
      <KeyRound size={18} />
      <p>{offer.username ? t(`把 ${offer.username} 在 ${offer.site} 的密码存进密码箱？`, `Save the password for ${offer.username} on ${offer.site} in the vault?`)
        : t(`把刚才在 ${offer.site} 输入的密码存进密码箱？`, `Save the password you just typed on ${offer.site} in the vault?`)}</p>
      {offer.username ? null : <input value={username} onChange={event => setUsername(event.target.value)} maxLength={200} placeholder={t('用户名或邮箱', 'User name or email')} aria-label={t('用户名或邮箱', 'User name or email')} required />}
      {locked ? <input type="password" value={unlock} onChange={event => setUnlock(event.target.value)} maxLength={32} placeholder={t('开箱密码', 'Vault password')} aria-label={t('开箱密码', 'Vault password')} required /> : null}
      <div className="form-actions">
        <button type="button" className="button" onClick={() => answer(null, false)} disabled={busy}>{t('不用', 'No thanks')}</button>
        <button type="submit" className="button primary" data-fx="pop" disabled={busy}><KeyRound size={15} />{t('存进密码箱', 'Save it')}</button>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
    </form>
  );
}

// 自动登录 over the page: signing in, signed in, or a sign-in that did not go through (the login form came back);
// and on a login page while passwords saved before 0.20.0 wait for the vault password, a box for it, without saying
// whether this site has a saved sign-in. Once typed, they fill even while the vault is locked.
function LoginStrip({ login, autoLogin }) {
  const { t } = useI18n();
  const bar = useRef(null);
  const [unlock, setUnlock] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [later, setLater] = useState(() => new Set());
  const auto = login?.auto;
  useEffect(() => setError(''), [login?.site, auto?.state]);
  if (!login) return null;
  const failed = failure => { setError(serverText(bridgeMessage(failure))); shake(bar.current); setBusy(false); };
  if (auto?.state === 'sending' || auto?.state === 'sent') {
    return (
      <p className="browser-kept browser-login" role="status">{auto.state === 'sending' ? <LoaderCircle size={17} className="spin" /> : <CircleCheck size={17} />}
        {auto.state === 'sending' ? t(`正在用 ${auto.username} 登录 ${auto.site}…`, `Signing in to ${auto.site} as ${auto.username}…`)
          : t(`已用 ${auto.username} 自动登录 ${auto.site}。`, `Signed in to ${auto.site} as ${auto.username}.`)}</p>
    );
  }
  // 重设登录: Dayjob made a new password up for an account whose sign-in the site refused, and kept it.
  if (auto?.state === 'renewed') {
    return (
      <p className="browser-kept browser-login" role="status"><CircleCheck size={17} />
        {t(`已为 ${auto.site} 的账户 ${auto.username} 设好新密码，并存进了密码保管。`, `Set a new password for ${auto.username} on ${auto.site}, and kept it in the vault.`)}</p>
    );
  }
  // 注册新账户: Dayjob made a password up for an account the assistant is creating, and kept it.
  if (auto?.state === 'made') {
    return (
      <p className="browser-kept browser-login" role="status"><CircleCheck size={17} />
        {t(`已为 ${auto.site} 的新账户 ${auto.username} 设好密码，并存进了密码保管。`, `Set a password for the new account ${auto.username} on ${auto.site}, and kept it in the vault.`)}</p>
    );
  }
  // While older passwords wait for the vault password, typing it comes first.
  if (auto?.state === 'failed' && !login.locked) {
    const retry = () => { setBusy(true); setError(''); desktop.retryLogin().then(() => setBusy(false)).catch(failed); };
    return (
      <div className="browser-offer browser-login failed" ref={bar} role="alert">
        <ShieldAlert size={18} />
        <p>{t(`${auto.site} 又回到了登录页，自动登录好像没成功，可能密码改过了。Dayjob 不会反复重试；你自己登录后，它会问要不要更新密码。`,
          `${auto.site} came back to its login page, so signing in by itself did not seem to work; the password may have changed. Dayjob does not keep retrying; sign in yourself and it offers to update the password.`)}</p>
        <div className="form-actions">
          <button className="button" onClick={() => desktop.dismissLogin().catch(() => {})} disabled={busy}>{t('知道了', 'OK')}</button>
          <button className="button primary" onClick={retry} disabled={busy}><RotateCw size={15} />{t('再试一次', 'Try again')}</button>
        </div>
        {error ? <p className="notice error">{error}</p> : null}
      </div>
    );
  }
  if (!login.locked || !login.stored || login.form !== 'login' || later.has(login.site)) return null;
  const open = event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    vaultBridge.unlock(unlock).then(() => { setUnlock(''); setBusy(false); cue('note'); }).catch(failure => { setUnlock(''); failed(failure); });
  };
  return (
    <form className="browser-offer browser-login" ref={bar} onSubmit={open} autoComplete="off">
      <Lock size={18} />
      <p>{autoLogin ? t('密码箱里有旧版本存的密码，输入一次开箱密码，Dayjob 就能替你登录；以后上锁也照样自动登录。', 'The vault holds passwords saved by an older version. Enter the vault password once and Dayjob signs you in; after that it signs in even while the vault is locked.')
        : t('密码箱里有旧版本存的密码，输入一次开箱密码，Dayjob 就能填好登录框；以后上锁也照样填写。', 'The vault holds passwords saved by an older version. Enter the vault password once and Dayjob fills in the login form; after that it fills even while the vault is locked.')}</p>
      <input type="password" value={unlock} onChange={event => setUnlock(event.target.value)} maxLength={32} placeholder={t('开箱密码', 'Vault password')} aria-label={t('开箱密码', 'Vault password')} required />
      <div className="form-actions">
        <button type="button" className="button" onClick={() => setLater(sites => new Set(sites).add(login.site))}>{t('这次不用', 'Not now')}</button>
        <button type="submit" className="button primary" disabled={busy}><LockOpen size={15} />{t('打开', 'Open')}</button>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
    </form>
  );
}

// 密码保管 for this page: the sign-ins saved for its site (by user name only), and which one was filled in. While
// passwords saved before 0.20.0 wait for the vault password, it can be typed here.
function Passwords({ login, autoLogin, openItem }) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  const [unlock, setUnlock] = useState('');
  useEffect(() => setError(''), [login?.site]);
  if (!login || (!login.accounts.length && !login.form)) return null;
  const fill = id => { setError(''); desktop.fillLogin(id).then(() => cue('type')).catch(failure => setError(serverText(bridgeMessage(failure)))); };
  const open = event => {
    event.preventDefault();
    setError('');
    vaultBridge.unlock(unlock).then(() => { setUnlock(''); cue('note'); }).catch(failure => { setUnlock(''); setError(serverText(bridgeMessage(failure))); });
  };
  return (
    <section className="assist-section">
      <h3>{t('密码', 'Passwords')}</h3>
      {login.locked ? (
        <form className="assist-unlock" onSubmit={open} autoComplete="off">
          <small><Lock size={12} />{t('旧版本存的密码要先输入一次开箱密码才能自动填写。', 'Passwords saved by an older version fill in once the vault password is entered.')}</small>
          <div className="vault-secret">
            <input type="password" value={unlock} onChange={event => setUnlock(event.target.value)} maxLength={32} placeholder={t('开箱密码', 'Vault password')} aria-label={t('开箱密码', 'Vault password')} required />
            <button type="submit" className="button small"><LockOpen size={13} />{t('打开', 'Open')}</button>
          </div>
        </form>
      ) : login.accounts.length ? (
        <ul className="assist-accounts">
          {login.accounts.map(account => (
            <li key={account.id}>
              <KeyRound size={13} /><span>{account.username}{account.scope ? <small> {t('这家公司的', 'for this employer')}</small> : null}</span>
              {login.filled === account.id ? <em className="chip">{t('已填入', 'Filled in')}</em>
                : login.form === 'login' ? <button className="link" onClick={() => fill(account.id)}>{autoLogin !== false ? t('登录', 'Sign in') : t('填入', 'Fill in')}</button> : null}
            </li>
          ))}
        </ul>
      ) : login.form === 'login' ? <small>{t('这个网站还没有保存的密码，登录后 Dayjob 会问你要不要存进密码箱。', 'No saved password for this site yet; after you sign in, Dayjob asks whether to save it.')}</small> : null}
      {error ? <p className="notice error" onClick={() => setError('')}>{error}</p> : null}
      <label className="check-line assist-auto-login"><input type="checkbox" checked={autoLogin !== false} onChange={event => desktop.setAutoLogin(event.target.checked).catch(() => {})} />
        {t('打开登录页时自动登录', 'Sign in by itself on login pages')}</label>
      <button className="link" onClick={() => openItem('settings', 'vault')}>{t('管理密码', 'Manage passwords')}</button>
    </section>
  );
}

// The side panel: what Dayjob knows about this page, 自动填写 and 自动提交,
// and whether Claude may use the browser.
function Assistant({ state, active, boot, dataVersion, openItem, collapsed, onCollapse }) {
  const { t } = useI18n();
  const url = active && /^https?:/i.test(active.url) ? active.url : '';
  const [lookup, setLookup] = useState(null);
  const [lookupKey, setLookupKey] = useState(0);
  const [draft, setDraft] = useState(null);
  const [filling, setFilling] = useState(false);
  const [fill, setFill] = useState(null);
  const [error, setError] = useState('');
  // 简历: which one goes into the form ('auto' = the one that fits the job, a resume's id, or 'none'), what that
  // comes to for the open page, and how the last attaching went.
  const [resumeChoice, setResumeChoice] = useState('auto');
  const [resumePick, setResumePick] = useState(null);
  const [attaching, setAttaching] = useState(false);
  const [attached, setAttached] = useState(null);
  const resumeFiles = (boot.resumes || []).filter(resume => resume.hasFile);
  const resumeKey = (boot.resumes || []).map(resume => `${resume.id}:${resume.hasFile ? 1 : 0}`).join(',');
  // With auto-submit on, the button must be held for 0.6 s; letting go early cancels.
  const hold = useRef(() => {});
  const profile = boot.settings.applicant || {};
  const profileEmpty = !['firstName', 'lastName', 'email', 'phone'].some(key => String(profile[key] || '').trim());

  // A submitted form moves to its thank-you page; its result stays until the user browses on.
  useEffect(() => {
    setDraft(null);
    setError('');
    setFill(current => (current?.urls.includes(url) ? current : null));
  }, [active?.id, url]);
  useEffect(() => {
    if (!url) { setLookup(null); return undefined; }
    let live = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api(`/api/postings/lookup?url=${encodeURIComponent(url)}`, { signal: controller.signal }).then(value => { if (live) setLookup({ tabId: active?.id, url, posting: value.posting }); }).catch(() => {});
    }, 250);
    return () => { live = false; controller.abort(); clearTimeout(timer); };
  }, [active?.id, active?.loading, url, lookupKey, dataVersion]);
  const posting = lookup?.url === url && lookup?.tabId === active?.id ? lookup.posting : undefined;
  // A resume that was chosen and then deleted (or lost its file) goes back to the automatic choice.
  const choice = resumeChoice === 'auto' || resumeChoice === 'none' || resumeFiles.some(resume => resume.id === resumeChoice) ? resumeChoice : 'auto';
  useEffect(() => { setAttached(null); }, [active?.id, url]);
  useEffect(() => {
    if (!url || choice !== 'auto' || !resumeKey) { setResumePick(null); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      desktop.resumeFor('auto').then(value => { if (live) setResumePick({ url, tabId: active?.id, ...value }); }).catch(() => {});
    }, 600);
    return () => { live = false; clearTimeout(timer); };
  }, [active?.id, active?.loading, url, choice, resumeKey, dataVersion]);
  const autoPick = resumePick?.url === url && resumePick?.tabId === active?.id ? resumePick : null;

  async function startSave(apply) {
    setError('');
    try { setDraft({ ...(await desktop.extract()), apply }); } catch { setError(t('没能读取这个网页，等它加载完再试一次。', 'Could not read this page. Try again once it has loaded.')); }
  }
  async function apply(target) {
    const application = await api(`/api/postings/${target.id}/apply`, { method: 'POST', body: {} });
    emit('apply', { postingId: target.id });
    setLookupKey(key => key + 1);
    return application;
  }
  async function markApplied() {
    setError('');
    if (!posting) { await startSave(true); return; }
    try { await apply(posting); } catch (failure) { setError(failure.message); }
  }
  // After an automatic submit the page is the thank-you page, so the job is
  // the one the form belonged to.
  async function markSubmitted() {
    setError('');
    const { posting: target, draft: captured } = fill.from;
    try {
      if (target) {
        const application = await apply(target);
        setFill(current => current && { ...current, marked: application });
      } else if (captured) setDraft({ ...captured, apply: true });
      else await startSave(true);
    } catch (failure) { setError(failure.message); }
  }
  async function autofill() {
    setError('');
    setFill(null);
    setFilling(true);
    try {
      const from = { posting, draft: null };
      if (state.autoSubmit && !posting) from.draft = await desktop.extract().catch(() => null);
      const result = await desktop.autofill({ submit: state.autoSubmit, resume: choice });
      setAttached(null);
      setFill({ ...result, from, urls: [url, result.page?.url] });
      if (result.filled.length || result.resume?.attached || result.transcript?.attached) cue('type');
    }
    catch (failure) {
      const message = bridgeMessage(failure);
      if (message.startsWith('Autofill skipped ')) return setError(serverText(message));
      setError(/no form/i.test(message) ? t('这个页面上没有可以填写的表单。先打开申请表（通常要先点“Apply”）。', 'There is no form on this page to fill in. Open the application form first (often behind an “Apply” button).')
        : /profile/i.test(message) ? t('申请资料还是空的，先去填一下。', 'Your application profile is empty; fill it in first.')
          : t('没能填写这个页面，等它加载完再试一次。', 'Could not fill in this page. Try again once it has loaded.'));
    } finally { setFilling(false); }
  }
  // 附上简历 on its own, for a form that is already filled in.
  async function attachResume() {
    setError('');
    setAttaching(true);
    try {
      const result = await desktop.uploadResume(choice);
      setAttached(result);
      if (result.attached) cue('done');
    } catch { setError(t('没能在这个页面附上简历，等它加载完再试一次。', 'Could not attach the resume on this page. Try again once it has loaded.')); }
    finally { setAttaching(false); }
  }
  // 附上成绩单 on its own: the one that fits the form's transcript field (see Resume & profile, 成绩单).
  async function attachTranscript() {
    setError('');
    setAttaching(true);
    try {
      const result = await desktop.uploadTranscript();
      setAttached({ transcript: result });
      if (result.attached) cue('done');
    } catch { setError(t('没能在这个页面附上成绩单，等它加载完再试一次。', 'Could not attach the transcript on this page. Try again once it has loaded.')); }
    finally { setAttaching(false); }
  }
  // A page that takes the file only through a button of its own, which Dayjob could not answer for the user.
  const byHandText = (outcome, file) => (outcome.button
    ? t(`这个页面只能用它自己的按钮上传。请点一下“${outcome.button}”，自己选${file ? ` ${file}` : '文件'}。`, `This page takes the file only through its own button. Click “${outcome.button}” and choose ${file || 'the file'} yourself.`)
    : t(`这个页面只能在它的上传框里放文件。请自己把${file ? ` ${file} ` : '文件'}放进去。`, `This page takes the file only in its own upload box. Put ${file || 'the file'} in yourself.`));
  const verifyAttachment = () => ({ ok: false, text: t('尚未确认附件。请先在页面上核对文件，再决定是否重试或提交。',
    'Check the attachment on the page before retrying or sending the form.') });
  // How attaching a transcript went, in a line.
  const transcriptLine = outcome => {
    if (!outcome) return null;
    if (outcome.reason === 'unverified' || outcome.shown === false) return verifyAttachment();
    const field = outcome.field ? `“${outcome.field}”` : '';
    if (outcome.attached) {
      const names = outcome.transcripts.map(item => item.name).join(', ');
      return { ok: true, text: t(`已附上成绩单 ${names}（${field}）`, `Attached the transcript ${names} to ${field}`) };
    }
    const text = {
      'no-field': t('这个页面上没有可以上传文件的地方。先打开申请表。', 'There is nowhere to attach a file on this page. Open the application form first.'),
      'other-field': t('页面上没有给成绩单用的上传栏，没有附上。', 'None of the upload fields on this page is for a transcript, so nothing was attached.'),
      'prefill-only': t('页面上唯一的上传框只是读简历来预填表单的，不是交成绩单的地方，没有附上。成绩单的上传栏可能在下面或下一步。', 'The only upload box on this page just reads a resume to fill the form in. It is not where the transcript goes, so nothing was attached. The transcript\'s own field may be further down or on a later step.'),
      already: t(`${field} 里已经有文件了，没有再附。`, `${field} already has a file, so nothing was attached.`),
      'no-transcript': t(`${field} 要成绩单，但 Dayjob 里还没有存。`, `${field} asks for a transcript, and Dayjob keeps none yet.`),
      type: t(`${field} 只收 ${outcome.accept}，不收 PDF，没有附上。`, `${field} takes ${outcome.accept} only, not a PDF, so nothing was attached.`),
      failed: t(`页面没有收下文件。请在 ${field} 里自己选一次。`, `The page did not take the file. Choose it yourself in ${field}.`),
      'one-only': t(`${field} 只收一个文件，没有附上。`, `${field} takes one file, so nothing was attached.`),
      'by-hand': byHandText(outcome, (outcome.transcripts || []).map(item => item.name).join(', ')),
    }[outcome.reason];
    return text ? { ok: false, text, fix: outcome.reason === 'no-transcript' } : null;
  };
  // How attaching the resume went, in a line (null when there was nothing to say).
  const resumeLine = outcome => {
    if (!outcome) return null;
    if (outcome.reason === 'unverified' || outcome.shown === false) return verifyAttachment();
    const field = outcome.field ? `“${outcome.field}”` : '';
    if (outcome.attached) return { ok: true, text: t(`已附上简历 ${outcome.resume.name}（${field}）`, `Attached ${outcome.resume.name} to ${field}`) };
    const text = {
      'no-field': t('这个页面上没有可以上传文件的地方。先打开申请表。', 'There is nowhere to attach a file on this page. Open the application form first.'),
      'other-field': t('页面上的上传栏都不是给简历用的，没有附上。', 'None of the upload fields on this page is for a resume, so nothing was attached.'),
      'prefill-only': t('页面上唯一的上传框只是读简历来预填表单的，Dayjob 不用它，没有附上。简历的上传栏可能在下面或下一步；没有的话请自己附上。', 'The only upload box on this page just reads a resume to fill the form in. Dayjob does not use it, so nothing was attached. The resume\'s own field may be further down or on a later step; if there is none, attach it yourself.'),
      already: t(`${field} 里已经有文件了，没有再附。`, `${field} already has a file, so nothing was attached.`),
      ambiguous: t('无法确认该用哪份简历。请先选择简历，再附到表单。', 'Choose the resume to attach. This page does not identify a single match.'),
      'no-resume': t('还没有上传简历，所以没有附上。', 'No resume has been uploaded yet, so none was attached.'),
      'no-file': t('Dayjob 里只有简历的文字，没有原件，所以没有附上。', 'Dayjob has only the text of your resume, not its file, so none was attached.'),
      type: t(`${field} 只收 ${outcome.accept}，${outcome.resume?.name || ''} 不是这种格式，没有附上。`, `${field} takes ${outcome.accept} only, and ${outcome.resume?.name || 'the resume'} is not one, so it was not attached.`),
      failed: t(`页面没有收下文件。请在 ${field} 里自己选一次。`, `The page did not take the file. Choose it yourself in ${field}.`),
      'by-hand': byHandText(outcome, outcome.resume?.name || ''),
    }[outcome.reason];
    return text ? { ok: false, text, fix: outcome.reason === 'no-file' || outcome.reason === 'no-resume' } : null;
  };
  const startHold = event => {
    if (event.type === 'keydown' && (event.repeat || (event.key !== 'Enter' && event.key !== ' '))) return;
    if (event.type === 'keydown') event.preventDefault();
    hold.current();
    hold.current = holdToConfirm(event.currentTarget, () => { hold.current = () => {}; void autofill(); });
  };
  const stopHold = () => { hold.current(); hold.current = () => {}; };
  const holdProps = state.autoSubmit ? { onPointerDown: startHold, onPointerUp: stopHold, onPointerLeave: stopHold, onKeyDown: startHold, onKeyUp: stopHold, onClick: undefined } : { onClick: autofill };
  const viewPosting = () => {
    if (posting.application) openItem('applications', posting.application.id);
    else openItem(posting.status === 'saved' ? 'saved' : 'feed', posting.id);
  };

  if (collapsed) {
    return (
      <aside className="browser-assist collapsed" aria-label={t('浏览器助手', 'Browser assistant')}>
        <button className="icon-button" title={t('展开侧栏', 'Show the side panel')} onClick={() => onCollapse(false)}><ChevronsLeft size={16} /></button>
        <button className="icon-button" title={state.autoSubmit ? t('自动填写并提交', 'Autofill and submit') : t('自动填写', 'Autofill')} disabled={!url || filling || profileEmpty}
          onClick={() => { onCollapse(false); if (!state.autoSubmit) void autofill(); }}><WandSparkles size={16} /></button>
        <button className="icon-button" title={t('加入 Dayjob', 'Add to Dayjob')} disabled={!url || Boolean(posting)} onClick={() => { onCollapse(false); void startSave(false); }}><Bookmark size={16} /></button>
        {state.autoSubmit ? <span className="assist-dot" title={t('自动提交已开启', 'Auto-submit is on')} /> : null}
        {state.agentBusy ? <Bot size={16} className="assist-busy" aria-label={t('Agent 正在操作', 'An agent is working')} /> : null}
      </aside>
    );
  }
  return (
    <aside className="browser-assist" aria-label={t('浏览器助手', 'Browser assistant')}>
      <div className="assist-head">
        <strong>{t('浏览器助手', 'Browser assistant')}</strong>
        <button className="icon-button" title={t('收起侧栏', 'Hide the side panel')} onClick={() => onCollapse(true)}><ChevronsRight size={16} /></button>
      </div>

      <section className="assist-section">
        <h3>{t('这个页面', 'This page')}</h3>
        {!url ? <p className="hint">{t('打开一个岗位页面后，这里会显示它在 Dayjob 里的状态。', 'Open a job page to see where it stands in Dayjob.')}</p>
          : posting === undefined ? <p className="hint"><LoaderCircle size={13} className="spin" /></p>
            : posting ? (
              <div className="assist-posting">
                <strong>{posting.title}</strong>
                <span>{posting.company}{posting.score !== null ? ` · ${t(`${posting.score} 分`, `score ${posting.score}`)}` : ''}</span>
                <span className="chip">{posting.application
                  ? `${t(...APPLICATION[posting.application.status])} · ${formatDay(posting.application.appliedAt || posting.application.toCheckAt)}`
                  : t(...(STATUS[posting.status] || STATUS.new))}</span>
                <button className="link" onClick={viewPosting}>{posting.application ? t('查看投递', 'View the application') : t('在 Dayjob 里查看', 'View in Dayjob')}</button>
              </div>
            ) : <p className="hint">{t('还没加入 Dayjob。', 'Not in Dayjob yet.')}</p>}
        {url && !draft ? (
          <div className="assist-actions">
            {!posting ? <button className="button small" onClick={() => startSave(false)} disabled={posting === undefined}><Bookmark size={14} />{t('加入 Dayjob', 'Add to Dayjob')}</button> : null}
            {!posting?.application ? <button className="button small" onClick={markApplied} disabled={posting === undefined}><BriefcaseBusiness size={14} />{t('标记已投递', 'Mark applied')}</button> : null}
          </div>
        ) : null}
        {draft ? <SaveForm draft={draft} apply={draft.apply} onCancel={() => setDraft(null)} onSaved={(_saved, application) => {
          setDraft(null);
          setLookupKey(key => key + 1);
          if (application) setFill(current => current && { ...current, marked: application });
        }} /> : null}
        <AutoTrack state={state} />
        <ReviewStatus/>
      </section>

      <section className="assist-section">
        <h3>{t('申请表', 'Application form')}</h3>
        <button className="button primary block" data-fx={state.autoSubmit ? undefined : 'sparkle'} {...holdProps} disabled={!url || filling || profileEmpty}>
          {filling ? <LoaderCircle size={15} className="spin" /> : <WandSparkles size={15} />}
          {state.autoSubmit ? t('按住：自动填写并提交', 'Hold: autofill and submit') : t('自动填写', 'Autofill')}
        </button>
        {profileEmpty ? <p className="hint">{t('先填好申请资料（姓名、邮箱、电话等），自动填写才知道填什么。', 'Fill in your application profile (name, email, phone…) so autofill knows what to put in.')}</p> : null}
        <div className="assist-resume">
          <label>
            <span>{t('简历', 'Resume')}</span>
            <Select value={choice} onChange={event => { setResumeChoice(event.target.value); setAttached(null); }} disabled={!resumeFiles.length}>
              <option value="auto">{t('按岗位自动选', 'The one that fits the job')}</option>
              {resumeFiles.map(resume => <option key={resume.id} value={resume.id}>{resume.name}</option>)}
              <option value="none">{t('不附简历', 'Do not attach one')}</option>
            </Select>
          </label>
          {!resumeFiles.length ? (
            <small>{(boot.resumes || []).length ? t('Dayjob 里只有简历的文字，没有原件，所以还不能附到申请表里。', 'Dayjob has only the text of your resumes, not their files, so none can be attached yet.')
              : t('还没有上传简历。', 'No resume has been uploaded yet.')}
              <button className="link" onClick={() => openItem('resume')}>{(boot.resumes || []).length ? t('去补上原件', 'Add the file') : t('去上传', 'Upload one')}</button></small>
          ) : choice === 'auto' && autoPick?.resume ? (
            <small>{autoPick.reason === 'newest' ? t(`会附上 ${autoPick.resume.name}（最新的一份）。`, `${autoPick.resume.name} will be attached (your newest).`)
              : t(`会附上 ${autoPick.resume.name}（和这个岗位最匹配）。`, `${autoPick.resume.name} will be attached (the best match for this job).`)}
              {autoPick.better ? t(` 更匹配的 ${autoPick.better.name} 没有原件。`, ` ${autoPick.better.name} fits better, but its file is not kept.`) : ''}</small>
          ) : null}
          {resumeFiles.length && choice !== 'none' ? (
            <button className="button small" onClick={attachResume} disabled={!url || attaching || filling}>
              {attaching ? <LoaderCircle size={14} className="spin" /> : <FileUp size={14} />}{t('只附上简历', 'Attach the resume only')}
            </button>
          ) : null}
          {(boot.transcripts || []).length ? (
            <button className="button small" onClick={attachTranscript} disabled={!url || attaching || filling}
              title={t('把成绩单附到申请表里写着 Transcript / 成绩单的上传栏', 'Attach a transcript to the form\'s upload for one')}>
              {attaching ? <LoaderCircle size={14} className="spin" /> : <FileUp size={14} />}{t('只附上成绩单', 'Attach the transcript only')}
            </button>
          ) : null}
          {(() => {
            const line = attached?.transcript ? transcriptLine(attached.transcript) : resumeLine(attached);
            return line ? <p className={line.ok ? 'ok' : 'warn'}>{line.ok ? <CircleCheck size={14} /> : null}<span>{line.text}
              {line.fix ? <button className="link" onClick={() => openItem('resume')}>{t('去“简历与资料”', 'Open Resume & profile')}</button> : null}</span></p> : null;
          })()}
        </div>
        {fill ? (
          <div className="assist-result">
            <p><CircleCheck size={14} />{fill.filled.length ? t(`已填写 ${fill.filled.length} 项`, `Filled ${fill.filled.length} ${fill.filled.length === 1 ? 'field' : 'fields'}`) : t('没有能自动填的空格了', 'Nothing left that autofill can fill')}</p>
            {fill.filled.length ? <details><summary>{t('看看填了哪些', 'Show which')}</summary><ul>{fill.filled.map((item, index) => <li key={index} style={{ '--i': Math.min(index, 12) }}>{item.label}</li>)}</ul></details> : null}
            {(() => {
              const line = fill.resume?.reason === 'other-field' ? null : resumeLine(fill.resume);
              return line ? <p className={`resume-line${line.ok ? '' : ' warn'}`}>{line.ok ? <FileUp size={14} /> : null}<span>{line.text}
                {line.fix ? <button className="link" onClick={() => openItem('resume')}>{t('去“简历与资料”', 'Open Resume & profile')}</button> : null}</span></p> : null;
            })()}
            {(() => {
              const line = transcriptLine(fill.transcript);
              return line ? <p className={`resume-line${line.ok ? '' : ' warn'}`}>{line.ok ? <FileUp size={14} /> : null}<span>{line.text}
                {line.fix ? <button className="link" onClick={() => openItem('resume')}>{t('去“简历与资料”', 'Open Resume & profile')}</button> : null}</span></p> : null;
            })()}
            {fill.left.length ? (
              <>
                <p className="warn">{t('还需要你来填：', 'Still yours to fill in:')}</p>
                <ul>{fill.left.map((item, index) => <li key={index}>{item.kind === 'file' ? <FileUp size={12} /> : null}
                  {item.label || t('（没有名字的必填项）', '(an unnamed required field)')}
                  {item.invalid && t('（网站未接受）', ' (not accepted by the site)')}</li>)}</ul>
              </>
            ) : null}
            {fill.optionalLeft ? <small>{t(`另有 ${fill.optionalLeft} 个选填项空着。`, `${fill.optionalLeft} optional ${fill.optionalLeft === 1 ? 'field is' : 'fields are'} still empty.`)}</small> : null}
            {state.autoSubmit && !fill.submitted && fill.left.length ? <small>{fill.left.some(item => item.invalid)
              ? t('有内容未通过网站校验，已暂停自动提交。', 'Check the invalid fields before submitting.')
              : t('还有必填项空着，所以没有自动提交。', 'Required fields are still empty, so it was not submitted.')}</small> : null}
            {fill.noButton ? <small>{t('没找到提交按钮，请自己点提交。', 'No submit button was found; submit it yourself.')}</small> : null}
            {fill.submitted ? (
              <p className={fill.confirmed ? 'ok' : 'warn'}>{fill.confirmed ? t('已提交，页面显示申请已收到。', 'Submitted. The page says the application was received.')
                : t(`已点击“${fill.button}”。看一眼页面，确认提交成功。`, `Clicked “${fill.button}”. Check the page to make sure it went through.`)}</p>
            ) : null}
            {fill.submitted && !fill.marked && !fill.recorded && !fill.from.posting?.application
              ? <button className="button small primary" onClick={markSubmitted}><BriefcaseBusiness size={14} />{t('标记已投递', 'Mark applied')}</button> : null}
            {fill.marked || fill.recorded ? <p className="ok">{fill.recorded && !fill.marked ? t('已自动加入投递追踪。', 'Added to Applications by itself.') : t('已加入投递追踪。', 'Added to Applications.')}
              <button className="link" onClick={() => openItem('applications', (fill.marked || { id: fill.recorded.applicationId }).id)}>{t('查看', 'View')}</button></p> : null}
          </div>
        ) : null}
        <AutoSubmit state={state} />
        <button className="link" onClick={() => openItem('resume', 'applicant')}>{t('编辑申请资料', 'Edit the application profile')}</button>
      </section>

      <Passwords login={state.login} autoLogin={state.autoLogin} openItem={openItem} />

      <section className="assist-section">
        <h3>Agent</h3>
        {state.agentBusy ? <span className="agent-pill"><Bot size={14} />{t('Agent 正在操作', 'An agent is working')}</span> : null}
        <AgentControl state={state} />
      </section>

      {error ? <p className="notice error" onClick={() => setError('')}>{error}</p> : null}
      <button className="button small assist-external" data-fx="external" disabled={!url} onClick={() => desktop.command('external')}><ExternalLink size={14} />{t('用系统浏览器打开', 'Open in your browser')}</button>
    </aside>
  );
}

// Under this width of page and helper together, the open helper would leave the page less than about 300 px.
const TIGHT_BODY = 540;
// How long the still of the page stays after a slide, under the page, while the page draws itself at its new size.
const STILL_KEEP_MS = 200;
// A page is always fitted to its frame (desktop/browser.cjs: zoom = width / 1280, between 0.25 and 1), so the page
// at any width the frame passes through looks like the still, scaled: shown that way, nothing jumps when the real
// page comes back. Under 1280 px that is the frame's own width; above 1280 at both ends the still is not scaled and
// is cut by the frame.
const PAGE_WIDTH = 1280;
const fitted = width => Math.min(PAGE_WIDTH, Math.max(PAGE_WIDTH / 4, width));
const stillWidth = width => `calc(clamp(${PAGE_WIDTH / 4}px, 100%, ${PAGE_WIDTH}px) * ${(width / fitted(width)).toFixed(4)})`;
// How long the page may wait after a slide for the frame to keep one width (the helper folding, see below).
const SETTLE_MS = 300;

export function BrowserView({ state, covered, folded = false, boot, dataVersion, openItem, docked = false, canSide = false, onDock = null, onClose, closeAsked = 0, sliding = false }) {
  const { t } = useI18n();
  const frame = useRef(null);
  const address = useRef(null);
  const [typed, setTyped] = useState(null);
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState(() => read('dayjob-browser-assist', 'open') === 'collapsed');
  // With little room (a small window, or the chat open beside the browser) the helper folds by itself, so the
  // page keeps most of the width; opening it by hand holds until there is room again.
  const body = useRef(null);
  const [tight, setTight] = useState(false);
  const [held, setHeld] = useState(false);
  // The fold is decided in the commit that lays the body out (a layout effect: React lays it out again before
  // anything is painted, and the page is told only the place it ends with), not a tick later from the observer, or
  // the page would be told one place with the helper as it stood and then another: on coming to the browser page,
  // and when the chat opening inside the window takes the body across TIGHT_BODY. A folded pane (put away, or too
  // small to measure) says nothing about the room the page will have, so it leaves the fold as it is. The observer
  // still follows what changes without a commit (the window resized, the chat's slide).
  const fold = useRef(() => {});
  fold.current = () => {
    const node = body.current;
    if (!node || folded) return;
    const width = node.getBoundingClientRect().width;
    if (width < 40) return;
    const next = width < TIGHT_BODY;
    setTight(next);
    if (!next) setHeld(false);
  };
  useLayoutEffect(() => fold.current());
  useEffect(() => {
    const node = body.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => fold.current());
    observer.observe(node);
    return () => observer.disconnect();
  }, [Boolean(state)]);
  // The browser is a fixed part of the window: it does not slide in. (closing: put away, which only a browser that
  // can be closed is; the page itself is a native view, so it waits until the slide is done.)
  const [arriving, setArriving] = useState(false);
  const [closing, setClosing] = useState(false);
  // A short word once a password went into the vault, where the question was.
  const [kept, setKept] = useState('');
  useEffect(() => {
    if (!kept) return undefined;
    const timer = setTimeout(() => setKept(''), 2200);
    return () => clearTimeout(timer);
  }, [kept]);
  useEffect(() => {
    if (!arriving) return undefined;
    const timer = setTimeout(() => setArriving(false), Q * 1.5);
    return () => clearTimeout(timer);
  }, [arriving]);
  // Tabs opened after the browser appeared slide out of the ＋.
  const seenTabs = useRef(null);
  if (state && !seenTabs.current) seenTabs.current = new Set(state.tabs.map(tab => tab.id));
  useEffect(() => {
    const fresh = (state?.tabs || []).map(tab => tab.id).filter(id => !seenTabs.current?.has(id));
    if (!fresh.length) return undefined;
    const timer = setTimeout(() => fresh.forEach(id => seenTabs.current.add(id)), Q * 2);
    return () => clearTimeout(timer);
  });
  const active = state?.tabs.find(tab => tab.id === state.activeId) || null;
  const shownUrl = active && active.url !== 'about:blank' ? active.url : '';

  // The page is a native view that Dayjob places over this box.
  const last = useRef('');
  const holding = useRef(false);
  const sync = useRef(() => {});
  sync.current = () => {
    const node = frame.current;
    if (!node || !desktop || holding.current) return;
    const rect = node.getBoundingClientRect();
    // While another page has its place the browser is not shown, but it is still there: Dayjob is told
    // so ("tucked"), and does not wait for the page to come up each time Claude does something in it.
    const next = folded ? { tucked: true }
      : covered || arriving || closing || !active || rect.width < 40 || rect.height < 40 ? null
        : { x: rect.left, y: rect.top, width: rect.width, height: rect.height, ...(docked ? { edge: true } : {}) };
    const key = JSON.stringify(next);
    if (key === last.current) return;
    last.current = key;
    desktop.setBounds(next).catch(() => {});
  };
  // Only the place the page ends up with goes to the native view: one commit can lead straight into another (an
  // effect above this one sets state, as the chat's room does when it opens or closes), and the place laid out in
  // between, never painted, would still resize the page and change its zoom. So the place is read once the work of
  // this moment is done.
  const queued = useRef(false);
  const soon = useRef(() => {
    if (queued.current) return;
    queued.current = true;
    queueMicrotask(() => { queued.current = false; sync.current(); });
  });
  useLayoutEffect(() => soon.current());
  // 助手在窗口里展开: while the chat slides in or out inside the window, the page keeps its place and is told the
  // new one once, at the end (desktop/browser.cjs still). Meanwhile a still of it stands in its place here, cut by
  // the frame as it narrows, never stretched; it stays a moment after, under the page, until the page has drawn.
  const [still, setStill] = useState(null);
  const slides = useRef(0);
  useLayoutEffect(() => {
    const shown = last.current && last.current !== 'null' && !last.current.includes('tucked');
    if (!sliding || !shown || !desktop?.still) return undefined;
    const slide = slides.current += 1;
    holding.current = true;
    let live = true;
    desktop.still().then(shot => {
      if (live && shot?.url) setStill(shot);
      // The slide was over before the still came: the page is told its place again, which shows it.
      else if (!live && shot && slide === slides.current && !holding.current) { last.current = ''; soon.current(); }
    }).catch(() => {});
    return () => {
      live = false;
      // The slide is over, but what it changed may still move the frame once more: the helper beside the page folds
      // or unfolds when the room crosses TIGHT_BODY, a render after the one that ended the slide (on a small
      // screen). The page is told its place once the frame has kept one width for two frames (at most SETTLE_MS),
      // while the still is there. A new slide meanwhile takes over.
      let width = -1;
      let steady = 0;
      const begun = Date.now();
      const look = () => {
        if (slide !== slides.current) return;
        const now = frame.current ? frame.current.getBoundingClientRect().width : 0;
        steady = now === width ? steady + 1 : 0;
        width = now;
        if (steady < 2 && Date.now() - begun < SETTLE_MS) { setTimeout(look, 16); return; }
        holding.current = false;
        last.current = '';
        soon.current();
        setTimeout(() => setStill(null), STILL_KEEP_MS);
      };
      look();
    };
  }, [sliding]);
  useEffect(() => {
    const update = () => soon.current();
    const observer = new ResizeObserver(update);
    if (frame.current) observer.observe(frame.current);
    window.addEventListener('resize', update);
    const stopFocus = desktop?.onFocusAddress(() => address.current?.select());
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      stopFocus?.();
      last.current = '';
      desktop?.setBounds(null).catch(() => {});
    };
  }, []);

  // (In the person's words: the tool's name in a refusal is for the assistant.)
  const command = (name, id) => desktop.command(name, id).catch(failure => setError(serverText(bridgeMessage(failure)).replace(/ \(dayjob_browser_tabs\)/, '')));
  // 标签页分组: the strip in its order, a group's tabs gathered under its chip where its first tab stands. A group is
  // folded unless the user unfolded it or the tab on show is in it.
  const [unfoldedIds, setUnfolded] = useState(() => new Set());
  const [closingGroup, setClosingGroup] = useState('');
  const chat = useAssistant();
  // A scheduled application can start while the assistant pane is closed.
  const owner = active?.conversation;
  useEffect(() => { if (owner && !owner.startsWith('mcp-')) void assistant.refresh(); }, [owner]);
  const conversationButton = id => {
    const place = conversationPlace(id, chat);
    if (!place) return null;
    const open = () => {
      assistant.setOpen(true);
      if (place === 'run') void assistant.openRun(id);
      if (place === 'kept') void assistant.openKept(id);
      if (place === 'check') void assistant.openCheck(id);
    };
    const label = t('打开对话', 'Open conversation');
    return <button type="button" className="icon-button" title={label} aria-label={label} data-conversation={id} onClick={open}><MessageSquare size={14} /></button>;
  };
  const kinds = {
    schedule: [Layers, t('定时投递', 'Scheduled applications')], application: [BriefcaseBusiness, t('申请', 'Application')],
    conversation: [MessageSquare, t('对话', 'Conversation')], task: [Hourglass, t('定时任务', 'Scheduled task')],
    check: [CircleCheck, t('状态检查', 'Status check')], external: [Bot, t('外部 agent', 'External agent')],
  };
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const groupsById = new Map((state?.groups || []).map(group => [group.id, group]));
  const activeGroup = (state?.tabs || []).find(tab => tab.id === state?.activeId)?.group || '';
  const unfolded = new Set([...unfoldedIds, ...(activeGroup ? [activeGroup] : [])]);
  const foldGroup = id => setUnfolded(open => { const next = new Set(open); if (next.has(id) || id === activeGroup) next.delete(id); else next.add(id); return next; });
  // From the 定时 page: the browser on a run's group.
  useGroove('browser-group', ({ id }) => { if (id) setUnfolded(open => new Set([...open, id])); });
  const stripItems = [];
  for (const tab of state?.tabs || []) {
    const group = tab.group ? groupsById.get(tab.group) : null;
    if (!group) { stripItems.push({ tab }); continue; }
    const there = stripItems.find(item => item.group?.id === group.id);
    if (there) there.tabs.push(tab);
    else {
      const [Icon, label] = kinds[group.kind] || kinds.conversation;
      stripItems.push({ group, tabs: [tab], Icon, label, caption: groupLabel(group, now, label) });
    }
  }
  const tabItem = tab => (
    <div key={tab.id} className={`browser-tab${tab.id === state.activeId ? ' active' : ''}${seenTabs.current?.has(tab.id) ? '' : ' fresh'}${tab.stuck ? ' stuck' : ''}${tab.asleep ? ' asleep' : ''}`}
      title={tab.stuck ? `${t('这个网页没有响应', 'This page does not answer')} · ${tab.url}` : tab.asleep ? `${t('休眠中，点一下唤醒', 'Asleep; click to wake it')} · ${tab.url}` : tab.url}>
      <button className="browser-tab-main" onClick={() => command('switch', tab.id)}>
        {/* 页面不应答: a page that did not answer Dayjob in its time, until it answers again. 标签页分组: one asleep. */}
        {tab.stuck ? <Hourglass size={13} className="tab-stuck" aria-label={t('没有响应', 'Not answering')} />
          : tab.asleep ? <Moon size={13} className="tab-asleep" aria-label={t('休眠中', 'Asleep')} />
            : tab.loading ? <LoaderCircle size={13} className="spin" /> : tab.favicon ? <RemoteImage src={tab.favicon} priority={tab.id === state.activeId} fallback={<Globe size={13} />} /> : <Globe size={13} />}
        <span>{tab.title || hostOf(tab.url) || t('新标签页', 'New tab')}</span>
      </button>
      <button className="browser-tab-close" title={t('关闭标签页', 'Close tab')} onClick={event => leave(event.currentTarget.closest('.browser-tab'), 'narrow', () => command('close', tab.id))}><X size={12} /></button>
    </div>
  );
  function go(event) {
    event.preventDefault();
    const url = addressUrl(typed ?? shownUrl);
    if (!url) return;
    setTyped(null);
    address.current?.blur();
    desktop.go(url).catch(() => setError(t('这个地址打不开。', 'That address cannot be opened.')));
  }
  // 关闭浏览器: with pages open, closing asks first. 确定 closes every tab; 取消 keeps them, also for the next
  // time Dayjob starts. Either way the browser is put away. With nothing open there is nothing to ask. Where the
  // browser is a fixed part of the window (no onClose), the same button and question close its tabs only.
  const section = useRef(null);
  const [asking, setAsking] = useState(false);
  const pages = (state?.tabs || []).filter(tab => tab.url && tab.url !== 'about:blank').length;
  const putAway = () => {
    setAsking(false);
    if (!onClose) return;
    setClosing(true);
    leave(section.current, 'right', onClose);
  };
  const close = () => {
    if (!pages) { putAway(); return; }
    setAsking(now => !now);
  };
  const closeAll = async () => {
    try { await desktop.command('closeAll'); } catch (failure) { setError(bridgeMessage(failure)); setAsking(false); return; }
    putAway();
  };
  // The sidebar's browser key closes the same way.
  const asked = useRef(closeAsked);
  useEffect(() => {
    if (closeAsked === asked.current) return;
    asked.current = closeAsked;
    close();
  }, [closeAsked]);
  function collapse(value) {
    // While it is folded for want of room, opening it is for now only: the saved choice stays.
    if (tight) { setHeld(!value); return; }
    setCollapsed(value);
    keep('dayjob-browser-assist', value ? 'collapsed' : 'open');
  }

  if (!state) return <div className="browser-page"><div className="detail-empty"><BeatLoader /></div></div>;
  return (
    <section ref={section} className={`browser-page${arriving ? ' arriving' : ''}`}>
      <div className="browser-tabs">
        <div className="browser-tab-list">
          {orderedStrip(stripItems).map(item => (item.group ? (
            <div key={`group-${item.group.id}`} className={`browser-group${unfolded.has(item.group.id) ? ' open' : ''}${item.group.working ? ' working' : ''}`} data-group={item.group.id}>
              {/* 标签页分组: one chip per 定时投递 run; a click unfolds its tabs in place. */}
              <button className="browser-group-chip" aria-expanded={unfolded.has(item.group.id)} onClick={() => foldGroup(item.group.id)}
                title={item.group.working ? t(`${item.caption.text} · ${item.label}还在进行`, `${item.caption.text} · ${item.label} in progress`) : item.caption.text}>
                {item.group.working ? <LoaderCircle size={13} className="spin" /> : <item.Icon size={13} />}
                <time>{item.caption.time} ·</time><span>{item.caption.name}</span>
                <em>{item.group.count}</em>
              </button>
              {conversationButton(item.group.conversationId)}
              {closingGroup === item.group.id ? (
                <span className="browser-group-ask">
                  <span>{item.group.working ? t(`${item.label}还在进行，关闭会打断它。关闭这 ${item.group.count} 个？`, `Closing will interrupt ${item.label}. Close these ${item.group.count}?`) : t(`关闭这 ${item.group.count} 个？`, `Close these ${item.group.count}?`)}</span>
                  <button className="link-button" onClick={() => { setClosingGroup(''); command('closeGroup', item.group.id); }}>{t('关闭整组', 'Close the group')}</button>
                  <button className="link-button" onClick={() => setClosingGroup('')}>{t('取消', 'Cancel')}</button>
                </span>
              ) : <button className="browser-tab-close" title={t('关闭整组', 'Close the group')} onClick={() => setClosingGroup(item.group.id)}><X size={12} /></button>}
              {unfolded.has(item.group.id) ? item.tabs.map(tabItem) : null}
            </div>
          ) : tabItem(item.tab)))}
          <button className="icon-button" data-fx="pop" title={t('新标签页', 'New tab')} onClick={() => command('new')}><Plus size={15} /></button>
        </div>
        <div className="browser-window">
          {state.agentBusy ? <span className="agent-pill" title={t('Agent 正在操作', 'An agent is working')}><Bot size={14} /></span> : null}
          {/* 切出: the browser is a page of its own until the user puts it at the side, beside the page; 收回 takes it back. */}
          {onDock && docked ? <button className="icon-button" data-fx="pop" data-dock="page" title={t('收回：浏览器回到自己的页面，占满整页', 'Take it back: the browser is a page of its own again')} aria-label={t('收回', 'Take back')} onClick={() => onDock(false)}><Maximize2 size={15} /></button> : null}
          {onDock && !docked && canSide ? <button className="icon-button" data-fx="pop" data-dock="side" title={t('切出：把浏览器放到右侧，和页面并排', 'Put the browser at the right, beside the page')} aria-label={t('切出', 'Put at the side')} onClick={() => onDock(true)}><PanelRightOpen size={16} /></button> : null}
          {onClose || pages ? <button className="icon-button" title={onClose ? t('关闭浏览器', 'Close the browser') : t('关闭全部标签页', 'Close all tabs')} aria-expanded={asking} onClick={close}><X size={16} /></button> : null}
        </div>
      </div>
      <form className="browser-bar" onSubmit={go}>
        <button type="button" className="icon-button" data-fx="back" title={t('后退', 'Back')} disabled={!active?.canGoBack} onClick={() => command('back')}><ArrowLeft size={16} /></button>
        <button type="button" className="icon-button" data-fx="forward" title={t('前进', 'Forward')} disabled={!active?.canGoForward} onClick={() => command('forward')}><ArrowRight size={16} /></button>
        {active?.loading
          ? <button type="button" className="icon-button" data-fx="stop" title={t('停止', 'Stop')} onClick={() => command('stop')}><Square size={13} /></button>
          : <button type="button" className="icon-button" data-fx="refresh" title={t('刷新', 'Reload')} disabled={!active} onClick={() => command('reload')}><RotateCw size={15} /></button>}
        <input ref={address} className="browser-address" value={typed ?? shownUrl} spellCheck={false} placeholder={t('输入网址或搜索', 'Enter an address or search')}
          onChange={event => setTyped(event.target.value)} onBlur={() => setTyped(null)} onFocus={event => event.target.select()} />
        {conversationButton(active?.conversation)}
      </form>
      {asking ? (
        <div className="browser-offer browser-close-ask" role="alertdialog" aria-live="polite">
          <X size={18} />
          <p>{onClose ? t(`关闭浏览器？确定会关掉打开的 ${pages} 个标签页；取消则保留它们，下次打开浏览器时还在，重启 Dayjob 也在。`,
            `Close the browser? OK closes the ${pages} open ${pages === 1 ? 'tab' : 'tabs'}. Cancel keeps ${pages === 1 ? 'it' : 'them'}: ${pages === 1 ? 'it is' : 'they are'} here when you open the browser again, also after Dayjob restarts.`)
            : t(`关闭全部 ${pages} 个标签页？`, `Close all ${pages} ${pages === 1 ? 'tab' : 'tabs'}?`)}
            {state.agentBusy ? t(' 助手正在这些页面里操作，关掉会打断它。', ' The assistant is working in these pages; closing them stops it.') : ''}</p>
          <div className="form-actions">
            <button type="button" className="button" onClick={putAway}>{t('取消，保留标签页', 'Cancel, keep the tabs')}</button>
            <button type="button" className="button primary" data-fx="pop" onClick={closeAll}>{t('确定，全部关闭', 'OK, close them all')}</button>
          </div>
        </div>
      ) : null}
      {state.approval ? <Approval key={state.approval.id} approval={state.approval} elsewhere={Boolean(state.approval.tabId && state.approval.tabId !== state.activeId)} /> : null}
      {state.applied && !state.approval ? <AppliedStrip key={state.applied.id} applied={state.applied} openItem={openItem} /> : null}
      {state.login?.offer ? <SaveOffer key={`${state.login.offer.site}\n${state.login.offer.username}`} offer={state.login.offer} locked={state.login.closed} onKept={setKept} />
        : kept ? <p className="browser-kept" role="status"><CircleCheck size={17} />{t(`已把 ${kept} 的密码存进密码箱。`, `Saved the password for ${kept} in the vault.`)}</p>
        : <LoginStrip login={state.login} autoLogin={state.autoLogin} />}
      {error ? <p className="notice error browser-notice" onClick={() => setError('')}>{error}</p> : null}
      <div className="browser-body" ref={body}>
        <div className="browser-frame" ref={frame}>
          {still ? <div className="browser-still" aria-hidden="true"><img src={still.url} alt="" style={{ width: stillWidth(still.width) }} /></div> : null}
          {!active ? (
            <div className="browser-start">
              <Globe size={30} />
              <h2>{t('Dayjob 浏览器', 'Dayjob browser')}</h2>
              <p className="hint">{t('在这里登录 LinkedIn、Indeed 或公司招聘网站，登录状态只保存在这台电脑上。看到合适的岗位，在右边点“加入 Dayjob”就能收藏、打分和追踪；打开申请表后点“自动填写”。',
                'Sign in to LinkedIn, Indeed or company career sites here; the sign-ins stay on this computer. When you find a good job, click “Add to Dayjob” on the right to save, score and track it; on an application form, click “Autofill”.')}</p>
              <p className="hint">{t('连接 agent 后，它也能在这里打开和阅读网页、帮你填写申请表。需要提交或发送时，会先在这里请你确认；密码始终由你自己来，简历由 Dayjob 附上，agent 拿不到文件。',
                'With an agent connected, it can open and read pages here and help fill in applications. Before anything is submitted or sent, it asks you here first; passwords are always left to you, and the resume is attached by Dayjob, so the agent never gets the file.')}</p>
              <div className="browser-links">{START.map(link => <button key={link.url} className="button" data-fx="open" onClick={() => desktop.open(link.url)}>{link.name}</button>)}</div>
            </div>
          ) : null}
        </div>
        <Assistant state={state} active={active} boot={boot} dataVersion={dataVersion} openItem={openItem} collapsed={tight ? !held : collapsed} onCollapse={collapse} />
      </div>
    </section>
  );
}
