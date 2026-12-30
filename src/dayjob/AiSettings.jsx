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
import { ASSISTANT_ENGINES, CLAUDE_HELPERS, claudeReader, helperChoice, FAMILIES, ASSISTANT_PROVIDERS as PROVIDERS, PROVIDER_IDS, effortFor, effortsFor, modelInfo } from '../../server/jobs/scoring/models.mjs';
import { Tip } from './Tip.jsx';
import { SkillsChoices, SkillsModelSwitch } from './SkillsView.jsx';
import { assistant, useAssistant } from './assistant/store.js';
import { GuideHelp } from './guide/GuideHelp.jsx';
import { changes, modelPatch, scorePatch, useDirty, useSettingsDraft } from './settings-draft.js';

const SCORE_MODES = [
  { id: 'auto', label: ['每次抓取后自动打分', 'After every search'],
    detail: ['先给新岗位打分，再补以前没打分的岗位，直到达到每次上限。', 'Score new jobs first, then older unscored jobs, up to the limit you set.'] },
  { id: 'saved', label: ['只给收藏的岗位打分', 'Only jobs I save'],
    detail: ['收藏时打分。每次抓取后只补打还没打分的收藏岗位。', 'Score a job when you save it. After a search, catch up on unscored saved jobs only.'] },
  { id: 'manual', label: ['只在我点的时候打分', 'Only when I ask'],
    detail: ['在岗位详情点“AI 打分”，或在列表里勾选几个一起打分。', 'Click “Score with AI” on a job, or tick a few in the list and score them together.'] },
];

const FAMILY_NAMES = { claude: ['Claude', 'Claude'], openai: ['ChatGPT', 'ChatGPT'], gemini: ['Gemini', 'Gemini'], compatible: ['其他模型', 'Other models'] };
const ROUTES = { 'claude-cli': 'Claude Code', 'anthropic-api': 'Claude API', 'codex-cli': 'Codex', 'gemini-cli': 'Gemini CLI', 'openai-api': 'OpenAI API', 'gemini-api': 'Gemini API' };
const MODEL_TAGS = { recommended: ['推荐', 'recommended'], top: ['最强', 'most capable'], fast: ['快、省', 'fast, cheap'], older: ['旧版', 'older'] };
const EFFORT_LABELS = { minimal: ['最低', 'Minimal'], low: ['低（更快更省）', 'Low (faster, cheaper)'], medium: ['中', 'Medium'], high: ['高（更细致）', 'High (more thorough)'],
  xhigh: ['很高', 'Extra high'], max: ['最高（最慢、用量最多）', 'Max (slowest, uses the most)'] };
const CLI_DEFAULT = { 'claude-cli': ['跟随 Claude Code 的设置', 'Claude Code\'s own setting'], 'codex-cli': ['Codex 默认模型', 'Codex default'], 'gemini-cli': ['Gemini CLI 默认模型', 'Gemini CLI default'] };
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

