import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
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
import { Group, Row } from './controls.jsx';
import { STRATEGIES, keepMix, keepPick, lastPick, ownMix, strategyChanges, strategyFor, strategyNow, strategyOf, strategyPatches } from './strategy.js';

const NAMES = { cheapest: ['最便宜', 'Cheapest'], balanced: ['适中', 'Balanced'], accurate: ['准确性最高', 'Most accurate'], custom: ['自定义', 'Custom'] };
const DOES = {
  cheapest: ['快速模型做全部工作。', 'The quick model does everything.'],
  balanced: ['推荐模型做决定，快速模型填表和打分。', 'The recommended model decides. The quick one fills in and scores.'],
  accurate: ['最强模型填写，推荐模型打分。', 'The most capable model fills in. The recommended one scores.'],
  custom: ['自己挑每一处的模型。', 'Your own model for each kind of work.'],
};

// One sound wave that grows from tile to tile: each strategy is the next stretch of it. 自定义 is the same wave with a
// slider on every bar, each where a hand left it.
const BEAT = [.62, 1, .5, .86, .4, .94, .7, 1, .56];
const PART = { cheapest: 0, balanced: 1, accurate: 2 };
const OWN = [30, 62, 46, 78, 38];
function Wave({ id }) {
  const bars = id === 'custom'
    ? OWN.map((tall, i) => ({ x: 14 + i * 17, tall: 52, knob: 32 + 26 - tall * .62 }))
    : BEAT.map((beat, i) => ({ x: 8 + i * 10, tall: Math.max(5, 56 * beat * (.1 + .9 * ((PART[id] * 9 + i) / 26) ** 1.25)) }));
  return (
    <svg viewBox="0 0 96 64" width="96" height="64" aria-hidden="true" className={`set-beat ${id}`}>
      {bars.map(({ x, tall, knob }, i) => (
        <g key={x} style={{ '--i': i }}>
          <path d={`M${x} ${32 - tall / 2}V${32 + tall / 2}`} className="bar" />
          {knob ? <><path d={`M${x} ${knob}V${32 + tall / 2}`} className="level" /><rect x={x - 6.5} y={knob - 4.5} width="13" height="9" rx="4" className="knob" /></> : null}
        </g>
      ))}
    </svg>
  );
}

export function Strategy({ ai, settings, reload, active }) {
  const { t } = useI18n();
  const flashSaved = useFlashSaved();
  const control = useControl(active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(lastPick);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const desktop = control.data;
  const ready = Boolean(settings && (!desktopReview() || desktop));
  const services = { engine: settings?.engine, scorer: ai.provider };
  const now = ready ? strategyNow({ ai, settings, desktop }) : null;
  const fits = ready ? strategyOf(now, services, picked) : '';
  const mine = fits === 'custom' ? JSON.stringify([services, now]) : '';
  // Every mix that is none of the three is kept, whichever row it was made in.
  useEffect(() => { if (mine && !busy) keepMix(now, services); }, [mine, busy]);
  if (!ready) return control.failure ? <p className="notice error" role="alert">{reasonText(control.failure, t)}</p> : null;

  const { engine } = settings;
  const local = desktop?.local;
  const current = picked === 'custom' ? 'custom' : fits;
  const locked = busy || control.working || Boolean(local?.busy);

  // Each part is saved where its own row saves it, so a strategy is only a quicker way to set them.
  async function set(target) {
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
      if (live.current) flashSaved();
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
  // 自定义 brings back the last mix of one's own. Without one it starts from the models in use.
  function pick(id) {
    setPicked(id);
    keepPick(id);
    return set(id === 'custom' ? ownMix(services) || {} : strategyFor(id, services));
  }

  return (
    <Group title={t('投递策略', 'Application strategy')} className="set-strategy">
      <Row label={t(...NAMES[current])} sub={parts.join(' + ')} className="set-strategy-now" aria-live="polite" />
      <div className="set-inset">
        <div className="set-tiles" role="radiogroup" aria-label={t('投递策略', 'Application strategy')}>
          {[...STRATEGIES, 'custom'].map(id => (
            <button key={id} type="button" className="set-pick" role="radio" aria-checked={current === id} aria-describedby={`strategy-${id}`} data-strategy={id} disabled={locked}
              onClick={() => pick(id)}>
              <span className="set-pick-box"><Wave id={id} /></span>
              <strong>{t(...NAMES[id])}</strong>
              <span className="set-ring">{current === id ? <Check size={16} strokeWidth={3.5} /> : null}</span>
              <span className="dj-hint" role="tooltip" id={`strategy-${id}`}>{t(...DOES[id])}</span>
            </button>
          ))}
        </div>
      </div>
      {desktop ? <>
        <Row label={wording(t).tier}>
          <Select name="strategyTier" aria-label={wording(t).tier} value={now.tier} disabled={locked} onChange={event => set({ tier: event.target.value })}>
            {['low', 'ultra', 'persistent'].filter(key => isTierInstalled(local, key)).map(key => <option key={key} value={key}>{tierName(t, key)}</option>)}
          </Select>
        </Row>
        <Row label={wording(t).title}>
          <Select name="strategyReview" aria-label={wording(t).title} value={now.mode} disabled={locked} onChange={event => set({ mode: event.target.value })}>
            {modes.map(mode => <option key={mode} value={mode}>{modeCopy(t)[mode][0]}</option>)}
          </Select>
        </Row>
      </> : null}
      {error || control.failure ? <p className="notice error" role="alert">{error || reasonText(control.failure, t)}</p> : null}
    </Group>
  );
}
