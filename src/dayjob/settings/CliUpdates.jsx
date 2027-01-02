import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Copy, TerminalSquare } from 'lucide-react';
import { api } from '../../api.js';
import { pollAfter } from '../../requests/read-queue.js';
import { useI18n } from '../../i18n.jsx';
import { cue } from '../groove/sound.js';
import { serverText } from '../server-text.js';
import { Group, Row, Value } from './controls.jsx';
import { WATCH, byHand, isNewest, progress, versionLine } from './cli-updates.js';

// 命令行更新: the command line tools found on this computer, each with its version. 更新 opens a terminal that runs the
// tool's own update command (built by the desktop app, which gets no more than the tool's id from here).
export function CliUpdates({ active, onUpdated }) {
  const { t } = useI18n();
  const [items, setItems] = useState([]);
  const [runs, setRuns] = useState({});
  const [opening, setOpening] = useState('');
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async id => {
    const next = (await api(`/api/cli-updates${id ? `?id=${id}&refresh=1` : ''}`)).items;
    // One asked about by itself that is not there now is being replaced: it keeps its row until it answers.
    setItems(before => (id ? before.map(item => next.find(found => found.id === item.id) || item) : next));
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    const look = () => { void load().catch(() => {}); };
    look();
    // The newer versions are looked up behind the first answer, so it is asked once more.
    const again = setTimeout(look, 4000);
    window.addEventListener('focus', look);
    return () => { clearTimeout(again); window.removeEventListener('focus', look); };
  }, [active, load]);

  const watched = items.filter(item => progress(item, runs[item.id]) === 'running').map(item => item.id).join();
  useEffect(() => {
    if (!active || !watched) return undefined;
    return pollAfter(async () => { for (const id of watched.split(',')) await load(id).catch(() => {}); }, 5000);
  }, [active, watched, load]);
  const done = items.filter(item => progress(item, runs[item.id]) === 'done').map(item => item.id + item.version).join();
  useEffect(() => { if (done) { cue('success'); onUpdated?.(); } }, [done]);

  async function update(item) {
    const at = Date.now();
    setOpening(item.id);
    setError('');
    try {
      const desktop = window.dayjobDesktop;
      const result = desktop?.updateCli ? await desktop.updateCli(item.id) : { launched: false, copy: item.command };
      setRuns(before => ({ ...before, [item.id]: { ...result, from: item.version, at, until: Date.now() + WATCH } }));
    } catch (failure) { setError(serverText((failure.message || String(failure)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''))); }
    finally { setOpening(''); }
  }
  async function copy(id, text) {
    try { await navigator.clipboard.writeText(text); setCopied(id); setTimeout(() => setCopied(''), 1500); } catch { /* select it by hand */ }
  }

  if (!items.length) return null;
  return (
    <Group id="cli-updates" title={t('命令行更新', 'Command line updates')} as="h2">
      {items.map(item => {
        const run = runs[item.id];
        const step = progress(item, run);
        const command = run?.copy || item.command;
        const sub = <>{versionLine(item, step, t)}{step === 'copy' ? <code>{command}</code> : null}</>;
        return (
          <Row key={item.id} className="cli-update" label={item.name} sub={sub} data-cli={item.id}>
            {isNewest(item, step) ? <Value>{t('已是最新', 'Up to date')}</Value> : step === 'running' ? null : item.command ? <span className="cli-update-do">
              <button type="button" className="icon-button" title={t(`复制命令：${command}`, `Copy the command: ${command}`)} aria-label={t(`复制 ${item.name} 的更新命令`, `Copy the update command for ${item.name}`)} onClick={() => copy(item.id, command)}>
                {copied === item.id ? <CheckCircle2 size={17} /> : <Copy size={17} />}</button>
              <button type="button" className="button small" disabled={item.busy || opening === item.id} title={item.busy ? t('正在使用，用完再更新', 'In use now; update it when it is done') : undefined}
                aria-label={t(`更新 ${item.name}`, `Update ${item.name}`)} onClick={() => update(item)}><TerminalSquare size={15} />{t('更新', 'Update')}</button>
            </span> : <Value>{byHand(item, t)}</Value>}
          </Row>
        );
      })}
      {error ? <p className="notice error">{error}</p> : null}
    </Group>
  );
}
