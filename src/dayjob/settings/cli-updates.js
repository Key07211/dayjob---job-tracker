// 命令行更新: how one CLI's row reads. item: what the service says of it ({ id, name, version, newer, method, command, busy });
// newer is a later version that is out, or ''; current: the installed one is known to be the newest; ended: how the
// last update Dayjob opened a terminal for came out ({ at, code }), once it has.
// run: the press on 更新, if there was one ({ from: the version then, at, launched, copy, until }).

// How long a row looks for the new version after the press.
export const WATCH = 10 * 60e3;

// The row while a press is being followed: 'done' once another version answers, 'same' when there was nothing newer,
// 'failed' when the command said so, 'running' while the terminal may still be at it, 'copy' when no terminal could be
// opened, else ''.
export function progress(item, run, at = Date.now()) {
  if (!run) return '';
  if (item.version && item.version !== run.from) return 'done';
  if (!run.launched) return 'copy';
  const ended = item.ended?.at >= run.at ? item.ended : null;
  if (ended?.code) return 'failed';
  if (ended || item.current) return 'same';
  return at < run.until ? 'running' : '';
}

export function versionLine(item, step, t) {
  if (step === 'done') return t(`已更新到 ${item.version}`, `Updated to ${item.version}`);
  if (step === 'running') return t('正在更新…', 'Updating…');
  if (step === 'failed') return t(`版本 ${item.version || '未知'}，更新没有完成`, `Version ${item.version || 'unknown'}, the update did not finish`);
  if (item.version && item.newer) return t(`版本 ${item.version}，新版本 ${item.newer}`, `Version ${item.version}, ${item.newer} is out`);
  return item.version ? t(`版本 ${item.version}`, `Version ${item.version}`) : t('版本未知', 'Version unknown');
}

// Nothing newer to fetch: the row says so where its button was.
export const isNewest = (item, step) => Boolean(item.version) && (step === 'done' || step === 'same' || (!step && Boolean(item.current)));

// What stands in the place of the button where Dayjob has no command to run.
export const byHand = (item, t) => (item.method === 'desktop' ? t('随桌面版更新', 'Updates with its app') : t('需手动更新', 'Update by hand'));
