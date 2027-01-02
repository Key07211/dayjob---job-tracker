import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Link2, Unplug, X } from 'lucide-react';
import { AgentMail } from './AgentMail.jsx';
import { useI18n } from '../../i18n.jsx';
import { Select } from '../groove/Picker.jsx';
import { ActionRow, Field, Lamp, Row } from '../settings/controls.jsx';

const names = {
  // The stored name from when only Claude Code could read mail; it means the assistant in use (AgentMail.jsx).
  claude: ['由当前助手读取', 'Through the assistant'],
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

// engine: the assistant's service; active: whether the screen is on show.
export function MailboxSettings({ engine, active = true }) {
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
    <div className="mailbox-settings set-lines" data-mailbox="">
      <Row
        label={t('只读邮箱', 'Read-only mailbox')}
        tip={
          selected === 'claude'
            ? t(
                '当前助手另开一个只能搜索和阅读邮件的小对话，找验证码和验证链接，会用到它的额度。正在投递的对话看不到邮件和验证码。',
                'The assistant in use looks for codes and links in a small separate conversation that can only search and read mail. This uses its allowance. The conversation that applies never sees the mail or the code.'
              )
            : t(
                '授权后 Dayjob 可只读访问此邮箱。验证码和链接在本机处理，助手只收到结果。状态检查只分享匹配的申请编号、进展和日期。切换连接会替换本机的旧授权。断开后停止读信，不会自动切换到其他邮箱。',
                'This grants read-only mailbox access. Codes and links are handled locally. The assistant sees the outcome. Status checks share only matched application IDs, events and dates. Switching replaces the local connection. Disconnecting stops mail access without switching accounts.'
              )
        }
      >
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
      </Row>
      {info?.source === 'claude' && current ? (
        <AgentMail engine={engine} active={active} />
      ) : (
        <Row label={t('当前使用', 'In use')} role="status">
          <Lamp
            on={Boolean(info) && Boolean(info.connected)}
            off={(info?.source === 'gmail' || info?.source === 'outlook') && !info.connected}
          >
            {!info
              ? t('检查中…', 'Checking…')
              : (info.source === 'gmail' || info.source === 'outlook') && !info.connected
                ? t(...names[info.source]) + t(' · 需重新授权', ' · Reconnect')
                : t(...names[info.source])}
          </Lamp>
        </Row>
      )}
      {configure ? (
        <>
          <Field label={t('应用客户端 ID', 'Application client ID')}>
            <input
              value={clientId}
              maxLength={256}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
              placeholder={google ? '…apps.googleusercontent.com' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}
              onChange={event => setClientId(event.target.value)}
            />
          </Field>
          {google ? (
            <Field label={t('Google 客户端密钥（如需）', 'Google client secret (if required)')}>
              <input
                value={secret}
                type="password"
                maxLength={512}
                autoComplete="new-password"
                disabled={pending}
                onChange={event => setSecret(event.target.value)}
              />
            </Field>
          ) : null}
          <p className="set-note">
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
          {!pending ? (
            <ActionRow icon={Link2} disabled={!clientId.trim() || !info?.canConnect} onClick={() => change('connect')}>
              {t('在浏览器中授权', 'Authorize in browser')}
            </ActionRow>
          ) : null}
        </>
      ) : null}
      {pending ? (
        <>
          <p className="set-note" role="status">
            {t('请在系统浏览器中完成授权。', 'Finish authorization in your system browser.')}
          </p>
          <ActionRow icon={X} onClick={() => change('cancel')}>
            {t('取消连接', 'Cancel connection')}
          </ActionRow>
        </>
      ) : info && !direct && !current ? (
        <ActionRow icon={selected === 'off' ? Unplug : Link2} onClick={() => change(selected === 'off' ? 'disconnect' : 'legacy')}>
          {selected === 'off'
            ? t('断开并停止读信', 'Disconnect and stop reading')
            : t('改由当前助手读取', 'Let the assistant read it')}
        </ActionRow>
      ) : direct && current && info.connected && !choice ? (
        <ActionRow icon={Link2} onClick={() => reset(selected)}>
          {t('重新连接', 'Reconnect')}
        </ActionRow>
      ) : null}
      {!pending && choice ? (
        <ActionRow icon={X} onClick={() => reset('')}>
          {t('返回', 'Back')}
        </ActionRow>
      ) : null}
      {!pending && current && info?.connected ? (
        <ActionRow className="danger" icon={Unplug} onClick={() => change('disconnect')}>
          {t('断开当前邮箱', 'Disconnect mailbox')}
        </ActionRow>
      ) : null}
      {error || (direct && info && !info.canConnect) ? (
        <p role="alert" className="notice error">
          {t(...(errors[error || 'storage'] || errors.service))}
        </p>
      ) : null}
    </div>
  );
}
