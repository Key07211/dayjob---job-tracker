import { useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Download,
  HardDrive,
  Pause,
  Play,
  Trash2,
  X,
  RefreshCw,
} from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { Group } from '../settings/controls.jsx';
import { InstrumentBadge } from './InstrumentBadge.jsx';
import { tierName } from './tier-names.js';
import { ReviewSettings } from './ReviewSettings.jsx';
import { wording } from './review-mode.js';
import { useControl, reasonText } from './control.js';
import { VinylMotion, isTierInstalled } from './VinylMotion.jsx';

const tiers = [
  { key: 'low', does: ['核对资料和网页上填好的内容，不用下载。', 'Checks your facts and what the page kept. Nothing to download.'] },
  { key: 'ultra', size: 'E5 · 135 MB', does: ['从你的经历里找出和岗位相关的内容。', 'Finds what in your history fits the job.'] },
  { key: 'persistent', size: 'Qwen3 4B · 2.5 GB', does: ['用本机大模型为开放题起草回答。', 'Drafts answers to open questions with a local model.'] },
];
const initial = { selected: 'ultra', active: 'low', semantic: false, large: false, bytes: 135390915 };
const mb = n => Math.round(n / 1e6) + ' MB';

export function TierDeck({ state = initial, command, locked = false, active = true, demoTier = null }) {
  const { t } = useI18n();
  // The turntable plays the running tier while this screen is open. Each
  // confirmed tier click owns one isolated burst. No pointer, hover or
  // backend update can create a new one. The standalone demo can pass
  // its own explicit preset event using the same rendering path.
  const [clicked, setClicked] = useState(null);
  const activation = useRef(0);
  const event = clicked?.preset === demoTier ? clicked : demoTier;
  const cue = active && event?.tier === state.selected ? event : null;
  // Settings screens stay mounted while hidden. Invalidate pending clicks
  // on exit, and never replay an old choice after an external downgrade.
  useLayoutEffect(() => {
    if (!active) activation.current++;
    if (clicked && (!active || clicked.tier !== state.selected)) setClicked(null);
  }, [active, clicked, state.selected]);
  const [ask, setAsk] = useState(null);
  const chosen = tiers.find(item => item.key === state.selected) || tiers[0];
  const busy = state.busy || locked;
  const loading =
    state.stage === 'checking'
      ? t('正在核对模型并自检', 'Verifying model')
      : state.stage === 'model'
        ? t('部署本地模型', 'Deploying local model')
        : t('下载多语言模型', 'Downloading embedding model');
  const percent =
    state.progress?.total > 0 ? Math.min(100, Math.floor((100 * state.progress.bytes) / state.progress.total)) : null;
  const action = (operation, key = state.selected) => {
    setAsk(null);
    return command({ operation, tier: key });
  };
  const high = chosen.key === 'persistent';
  const missing = !isTierInstalled(state, chosen.key) || (high && !state.semantic);
  const ready = chosen.key === state.active;
  const release = state.large ? 'persistent' : 'ultra';
  const primary = high && !state.semantic ? 'ultra' : chosen.key;
  return (
    <div className="dj-tiers" data-running={state.active}>
      <div className="dj-stage">
        <VinylMotion state={state} progress={percent} preview={cue?.tier || ''} cue={cue} playing={active} />
        <div className="dj-levels set-tiles" role="radiogroup" aria-label={wording(t).tier}>
          {tiers.map(({ key, size, does }, i) => {
            const selected = state.selected === key;
            const has = isTierInstalled(state, key);
            return (
              <button
                type="button"
                className="set-pick"
                aria-describedby={`dj-hint-${key}`}
                role="radio"
                aria-checked={selected}
                key={key}
                data-tier={key}
                disabled={busy || state.paused}
                onKeyDown={event => {
                  const shift = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
                  if (shift) {
                    event.preventDefault();
                    event.currentTarget.parentElement.children[(i + shift + 3) % 3].focus();
                  }
                }}
                onClick={async () => {
                  const id = ++activation.current;
                  const previous = cue?.tier || state.active;
                  if (!selected && (await action('select', key)) === null) return;
                  if (activation.current === id) setClicked({ id, preset: demoTier, previous, tier: key });
                }}
              >
                <span className="set-pick-box">
                  <svg viewBox="-24 -24 48 48" width="58" height="58" aria-hidden="true"><InstrumentBadge level={i} /></svg>
                </span>
                <strong>{tierName(t, key)}</strong>
                <span className="dj-installed">
                  {state.active === key
                    ? t('正在运行', 'Running')
                    : key === 'low'
                      ? t('内置', 'Built in')
                      : key === 'persistent' && state.shared
                        ? t('共享模型', 'Shared model')
                        : has
                          ? t('已安装', 'Installed')
                          : t('未安装', 'Not installed')}
                </span>
                {size ? <span className="dj-size">{size}</span> : null}
                <span className="set-ring">{selected ? <Check size={16} strokeWidth={3.5} /> : null}</span>
                <span className="dj-hint" role="tooltip" id={`dj-hint-${key}`}>{t(...does)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="dj-tier-actions">
        {state.busy || state.paused ? (
          <div className="dj-download">
            <div className="dj-line">
              <strong>{state.paused ? t('下载已暂停', 'Download paused') : loading}</strong>
              {percent !== null && (
                <span>
                  {mb(state.progress.bytes)} / {mb(state.progress.total)} · {percent}%
                </span>
              )}
            </div>
            <progress max="100" value={percent ?? undefined} aria-label={loading} />
            <div className="dj-controls">
              {state.stage !== 'checking' && (
                <button
                  type="button"
                  className="button"
                  disabled={locked}
                  onClick={() => action(state.paused ? 'resume' : 'pause')}
                >
                  {state.paused ? (
                    <>
                      <Play size={14} />
                      {t('继续', 'Resume')}
                    </>
                  ) : (
                    <>
                      <Pause size={14} />
                      {t('暂停', 'Pause')}
                    </>
                  )}
                </button>
              )}
              <button className="button" type="button" disabled={locked} onClick={() => action('cancel')}>
                <X size={14} />
                {t('取消', 'Cancel')}
              </button>
            </div>
          </div>
        ) : ask ? (
          <div className="dj-consent" role="alert">
            <strong>
              {ask.action === 'remove' ? t('确认降级', 'Confirm downgrade') : t('确认本机部署', 'Confirm local deployment')}
            </strong>
            <p>
              {ask.action === 'remove'
                ? ask.key === 'persistent'
                  ? state.shared
                    ? t(
                        `断开共享模型并退到${tierName(t, 'ultra')}。不会删除模型或停止外部服务。`,
                        `Disconnect the shared model and switch to ${tierName(t, 'ultra')}. The model and service stay intact.`
                      )
                    : t(
                        '移除 Dayjob 专用的 Qwen3 模型，保留语义检索和申请资料。',
                        'Remove the Dayjob-owned Qwen3 model. Keep semantic search and your profile.'
                      )
                  : t(
                      `移除 E5 和本机向量索引，回到${tierName(t, 'low')}。保留所有原始资料。`,
                      `Remove E5 and its local index. Switch to ${tierName(t, 'low')} and keep your original data.`
                    )
                : ask.key === 'ultra'
                  ? t(
                      '从 Hugging Face 下载多语言 E5 Small（MIT，约 135 MB）。在本机核对文件和运行测试。',
                      'Download multilingual E5 Small from Hugging Face (MIT, about 135 MB). Verify and test it locally.'
                    )
                  : ask.action === 'attach'
                    ? t(
                        '连接 127.0.0.1:11434 上已有的 Qwen3 4B。仅连接你信任的纯本地 Ollama。',
                        'Connect to Qwen3 4B on 127.0.0.1:11434. Only use a trusted local-only Ollama server.'
                      )
                    : t(
                        '通过 Ollama 下载 Qwen3 4B（Apache 2.0，约 2.5 GB）。仅运行 Dayjob 自己的本地实例，首次运行可能较慢。',
                        'Download Qwen3 4B with Ollama (Apache 2.0, about 2.5 GB). Start a separate Dayjob instance. First use can be slow.'
                      )}
            </p>
            <div className="dj-controls">
              <button type="button" className="button primary" disabled={busy} onClick={() => action(ask.action, ask.key)}>
                {t('确认', 'Confirm')}
              </button>
              <button type="button" className="button" onClick={() => setAsk(null)}>
                {t('返回', 'Back')}
              </button>
            </div>
          </div>
        ) : (
          <>
            {state.error && (
              <p role="alert" className="warn">
                {reasonText(state.error, t)}
              </p>
            )}
            <div className="dj-controls">
              {missing && primary === 'persistent' && !state.ollama ? (
                <a className="button" href="https://ollama.com/download/windows" target="_blank" rel="noreferrer">
                  {t('安装 Ollama', 'Install Ollama')}
                  <ArrowUpRight size={15} />
                </a>
              ) : missing ? (
                <button
                  className="button primary"
                  type="button"
                  disabled={locked}
                  onClick={() => setAsk({ action: 'install', key: primary })}
                >
                  <Download size={15} />
                  {high && primary === 'ultra'
                    ? t('先下载语义模型', 'Download embeddings first')
                    : t('下载并升级', 'Download & upgrade')}
                </button>
              ) : !ready ? (
                <button type="button" className="button primary" disabled={busy} onClick={() => action('check')}>
                  <RefreshCw size={15} />
                  {t('重新自检', 'Retry self-test')}
                </button>
              ) : (
                <span className="dj-ready">
                  <Check size={15} />
                  {t('已就绪', 'Ready')}
                </span>
              )}
              {high && state.semantic && !state.large && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => setAsk({ action: 'attach', key: 'persistent' })}
                >
                  <HardDrive size={14} />
                  {t('连接已有模型', 'Connect existing model')}
                </button>
              )}
              {(state.large || state.semantic) && (
                <button
                  type="button"
                  className="link dj-remove"
                  disabled={busy}
                  onClick={() => setAsk({ action: 'remove', key: release })}
                >
                  <Trash2 size={14} />
                  {release === 'persistent' && state.shared
                    ? t('断开并降级', 'Disconnect & downgrade')
                    : t('卸载并降级', 'Uninstall & downgrade')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function TierSettings({ active }) {
  const { t } = useI18n();
  const control = useControl(active);
  const { data, act, working, failure } = control;
  const [question, setQuestion] = useState('');
  const [sample, setSample] = useState(null);
  const local = data?.local || initial;
  const run = async draft => {
    const result = await act({ type: 'preview', query: question.trim(), draft });
    setSample(result?.sample || null);
  };
  return (
    <div className="set-stack dj-tier-page" data-guide="performance">
      <Group title={wording(t).tier} tip={wording(t).tip} bare>
        <div className="set-sheet plate">
          <TierDeck
            state={local}
            active={active}
            command={change => {
              setSample(null);
              return act({ type: 'models', ...change });
            }}
            locked={working || !data}
          />
        </div>
      </Group>
      <ReviewSettings active={active} control={control} />
      {failure && (
        <p className="notice error" role="alert">
          {reasonText(failure, t)}
        </p>
      )}
      <Group
        title={t('试用经历检索', 'Try experience search')}
        tip={t(
          '输入工作内容或题目，例如“我做过哪些预测分析？”只在本机搜索已保存的工作经历，结果不会直接填入申请。',
          'Enter a question to search your saved work history on this computer. Results will not fill any application.'
        )}
      >
        <div className="set-inset dj-sample">
          <input
            maxLength={1200}
            value={question}
            onChange={e => {
              setSample(null);
              setQuestion(e.target.value);
            }}
            aria-label={t('经历主题', 'Experience topic')}
            placeholder={t('我做过哪些预测分析？', 'What forecasting work have I done?')}
          />
          <div className="dj-controls">
            <button type="button" className="button" disabled={working || !question.trim()} onClick={() => run(false)}>
              {t('检索相关经历', 'Find experience')}
            </button>
            {local.active === 'persistent' && (
              <button type="button" className="button" disabled={working || !question.trim()} onClick={() => run(true)}>
                {t('用本地模型起草', 'Draft locally')}
              </button>
            )}
          </div>
          {sample && (
            <div role="status">
              {sample.sources.length
                ? sample.sources.map(x => t('工作经历', 'Experience') + ' #' + (Number(x.slice(5)) + 1)).join(' · ')
                : t('没有匹配的经历。', 'No matching experience.')}
              {sample.draft && <p>{sample.draft}</p>}
            </div>
          )}
        </div>
      </Group>
    </div>
  );
}
