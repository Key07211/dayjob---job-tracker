import { useState } from 'react';
import { useI18n } from '../i18n.jsx';
import { troubleStamp, troubled } from './source-state.js';

// 今日岗位: the sources that bring nothing just now, and when Dayjob asks them again.
const CLOSED = 'dayjob-source-note';
const recall = () => { try { return localStorage.getItem(CLOSED) || ''; } catch { return ''; } };
const desktop = typeof window !== 'undefined' ? window.dayjobDesktop?.browser : undefined;

export function SourceNotes({ states, searches, setView }) {
  const { t } = useI18n();
  const [closed, setClosed] = useState(recall);
  const list = troubled(states, searches, t);
  const stamp = troubleStamp(list);
  if (!list.length || stamp === closed) return null;
  const close = () => { try { localStorage.setItem(CLOSED, stamp); } catch { /* optional */ } setClosed(stamp); };
  const look = tabId => { desktop.command('switch', tabId).catch(() => {}); setView('browser'); };
  return (
    <div className="notice source-notes" role="status">
      <ul>{list.map(item => (
        <li key={item.id} data-source={item.id}><strong>{item.name}</strong><span>{item.text}</span>
          {item.tabId && desktop ? <button type="button" className="link" onClick={() => look(item.tabId)}>{t('去处理', 'Open')}</button> : null}</li>
      ))}</ul>
      <button type="button" className="link" onClick={close}>{t('知道了', 'OK')}</button>
    </div>
  );
}
