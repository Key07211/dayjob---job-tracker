import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Cpu, RefreshCw, Sparkles, Terminal } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { ClaudeSignInButton } from './ClaudeSignIn.jsx';
import { usd } from './format.js';
import { serverText } from './server-text.js';
import { cue } from './groove/sound.js';
import { pop, shake } from './groove/fx.js';
import { SavedLabel, useSaved } from './groove/Fx.jsx';
import { ScoreFormula, formulaForm, formulaFrom } from './ScoreFormula.jsx';
import { Select } from './groove/Picker.jsx';
import { EFFORTS, PROVIDERS, modelInfo } from '../../server/jobs/scoring/models.mjs';
import { Tip } from './Tip.jsx';
import { SkillsChoices, SkillsModelSwitch } from './SkillsView.jsx';
import { assistant, useAssistant } from './assistant/store.js';
import { GuideHelp } from './guide/GuideHelp.jsx';
import { changes, modelPatch, scorePatch, useDirty, useSettingsDraft } from './settings-draft.js';

const ENGINES = [
  ['claude-cli', 'Claude Code', ['用这台电脑上已登录的 Claude Code，不需要 API key，用的是你订阅里的额度。', 'Uses the Claude Code signed in on this computer. No API key needed; it draws on your subscription.']],
  ['anthropic-api', 'Claude API', ['用你自己的 Anthropic API key，按量计费。在“账号与花费”里填 key。', 'Uses your own Anthropic API key, billed by use. Enter the key under Accounts & spending.']],
];
const HELPER_CHOICES = [['off', '关', 'Off'], ['claude-haiku-5-5', 'Claude Haiku 5.5（默认）', 'Claude Haiku 5.5 (default)'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 'Claude Sonnet 5.6'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Claude Sonnet 5.5']];

const SCORE_MODES = [
  { id: 'auto', label: ['每次抓取后自动打分', 'After every search'],
    detail: ['先给新岗位打分，再补以前没打分的岗位，直到达到每次上限。', 'Score new jobs first, then older unscored jobs, up to the limit you set.'] },
  { id: 'saved', label: ['只给收藏的岗位打分', 'Only jobs I save'],
    detail: ['收藏时打分。每次抓取后只补打还没打分的收藏岗位。', 'Score a job when you save it. After a search, catch up on unscored saved jobs only.'] },
  { id: 'manual', label: ['只在我点的时候打分', 'Only when I ask'],
    detail: ['在岗位详情点“AI 打分”，或在列表里勾选几个一起打分。', 'Click “Score with AI” on a job, or tick a few in the list and score them together.'] },
];

const PROVIDERS_SHOWN = [
  { id: 'claude-cli', name: ['本机 Claude Code', 'Claude Code on this computer'],
    detail: ['用你已登录的 Claude Code（claude -p），不需要 API key。', 'Uses your signed-in Claude Code (claude -p). No API key needed.'] },
  { id: 'anthropic-api', name: ['Claude API', 'Claude API'], detail: ['用你自己的 Anthropic API key，按用量计费。', 'Uses your own Anthropic API key, billed by usage.'] },
  { id: 'codex-cli', name: ['本机 Codex', 'Codex on this computer'],
    detail: ['用你以 ChatGPT 账号登录的 Codex（codex exec），不需要 API key。', 'Uses Codex signed in with your ChatGPT account (codex exec). No API key needed.'] },
  { id: 'openai-api', name: ['OpenAI API', 'OpenAI API'], detail: ['用你自己的 OpenAI API key，按用量计费。', 'Uses your own OpenAI API key, billed by usage.'] },
];
const MODEL_TAGS = { recommended: ['推荐', 'recommended'], top: ['最强', 'most capable'], fast: ['快、省', 'fast, cheap'], older: ['旧版', 'older'] };
const EFFORT_LABELS = { low: ['低（更快更省）', 'Low (faster, cheaper)'], medium: ['中', 'Medium'], high: ['高（更细致）', 'High (more thorough)'],
  xhigh: ['很高', 'Extra high'], max: ['最高（最慢、用量最多）', 'Max (slowest, uses the most)'] };
const CLI_DEFAULT = { 'claude-cli': ['跟随 Claude Code 的设置', 'Claude Code\'s own setting'], 'codex-cli': ['跟随 Codex 的设置', 'Codex\'s own setting'] };
const CUSTOM = 'custom';
const listed = (provider, model) => PROVIDERS[provider].models.some(item => item.id === model);

function ModelRow({ title, children }) {
  const { t } = useI18n();
  const [saved, flashSaved] = useSaved();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(work) {
    setBusy(true);
    setError('');
    try {
      const ok = await work();
      if (ok === false) setError(t('没能保存，请重试。', 'Could not save. Try again.'));
      else flashSaved();
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  return (
    <div className="model-row">
      <h3 className="choice-title">{title}<span className="model-saved" role="status"><SavedLabel saved={saved && !busy && !error} /></span></h3>
      <div className="form-grid">{children(save, busy)}</div>
      {error ? <p className="notice error" role="alert">{error}</p> : null}
    </div>
  );
}

function ScoringModel({ ai, reload }) {
  const { t } = useI18n();
  const [typed, setTyped] = useState(null);
  useDirty(typed !== null && typed.trim() !== ai.model);
  const provider = PROVIDERS[ai.provider];
  const model = modelInfo(ai.provider, ai.model);
  const efforts = model ? model.efforts : EFFORTS;
  const custom = typed !== null || (Boolean(ai.model) && !listed(ai.provider, ai.model));
  const select = async (key, value) => {
    const patch = modelPatch(ai, key, value);
    await api('/api/settings', { method: 'PATCH', body: { ai: patch } });
    await reload();
    if (key !== 'effort') setTyped(current => current === typed ? null : current);
  };

  return (
    <ModelRow title={t('打分', 'Scoring')}>{(save, busy) => (
      <>
        <label>{t('用哪个 AI', 'Provider')}
          <Select name="provider" aria-label={t('用哪个 AI', 'Provider')} value={ai.provider} disabled={busy} onChange={event => save(() => select('provider', event.target.value))}>
            {PROVIDERS_SHOWN.map(item => <option key={item.id} value={item.id}>{t(...item.name)}</option>)}
          </Select>
          <Tip>{t(...PROVIDERS_SHOWN.find(item => item.id === ai.provider).detail)}</Tip>
          {ai.provider === 'codex-cli' ? <Tip>{t('ChatGPT Free 和 Go 方案在 Codex 里只能用 GPT-6 Luna；Plus、Pro、Business、Enterprise、Edu 可以用列表里的全部模型。没登录时，在终端运行 codex 并选择用 ChatGPT 登录。',
            'On ChatGPT Free and Go, Codex offers GPT-6 Luna only. Plus, Pro, Business, Enterprise and Edu get every model listed. To sign in, run codex in a terminal and choose Sign in with ChatGPT.')}</Tip> : null}
          {ai.provider === 'anthropic-api' && model?.fallback ? <Tip>{t('如果所选模型拒绝了某次请求，Anthropic 会自动换用备用模型重试一次。',
            'If the chosen model declines a request, Anthropic retries it once with a fallback model.')}</Tip> : null}
        </label>
        <div className="model-id">
          <label>{t('模型', 'Model')}
            <Select name="model" aria-label={t('打分模型', 'Scoring model')} value={custom ? CUSTOM : ai.model || provider.defaultModel} disabled={busy}
              onChange={event => event.target.value === CUSTOM ? setTyped(ai.model) : save(() => select('model', event.target.value))}>
              {CLI_DEFAULT[ai.provider] ? <option value="">{t(...CLI_DEFAULT[ai.provider])}</option> : null}
              {provider.models.map(item => <option key={item.id} value={item.id}>{item.name}{item.tag ? ` · ${t(...MODEL_TAGS[item.tag])}` : ''}</option>)}
              <option value={CUSTOM}>{t('其他（输入模型 ID）', 'Other (type a model id)')}</option>
            </Select>
          </label>
          {custom ? <input name="modelId" value={typed ?? ai.model} onChange={event => setTyped(event.target.value)} maxLength={100}
            placeholder={provider.family === 'claude' ? 'claude-opus-5-6' : 'gpt-6.1-sol'} aria-label={t('模型 ID', 'Model id')} autoFocus={typed !== null}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
            onBlur={() => {
              if (typed === null) return;
              if (typed.trim() === ai.model) setTyped(null);
              else save(() => select('model', typed));
            }} /> : null}
        </div>
        <label>{t('推理强度', 'Reasoning effort')}
          <Select name="effort" aria-label={t('推理强度', 'Reasoning effort')} value={efforts.length ? ai.effort : ''} onChange={event => save(() => select('effort', event.target.value))} disabled={busy || !efforts.length}>
            <option value="">{efforts.length ? t('模型默认', 'Model default') : t('这个模型不支持', 'Not supported by this model')}</option>
            {efforts.map(level => <option key={level} value={level}>{t(...EFFORT_LABELS[level])}</option>)}
          </Select>
          <Tip>{t('越高分析越细，但更慢、用量更多。', 'Higher looks closer, but is slower and uses more.')}</Tip>
        </label>
      </>
    )}</ModelRow>
  );
}

export function ModelSettings({ ai, reload }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  const { engine, models, helper } = info?.settings || {};
  const defaultName = info?.models.find(item => item.id === info.defaultModels[engine])?.name;
  return (
    <section className="card-section" id="models" data-guide="models">
      <h2><Cpu size={18} />{t('模型', 'Models')}<GuideHelp id="models" /></h2>
      <ScoringModel ai={ai} reload={reload} />
      {info ? (
        <ModelRow title={t('助手', 'Assistant')}>{(save, busy) => (
          <>
            <label>{t('引擎', 'Engine')}
              <Select name="engine" aria-label={t('助手引擎', 'Assistant engine')} value={engine} disabled={busy}
                onChange={event => save(() => assistant.saveSettings({ engine: event.target.value }))}>
                {ENGINES.map(([id, name]) => <option key={id} value={id}>{t(name, name)}</option>)}
              </Select>
              <Tip>{t(...ENGINES.find(([id]) => id === engine)[2])}</Tip>
            </label>
            <label>{t('模型', 'Model')}
              <Select name="assistantModel" aria-label={t('助手模型', 'Assistant model')} value={models[engine]} disabled={busy}
                onChange={event => save(() => assistant.saveSettings({ models: { [engine]: event.target.value } }))}>
                <option value="">{engine === 'claude-cli' ? t('跟随 Claude Code 自己的设置', "Claude Code's own setting") : t(`默认（${defaultName}）`, `Default (${defaultName})`)}</option>
                {models[engine] && !info.models.some(item => item.id === models[engine]) ? <option value={models[engine]}>{models[engine]}</option> : null}
                {info.models.map(item => <option key={item.id} value={item.id}>{item.name}{item.tag ? ` · ${t(...MODEL_TAGS[item.tag])}` : ''}</option>)}
              </Select>
              <Tip>{t('换引擎或模型后，正在进行的对话会接着聊：Dayjob 把之前的内容交给新的引擎。', 'After a switch, the open conversation carries on. Dayjob hands what was said to the new engine.')}</Tip>
            </label>
          </>
        )}</ModelRow>
      ) : null}
      {info ? (
        <ModelRow title={t('跑腿', 'Helper')}>{(save, busy) => (
          <label>{t('跑腿模型', 'Helper model')}
            <Select name="helper" aria-label={t('跑腿模型', 'Helper model')} value={helper || 'claude-haiku-5-5'} disabled={busy} onChange={event => save(() => assistant.saveSettings({ helper: event.target.value }))}>
              {HELPER_CHOICES.map(([id, zh, en]) => <option key={id} value={id}>{t(zh, en)}</option>)}
            </Select>
            {info.browser ? <Tip>{t('助手读完页面、写好填表计划后，由跑腿模型填写，Dayjob 逐项核对。跑腿模型不能提交、登录或查看密码和文件内容。关闭后由助手自己填写。',
              'The assistant plans what to fill in, the helper fills it in and Dayjob checks each field. The helper cannot submit, sign in or see passwords or file contents. Turn it off to have the assistant fill in every field.')}</Tip> : null}
            <Tip>{t('用 Claude 读取技能需求时也用这个模型。选“关”时仍用 Haiku 读取技能，是否读取由“打分”里的开关决定。',
              'Claude also uses this model for skills. With “Off” selected, Haiku still reads skills if you enable model reading under Scoring.')}</Tip>
          </label>
        )}</ModelRow>
      ) : null}
    </section>
  );
}

// Both commands can be set independently of the current scoring provider.
// Checking again uses the saved paths for the scorer and for the assistant.
export function AccountStatus({ ai, status, reload }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  const commands = { claudeCommand: ai.claudeCommand || '', codexCommand: ai.codexCommand || '' };
  const { form, set, saved: clearSaved } = useSettingsDraft(commands);
  const [saved, flashSaved] = useSaved();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(null);
  const check = useRef(null);
  const statusIcon = useRef(null);
  const scoring = checked?.previous === status.scoring ? checked.result : status.scoring;
  const engine = info?.settings.engine;
  const state = info?.engines[engine];
  const signedOut = status.claude?.signedOut || (scoring.provider === 'claude-cli' && scoring.signedOut);

  async function refresh() {
    setBusy(true);
    setError('');
    try {
      const next = await api('/api/scoring/status?refresh=1');
      setChecked({ previous: status.scoring, result: next });
      void assistant.refresh();
      if (next.available) { cue('success'); requestAnimationFrame(() => pop(statusIcon.current, 1.35)); }
      else shake(check.current);
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const patch = changes(commands, form);
      if (Object.keys(patch).length) await api('/api/settings', { method: 'PATCH', body: { ai: patch } });
      await reload();
      clearSaved();
      flashSaved();
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }

  return (
    <form className="account-section" id="ai-status" data-guide="accounts" onSubmit={save}>
      <h2><Terminal size={18} />{t('路径与状态', 'Paths & status')}<GuideHelp id="accounts" /></h2>
      <div className="form-grid command-paths">
        <label>{t('Claude Code 路径（可选）', 'Claude Code path (optional)')}
          <input name="claudeCommand" value={form.claudeCommand} onChange={event => set('claudeCommand', event.target.value)}
            placeholder={t('自动查找 claude', 'Finds claude automatically')} maxLength={1024} />
          <Tip>{t('找不到时填写，例如 C:\\Users\\你\\.local\\bin\\claude.exe', 'Fill in if it is not found, e.g. C:\\Users\\you\\.local\\bin\\claude.exe')}</Tip>
        </label>
        <label>{t('Codex 路径（可选）', 'Codex path (optional)')}
          <input name="codexCommand" value={form.codexCommand} onChange={event => set('codexCommand', event.target.value)}
            placeholder={t('自动查找 codex', 'Finds codex automatically')} maxLength={1024} />
          <Tip>{t('找不到时填写，例如 C:\\Users\\你\\AppData\\Roaming\\npm\\codex.cmd', 'Fill in if it is not found, e.g. C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd')}</Tip>
        </label>
      </div>
      <p className={`status-line scoring-status ${scoring.available ? 'ok' : 'off'}`}>
        {scoring.available ? <CheckCircle2 size={15} ref={statusIcon} /> : null}
        <span>{t('打分', 'Scoring')} · {serverText(scoring.detail)}</span>
        <button type="button" className="icon-button" ref={check} title={t('重新检测', 'Check again')} onClick={refresh} disabled={busy}>
          {busy ? <span className="dots" aria-hidden="true"><i /><i /><i /></span> : <RefreshCw size={14} />}
        </button>
      </p>
      {state ? (
        <p className={`status-line ${state.available && !(engine === 'claude-cli' && signedOut) ? 'ok' : 'off'}`}>
          {t('助手', 'Assistant')} · {engine === 'claude-cli' && signedOut ? t('Claude Code 登录已过期', "Claude Code's sign-in has expired")
            : state.available ? (engine === 'claude-cli' ? t(`已找到 ${state.detail}`, `Found ${state.detail}`) : t('已有 Anthropic API key，可以用', 'An Anthropic API key is set'))
              : serverText(state.detail)}
        </p>
      ) : null}
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions">
        {signedOut ? <div className="claude-sign-in-line"><ClaudeSignInButton className="button small" /></div> : null}
        <button type="submit" className="button small" disabled={busy}><SavedLabel saved={saved}>{t('保存路径', 'Save paths')}</SavedLabel></button>
      </div>
    </form>
  );
}

// What scoring has used, as the AI reported it. Read when the page opens and
// again as each score lands.
function Usage({ landed, provider, openItem }) {
  const { t, locale } = useI18n();
  const [usage, setUsage] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/scoring/usage').then(next => { if (live) setUsage(next); }).catch(() => {});
    return () => { live = false; };
  }, [landed]);
  if (!usage) return null;
  const n = value => Math.round(Number(value) || 0).toLocaleString(locale);
  const tokens = item => t(`输入 ${n(item.inputTokens)} · 输出 ${n(item.outputTokens)}`, `${n(item.inputTokens)} in · ${n(item.outputTokens)} out`);
  // Money spent on an API key, and beside it what the subscription's calls would have cost at the same prices.
  const cost = item => [item.costUsd > 0 ? usd(item.costUsd) : '', item.planUsd > 0 ? t(`订阅部分按 API 价约 ${usd(item.planUsd)}`, `subscription calls about ${usd(item.planUsd)} at API prices`) : '']
    .filter(Boolean).map(part => ` · ${part}`).join('');
  const scored = item => {
    if (!item.calls) return t('还没有打分', 'Nothing scored yet');
    const times = t(`打分 ${n(item.calls)} 次`, `${n(item.calls)} scored`);
    if (!item.measured) return times;
    return `${times} · ${tokens(item)} · ${t(`平均每次输入 ${n(item.inputTokens / item.measured)}、输出 ${n(item.outputTokens / item.measured)}`,
      `${n(item.inputTokens / item.measured)} in and ${n(item.outputTokens / item.measured)} out per score`)}${cost(item)}`;
  };
  const { today, month, last } = usage;
  const lastLine = last?.measured ? [
    t(`输入 ${n(last.inputTokens)}${last.cachedTokens ? `（其中 ${n(last.cachedTokens)} 来自缓存）` : ''} · 输出 ${n(last.outputTokens)}`,
      `${n(last.inputTokens)} in${last.cachedTokens ? ` (${n(last.cachedTokens)} from cache)` : ''} · ${n(last.outputTokens)} out`),
    last.durationMs ? t(`${n(last.durationMs / 1000)} 秒`, `${n(last.durationMs / 1000)} s`) : '', last.model || '',
  ].filter(Boolean).join(' · ') : '';
  return (
    <>
      <h3 className="choice-title">{t('用量', 'Usage')}</h3>
      <dl className="usage-list">
        <dt>{t('今天', 'Today')}</dt><dd>{scored(today.score)}</dd>
        <dt>{t('近 30 天', 'Last 30 days')}</dt><dd>{scored(month.score)}</dd>
        {lastLine ? <><dt>{t('最近一次', 'Latest score')}</dt><dd>{lastLine}</dd></> : null}
        {month.assistant?.calls ? <><dt>{t('助手', 'Assistant')}</dt><dd>{t(`近 30 天回答 ${n(month.assistant.calls)} 次`, `${n(month.assistant.calls)} ${month.assistant.calls === 1 ? 'reply' : 'replies'} in 30 days`)}{month.assistant.measured ? ` · ${tokens(month.assistant)}${cost(month.assistant)}` : ''}</dd></> : null}
        {month.other.calls ? <><dt>{t('其他', 'Other')}</dt><dd>{t(`近 30 天搜索建议和读取申请资料 ${n(month.other.calls)} 次`, `Search suggestions and profile reads in 30 days: ${n(month.other.calls)} ${month.other.calls === 1 ? 'call' : 'calls'}`)}{month.other.measured ? ` · ${tokens(month.other)}${cost(month.other)}` : ''}</dd></> : null}
      </dl>
      <Tip>{t('数字是 AI 自己报告的 token 数，加入这项记录之前的打分不在内。输入包括简历、岗位描述，以及 AI 工具自己附带的内容。',
        'These are token counts as the AI reports them; scores made before this was added are not counted. Input covers the resume, the posting, and whatever the AI tool adds itself.')}
        {provider === 'codex-cli' ? t(' Codex 不报告 token 数，所以只记次数。', ' Codex does not report tokens, so only the calls are counted.') : ''}
        {t(' 美元是按公开标价折算的；本机 Claude Code 和 Codex 走订阅，不另外扣钱。', ' Dollars are worked out from list prices; Claude Code and Codex on this computer run on a subscription and cost nothing extra.')}
      </Tip>
      <button type="button" className="link usage-spend" onClick={() => openItem('settings', 'api-spend')}>{t('看 API 消费和剩余额度', 'See API spending and what is left')}</button>
    </>
  );
}

function SkillsModelSetting({ boot, on, onChange, helper, active, children }) {
  const [perPosting, setPerPosting] = useState(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api('/api/skills/model?resume=all').then(value => { if (!cancelled) setPerPosting(value.perPosting); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, boot.settings.ai.provider, boot.settings.ai.model, helper]);
  return (
    <div className="skills-model-setting">
      {children}
      <SkillsModelSwitch on={on} perPosting={perPosting} onChange={onChange} />
    </div>
  );
}

export function ScoringSettings({ boot, reload, scoring, openItem, active }) {
  const { t } = useI18n();
  const { ai, skills } = boot.settings;
  const { info } = useAssistant();
  const stored = { language: ai.language, scoreMode: ai.scoreMode, maxPerRun: ai.maxPerRun, parallel: ai.parallel, lowScore: ai.lowScore,
    ...formulaForm(ai), readSkills: skills?.model === true, line: skills.line, source: skills.source };
  const { form, set, edit, saved: clearSaved } = useSettingsDraft(stored);
  const previousLimit = useRef(40);
  const noLimit = form.maxPerRun === 0;
  const limit = Number(form.maxPerRun);
  const validLimit = noLimit || (Number.isInteger(limit) && limit >= 1 && limit <= 1000);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saved, flashSaved] = useSaved();

  function toggleLimit(checked) {
    if (checked) previousLimit.current = form.maxPerRun;
    set('maxPerRun', checked ? 0 : previousLimit.current);
  }

  async function save(event) {
    event.preventDefault();
    const typed = formulaFrom(form);
    if (!typed || !validLimit || saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const body = scorePatch(stored, form, typed);
      if (Object.keys(body).length) await api('/api/settings', { method: 'PATCH', body });
      await reload();
      clearSaved();
      flashSaved();
    } catch (failure) { setError(failure.message); } finally { setSaving(false); }
  }
  async function scoreAll() {
    setMessage('');
    setError('');
    try { await api('/api/scores', { method: 'POST', body: { limit } }); setMessage(t('已开始给未打分的岗位打分。', 'Scoring the unscored jobs.')); }
    catch (failure) { setError(failure.message); }
  }

  return (
    <form className="card-section" id="scoring" data-guide="scoring" onSubmit={save}>
      <h2><Sparkles size={18} />{t('打分', 'Scoring')}<GuideHelp id="scoring" /></h2>
      <div className="form-grid scoring-settings">
        <div className="score-limit">
          <label>{t('每次最多打分', 'Scores per run')}
            <input name="maxPerRun" type="number" min={1} max={1000} required disabled={noLimit} value={noLimit ? '' : form.maxPerRun} onChange={event => set('maxPerRun', event.target.value)} />
            <Tip>{t('每次抓取或批量打分可设为 1 到 1000 个。手动勾选的岗位会全部打分。', 'Choose 1–1000 jobs per search or batch. Every job you tick by hand is scored.')}</Tip>
          </label>
          <label className="check"><input type="checkbox" checked={noLimit} onChange={event => toggleLimit(event.target.checked)} />{t('不限', 'No limit')}</label>
        </div>
        <label>{t('同时打几个', 'At the same time')}
          <input name="parallel" type="number" min={1} max={8} required value={form.parallel} onChange={event => set('parallel', event.target.value)} />
          <Tip>{t('可设为 1 到 8 个。每个岗位调用一次 AI，消耗你的订阅额度或 API 余额。', 'Choose 1–8 jobs at a time. Each job uses one AI call against your plan allowance or API credit.')}</Tip>
        </label>
        <label>{t('低分线', 'Low-score line')}
          <input name="lowScore" type="number" min={1} max={100} step={1} required value={form.lowScore} onChange={event => set('lowScore', event.target.value)} />
          <Tip>{t('在“今日岗位”点“剔除”会把低于此分数的新岗位移到“不感兴趣”。已收藏的岗位不会移动。', 'The Remove button on Today moves new jobs below this score to Not interested. Saved jobs are never moved.')}</Tip>
        </label>
        <label>{t('分析语言', 'Analysis language')}
          <Select name="language" aria-label={t('分析语言', 'Analysis language')} value={form.language} onChange={event => set('language', event.target.value)}>
            <option value="zh">{t('中文', 'Chinese')}</option><option value="en">{t('英文', 'English')}</option>
          </Select>
        </label>
      </div>
      <h3 className="choice-title">{t('什么时候打分', 'When to score')}</h3>
      <div className="choice-row three">
        {SCORE_MODES.map(mode => (
          <label key={mode.id} className={form.scoreMode === mode.id ? 'selected' : ''}>
            <input type="radio" name="scoreMode" checked={form.scoreMode === mode.id} onChange={() => set('scoreMode', mode.id)} />
            <strong>{t(...mode.label)}</strong><Tip>{t(...mode.detail)}</Tip>
          </label>
        ))}
      </div>
      <ScoreFormula value={form} onChange={edit} />
      <h3 className="choice-title">{t('技能需求', 'Skills')}</h3>
      <SkillsModelSetting active={active} boot={boot} helper={info?.settings.helper} on={form.readSkills} onChange={value => set('readSkills', value)}>
        <div className="option-row">
          <SkillsChoices line={form.line} source={form.source} setLine={value => set('line', value)} setSource={value => set('source', value)} saving={saving} />
        </div>
      </SkillsModelSetting>
      <Tip>{t('每打一个岗位调用一次 AI，会用掉 Claude Code 或 Codex 的额度（或 API 费用）。选哪份简历是在本机比较关键词，不用额度。',
        'Each scored job is one AI call and uses your Claude Code or Codex allowance (or API credit). Choosing the resume is a keyword comparison on this computer and uses none.')}</Tip>
      {active ? <Usage landed={scoring.landed?.at(-1)?.seq ?? 0} provider={ai.provider} openItem={openItem} /> : null}
      <Tip>{t('也可以在 Claude Code / Claude Desktop 里通过 Dayjob MCP 让 Claude 读取岗位和简历、直接写回分析（设置 → AI → 连接 Claude（MCP））。',
        'You can also ask Claude in Claude Code or Claude Desktop to read jobs and your resume through the Dayjob MCP and write its analysis back (Settings → AI → Connect Claude (MCP)).')}</Tip>
      {error ? <p className="notice error">{error}</p> : null}
      {message ? <p className="notice">{message}</p> : null}
      <div className="form-actions">
        <button type="button" className="button" data-fx="sparkle" onClick={scoreAll} disabled={!boot.resumes.length || !validLimit} title={boot.resumes.length ? undefined : t('先上传简历', 'Upload a resume first')}><Sparkles size={15} />{t('给未打分的岗位打分', 'Score unscored jobs')}</button>
        <button type="submit" className="button primary" disabled={saving}><SavedLabel saved={saved}>{t('保存', 'Save')}</SavedLabel></button>
      </div>
    </form>
  );
}
