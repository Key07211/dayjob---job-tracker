import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, MailCheck, Unplug } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { Select } from '../groove/Picker.jsx';

const names = {
  claude: ['Claude Code 的 Gmail 连接器', 'Gmail through Claude Code'],
  gmail: ['Gmail 直连', 'Gmail direct'],
  outlook: ['Outlook / Microsoft 365', 'Outlook / Microsoft 365'],
  off: ['停止读信', 'Mail off'],
};
const errors = {
  storage: ['系统安全存储不可用，无法保存邮箱授权。', 'Secure storage is unavailable. Dayjob cannot save access.'],
  config: ['请核对桌面应用的客户端 ID、密钥和回调地址。', 'Check the desktop client ID, secret and redirect URI.'],
  login: ['登录已失效，请重新连接。', 'Access expired. Reconnect your mailbox.'],
  permission: [
    '没有获得所需的只读授权，请检查应用权限。',
    'Check the application permissions. Read-only access was not granted.',
  ],
  cancelled: ['已取消授权。', 'Authorization cancelled.'],
  timeout: ['登录超时，请重新连接。', 'Sign-in timed out. Try connecting again.'],
  listener: [
    '无法打开浏览器或接收登录结果，请重试。',
    'Could not open the browser or receive the sign-in result. Try again.',
  ],
  service: ['连接失败，请检查网络或重新授权。', 'Connection failed. Check the network or reconnect.'],
};

