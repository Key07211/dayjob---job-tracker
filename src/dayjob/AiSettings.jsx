import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { ClaudeSignInButton } from './ClaudeSignIn.jsx';
import { usd } from './format.js';
import { serverText } from './server-text.js';
import { cue } from './groove/sound.js';
import { pop, shake } from './groove/fx.js';
import { ActionRow, ChoiceRow, Columns, Field, Group, Lamp, LinkRow, Row, StepRow, SwitchRow, Value } from './settings/controls.jsx';
import { useAutoSave, useFlashSaved } from './settings/autosave.js';
import { ScoreFormula, formulaForm, formulaFrom } from './ScoreFormula.jsx';
import { Select } from './groove/Picker.jsx';
import { ASSISTANT_ENGINES, CLAUDE_HELPERS, claudeReader, helperChoice, FAMILIES, ASSISTANT_PROVIDERS as PROVIDERS, PROVIDER_IDS, effortFor, effortsFor, modelInfo } from '../../server/jobs/scoring/models.mjs';
import { SkillsChoices, costLine } from './SkillsView.jsx';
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

// One kind of work and the model that does it: its rows save themselves, and the lamp says whether its service is ready.
function ModelGroup({ title, need, tip, children }) {
  const { t } = useI18n();
  const flashSaved = useFlashSaved();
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
    <Group className="model-row" title={title} tip={tip} side={need === null ? null : <Lamp on={!need} off={Boolean(need)}>{need || t('可用', 'Ready')}</Lamp>}>
      {children(save, busy)}
      {error ? <p className="notice error" role="alert">{error}</p> : null}
    </Group>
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
      const option = (value, title) => <option key={id + '|' + value} value={id + '|' + value}>{title}<span className="model-route"> · {label(id)}</span></option>;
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
  return <LinkRow label={id.endsWith('-cli') ? t('去登录', 'Sign in') : t('去填 API key', 'Add the API key')} onClick={() => openItem('settings', id.endsWith('-cli') ? 'ai-status' : 'api-keys')} />;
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
    <ModelGroup title={t('打分', 'Scoring')} need={options.need(ai.provider)}
      tip={<>{t('打分和技能读取可用 Claude Code 或 Codex 的订阅额度。ChatGPT Free 和 Go 仅可用 Luna，Terra 需要 Codex CLI 0.159.0 或更高版本。其他模型使用你配置的 Chat Completions 服务。',
        'Scoring and skills can use your Claude Code or Codex subscription. ChatGPT Free and Go offer only Luna. Terra requires Codex CLI 0.159.0 or later. Other models use your own Chat Completions service.')}
        {ai.provider === 'anthropic-api' && model?.fallback ? t('如果所选模型拒绝了某次请求，Anthropic 会自动换用备用模型重试一次。', ' If the chosen model declines a request, Anthropic retries it once with a fallback model.') : ''}</>}>{(save, busy) => (
      <>
        <Row label={t('服务', 'Service')}>
          <Select name="provider" aria-label={t('用哪个 AI', 'Provider')} value={ai.provider} disabled={busy} onChange={event => save(() => select('provider', event.target.value))}>
            {options.routes}
          </Select>
        </Row>
        <SetupLink id={ai.provider} choices={options} openItem={openItem} />
        <Row label={t('模型', 'Model')}>
          <Select name="model" aria-label={t('打分模型', 'Scoring model')} value={typed !== null ? CUSTOM : ai.provider + '|' + ai.model} disabled={busy}
            onChange={event => event.target.value === CUSTOM ? setTyped(ai.model) : save(() => select('choice', event.target.value))}>
            {options.models(ai.provider, ai.model, 'score')}
            <option value={CUSTOM}>{t('输入当前服务的模型 ID', 'Type a model ID for this provider')}</option>
          </Select>
        </Row>
        {custom ? <Field label={t('模型 ID', 'Model ID')}><input name="modelId" value={typed ?? ai.model} onChange={event => setTyped(event.target.value)} maxLength={100}
          placeholder={PROVIDERS[ai.provider].models[0]?.id || 'example/model'} autoFocus={typed !== null}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
          onBlur={() => {
            if (typed === null) return;
            if (typed.trim() === ai.model) setTyped(null);
            else save(() => select('model', typed));
          }} /></Field> : null}
        <Row label={t('推理强度', 'Reasoning effort')} tip={t('越高分析越细，但更慢、用量更多。', 'Higher levels take longer and use more tokens.')}>
          <Select name="effort" aria-label={t('推理强度', 'Reasoning effort')} value={effortFor(ai.provider, ai.model, ai.effort)} onChange={event => save(() => select('effort', event.target.value))} disabled={busy || !efforts.length}>
            <option value="">{t('模型默认', 'Model default')}{model?.defaultEffort ? ' · ' + t(...EFFORT_LABELS[model.defaultEffort]) : ''}</option>
            {efforts.map(level => <option key={level} value={level}>{t(...EFFORT_LABELS[level])}</option>)}
          </Select>
        </Row>
      </>
    )}</ModelGroup>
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
    <div className="set-stack" id="models" data-guide="models">
      <Columns>
        <ScoringModel ai={ai} reload={reload} options={options} openItem={openItem} />
        {info ? <div className="set-stack">
          <ModelGroup title={t('助手', 'Assistant')} need={options.need(engine)}
            tip={t('Codex 和 Gemini CLI 使用本机客户端，请先在终端登录；助手请求的网页操作由 Dayjob 核对和执行。切换服务商后，下一条消息会把当前对话的文字交给新服务商。在助手设置里连接 Gmail 或 Outlook，可独立读取验证邮件和查询申请状态。',
              'Sign in to Codex or Gemini CLI in your terminal first; Dayjob checks and performs the browser actions the assistant asks for. If you switch providers, the next message sends the text of this conversation to the new provider. Connect Gmail or Outlook in Assistant settings for independent verification and status checks.')}>{(save, busy) => (
            <>
              <Row label={t('服务', 'Service')}>
                <Select name="engine" aria-label={t('助手引擎', 'Assistant engine')} value={engine} disabled={busy}
                  onChange={event => save(() => assistant.saveSettings({ engine: event.target.value }))}>
                  {options.assistantRoutes}
                </Select>
              </Row>
              <SetupLink id={engine} choices={options} openItem={openItem} />
              <Row label={t('模型', 'Model')}>
                <Select name="assistantModel" aria-label={t('助手模型', 'Assistant model')} value={engine + '|' + (models[engine] || '')} disabled={busy}
                  onChange={event => save(() => pickAssistant(event.target.value))}>
                  {options.models(engine, models[engine], 'assistant')}
                </Select>
              </Row>
            </>
          )}</ModelGroup>
          <ModelGroup title={t('跑腿', 'Helper')} need={selected ? options.need(selected.engine) : null}
            tip={<>{info.browser ? t('助手读完页面、写好填表计划后，由跑腿模型填写，Dayjob 逐项核对。跑腿模型不能提交、登录或查看密码和文件内容。关闭后由助手自己填写。',
              'The assistant plans what to fill in, the helper fills it in and Dayjob checks each field. The helper cannot submit, sign in or see passwords or file contents. Turn it off to have the assistant fill in every field. ') : ''}
              {t('跑腿服务商会收到填表计划和所需的页面信息。只在同一服务内重试，剩余工作交回助手。Claude 读取技能时仍用 Claude 的跑腿模型，默认是 Haiku 5.5。价格未知时，定时任务的预算无法限制这些调用。',
                'The helper provider receives the form plan and relevant page information. Retries stay on that service. The assistant handles anything left. Claude skills reading keeps its Claude helper, Haiku 5.5 by default. A schedule’s budget cannot limit calls with unknown prices.')}</>}>{(save, busy) => (
            <>
              <Row label={t('模型', 'Model')}>
                <Select name="helper" aria-label={t('跑腿模型', 'Helper model')} value={helperValue} disabled={busy} onChange={event => save(() => assistant.saveSettings({ helper: event.target.value }))}>
                  <option value="off">{t('关', 'Off')}</option>
                  {options.models(selected?.engine, selected?.model, 'helper')}
                </Select>
              </Row>
              {selected ? <SetupLink id={selected.engine} choices={options} openItem={openItem} /> : null}
            </>
          )}</ModelGroup>
        </div> : null}
      </Columns>
      <Group><LinkRow className="manage-accounts" label={t('管理登录和 API key', 'Manage sign-ins and API keys')} onClick={() => openItem('settings', 'api-keys')} /></Group>
    </div>
  );
}

