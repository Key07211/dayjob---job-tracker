import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { ActionRow, Lamp, Row } from '../settings/controls.jsx';
import { MAIL_NAMES, canConnect, mailService, mailState, readMail } from './agent-mail.js';

// The mailbox as the assistant in use has it. One click opens that agent's own connect page in the user's browser;
// coming back to Dayjob looks again. Another assistant chosen: this row is about that one.
export function AgentMail({ engine, active = true }) {
  const { t } = useI18n();
  const [mail, setMail] = useState(null);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);
  const look = async fresh => {
    const mine = ++turn.current;
    try {
      const next = await readMail(fresh);
      if (mine !== turn.current) return;
      setMail(next);
      setFailed(false);
    } catch { if (mine === turn.current) setFailed(true); }
  };
  useEffect(() => {
    if (!active) return undefined;
    setMail(before => (before?.engine === engine ? before : null));
    void look(false);
    const back = () => { void look(true); };
    window.addEventListener('focus', back);
    return () => { turn.current += 1; window.removeEventListener('focus', back); };
  }, [engine, active]);

  const shown = failed && !mail ? { off: true, text: t('没有查到', 'Could not check') } : mailState(mail, t);
  const again = failed || mail?.state === 'failed' || mail?.state === 'unavailable';
  return (
    <>
      <Row label={mailService(mail) || t('当前助手', 'Assistant')} role="status" data-agent-mail={failed ? 'failed' : mail?.state || ''}>
        <Lamp on={shown.on} off={shown.off}>{shown.text}</Lamp>
      </Row>
      {canConnect(mail) ? mail.connect.map(item => (
        <ActionRow key={item.id} icon={ArrowUpRight} data-mail-connect={item.id} onClick={() => window.open(item.url, '_blank', 'noreferrer')}>
          {t(`连接 ${MAIL_NAMES[item.id]}`, `Connect ${MAIL_NAMES[item.id]}`)}
        </ActionRow>
      )) : null}
      {again ? <ActionRow icon={RefreshCw} onClick={() => look(true)}>{t('重新检查', 'Check again')}</ActionRow> : null}
    </>
  );
}