export function MailboxSettings() {
  const { t } = useI18n();
  const control = globalThis.window?.dayjobDesktop?.mailboxSettings;
  const [info, setInfo] = useState(null);
  const [choice, setChoice] = useState('');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const selected = choice || info?.source || 'off';
  const direct = selected === 'gmail' || selected === 'outlook';
  const current = selected === info?.source;
  const pending = waiting || info?.pending;

  useEffect(() => {
    if (!control) return;
    let live = true,
      timer;
    const poll = async () => {
      const id = request.current;
      try {
        const state = await control({ action: 'state' });
        if (!live || id !== request.current) return;
        setInfo(state);
        setError(state.error || '');
        if (state.pending) timer = setTimeout(poll, 900);
      } catch {
        if (live) setError('service');
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [control]);

  if (!control) return null;
  const reset = key => {
    setChoice(key);
    setClientId('');
    setSecret('');
    setError('');
  };
  const change = async action => {
    const id = ++request.current;
    setError('');
    setWaiting(true);
    const input =
      action === 'connect'
        ? {
            action,
            source: selected,
            clientId: clientId.trim(),
            ...(selected === 'gmail' ? { clientSecret: secret.trim() } : {}),
          }
        : { action };
    setSecret('');
    try {
      const state = await control(input);
      if (id !== request.current) return;
      setInfo({ ...state, pending: action !== 'cancel' && state.pending });
      if (state.error) setError(state.error);
      else if (action !== 'cancel') reset('');
    } catch {
      if (id === request.current) setError('service');
    } finally {
      if (id === request.current) setWaiting(false);
    }
  };
  const google = selected === 'gmail';
  const configure = direct && (!current || !info?.connected || choice);
  return (
    <section className="mailbox-settings" data-mailbox="">
      <div className="option-row">
        <h3 className="choice-title">
          <MailCheck size={16} />
          {t('只读邮箱', 'Read-only mailbox')}
        </h3>
        <small role="status">
          {info
            ? t('当前使用', 'Current source') +
              ' · ' +
              t(...names[info.source]) +
              (info.source === 'gmail' || info.source === 'outlook'
                ? info.connected
                  ? t(' · 已连接', ' · Connected')
                  : t(' · 需重新授权', ' · Reconnect')
                : '')
            : t('正在检测连接…', 'Checking connection…')}
        </small>
      </div>
      <div className="mailbox-controls">
        <Select
          value={selected}
          disabled={pending || !info}
          aria-label={t('邮箱连接方式', 'Mailbox connection')}
          onChange={event => reset(event.target.value)}
        >
          {Object.entries(names).map(([id, label]) => (
            <option key={id} value={id}>
              {t(...label)}
            </option>
          ))}
        </Select>
        {pending ? (
          <button type="button" className="button" onClick={() => change('cancel')}>
            {t('取消连接', 'Cancel connection')}
          </button>
        ) : info && !direct && !current ? (
          <button type="button" className="button" onClick={() => change(selected === 'off' ? 'disconnect' : 'legacy')}>
            {selected === 'off'
              ? t('断开并停止读信', 'Disconnect and stop reading')
              : t('切换到 Claude Code', 'Switch to Claude Code')}
          </button>
        ) : direct && current && info.connected && !choice ? (
          <button type="button" className="button" onClick={() => reset(selected)}>
            {t('重新连接', 'Reconnect')}
          </button>
        ) : null}
        {!pending && current && info?.connected ? (
          <button type="button" className="link" onClick={() => change('disconnect')}>
            <Unplug size={14} />
            {t('断开当前邮箱', 'Disconnect mailbox')}
          </button>
        ) : null}
      </div>
      {configure ? (
        <>
          <p>
            {google
              ? t('创建 Google 桌面 OAuth 客户端并启用 Gmail API。', 'Enable Gmail API and create a desktop OAuth client.')
              : t(
                  '在 Microsoft 注册桌面应用，回调地址填 http://localhost。',
                  'Register a Microsoft desktop app with http://localhost as the redirect URI.'
                )}{' '}
            <a
              className="link"
              href={
                google
                  ? 'https://console.cloud.google.com/auth/clients'
                  : 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'
              }
              target="_blank"
              rel="noreferrer"
            >
              {t('打开注册页', 'App registration')} <ArrowUpRight size={13} />
            </a>
          </p>
          <div className="form-grid">
            <label>
              {t('应用客户端 ID', 'Application client ID')}
              <input
                value={clientId}
                maxLength={256}
                autoComplete="off"
                spellCheck={false}
                disabled={pending}
                placeholder={google ? '…apps.googleusercontent.com' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}
                onChange={event => setClientId(event.target.value)}
              />
            </label>
            {google ? (
              <label>
                {t('Google 客户端密钥（如需）', 'Google client secret (if required)')}
                <input
                  value={secret}
                  type="password"
                  maxLength={512}
                  autoComplete="new-password"
                  disabled={pending}
                  onChange={event => setSecret(event.target.value)}
                />
              </label>
            ) : null}
          </div>
          <p>
            {t(
              '授权后 Dayjob 可只读访问此邮箱。验证码和链接在本机处理，助手只收到结果。状态检查只分享匹配的申请编号、进展和日期。',
              'This grants read-only mailbox access. Codes and links are handled locally. The assistant sees the outcome. Status checks share only matched application IDs, events and dates.'
            )}
          </p>
          {!pending ? (
            <div className="option-row">
              <button
                type="button"
                className="button primary"
                disabled={!clientId.trim() || !info?.canConnect}
                onClick={() => change('connect')}
              >
                {t('在浏览器中授权', 'Authorize in browser')}
              </button>
              <button type="button" className="link" onClick={() => reset('')}>
                {t('返回', 'Back')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {pending ? (
        <p role="status">{t('请在系统浏览器中完成授权。', 'Finish authorization in your system browser.')}</p>
      ) : null}
      {error || (direct && info && !info.canConnect) ? (
        <p role="alert" className="notice error">
          {t(...(errors[error || 'storage'] || errors.service))}
        </p>
      ) : null}
      <p>
        {selected === 'claude'
          ? t(
              '此方式由 Claude Code 的 Gmail 连接器读信，可能使用 Claude 额度。',
              'Claude Code reads Gmail through its connector and may use your allowance.'
            )
          : t(
              '切换连接会替换本机的旧授权。断开后停止读信，不会自动切换到其他邮箱。',
              'Switching replaces the local connection. Disconnecting stops mail access without switching accounts.'
            )}
      </p>
    </section>
  );
}