// All pickers share the same four groups. Include the route in
// the value since some model IDs work both on a subscription and with a key.
function choices(ai, info, signedOut, codex, t) {
  const ready = {
    'claude-cli': !signedOut && info?.engines['claude-cli']?.available,
    'codex-cli': info?.engines['codex-cli'] && !info.engines['codex-cli'].unchecked ? info.engines['codex-cli'].available : codex?.available,
    'gemini-cli': info?.engines['gemini-cli']?.authenticated,
    'anthropic-api': ai.hasApiKey || ai.apiKeyFromEnv,
    'openai-api': ai.hasOpenaiApiKey || ai.openaiKeyFromEnv,
    'gemini-api': ai.hasGeminiApiKey || ai.geminiKeyFromEnv,
    'compatible-api': ai.hasCompatibleApiKey && ai.compatibleModel,
  };
  const name = id => ROUTES[id] || t(...FAMILY_NAMES.compatible);
  const need = id => ready[id] ? '' : info?.engines[id]?.authenticated === null ? t('首次使用时验证登录', 'Sign-in not yet verified') : info?.engines[id]?.unchecked ? t('选中后检测', 'Check on selection') : id.endsWith('-cli')
    ? ((id === 'claude-cli' ? signedOut || info?.engines[id]?.signedOut : id === 'codex-cli' && (info?.engines[id]?.signedOut || codex?.signedOut)) ? t('需登录', 'Sign in') : t('需安装并登录', 'Install and sign in'))
    : id === 'compatible-api' && !ai.compatibleModel ? t('需地址、密钥和模型 ID', 'Set URL, key and model ID') : t('缺少 API key', 'API key needed');
  const label = id => [name(id), need(id)].filter(Boolean).join(' · ');
  function groups(options, ids = PROVIDER_IDS) {
    return FAMILIES.map(family => <optgroup key={family} label={t(...FAMILY_NAMES[family])}>
      {ids.filter(id => PROVIDERS[id].family === family).map(options)}
    </optgroup>);
  }
  const routes = groups(id => <option key={id} value={id}>{label(id)}</option>);
  const assistantRoutes = groups(id => <option key={id} value={id}>{label(id)}</option>, ASSISTANT_ENGINES);
  function models(current, stored, kind) {
    const helper = kind === 'helper';
    return groups(id => {
      const { family, models, defaultModel } = PROVIDERS[id];
      const claudeSkills = kind === 'skills' && family === 'claude';
      const option = (value, title) => <option key={id + '|' + value} value={id + '|' + value}>{title} · {label(id)}</option>;
      if (claudeSkills) {
        const reader = claudeReader(info?.settings);
        return option('', modelInfo(id, reader).name);
      }
      if (helper) {
        if (id === 'compatible-api') return [
          option('', ai.compatibleModel || t('自定义模型', 'Custom model')),
          id === current && stored ? option(stored, stored) : null,
        ];
        return models.filter(item => family !== 'claude' || CLAUDE_HELPERS.includes(item.id))
          .map(item => option(item.id, item.name + (item.id === CLAUDE_HELPERS[0] ? t('（默认）', ' (default)') : '')));
      }
      const fallback = CLI_DEFAULT[id] ? t(...CLI_DEFAULT[id]) : defaultModel
        ? t(`默认（${modelInfo(id, '').name}）`, `Default (${modelInfo(id, '').name})`) : ai.compatibleModel || t('自定义模型', 'Custom model');
      return [
        option('', fallback),
        id === current && stored && !listed(id, stored) ? option(stored, stored) : null,
        ...models.map(item => option(item.id, item.name + (item.tag ? ' · ' + t(...MODEL_TAGS[item.tag]) : ''))),
      ];
    }, helper || kind === 'assistant' ? ASSISTANT_ENGINES : PROVIDER_IDS);
  }
  return { routes, assistantRoutes, models, need };
}

function SetupLink({ id, choices, openItem }) {
  const { t } = useI18n();
  const missing = choices.need(id);
  if (!missing && id !== 'compatible-api') return null;
  return <button type="button" className="link" onClick={() => openItem('settings', id.endsWith('-cli') ? 'ai-status' : 'api-keys')}>
    {t('设置 → AI → 账号与花费', 'Settings → AI → Accounts & spending')}</button>;
}

function scoringSelection(ai, value) {
  const [provider, model] = value.split('|');
  return { provider, model, effort: effortFor(provider, model, ai.effort) };
}

