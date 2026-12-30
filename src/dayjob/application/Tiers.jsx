import { useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronRight,
  Check,
  Download,
  HardDrive,
  Layers,
  Pause,
  Play,
  ShieldCheck,
  Trash2,
  X,
  RefreshCw,
} from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { GuideHelp } from '../guide/GuideHelp.jsx';
import { ReviewSettings } from './ReviewSettings.jsx';
import { wording } from './review-mode.js';
import { useControl, reasonText } from './control.js';
import { VinylMotion, isTierInstalled } from './VinylMotion.jsx';

const tiers = [
  {
    key: 'low',
    name: 'Low',
    title: ['规则执行', 'Rules'],
    text: ['匹配已确认的资料，核对网页实际填写值。', 'Match confirmed facts and check what the page retains.'],
  },
  {
    key: 'ultra',
    name: 'Ultra',
    title: ['语义辅助', 'Semantic search'],
    text: ['从工作经历中查找与岗位相关的中英文片段。', 'Find relevant work samples across languages.'],
  },
  {
    key: 'persistent',
    name: 'Persistent',
    title: ['本地大模型', 'Local drafting'],
    text: ['用本机大模型整理经历，起草开放题回答。', 'Turn matching experience into a local draft.'],
  },
];
const initial = { selected: 'ultra', active: 'low', semantic: false, large: false, bytes: 135390915 };
const mb = n => Math.round(n / 1e6) + ' MB';
const tier = key => tiers.find(t => t.key === key) || tiers[0];

export function TierDeck({ state = initial, command, locked = false, active = true, demoTier = null }) {
  const { t } = useI18n();
  // Each confirmed tier click owns one isolated burst. No pointer, hover
  // or backend update can create a new one. The standalone demo can pass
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
  const chosen = tier(state.selected);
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
      <div className="dj-line dj-tier-title" role="status" aria-live="polite">
        <strong>
          {t('已选', 'Selected')} {chosen.name}
        </strong>
        <span>
          <i />
          {t('正在运行', 'Running')} · {tier(state.active).name}
        </span>
      </div>
      <div className="dj-stage">
        <VinylMotion state={state} progress={percent} preview={cue?.tier || ''} cue={cue} />
        <div className="dj-levels" role="radiogroup" aria-label={t('本地处理档位', 'Local processing tier')}>
          {tiers.map(({ key, name, title, text }, i) => {
            const selected = state.selected === key;
            const has = isTierInstalled(state, key);
            return (
              <button
                type="button"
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
                <span className="dj-level-head">
                  <strong>{name}</strong>
                  <b>{t(...title)}</b>
                  <span className="dj-ring">{selected && <Check size={13} strokeWidth={3} />}</span>
                </span>
                <span>{t(...text)}</span>
                <span className="dj-installed">
                  {key === 'low'
                    ? t('内置', 'Built in')
                    : key === 'persistent' && state.shared
                      ? t('共享模型', 'Shared model')
                      : has
                        ? t('已安装', 'Installed')
                        : t('未安装', 'Not installed')}
                  {i > 0 && ' · ' + (i === 1 ? 'E5 / 135 MB' : 'Qwen3 4B / 2.5 GB')}
                </span>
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
                        '断开共享模型并退到 Ultra。不会删除模型或停止外部服务。',
                        'Disconnect the shared model and switch to Ultra. The model and service stay intact.'
                      )
                    : t(
                        '移除 Dayjob 专用的 Qwen3 模型，保留语义检索和申请资料。',
                        'Remove the Dayjob-owned Qwen3 model. Keep semantic search and your profile.'
                      )
                  : t(
                      '移除 E5 和本机向量索引，回到 Low。保留所有原始资料。',
                      'Remove E5 and its local index. Switch to Low and keep your original data.'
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
      <div className="dj-tier-note">
        <ShieldCheck size={18} />
        <span>
          {wording(t).tierNote}
        </span>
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
    <section className="card-section dj-tier-page" data-guide="performance">
      <h2>
        <Layers size={18} />
        {t('性能与本地模型', 'Performance & local models')}
        <GuideHelp id="performance" />
      </h2>
      <ReviewSettings active={active} control={control}>
      <TierDeck
        state={local}
        active={active}
        command={change => {
          setSample(null);
          return act({ type: 'models', ...change });
        }}
        locked={working || !data}
      />
      </ReviewSettings>
      {failure && (
        <p className="warn" role="alert">
          {reasonText(failure, t)}
        </p>
      )}
      <details className="dj-sample">
        <summary>
          {t('在本机试用经历检索', 'Try experience search locally')}
          <ChevronRight size={15} />
        </summary>
        <p>
          {t(
            '输入工作内容或题目，例如“我做过哪些预测分析？”只搜索已保存的工作经历，结果不会直接填入申请。',
            'Enter a question to search your saved work history. Results will not fill any application.'
          )}
        </p>
        <input
          maxLength={1200}
          value={question}
          onChange={e => {
            setSample(null);
            setQuestion(e.target.value);
          }}
          aria-label={t('经历主题', 'Experience topic')}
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
      </details>
    </section>
  );
}
