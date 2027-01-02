import { api } from '../../api.js';
import { ASSISTANT_NAMES } from '../../../server/jobs/scoring/models.mjs';

// The mailbox of the agent that is the assistant (GET /api/assistant/mail): who reads the mail, whether its own mail
// connection is there, and the page where it is made. Nothing here sees a mail or a code.
export const MAIL_NAMES = { gmail: 'Gmail', outlook: 'Outlook' };
export const mailService = mail => ASSISTANT_NAMES[mail?.service || mail?.engine] || '';
export const readMail = fresh => api(`/api/assistant/mail${fresh ? '?fresh=1' : ''}`);
// Connecting can put these right; the others need another service, or the service itself first.
export const needsConnecting = mail => ['missing', 'needs-auth'].includes(mail?.state);
export const canConnect = mail => needsConnecting(mail) && Boolean(mail.connect?.length);

// state → how the lamp stands and what it says.
export function mailState(mail, t) {
  if (!mail) return { text: t('检查中…', 'Checking…') };
  switch (mail.state) {
    case 'connected': return { on: true, text: mail.account ? t(`${MAIL_NAMES[mail.account]} 已连接`, `${MAIL_NAMES[mail.account]} connected`) : t('已连接', 'Connected') };
    case 'needs-auth': return { off: true, text: t('需要重新连接', 'Reconnect') };
    case 'unsupported': return { off: true, text: t('不支持读邮箱', 'Cannot read mail') };
    case 'unavailable': return { off: true, text: t('服务现在不可用', 'Service not available') };
    case 'failed': return { off: true, text: t('没有连上', 'Did not connect') };
    default: return { off: true, text: t('未连接', 'Not connected') };
  }
}

// Opens the agent's own page for connecting a mailbox, in the user's browser. Returns false when there is none to open.
export async function connectMail() {
  const mail = await readMail();
  if (!canConnect(mail)) return false;
  window.open(mail.connect[0].url, '_blank', 'noreferrer');
  return true;
}