function ScoringModel({ ai, reload, options, openItem }) {
  const { t } = useI18n();
  const [typed, setTyped] = useState(null);
  useDirty(typed !== null && typed.trim() !== ai.model);
  const model = modelInfo(ai.provider, ai.model);
  const efforts = effortsFor(ai.provider, ai.model);
  const custom = typed !== null || (Boolean(ai.model) && !listed(ai.provider, ai.model));
  const select = async (key, value) => {
    const patch = key === 'choice' ? scoringSelection(ai, value) : modelPatch(ai, key, value);
    await api('/api/settings', { method: 'PATCH', body: { ai: patch } });
    await reload();
    if (key !== 'effort') setTyped(current => current === typed ? null : current);
  };
  return (
    <ModelRow title={t('打分', 'Scoring')}>{(save, busy) => (
      <>
        <div>
          <label>{t('用哪个 AI', 'Provider')}
            <Select name="provider" aria-label={t('用哪个 AI', 'Provider')} value={ai.provider} disabled={busy} onChange={event => save(() => select('provider', event.target.value))}>
              {options.routes}
            </Select>
          </label>
          <SetupLink id={ai.provider} choices={options} openItem={openItem} />
          {ai.provider === 'anthropic-api' && model?.fallback ? <Tip>{t('如果所选模型拒绝了某次请求，Anthropic 会自动换用备用模型重试一次。',
            'If the chosen model declines a request, Anthropic retries it once with a fallback model.')}</Tip> : null}
        </div>
        <div className="model-id">
          <label>{t('模型', 'Model')}
            <Select name="model" aria-label={t('打分模型', 'Scoring model')} value={typed !== null ? CUSTOM : ai.provider + '|' + ai.model} disabled={busy}
              onChange={event => event.target.value === CUSTOM ? setTyped(ai.model) : save(() => select('choice', event.target.value))}>
              {options.models(ai.provider, ai.model, 'score')}
              <option value={CUSTOM}>{t('输入当前服务的模型 ID', 'Type a model ID for this provider')}</option>
            </Select>
          </label>
          {custom ? <input name="modelId" value={typed ?? ai.model} onChange={event => setTyped(event.target.value)} maxLength={100}
            placeholder={PROVIDERS[ai.provider].models[0]?.id || 'example/model'} aria-label={t('模型 ID', 'Model ID')} autoFocus={typed !== null}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
            onBlur={() => {
              if (typed === null) return;
              if (typed.trim() === ai.model) setTyped(null);
              else save(() => select('model', typed));
            }} /> : null}
        </div>
        <label>{t('推理强度', 'Reasoning effort')}
          <Select name="effort" aria-label={t('推理强度', 'Reasoning effort')} value={effortFor(ai.provider, ai.model, ai.effort)} onChange={event => save(() => select('effort', event.target.value))} disabled={busy || !efforts.length}>
            <option value="">{t('模型默认', 'Model default')}{model?.defaultEffort ? ' · ' + t(...EFFORT_LABELS[model.defaultEffort]) : ''}</option>
            {efforts.map(level => <option key={level} value={level}>{t(...EFFORT_LABELS[level])}</option>)}
          </Select>
          <Tip>{t('越高分析越细，但更慢、用量更多。', 'Higher levels take longer and use more tokens.')}</Tip>
        </label>
      </>
    )}</ModelRow>
  );
}

