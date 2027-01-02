import { useEffect, useState } from 'react';
import { useI18n } from '../i18n.jsx';
import { troubleStamp, troubled } from './source-state.js';

// 每日抓取报告: one file a day, opened by the system. Only the desktop app can open it.
const desktop = typeof window !== 'undefined' ? window.dayjobDesktop : undefined;
export function ReportLink({ report, className = 'link' }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState('');
  if (!report?.day || !desktop?.openSearchReport) return null;
  const open = () => desktop.openSearchReport(report.day).then(result => setFailed(result?.ok ? '' : result?.error || t('打不开', 'It could not be opened')), failure => setFailed(failure.message));
  return <button type="button" className={className} title={failed || undefined} onClick={open}>{failed ? t('报告打不开', 'Could not open the report') : t('打开报告', 'Open the report')}</button>;
}

// 今日岗位: the sources that are not done for today, and when Dayjob goes on with them.
const CLOSED = 'dayjob-source-note';
const recall = () => { try { return localStorage.getItem(CLOSED) || ''; } catch { return ''; } };
const keep = value => { try { if (value) localStorage.setItem(CLOSED, value); else localStorage.removeItem(CLOSED); } catch { /* optional */ } };

export function SourceNotes({ states, searches, report, setView }) {
  const { t } = useI18n();
  const [closed, setClosed] = useState(recall);
  const list = troubled(states, searches, t);
  const stamp = troubleStamp(list);
  // Once every source is done the note is forgotten, so the next time it is shown again.
  const over = Boolean(states) && !list.length;
  useEffect(() => { if (over && closed) { keep(''); setClosed(''); } }, [over, closed]);
  if (!list.length || stamp === closed) return null;
  const look = tabId => { desktop.browser.command('switch', tabId).catch(() => {}); setView('browser'); };
  return (
    <div className="notice source-notes" role="status">
      <ul>{list.map(item => <li key={item.id} data-source={item.id}><strong>{item.name}</strong><span>{item.text}</span>
        {item.tabId !== null && desktop?.browser ? <button type="button" className="link" onClick={() => look(item.tabId)}>{t('去处理', 'Open')}</button> : null}</li>)}</ul>
      <ReportLink report={report} />
      <button type="button" className="link" onClick={() => { keep(stamp); setClosed(stamp); }}>{t('知道了', 'OK')}</button>
    </div>
  );
}
