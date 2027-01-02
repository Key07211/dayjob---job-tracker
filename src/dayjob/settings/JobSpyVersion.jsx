import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { api } from '../../api.js';
import { useI18n } from '../../i18n.jsx';
import { recentTime } from '../format.js';
import { serverText } from '../server-text.js';
import { ActionRow, Row, SwitchRow, Value } from './controls.jsx';

// The JobSpy inside Dayjob: which version runs, whether it keeps itself up to date, and the way back.
// status: { version, previousVersion, canRollback, lastCheckedAt, skipped: { version, reason } | null, error }.
export function versionNote(status, t) {
  return [
    status.lastCheckedAt ? t(`上次检查 ${recentTime(status.lastCheckedAt)}`, `Checked ${recentTime(status.lastCheckedAt)}`) : '',
    status.skipped ? t(`没用 ${status.skipped.version}：${serverText(status.skipped.reason)}`, `${status.skipped.version} not used: ${status.skipped.reason}`) : '',
    status.error ? serverText(status.error) : '',
  ].filter(Boolean).join(' · ');
}

export function JobSpyVersion({ status, auto, onAuto, onChanged }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function back() {
    setBusy(true);
    setError('');
    try { onChanged(await api('/api/jobspy/rollback', { method: 'POST', body: {} })); } catch (failure) { setError(serverText(failure.message)); } finally { setBusy(false); }
  }
  return (
    <>
      <SwitchRow name="jobspyAutoUpdate" checked={auto} onChange={event => onAuto(event.target.checked)} label={t('自动更新', 'Update by itself')}
        tip={t('每天看一次 JobSpy 有没有新的正式版。新版发布满两天、自检通过才换上；换上后不能用，会自动退回上一版。', 'Looks once a day for a new release of JobSpy. A release is used two days after it came out and only once it passed a check here. If it then does not work, Dayjob goes back to the one before.')} />
      <Row label={t('版本', 'Version')} sub={versionNote(status, t) || undefined}><Value>{status.version || t('未知', 'Unknown')}</Value></Row>
      {status.canRollback && status.previousVersion ? <ActionRow icon={RotateCcw} data-jobspy="back" onClick={back} disabled={busy}>{t(`退回 ${status.previousVersion}`, `Go back to ${status.previousVersion}`)}</ActionRow> : null}
      {error ? <p className="notice error" role="alert">{error}</p> : null}
    </>
  );
}