// Both commands can be set independently of the current scoring provider.
// Checking again uses the saved paths for the scorer and for the assistant.
export function AccountStatus({ ai, status, reload }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  const commands = { claudeCommand: ai.claudeCommand || '', codexCommand: ai.codexCommand || '' };
  const { form, set, saved: clearSaved, dirty } = useSettingsDraft(commands, { quiet: true });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(null);
  const statusIcon = useRef(null);
  const scoring = checked?.previous === status.scoring ? checked.result : status.scoring;
  const engine = info?.settings.engine;
  const state = info?.engines[engine];
  const helperState = info?.engines[helperChoice(info?.settings.helper, engine)?.engine];
  const signedOut = status.claude?.signedOut || (scoring.provider === 'claude-cli' && scoring.signedOut);

  async function refresh(button) {
    setBusy(true);
    setError('');
    try {
      const next = await api('/api/scoring/status?refresh=1');
      setChecked({ previous: status.scoring, result: next });
      void assistant.refresh();
      if (next.available) { cue('success'); requestAnimationFrame(() => pop(statusIcon.current, 1.35)); }
      else shake(button);
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }

  const auto = useAutoSave({ dirty, stamp: JSON.stringify(form), save: async () => {
    setError('');
    try {
      await api('/api/settings', { method: 'PATCH', body: { ai: changes(commands, form) } });
      await reload();
      clearSaved();
      void refresh();
      return true;
    } catch (failure) { setError(failure.message); return false; }
  } });
  const expired = engine === 'claude-cli' && signedOut;
  const assistantReady = Boolean(state?.available && state.authenticated !== null && !expired);
  const helperReady = Boolean(helperState?.available && helperState.authenticated !== null);
  const lamp = ready => <Lamp on={ready} off={!ready}>{ready ? t('就绪', 'Ready') : t('不可用', 'Not available')}</Lamp>;

  return (
    <Group id="ai-status" data-guide="accounts" title={t('状态与路径', 'Status & paths')} as="h2" help={<GuideHelp id="accounts" />}>
      <div className="set-lines" {...auto}>
        <Row className="scoring-status" label={t('打分', 'Scoring')} sub={serverText(scoring.detail)}><span ref={statusIcon}>{lamp(scoring.available)}</span></Row>
        {state && !state.unchecked ? <Row label={t('助手', 'Assistant')} sub={expired ? t('Claude Code 登录已过期', "Claude Code's sign-in has expired") : serverText(state.detail)}>{lamp(assistantReady)}</Row> : null}
        {helperState && !helperState.unchecked ? <Row label={t('跑腿', 'Helper')} sub={serverText(helperState.detail)}>{lamp(helperReady)}</Row> : null}
        {signedOut ? <Row className="claude-sign-in-line" label={t('Claude Code 登录已过期', "Claude Code's sign-in has expired")}><ClaudeSignInButton className="button small" /></Row> : null}
        <ActionRow className="check-status" icon={RefreshCw} data-fx="refresh" onClick={event => refresh(event.currentTarget)} disabled={busy}>{busy ? t('检测中…', 'Checking…') : t('重新检测', 'Check again')}</ActionRow>
        <Field label={t('Claude Code 路径', 'Claude Code path')} tip={t('找不到时填写，例如 C:\\Users\\你\\.local\\bin\\claude.exe', 'Fill in if it is not found, e.g. C:\\Users\\you\\.local\\bin\\claude.exe')}>
          <input name="claudeCommand" value={form.claudeCommand} onChange={event => set('claudeCommand', event.target.value)} placeholder={t('自动查找', 'Found automatically')} maxLength={1024} /></Field>
        <Field label={t('Codex 路径', 'Codex path')} tip={t('找不到时填写，例如 C:\\Users\\你\\AppData\\Roaming\\npm\\codex.cmd', 'Fill in if it is not found, e.g. C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd')}>
          <input name="codexCommand" value={form.codexCommand} onChange={event => set('codexCommand', event.target.value)} placeholder={t('自动查找', 'Found automatically')} maxLength={1024} /></Field>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
    </Group>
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
  const scored = (label, item) => (
    <Row label={label} sub={item.measured ? [tokens(item), t(`平均每次 ${n(item.inputTokens / item.measured)} / ${n(item.outputTokens / item.measured)}`, `${n(item.inputTokens / item.measured)} / ${n(item.outputTokens / item.measured)} per score`)].join(' · ') + cost(item) : null}>
      <Value>{item.calls ? t(`${n(item.calls)} 次`, `${n(item.calls)} scored`) : t('还没有打分', 'Nothing scored yet')}</Value></Row>
  );
  const { today, month, last } = usage;
  const lastLine = last?.measured ? [
    t(`输入 ${n(last.inputTokens)}${last.cachedTokens ? `（其中 ${n(last.cachedTokens)} 来自缓存）` : ''} · 输出 ${n(last.outputTokens)}`,
      `${n(last.inputTokens)} in${last.cachedTokens ? ` (${n(last.cachedTokens)} from cache)` : ''} · ${n(last.outputTokens)} out`),
    last.durationMs ? t(`${n(last.durationMs / 1000)} 秒`, `${n(last.durationMs / 1000)} s`) : '', last.model || '',
  ].filter(Boolean).join(' · ') : '';
  return (
    <Group title={t('用量', 'Usage')} tip={<>{t('数字是 AI 自己报告的 token 数，加入这项记录之前的打分不在内。输入包括简历、岗位描述，以及 AI 工具自己附带的内容。',
        'These are token counts as the AI reports them; scores made before this was added are not counted. Input covers the resume, the posting, and whatever the AI tool adds itself.')}
        {provider === 'codex-cli' ? t(' Codex 不报告 token 数，所以只记次数。', ' Codex does not report tokens, so only the calls are counted.') : ''}
        {t(' 美元是按公开标价折算的；本机 Claude Code 和 Codex 走订阅，不另外扣钱。', ' Dollars are worked out from list prices; Claude Code and Codex on this computer run on a subscription and cost nothing extra.')}</>}>
      {scored(t('今天', 'Today'), today.score)}
      {scored(t('近 30 天', 'Last 30 days'), month.score)}
      {lastLine ? <Row label={t('最近一次', 'Latest score')} sub={lastLine} /> : null}
      {month.assistant?.calls ? <Row label={t('助手，近 30 天', 'Assistant, 30 days')} sub={month.assistant.measured ? tokens(month.assistant) + cost(month.assistant) : null}><Value>{t(`${n(month.assistant.calls)} 次`, `${n(month.assistant.calls)} ${month.assistant.calls === 1 ? 'call' : 'calls'}`)}</Value></Row> : null}
      {month.other.calls ? <Row label={t('搜索建议和读取资料，近 30 天', 'Search suggestions and profile reads, 30 days')} sub={month.other.measured ? tokens(month.other) + cost(month.other) : null}><Value>{t(`${n(month.other.calls)} 次`, `${n(month.other.calls)} ${month.other.calls === 1 ? 'call' : 'calls'}`)}</Value></Row> : null}
      <LinkRow className="usage-spend" label={t('API 消费', 'API spending')} onClick={() => openItem('settings', 'api-spend')} />
    </Group>
  );
}

// Skills always use the scoring route. The one Claude entry for each
// route displays its helper, which can be changed in the Models screen.
function SkillsModelPicker({ boot, info, codex, reload, openItem }) {
  const { t } = useI18n();
  const { ai } = boot.settings;
  const options = choices(ai, info, boot.claude?.signedOut, codex, t);
  const current = PROVIDERS[ai.provider].family === 'claude' ? '' : ai.model;
  const flashSaved = useFlashSaved();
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
      flashSaved();
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  return (
    <>
      <Row label={t('读取模型', 'Reading model')} tip={t('和打分共用：选择后立即更改打分服务和模型。Claude 读取技能时用跑腿模型，保留所选 Claude 打分模型。',
        'Shared with scoring: choosing here immediately changes scoring too. Claude uses its helper for skills and keeps the selected Claude scoring model.')}>
        <Select aria-label={t('技能读取模型', 'Skills model')} data-skills-model="picker" disabled={busy} value={ai.provider + '|' + current}
          onChange={event => choose(event.target.value)}>{options.models(ai.provider, current, 'skills')}</Select>
      </Row>
      <SetupLink id={ai.provider} choices={options} openItem={openItem} />
      <LinkRow label={t('选择 Claude 跑腿模型', 'Choose a Claude helper')} onClick={() => openItem('settings', 'models')} />
      {error ? <p role="alert" className="notice error">{error}</p> : null}
    </>
  );
}

function SkillsModelSetting({ boot, on, onChange, helper, active }) {
  const { t } = useI18n();
  const [perPosting, setPerPosting] = useState(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api('/api/skills/model?resume=all').then(value => { if (!cancelled) setPerPosting(value.perPosting); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, boot.settings.ai.provider, boot.settings.ai.model, boot.settings.ai.compatibleModel, helper]);
  return (
    <SwitchRow className="skills-model-switch" data-skills-model="switch" checked={on} onChange={event => onChange(event.target.checked)} label={t('打分时用模型读职位描述', 'Read descriptions with the model')}
      sub={perPosting ? t(`每个岗位${costLine(perPosting, t)}`, `Each posting takes ${costLine(perPosting, t)}`) : null}
      tip={t('打开后，新打分的岗位会顺带读一次；以前的岗位要在技能需求页看过数量和费用、点了按钮才读。只发职位描述，不发简历。',
        'Once on, each newly scored posting is read once; the earlier ones only after the skills page shows their count and cost and you press its button. Only the description goes out, never your resume.')} />
  );
}

export function ScoringSettings({ boot, codex, reload, scoring, openItem, active }) {
  const { t } = useI18n();
  const { ai, skills } = boot.settings;
  const { info } = useAssistant();
  const stored = { language: ai.language, scoreMode: ai.scoreMode, maxPerRun: ai.maxPerRun, parallel: ai.parallel, lowScore: ai.lowScore,
    ...formulaForm(ai), readSkills: skills?.model === true, line: skills.line, source: skills.source };
  const { form, set, edit, saved: clearSaved, dirty } = useSettingsDraft(stored, { quiet: true });
  const previousLimit = useRef(40);
  const noLimit = form.maxPerRun === 0;
  const limit = Number(form.maxPerRun);
  const whole = (value, min, max) => value !== '' && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
  const validLimit = noLimit || whole(form.maxPerRun, 1, 1000);
  const typed = formulaFrom(form);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function toggleLimit(checked) {
    if (checked) previousLimit.current = form.maxPerRun;
    set('maxPerRun', checked ? 0 : previousLimit.current);
  }

  const auto = useAutoSave({ dirty, stamp: JSON.stringify(form), valid: Boolean(typed) && validLimit && whole(form.parallel, 1, 8) && whole(form.lowScore, 1, 100), save: async () => {
    setError('');
    setMessage('');
    try {
      const body = scorePatch(stored, form, typed);
      if (Object.keys(body).length) await api('/api/settings', { method: 'PATCH', body });
      await reload();
      clearSaved();
      return true;
    } catch (failure) { setError(failure.message); return false; }
  } });
  async function scoreAll() {
    setMessage('');
    setError('');
    try { await api('/api/scores', { method: 'POST', body: { limit } }); setMessage(t('已开始给未打分的岗位打分。', 'Scoring the unscored jobs.')); }
    catch (failure) { setError(failure.message); }
  }

  return (
    <div className="set-stack" id="scoring" data-guide="scoring" {...auto}>
      <Columns>
        <Group className="scoring-settings" title={t('数量', 'Amounts')}>
          <StepRow name="maxPerRun" label={t('每次最多打分', 'Scores per run')} min={1} max={1000} by={10} required disabled={noLimit} value={noLimit ? '' : form.maxPerRun} onChange={value => set('maxPerRun', value)}
            tip={t('每次抓取或批量打分可设为 1 到 1000 个。手动勾选的岗位会全部打分。', 'Choose 1–1000 jobs per search or batch. Every job you tick by hand is scored.')} />
          <SwitchRow className="score-limit" checked={noLimit} onChange={event => toggleLimit(event.target.checked)} label={t('不限数量', 'No limit')} />
          <StepRow name="parallel" label={t('同时打几个', 'At the same time')} min={1} max={8} required value={form.parallel} onChange={value => set('parallel', value)}
            tip={t('可设为 1 到 8 个。每个岗位调用一次 AI，消耗你的订阅额度或 API 余额。', 'Choose 1–8 jobs at a time. Each job uses one AI call against your plan allowance or API credit.')} />
          <StepRow name="lowScore" label={t('低分线', 'Low-score line')} min={1} max={100} by={5} required value={form.lowScore} onChange={value => set('lowScore', value)}
            tip={t('在“今日岗位”点“剔除”会把低于此分数的新岗位移到“不感兴趣”。已收藏的岗位不会移动。', 'The Remove button on Today moves new jobs below this score to Not interested. Saved jobs are never moved.')} />
          <Row label={t('分析语言', 'Analysis language')}>
            <Select name="language" aria-label={t('分析语言', 'Analysis language')} value={form.language} onChange={event => set('language', event.target.value)}>
              <option value="zh">{t('中文', 'Chinese')}</option><option value="en">{t('英文', 'English')}</option>
            </Select>
          </Row>
        </Group>
        <Group title={t('什么时候打分', 'When to score')} tip={t('每打一个岗位调用一次 AI，会用掉 Claude Code 或 Codex 的额度（或 API 费用）。选哪份简历是在本机比较关键词，不用额度。也可以在 Claude Code / Claude Desktop 里通过 Dayjob MCP 让 Claude 读取岗位和简历、直接写回分析（设置 → AI → 连接 Claude）。',
          'Each scored job is one AI call and uses your Claude Code or Codex allowance (or API credit). Choosing the resume is a keyword comparison on this computer and uses none. You can also ask Claude in Claude Code or Claude Desktop to read jobs and your resume through the Dayjob MCP and write its analysis back (Settings → AI → Connect Claude).')}>
          {SCORE_MODES.map(mode => <ChoiceRow key={mode.id} name="scoreMode" value={mode.id} checked={form.scoreMode === mode.id} onChange={() => set('scoreMode', mode.id)} label={t(...mode.label)} tip={t(...mode.detail)} />)}
          <ActionRow icon={Sparkles} data-fx="sparkle" onClick={scoreAll} disabled={!boot.resumes.length || !validLimit} title={boot.resumes.length ? undefined : t('先上传简历', 'Upload a resume first')}>{t('给未打分的岗位打分', 'Score unscored jobs')}</ActionRow>
          {message ? <p className="set-note" role="status">{message}</p> : null}
        </Group>
      </Columns>
      {error ? <p className="notice error">{error}</p> : null}
      <ScoreFormula value={form} onChange={edit} />
      <Columns>
        <Group title={t('技能需求', 'Skills')}>
          <SkillsModelSetting active={active} boot={boot} helper={info?.settings.helper} on={form.readSkills} onChange={value => set('readSkills', value)} />
          <SkillsModelPicker boot={boot} codex={codex} info={info} reload={reload} openItem={openItem} />
          <SkillsChoices rows line={form.line} source={form.source} setLine={value => set('line', value)} setSource={value => set('source', value)} />
        </Group>
        {active ? <Usage landed={scoring.landed?.at(-1)?.seq ?? 0} provider={ai.provider} openItem={openItem} /> : null}
      </Columns>
    </div>
  );
}
