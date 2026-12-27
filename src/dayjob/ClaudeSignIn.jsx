import { pollAfter } from '../requests/read-queue.js';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CheckCircle2, Copy, KeyRound, LoaderCircle, RefreshCw, TerminalSquare } from 'lucide-react';
import { api } from '../api.js';
import { serverText } from './server-text.js';
import { useI18n } from '../i18n.jsx';

// Claude Code 登录过期: a popup in the window when Dayjob finds Claude Code signed out (status.claude, from
// server/claude-sign-in.mjs), with one button that opens a terminal on `claude auth login` (desktop/claude-login.cjs).
// 稍后 puts it away until the user's own next try fails or Dayjob starts again; background runs do not bring it back.
// The same button stands on the Settings → AI → Accounts & spending status line, on the assistant's signed-out error and on the notification.

const listeners = new Set();
let shared = { asked: 0, launch: null, busy: false, error: '' };
const set = next => { shared = { ...shared, ...next }; for (const listener of listeners) listener(); };
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
const read = () => shared;

// The popup, now, whatever 稍后 said (the notification's click and the buttons elsewhere ask for it).
export function askClaudeSignIn() { set({ asked: Date.now() }); }

// 去终端登录: the desktop app opens the terminal and starts waiting for the sign-in. Without the desktop app (npm start)
// the popup says the command to run.
export async function startClaudeSignIn() {
  set({ asked: Date.now(), busy: true, error: '' });
  try {
    const desktop = window.dayjobDesktop;
    const launch = desktop?.claudeSignIn ? await desktop.claudeSignIn() : { launched: false, copy: 'claude auth login' };
    set({ launch: { ...launch, at: Date.now() } });
  } catch (failure) { set({ error: serverText((failure.message || String(failure)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')) }); }
  finally { set({ busy: false }); }
}

export function ClaudeSignInButton({ className = 'button primary', label }) {
  const { t } = useI18n();
  const { busy } = useSyncExternalStore(subscribe, read, read);
  return (
    <button type="button" className={className} disabled={busy} data-claude-sign-in onClick={() => { void startClaudeSignIn(); }}>
      <TerminalSquare size={15} />{label || t('去终端登录', 'Sign in in a terminal')}
    </button>
  );
}

export function ClaudeSignIn({ claude, onChanged }) {
  const { t } = useI18n();
  const state = useSyncExternalStore(subscribe, read);
  const [later, setLater] = useState(0);
  const [live, setLive] = useState(null);
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const wasOut = useRef(false);
  const now = live || claude || {};
  const out = Boolean(now.signedOut);

  // The notification's click asks for the popup, from the desktop app.
  useEffect(() => window.dayjobDesktop?.onClaudeSignInAsk?.(() => askClaudeSignIn()), []);
  // The window shown again: how it stands now, not at the last look.
  useEffect(() => {
    const look = async () => { try { setLive(await api('/api/claude')); } catch { /* the next look retries */ } };
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);
  // After the press the state is asked for every few seconds, not at the page's slower beat.
  const waiting = out && (now.phase === 'waiting' || Boolean(state.launch && now.phase !== 'timeout'));
  useEffect(() => {
    if (!waiting) return undefined;
    return pollAfter(async live => {
      const next = await api('/api/claude');
      if (live()) setLive(next);
    }, 3000);
  }, [waiting]);
  useEffect(() => { if (claude) setLive(null); }, [claude]);
  // Signed in again: 已重新登录 for a moment, then the popup goes.
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    if (wasOut.current && !out && (state.launch || state.asked)) {
      setDone(true);
      void changed.current?.();
    }
    wasOut.current = out;
  }, [out, state.launch, state.asked]);
  useEffect(() => {
    if (!done) return undefined;
    const timer = setTimeout(() => { setDone(false); set({ launch: null, asked: 0 }); }, 2500);
    return () => clearTimeout(timer);
  }, [done]);

  const triedAfter = now.userTriedAt && Date.parse(now.userTriedAt) > later;
  // A new spell after 稍后 (signed in, then out again) shows it again too.
  const newSpell = now.since && Date.parse(now.since) > later;
  const show = done || (out && (!later || state.asked > later || triedAfter || newSpell));
  if (!show) return null;
  async function recheck() {
    setChecking(true);
    try { setLive(await api('/api/claude/check', { method: 'POST', body: {} })); } catch { /* shown as it was */ }
    finally { setChecking(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(state.launch?.copy || 'claude auth login'); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* select it by hand */ }
  }
  const launch = state.launch;
  const timedOut = out && now.phase === 'timeout';
  return (
    <div className="claude-sign-in" role="alertdialog" aria-live="assertive" aria-labelledby="claude-sign-in-title" data-phase={done ? 'done' : timedOut ? 'timeout' : launch ? 'waiting' : 'ask'}>
      {done ? (
        <p className="claude-sign-in-done"><CheckCircle2 size={18} />{t('已重新登录', 'Signed in again')}</p>
      ) : (
        <>
          <h2 id="claude-sign-in-title"><KeyRound size={17} />{t('Claude Code 登录已过期，需要重新登录。', 'Claude Code\'s sign-in has expired. Sign in again.')}</h2>
          {!launch ? <p>{t('点下方按钮打开终端运行 claude auth login，然后在浏览器里完成登录。也可以稍后到“设置 → AI → 账号与花费”登录。', 'The button opens a terminal that runs claude auth login. Finish signing in in the browser, or sign in later under Settings → AI → Accounts & spending.')}</p> : null}
          {launch && !timedOut ? (
            <p className="claude-sign-in-wait"><LoaderCircle size={15} className="spin" />
              {launch.launched ? (launch.typeLogin ? t('在打开的终端里输入 /login，然后在浏览器里完成登录…', 'Type /login in the terminal that opened, then finish signing in in the browser…')
                : t('请在终端和浏览器里完成登录…', 'Finish signing in in the terminal and the browser…'))
                : t('在终端里运行下面这条命令，然后在浏览器里完成登录…', 'Run this command in a terminal, then finish signing in in the browser…')}</p>
          ) : null}
          {timedOut ? <p>{t('还没有检测到登录。完成登录后点“重新检测”。', 'No new sign-in yet. Once you have signed in, press Check again.')}</p> : null}
          {launch && !launch.launched ? (
            <div className="claude-sign-in-copy"><code>{launch.copy}</code>
              <button type="button" className="icon-button" title={t('复制', 'Copy')} onClick={copy}>{copied ? <CheckCircle2 size={15} /> : <Copy size={15} />}</button></div>
          ) : null}
          {state.error ? <p className="claude-sign-in-error">{state.error}</p> : null}
          <div className="claude-sign-in-actions">
            {!launch ? <ClaudeSignInButton /> : null}
            {timedOut ? <button type="button" className="button primary" disabled={checking} onClick={recheck}><RefreshCw size={15} />{t('重新检测', 'Check again')}</button> : null}
            {timedOut && launch?.launched ? <ClaudeSignInButton className="button" label={t('再次打开终端', 'Open the terminal again')} /> : null}
            <button type="button" className="button" onClick={() => { setLater(Date.now()); set({ asked: 0 }); }}>{t('稍后', 'Later')}</button>
          </div>
        </>
      )}
    </div>
  );
}
