import { useEffect, useRef, useState } from 'react';
import { Check, Undo2 } from 'lucide-react';
import { api } from '../../api.js';
import { useI18n } from '../../i18n.jsx';
import { ASSISTANT_NAMES, helperChoice, modelInfo } from '../../../server/jobs/scoring/models.mjs';
import { assistant } from '../assistant/store.js';
import { Select } from '../groove/Picker.jsx';
import { desktopReview, reasonText, useControl } from '../application/control.js';
import { modeCopy, modes, wording } from '../application/review-mode.js';
import { tierName } from '../application/tier-names.js';
import { isTierInstalled } from '../application/VinylMotion.jsx';
import { useFlashSaved } from './autosave.js';
import { ActionRow, Group, Row } from './controls.jsx';
import { STRATEGIES, strategyChanges, strategyFor, strategyNow, strategyOf, strategyPatches } from './strategy.js';

const NAMES = { cheapest: ['最便宜', 'Cheapest'], balanced: ['适中', 'Balanced'], accurate: ['准确性最高', 'Most accurate'] };
const DOES = {
  cheapest: ['快速模型做全部工作，只用本地规则核对。', 'The quick model does everything. Local rules check it.'],
  balanced: ['推荐模型做决定，快速模型填表和打分。', 'The recommended model decides. The quick one fills in and scores.'],
  accurate: ['最强模型填写，再复核一遍，推荐模型打分。', 'The most capable model fills in and is checked again. The recommended one scores.'],
};

// A level meter with its needle low, in the middle or high.
function Meter({ at }) {
  const ticks = [-60, -36, -12, 12, 36, 60];
  return (
    <svg viewBox="0 0 64 46" width="64" height="46" aria-hidden="true" className="set-meter">
      {ticks.map(angle => <path key={angle} d="M32 6V11" transform={`rotate(${angle} 32 40)`} className={angle > 30 ? 'hot' : ''} />)}
      <path d="M32 38V12" transform={`rotate(${at} 32 40)`} className="needle" />
      <circle cx="32" cy="40" r="4.5" />
    </svg>
  );
}
const NEEDLE = { cheapest: -48, balanced: 0, accurate: 48 };

export function Strategy({ ai, settings, reload, active }) {
  const { t } = useI18n();
  const flashSaved = useFlashSaved();
  const control = useControl(active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [before, setBefore] = useState(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const desktop = control.data;
  if (!settings || (desktopReview() && !desktop)) return control.failure ? <p className="notice error" role="alert">{reasonText(control.failure, t)}</p> : null;

  const { engine } = settings;
  const local = desktop?.local;
  const services = { engine, scorer: ai.provider, semantic: Boolean(local?.semantic) };
  const now = strategyNow({ ai, settings, desktop });
  const current = strategyOf(now, services);
  const locked = busy || control.working || Boolean(local?.busy);

  // Each part is saved where its own row saves it, so a strategy is only a quicker way to set them.
  async function set(target, keep) {
    const change = strategyChanges(target, now, services);
    if (!Object.keys(change).length) return;
    setBusy(true);
    setError('');
    try {
      const patch = strategyPatches(change, { ai, engine, policy: desktop?.review });
      if (patch.assistant && await assistant.saveSettings(patch.assistant) === false) throw new Error(t('没能保存，请重试。', 'Could not save. Try again.'));
      if (patch.scoring) {
        await api('/api/settings', { method: 'PATCH', body: { ai: patch.scoring } });
        await reload();
      }
      // Its own message says what went wrong there.
      if (patch.desktop.length && !await control.act(patch.desktop)) return;
      if (!live.current) return;
      setBefore(keep ? { engine, scorer: ai.provider, now } : null);
      flashSaved();
    } catch (failure) { if (live.current) setError(failure.message); } finally { if (live.current) setBusy(false); }
  }

  const name = (service, model) => [ASSISTANT_NAMES[service], modelInfo(service, model)?.name || model].filter(Boolean).join(' · ');
  const helper = helperChoice(settings.helper, engine);
  const parts = [
    now.tier ? [t('本地规则', 'Local rules'), now.tier !== 'low' ? t('经历检索', 'experience search') : '', now.tier === 'persistent' ? t('本机大模型', 'local model') : ''] : [],
    now.mode === 'smart' ? [modeCopy(t).smart[0]] : [],
    [name(engine, now.assistant)],
    helper ? [t('跑腿 ', 'helper ') + (modelInfo(helper.engine, helper.model)?.name || ASSISTANT_NAMES[helper.engine])] : [],
    [t('打分 ', 'scoring ') + (modelInfo(ai.provider, ai.model)?.name || ai.model || ASSISTANT_NAMES[ai.provider])],
  ].flat().filter(Boolean);
  // Going back is offered while the services are still the ones the earlier settings belong to.
  const undo = before && before.engine === engine && before.scorer === ai.provider && Object.keys(strategyChanges(before.now, now, services)).length ? before.now : null;

  return (
    <Group title={t('投递策略', 'Application strategy')} className="set-strategy">
      <Row label={current ? t(...NAMES[current]) : t('自选', 'Your own mix')} sub={parts.join(' + ')} className="set-strategy-now" aria-live="polite" />
      <div className="set-inset">
        <div className="set-tiles" role="radiogroup" aria-label={t('投递策略', 'Application strategy')}>
          {STRATEGIES.map(id => (
            <button key={id} type="button" className="set-pick" role="radio" aria-checked={current === id} aria-describedby={`strategy-${id}`} data-strategy={id} disabled={locked}
              onClick={() => set(strategyFor(id, services), true)}>
              <span className="set-pick-box"><Meter at={NEEDLE[id]} /></span>
              <strong>{t(...NAMES[id])}</strong>
              <span className="set-ring">{current === id ? <Check size={16} strokeWidth={3.5} /> : null}</span>
              <span className="dj-hint" role="tooltip" id={`strategy-${id}`}>{t(...DOES[id])}</span>
            </button>
          ))}
        </div>
      </div>
      {undo ? <ActionRow icon={Undo2} className="set-strategy-undo" disabled={locked} onClick={() => set(undo, false)}>{t('恢复之前的选择', 'Go back to what it was')}</ActionRow> : null}
      {desktop ? <>
        <Row label={wording(t).tier}>
          <Select name="strategyTier" aria-label={wording(t).tier} value={now.tier} disabled={locked} onChange={event => set({ tier: event.target.value }, false)}>
            {['low', 'ultra', 'persistent'].filter(key => isTierInstalled(local, key)).map(key => <option key={key} value={key}>{tierName(t, key)}</option>)}
          </Select>
        </Row>
        <Row label={wording(t).title}>
          <Select name="strategyReview" aria-label={wording(t).title} value={now.mode} disabled={locked} onChange={event => set({ mode: event.target.value }, false)}>
            {modes.map(mode => <option key={mode} value={mode}>{modeCopy(t)[mode][0]}</option>)}
          </Select>
        </Row>
      </> : null}
      {error || control.failure ? <p className="notice error" role="alert">{error || reasonText(control.failure, t)}</p> : null}
    </Group>
  );
}