export function ModelSettings({ ai, codex, reload, openItem, signedOut }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  const { engine, models, helper } = info?.settings || {};
  const options = choices(ai, info, signedOut, codex, t);
  const selected = helperChoice(helper, engine);
  const helperValue = selected ? selected.engine + '|' + selected.model : 'off';
  function pickAssistant(value) {
    const [engine, model] = value.split('|');
    return assistant.saveSettings({ engine, models: { [engine]: model } });
  }
  return (
    <section className="card-section" id="models" data-guide="models">
      <h2><Cpu size={18} />{t('模型', 'Models')}<GuideHelp id="models" /></h2>
      <Tip>{t('打分和技能读取可用 Claude Code 或 Codex 的订阅额度。ChatGPT Free 和 Go 仅可用 Luna，Terra 需要 Codex CLI 0.159.0 或更高版本。其他模型使用你配置的 Chat Completions 服务。',
        'Scoring and skills can use your Claude Code or Codex subscription. ChatGPT Free and Go offer only Luna. Terra requires Codex CLI 0.159.0 or later. Other models use your own Chat Completions service.')}</Tip>
      <button type="button" className="link" onClick={() => openItem('settings', 'api-keys')}>{t('管理登录和 API key', 'Manage sign-ins and API keys')}</button>
      <ScoringModel ai={ai} reload={reload} options={options} openItem={openItem} />
      {info ? (
        <ModelRow title={t('助手', 'Assistant')}>{(save, busy) => (
          <>
            <label>{t('引擎', 'Engine')}
              <Select name="engine" aria-label={t('助手引擎', 'Assistant engine')} value={engine} disabled={busy}
                onChange={event => save(() => assistant.saveSettings({ engine: event.target.value }))}>
                {options.assistantRoutes}
              </Select>
              <SetupLink id={engine} choices={options} openItem={openItem} />
              <Tip>{t('Codex 和 Gemini CLI 使用本机客户端。请先在终端登录。助手请求的网页操作由 Dayjob 核对和执行。',
                'Sign in to Codex or Gemini CLI in your terminal first. Dayjob checks and performs the requested browser actions.')}</Tip>
              <Tip>{t('在助手设置里连接 Gmail 或 Outlook，可独立读取验证邮件和查询申请状态。',
                'Connect Gmail or Outlook in Assistant settings for independent verification and status checks.')}</Tip>
            </label>
            <label>{t('模型', 'Model')}
              <Select name="assistantModel" aria-label={t('助手模型', 'Assistant model')} value={engine + '|' + (models[engine] || '')} disabled={busy}
                onChange={event => save(() => pickAssistant(event.target.value))}>
                {options.models(engine, models[engine], 'assistant')}
              </Select>
              <Tip>{t('切换服务商后，下一条消息会把当前对话的文字交给新服务商。',
                'If you switch providers, the next message sends the text of this conversation to the new provider.')}</Tip>
            </label>
          </>
        )}</ModelRow>
      ) : null}
      {info ? (
        <ModelRow title={t('跑腿', 'Helper')}>{(save, busy) => (
          <label>{t('跑腿模型', 'Helper model')}
            <Select name="helper" aria-label={t('跑腿模型', 'Helper model')} value={helperValue} disabled={busy} onChange={event => save(() => assistant.saveSettings({ helper: event.target.value }))}>
              <option value="off">{t('关', 'Off')}</option>
              {options.models(selected?.engine, selected?.model, 'helper')}
            </Select>
            {selected ? <SetupLink id={selected.engine} choices={options} openItem={openItem} /> : null}
            {info.browser ? <Tip>{t('助手读完页面、写好填表计划后，由跑腿模型填写，Dayjob 逐项核对。跑腿模型不能提交、登录或查看密码和文件内容。关闭后由助手自己填写。',
              'The assistant plans what to fill in, the helper fills it in and Dayjob checks each field. The helper cannot submit, sign in or see passwords or file contents. Turn it off to have the assistant fill in every field.')}</Tip> : null}
            <Tip>{t('跑腿服务商会收到填表计划和所需的页面信息。只在同一服务内重试，剩余工作交回助手。Claude 读取技能时仍用 Claude 的跑腿模型，默认是 Haiku 5.5。',
              'The helper provider receives the form plan and relevant page information. Retries stay on that service. The assistant handles anything left. Claude skills reading keeps its Claude helper, Haiku 5.5 by default.')}</Tip>
            <Tip>{t('价格未知时，定时任务的预算无法限制这些调用。', 'A schedule’s budget cannot limit calls with unknown prices.')}</Tip>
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
  const helperState = info?.engines[helperChoice(info?.settings.helper, engine)?.engine];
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
      {state && !state.unchecked ? (
        <p className={`status-line ${state.available && state.authenticated !== null && !(engine === 'claude-cli' && signedOut) ? 'ok' : 'off'}`}>
          {t('助手', 'Assistant')} · {engine === 'claude-cli' && signedOut ? t('Claude Code 登录已过期', "Claude Code's sign-in has expired")
            : state.authenticated === null ? serverText(state.detail)
              : state.available ? (engine === 'claude-cli' ? t(`已找到 ${state.detail}`, `Found ${state.detail}`) : serverText(state.detail) + t(' · 已就绪', ' · Ready'))
              : serverText(state.detail)}
        </p>
      ) : null}
      {helperState && !helperState.unchecked ? <p className={`status-line ${helperState.available && helperState.authenticated !== null ? 'ok' : 'off'}`}>
        {t('跑腿', 'Helper')} · {serverText(helperState.detail)}
      </p> : null}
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
  const cost = item => [item.unpriced ? t('有调用费用未知', 'Some costs unknown') : '', item.costUsd > 0 ? usd(item.costUsd) : '', item.planUsd > 0 ? t(`订阅部分按 API 价约 ${usd(item.planUsd)}`, `subscription calls about ${usd(item.planUsd)} at API prices`) : '']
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
        {month.assistant?.calls ? <><dt>{t('助手', 'Assistant')}</dt><dd>{t(`近 30 天调用 ${n(month.assistant.calls)} 次`, `${n(month.assistant.calls)} ${month.assistant.calls === 1 ? 'call' : 'calls'} in 30 days`)}{month.assistant.measured ? ` · ${tokens(month.assistant)}` : ''}{cost(month.assistant)}</dd></> : null}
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

// Skills always use the scoring route. The one Claude entry for each
// route displays its helper, which can be changed in the Models screen.
function SkillsModelPicker({ boot, info, codex, reload, openItem }) {
  const { t } = useI18n();
  const { ai } = boot.settings;
  const options = choices(ai, info, boot.claude?.signedOut, codex, t);
  const current = PROVIDERS[ai.provider].family === 'claude' ? '' : ai.model;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function choose(value) {
    const selected = scoringSelection(ai, value);
    const patch = PROVIDERS[selected.provider].family === 'claude' ? modelPatch(ai, 'provider', selected.provider) : selected;
    setBusy(true);
    setError('');
    try {
      await api('/api/settings', { method: 'PATCH', body: { ai: patch } });
      await reload();
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  return (
    <div className="skills-reader">
      <label>{t('技能读取模型（与打分共用）', 'Skills model (shared with scoring)')}
        <Select aria-label={t('技能读取模型', 'Skills model')} data-skills-model="picker" disabled={busy} value={ai.provider + '|' + current}
          onChange={event => choose(event.target.value)}>{options.models(ai.provider, current, 'skills')}</Select>
      </label>
      <Tip>{t('选择后立即更改打分服务和模型。Claude 读取技能时用跑腿模型，保留所选 Claude 打分模型。',
        'Choosing here immediately changes scoring too. Claude uses its helper for skills and keeps the selected Claude scoring model.')}</Tip>
      <SetupLink id={ai.provider} choices={options} openItem={openItem} />
      <button type="button" className="link" onClick={() => openItem('settings', 'models')}>{t('选择 Claude 跑腿模型', 'Choose a Claude helper')}</button>
      {error ? <p role="alert" className="notice error">{error}</p> : null}
    </div>
  );
}

function SkillsModelSetting({ boot, on, onChange, helper, active, children }) {
  const [perPosting, setPerPosting] = useState(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api('/api/skills/model?resume=all').then(value => { if (!cancelled) setPerPosting(value.perPosting); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, boot.settings.ai.provider, boot.settings.ai.model, boot.settings.ai.compatibleModel, helper]);
  return (
    <div className="skills-model-setting">
      {children}
      <SkillsModelSwitch on={on} perPosting={perPosting} onChange={onChange} />
    </div>
  );
}

export function ScoringSettings({ boot, codex, reload, scoring, openItem, active }) {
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
      <SkillsModelPicker boot={boot} codex={codex} info={info} reload={reload} openItem={openItem} />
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
