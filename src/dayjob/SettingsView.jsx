import { TierSettings } from './application/Tiers.jsx';
import { ReviewSettings, ReviewStatus } from './application/ReviewSettings.jsx';
import { Layers } from 'lucide-react';
import { followHeading, groups, guideScreen, screenFor } from './settings-screens.js';
import { AgentControl, AutoSubmit, AutoTrack } from './BrowserView.jsx';
import { StatusCheckSettings } from './assistant/StatusCheck.jsx';
import { SkillWordsSettings } from './SkillsView.jsx';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bell, Bot, BriefcaseBusiness, Cpu, Palette, Sparkles, Volume2, BookOpen, CheckCircle2, CircleHelp, ChevronDown, ChevronUp, Clock3, Download, Eye, EyeOff, FileUp, FolderOpen, Globe, KeyRound, KeySquare, LampDesk, Link2, LoaderCircle, Lock, LockOpen, Monitor, Pencil, Plus, Power, RefreshCw, Search,
  ShieldAlert, Sun, Trash2, Wallet, X } from 'lucide-react';
import { api } from '../api.js';
import { COMPATIBLE_CONTEXT } from '../../server/jobs/scoring/models.mjs';
import { LanguageSwitch, useI18n } from '../i18n.jsx';
import { serverText } from './server-text.js';
import { AccountStatus, ModelSettings, ScoringSettings } from './AiSettings.jsx';
import { DraftScreen, searchForm, searchPatch, sourceNumbers, useDirty, useSettingsDraft } from './settings-draft.js';
import { assistant, useAssistant } from './assistant/store.js';
import { AssistantSettings } from './assistant/AssistantSettings.jsx';
import { guide, useGuide } from './guide/store.js';
import { GuideHelp } from './guide/GuideHelp.jsx';
import { Spend } from './Spend.jsx';
import { SoundSettings } from './groove/SoundSettings.jsx';
import { prefs, usePrefs } from './groove/prefs.js';
import { cue } from './groove/sound.js';
import { leaveThen, pop, shake, unfold } from './groove/fx.js';
import { formatTime } from './format.js';
import { SavedLabel, useSaved } from './groove/Fx.jsx';
import { releaseThemeHold, setThemeChoice, setThemeHours, useThemeSettings } from './theme.js';
import { ViewDate } from './ViewDate.jsx';
import { updateProblem } from './UpdateButton.jsx';
import { ListenWave } from './groove/ListenWave.jsx';
import { Select, TimeField } from './groove/Picker.jsx';
import { COUNT_MAX, SEARCH_LIMIT, SHARE_MAX, TOTAL_MAX, sourcePlan } from '../../server/jobs/source-quota.mjs';
import { Tip } from './Tip.jsx';

const desktop = typeof window !== 'undefined' ? window.dayjobDesktop : undefined;
const CLAUDE_STATES = { ready: ['已连接', 'Connected'], missing: ['未连接', 'Not connected'], conflict: ['已有同名连接（未改动）', 'Another Dayjob connection exists (left as is)'],
  error: ['连接异常', 'Connection problem'], unavailable: ['没有找到 Claude Code 或 Claude Desktop', 'Claude Code or Claude Desktop not found'] };

function ClaudeConnection() {
  const { t } = useI18n();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const icon = useRef(null);
  useEffect(() => { desktop?.getClaudeStatus().then(setStatus).catch(() => {}); }, []);
  if (!desktop) {
    return (
      <section className="card-section" data-guide="mcp">
        <h2><Link2 size={18} />{t('连接 Claude（MCP）', 'Connect Claude (MCP)')}<GuideHelp id="mcp" /></h2>
        <p className="hint">{t('在桌面版里可以一键连接。源码运行时，在终端执行：', 'The desktop app connects in one click. When running from source, run this in a terminal:')}</p>
        <pre className="code">{`claude mcp add dayjob -s user -e DAYJOB_URL=http://127.0.0.1:4318 -- node <${t('Dayjob 文件夹', 'Dayjob folder')}>/integrations/mcp-server.mjs`}</pre>
      </section>
    );
  }
  // Connected answers with a ✓ that pops; anything else shakes the button that was pressed.
  async function run(work, button) {
    setBusy(true);
    setError('');
    try {
      const next = await work();
      setStatus(next);
      if (next?.state === 'ready') { cue('success'); requestAnimationFrame(() => pop(icon.current, 1.35)); } else shake(button);
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  return (
    <section className="card-section" data-guide="mcp">
      <h2><Link2 size={18} />{t('连接 Claude（MCP）', 'Connect Claude (MCP)')}<GuideHelp id="mcp" /></h2>
      <Tip>{t('连接后，在 Claude Code 或 Claude Desktop 里可以说“看看今天高匹配的岗位”“对照我的简历分析这个岗位”“根据 Gmail 更新我的投递状态”。Claude 需要 Dayjob 保持运行。',
        'Once connected, ask Claude Code or Claude Desktop things like “show today\'s strong matches”, “analyse this job against my resume” or “update my applications from Gmail”. Dayjob needs to be running.')}</Tip>
      <p className={`status-line ${status?.state === 'ready' ? 'ok' : 'off'}`}>
        {status?.state === 'ready' ? <CheckCircle2 size={15} ref={icon} /> : null}
        {status ? t(...(CLAUDE_STATES[status.state] || [status.state, status.state])) : t('检查中…', 'Checking…')}
        {status?.clients?.filter(client => client.state !== 'unavailable').map(client => <span key={client.id} className="muted"> · {client.label}</span>)}
      </p>
      {status?.message && status.state !== 'ready' ? <p className="hint">{serverText(status.message)}</p> : null}
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions">
        <button className="button" data-fx="refresh" onClick={event => run(() => desktop.checkClaude(), event.currentTarget)} disabled={busy}><RefreshCw size={15} />{t('重新检查', 'Check again')}</button>
        {status?.state !== 'ready' ? <button className="button primary" onClick={event => run(() => desktop.connectClaude(), event.currentTarget)} disabled={busy}>
          {busy ? <span className="dots" aria-hidden="true"><i /><i /><i /></span> : <Link2 size={15} />}{t('连接到 Claude', 'Connect to Claude')}</button> : null}
      </div>
      <Tip>{t('会写入 Claude Code 的 ~/.claude.json 和 Claude Desktop 的配置文件（改之前自动备份）。Claude Desktop 需要重启后才会看到新工具。',
        'Writes Claude Code\'s ~/.claude.json and Claude Desktop\'s config file, backing each up first. Restart Claude Desktop to see the new tools.')}</Tip>
    </section>
  );
}

// API key: several can be kept, and each service uses the one marked 使用中.
// A saved key stays hidden behind a few of its characters until the eye is clicked.
const keyServices = t => ({ anthropic: ['Claude API', 'sk-ant-…'], openai: ['OpenAI API', 'sk-…'],
  gemini: ['Gemini API', '…'], compatible: [t('其他模型', 'Other models'), '…'] });
const MAX_API_KEYS = 12;
const WORKSPACES_PAGE = 'https://platform.claude.com/settings/workspaces';
// What asking the Claude API about a key came back with. A key made for one workspace just works;
// one that works in every workspace has to be told which one to run in.
const KEY_CHECKS = {
  'bad-key': ['这把 key 被拒绝了：可能填错了，或者已经停用、删除或过期。', 'This key was rejected: it may be mistyped, disabled, deleted or expired.'],
  'needs-workspace': ['这把 key 可在各个工作区使用，要告诉 Dayjob 用哪一个工作区。', 'This key works in every workspace, so Dayjob needs to know which workspace to use.'],
  'bad-workspace': ['这把 key 用不了下面这个工作区，换一个。', 'This key cannot use the workspace below. Choose another.'],
  offline: ['连不上 Claude API，没能检查。', 'Could not reach the Claude API to check.'],
};

function ApiKeyRow({ active, entry, check, onCheck, onDone, onCancel }) {
  const { t } = useI18n();
  const row = useRef(null);
  const [service, setService] = useState(entry?.service || 'anthropic');
  const KEY_SERVICES = keyServices(t);
  const { form: { name, workspace, baseUrl, model, contextSize }, set, saved: clearSaved } = useSettingsDraft({
    name: entry?.name || '', workspace: entry?.workspace || '', baseUrl: entry?.baseUrl || '', model: entry?.model || '',
    contextSize: String(entry?.contextSize ?? ''),
  });
  const compatible = service === 'compatible';
  const changedUrl = compatible && baseUrl.trim() !== entry?.baseUrl;
  const changedModel = compatible && model.trim() !== entry?.model;
  const endpoint = { ...(changedUrl ? { baseUrl } : {}), ...(changedModel ? { model } : {}) };
  if (compatible && contextSize !== String(entry?.contextSize ?? '')) endpoint.contextSize = contextSize ? Number(contextSize) : null;
  // typed: null until the field is edited. shown: the saved key, held only while it is on screen.
  const [typed, setTyped] = useState(null);
  const [shown, setShown] = useState(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, flashSaved] = useSaved();
  useEffect(() => { if (!entry) unfold(row.current); }, [entry]);
  const key = (typed ?? '').trim();
  const newWorkspace = entry && workspace.trim() !== (entry.workspace || '');
  const dirty = Boolean(key) || (entry ? name.trim() !== entry.name || newWorkspace || Object.keys(endpoint).length > 0 : false);
  useDirty(Boolean(typed) || (!entry && service !== 'anthropic'));
  // A late reveal (or save) must not put a secret back after we leave.
  const visit = useRef(0);
  useLayoutEffect(() => {
    if (active) return;
    visit.current++;
    setTyped(null);
    setShown(null);
    setShow(false);
  }, [active]);
  const claude = entry?.service === 'anthropic';
  const found = check?.workspaces || [];
  const wantsWorkspace = check?.state === 'needs-workspace' || check?.state === 'bad-workspace';

  async function toggleShow() {
    setError('');
    if (show) { setShow(false); setShown(null); return; }
    const started = visit.current;
    if (entry && typed === null) {
      try {
        const result = await api(`/api/keys/${entry.id}/reveal`, { method: 'POST' });
        if (visit.current !== started) return;
        setShown(result.key);
      }
      catch (failure) { setError(failure.message); return; }
    }
    setShow(true);
  }
  async function save(event) {
    event.preventDefault();
    if (!dirty) return;
    setBusy(true);
    setError('');
    try {
      const started = visit.current;
      let added = null;
      if (entry) await api(`/api/keys/${entry.id}`, { method: 'PATCH', body: { ...endpoint, ...(name.trim() !== entry.name ? { name } : {}), ...(key ? { key } : {}), ...(newWorkspace ? { workspace: workspace.trim() } : {}) } });
      else added = await api('/api/keys', { method: 'POST', body: { service, name, key, ...endpoint } });
      if (entry) {
        if (key && show && started === visit.current) setShown(key);
        setTyped(current => current === typed ? null : current);
        flashSaved();
      }
      // A new Claude key, a changed one, or one given another workspace is asked about straight away.
      await onDone(added ? { id: added.id, check: service === 'anthropic' } : { id: entry.id, check: claude && (Boolean(key) || newWorkspace) });
      if (entry) clearSaved();
    } catch (failure) {
      setError(failure.message);
      shake(row.current);
    } finally { setBusy(false); }
  }
  async function use() {
    setError('');
    try { await api(`/api/keys/${entry.id}`, { method: 'PATCH', body: { active: true } }); await onDone(); }
    catch (failure) { setError(failure.message); }
  }
  function remove() {
    setError('');
    leaveThen(row.current, 'fold', async () => {
      try { await api(`/api/keys/${entry.id}`, { method: 'DELETE' }); await onDone(); return true; }
      catch (failure) { setError(failure.message); return false; }
    });
  }
  const label = KEY_SERVICES[entry?.service || service];
  return (
    <form className="key-row" ref={row} onSubmit={save} autoComplete="off">
      {entry ? <span className="key-service">{label[0]}</span> : (
        <Select value={service} onChange={event => { setService(event.target.value); setTyped(null); setShow(false); }} aria-label={t('服务', 'Service')}>
          {Object.entries(KEY_SERVICES).map(([id, [title]]) => <option key={id} value={id}>{title}</option>)}
        </Select>
      )}
      <input value={name} onChange={event => set('name', event.target.value)} placeholder={t('备注名（可选）', 'Name (optional)')} maxLength={60} aria-label={t('备注名', 'Name')} />
      <span className="vault-secret">
        <input type={show ? 'text' : 'password'} value={typed ?? (show ? shown ?? '' : '')} onChange={event => setTyped(event.target.value)} maxLength={400} required={!entry}
          placeholder={entry ? entry.hint : label[1]} autoComplete="new-password" spellCheck={false} aria-label={t('API key', 'API key')} />
        <button type="button" className="icon-button" title={show ? t('隐藏', 'Hide') : t('显示', 'Show')} aria-pressed={show} onClick={toggleShow}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</button>
      </span>
      {entry ? (
        <label className={`key-use${entry.active ? ' on' : ''}`}><input type="radio" name={`key-in-use-${entry.service}`} checked={entry.active} onChange={use} />{entry.active ? t('使用中', 'In use') : t('用这个', 'Use this')}</label>
      ) : <span />}
      <span className="key-actions">
        {dirty || saved || !entry ? <button type="submit" className="button small primary" disabled={busy || !dirty}><SavedLabel saved={saved}>{t('保存', 'Save')}</SavedLabel></button>
          : claude ? <button type="button" className="button small" disabled={check?.state === 'busy'} onClick={() => onCheck(entry.id)}
            title={t('问一下 Claude API 这把 key 能不能用。不花钱。', 'Ask the Claude API whether this key can be used. It costs nothing.')}>{check?.state === 'busy' ? t('检查中…', 'Checking…') : t('检查', 'Check')}</button> : null}
        {entry ? <button type="button" className="icon-button" title={t('删除这个 key', 'Delete this key')} onClick={remove}><Trash2 size={14} /></button>
          : <button type="button" className="icon-button" title={t('取消', 'Cancel')} onClick={onCancel}><X size={14} /></button>}
      </span>
      {service === 'gemini' ? <div className="key-extra"><p className="hint">{t(
        '免费层发送的内容（包括简历）可能用于改进 Google 产品。付费 key 的内容不会用于此目的。Carbon 和 Neon 仅限付费层。',
        'On the free tier, Google may use what you send, including your resume, to improve its products. With a paid key it does not. Carbon and Neon require the paid tier.')}</p></div> : null}
      {compatible ? (
        <div className="key-extra">
          <label>{t('基础地址', 'Base URL')}
            <input type="url" value={baseUrl} required onChange={event => {
              set('baseUrl', event.target.value);
              setShown(null);
              setShow(false);
              if (entry) setTyped('');
            }} placeholder="https://example.invalid/v1/" maxLength={1024} spellCheck={false} />
          </label>
          <label>{t('模型 ID', 'Model ID')}
            <input value={model} required onChange={event => set('model', event.target.value)} placeholder="example/model" maxLength={100} spellCheck={false} />
          </label>
          <label>{t('上下文大小', 'Context size')}
            <input type="number" name="contextSize" min={COMPATIBLE_CONTEXT.min} max={COMPATIBLE_CONTEXT.max} step="1"
              placeholder={String(COMPATIBLE_CONTEXT.default)} value={contextSize} onChange={event => set('contextSize', event.target.value)} />
          </label>
          <p className="hint">{t('按 token 计，范围为 32,000 到 2,000,000。留空时使用 128,000。', 'Enter 32,000 to 2,000,000 tokens. Leave blank for 128,000.')}</p>
          {contextSize && Number(contextSize) < COMPATIBLE_CONTEXT.full ? <p className="key-check warn">{t(
            '填写申请表需要至少 64,000 个 token 的上下文。', 'Filling in applications needs a context size of at least 64,000 tokens.')}</p> : null}
          <p className="hint">{t('仅使用你信任的 Chat Completions 服务。请用 HTTPS，本机回环地址可用 HTTP。更换主机后须重新输入 key。费用未知，预算无法限制。',
            'Use a trusted Chat Completions service over HTTPS. HTTP works on loopback only. Re-enter the key after a host change. Cost is unknown and budgets cannot limit it.')}</p>
        </div>
      ) : null}
      {claude && (entry.workspace || wantsWorkspace || newWorkspace) ? (
        <div className="key-extra">
          {wantsWorkspace ? <p className="key-check warn">{t(...KEY_CHECKS[check.state])}</p> : null}
          <label>{t('工作区', 'Workspace')}
            {found.length > 1 ? (
              <Select value={found.some(item => item.id === workspace) ? workspace : ''} onChange={event => set('workspace', event.target.value)} aria-label={t('工作区', 'Workspace')}>
                <option value="">{t('选一个…', 'Choose one…')}</option>
                {found.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
              </Select>
            ) : null}
            <input value={workspace} onChange={event => set('workspace', event.target.value)} placeholder="wrkspc_…" maxLength={90} spellCheck={false} aria-label={t('工作区 ID', 'Workspace ID')} />
          </label>
          <span className="hint"><Tip>{t('工作区 ID 在 Claude Console 的 Workspaces 页，ID 那一栏。只限一个工作区的 key 不用填。', 'The workspace ID is in the ID column of the Workspaces page in the Claude Console. A key made for one workspace needs none.')}</Tip>
            <a className="link" href={WORKSPACES_PAGE} target="_blank" rel="noreferrer">{t('打开 Workspaces 页', 'Open the Workspaces page')}</a></span>
        </div>
      ) : null}
      {claude && check && !wantsWorkspace && check.state !== 'busy' ? (
        <p className={`key-check${check.state === 'ok' ? ' ok' : check.state === 'bad-key' ? ' bad' : ''}`}>
          {check.state === 'ok' ? <><CheckCircle2 size={14} />{check.filled ? t(`可以用。已自动填好工作区“${check.filled.name || check.filled.id}”。`, `This key works. Its workspace, ${check.filled.name || check.filled.id}, was filled in for you.`) : t('这把 key 可以用。', 'This key works.')}</>
            : KEY_CHECKS[check.state] ? t(...KEY_CHECKS[check.state])
              : t(`没能检查：${serverText(check.detail || '')}`, `Could not check: ${check.detail || ''}`)}
        </p>
      ) : null}
      {error ? <p className="notice error">{error}</p> : null}
    </form>
  );
}

function ApiKeys({ boot, reload, active }) {
  const { t } = useI18n();
  const keys = boot.settings.apiKeys || [];
  const [drafts, setDrafts] = useState([]);
  const count = useRef(0);
  const { ai } = boot.settings;
  const fromEnv = [ai.apiKeyFromEnv && 'ANTHROPIC_API_KEY', ai.openaiKeyFromEnv && 'OPENAI_API_KEY', ai.geminiKeyFromEnv && 'GEMINI_API_KEY'].filter(Boolean);
  const drop = id => setDrafts(list => list.filter(item => item !== id));
  // id -> what the Claude API said about that key the last time it was asked.
  const [checks, setChecks] = useState({});
  async function check(id) {
    setChecks(all => ({ ...all, [id]: { state: 'busy' } }));
    try {
      const { check: result } = await api(`/api/keys/${id}/check`, { method: 'POST' });
      setChecks(all => ({ ...all, [id]: result }));
      if (result.filled) await reload();
    } catch (failure) { setChecks(all => ({ ...all, [id]: { state: 'error', detail: failure.message } })); }
  }
  const done = async change => { await reload(); if (change?.check) void check(change.id); };
  return (
    <section className="account-section" id="api-keys" data-guide="keys">
      <h2><KeySquare size={18} />{t('API key', 'API key')}<GuideHelp id="keys" /></h2>
      <Tip>{t('Claude、OpenAI、Gemini 和其他模型的 key，可以存多个，点加号添加；每种服务用标着“使用中”的那一个。key 平时不显示，点眼睛才显示。只保存在这台电脑的 Dayjob 数据库里。',
        'Keys for Claude, OpenAI, Gemini and other models. Keep several and add one with the plus button; each service uses the one marked "In use". A key stays hidden until you click the eye. They are stored only in the Dayjob database on this computer.')}</Tip>
      {keys.length || drafts.length ? (
        <div className="key-list">
          {keys.map(entry => <ApiKeyRow active={active} key={entry.id} entry={entry} check={checks[entry.id]} onCheck={check} onDone={done} />)}
          {drafts.map(id => <ApiKeyRow active={active} key={`draft-${id}`} onDone={async change => { await done(change); drop(id); }} onCancel={() => drop(id)} />)}
        </div>
      ) : <p className="hint">{t('还没有 key。', 'No keys yet.')}</p>}
      {fromEnv.length ? <p className="hint">{t(`没有填的服务正在使用环境变量 ${fromEnv.join('、')}。`, `With no key filled in, ${fromEnv.join(' and ')} from the environment ${fromEnv.length > 1 ? 'are' : 'is'} used.`)}</p> : null}
      <div className="form-actions vault-actions">
        <button type="button" className="button" onClick={() => setDrafts(list => [...list, (count.current += 1)])} disabled={keys.length + drafts.length >= MAX_API_KEYS}
          title={keys.length + drafts.length >= MAX_API_KEYS ? t(`最多保存 ${MAX_API_KEYS} 个`, `Up to ${MAX_API_KEYS} keys`) : undefined}><Plus size={15} />{t('添加 key', 'Add a key')}</button>
      </div>
    </section>
  );
}

function BrowserData({ browser, active }) {
  const { t } = useI18n();
  const [state, setState] = useState('');
  if (!desktop?.browser) return null;
  async function clear() {
    if (!window.confirm(t('清除 Dayjob 浏览器里所有网站的登录状态、Cookie 和缓存？打开的标签页会关闭。', 'Clear every sign-in, cookie and cache in the Dayjob browser? Open tabs are closed.'))) return;
    setState('busy');
    try { await desktop.browser.clearData(); setState('done'); } catch { setState('error'); }
  }
  return (
    <section className="card-section" data-guide="browser">
      <h2><Globe size={18} />{t('浏览器', 'Browser')}<GuideHelp id="browser" /></h2>
      {browser && active ? (
        <div className="browser-switches">
          <AutoTrack state={browser} />
          <AutoSubmit state={browser} />
          <AgentControl state={browser} />
        </div>
      ) : null}
      <h2>{t('浏览器数据', 'Browser data')}</h2>
      <Tip>{t('浏览器里的登录状态和 Cookie 只保存在这台电脑的 Dayjob 数据里，和 Chrome、Edge 分开。连接 Claude 后，Claude 能在里面打开和阅读网页、填写表单；没有开启自动提交时，提交或发送之前会先请你在 Dayjob 里确认。密码和文件上传不会交给 Claude。在这里或浏览器工具栏里可以随时关掉“允许 Claude 使用”。',
        'Sign-ins and cookies in the browser stay in Dayjob\'s data on this computer, separate from Chrome and Edge. With Claude connected, Claude can open and read pages there and fill in forms; before anything is submitted or sent it asks you in Dayjob unless auto-submit is on. It never gets passwords or file uploads. Turn off “Let Claude use it” here or in the browser toolbar.')}</Tip>
      <div className="form-actions">
        <button className="button" data-fx="sweep" onClick={clear} disabled={state === 'busy'}><Trash2 size={15} />{t('清除登录状态和缓存', 'Clear sign-ins and cache')}</button>
      </div>
      {state === 'done' ? <p className="notice">{t('已清除。', 'Cleared.')}</p> : null}
      {state === 'error' ? <p className="notice error">{t('没能清除，请重试。', 'Could not clear it. Try again.')}</p> : null}
      {active ? <FormRecords /> : null}
    </section>
  );
}

// 申请页面记录: the Dayjob browser keeps what application pages are made of (never what is in them), as test data.
function FormRecords() {
  const { t } = useI18n();
  const [records, setRecords] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!desktop?.browser?.setFormRecords) return undefined;
    desktop.browser.getState().then(state => setRecords(state.formRecords || null)).catch(() => {});
    return desktop.browser.onState(state => setRecords(state.formRecords || null));
  }, []);
  if (!records) return null;
  const toggle = event => desktop.browser.setFormRecords(event.target.checked).then(state => setRecords(state.formRecords || null)).catch(() => {});
  return (
    <div className="form-records" id="form-records" data-guide="form-records">
      <label className="check-line"><input type="checkbox" checked={records.on} onChange={toggle} />{t('记录申请页面的结构', 'Record how application pages are built')}</label>
      <Tip>{t('打开时，Dayjob 浏览器把见过的申请页面记成结构：有几步、每步有哪些框、下拉、上传和按钮，以及谁做了什么、成没成。用来以后做测试。不记你填的内容、选的答案、文件名或密码，资料里的姓名、邮箱、学校这类字会换成占位符。只存在这台电脑上，不发给助手、Claude 或任何网站。',
        'When on, the Dayjob browser keeps the application pages it sees as structure: how many steps, which boxes, dropdowns, uploads and buttons each has, and who did what and whether it worked. It is for tests later. What you type, the answers chosen, file names and passwords are never kept, and words from your profile such as your name, email and school become placeholders. It stays on this computer and goes to no assistant, Claude or website.')}</Tip>
      <div className="form-actions">
        <span className="muted">{t(`已记录 ${records.count} 个`, `${records.count} recorded`)}</span>
        <button type="button" className="button" data-fx="folder" onClick={() => desktop.openDataFolder('form-records').catch(failure => setError(failure.message))}><FolderOpen size={15} />{t('打开记录文件夹', 'Open the records folder')}</button>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
    </div>
  );
}

// The desktop side's errors arrive wrapped by Electron.
const bridgeText = failure => serverText(String(failure?.message || '').replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''));

function VaultForm({ entry, onCancel, onSaved }) {
  const { t } = useI18n();
  const form = useRef(null);
  const [site, setSite] = useState(entry?.site || '');
  const [username, setUsername] = useState(entry?.username || '');
  const [password, setPassword] = useState('');
  useDirty(Boolean(password) || site !== (entry?.site || '') || username !== (entry?.username || ''));
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { unfold(form.current); }, []);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const saved = await desktop.vault.save({ id: entry?.id, site, username, password });
      setPassword('');
      onSaved(saved);
    } catch (failure) {
      setError(bridgeText(failure));
      shake(form.current);
    } finally { setBusy(false); }
  }
  return (
    <form className="vault-form" ref={form} onSubmit={submit} autoComplete="off">
      <div className="form-grid">
        <label>{t('网站', 'Site')}<input value={site} onChange={event => setSite(event.target.value)} placeholder="myworkdayjobs.com" maxLength={300} required /></label>
        <label>{t('用户名或邮箱', 'User name or email')}<input value={username} onChange={event => setUsername(event.target.value)} maxLength={200} required autoComplete="off" /></label>
        <label>{t('密码', 'Password')}
          <span className="vault-secret">
            <input type={show ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} maxLength={500} required={!entry}
              autoComplete="new-password" placeholder={entry ? t('不改就留空', 'Leave empty to keep it') : undefined} />
            <button type="button" className="icon-button" title={show ? t('隐藏', 'Hide') : t('显示正在输入的密码', 'Show what you type')} onClick={() => setShow(value => !value)}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          </span>
        </label>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="button" onClick={onCancel}>{t('取消', 'Cancel')}</button>
        <button type="submit" className="button primary" disabled={busy}>{t('保存', 'Save')}</button>
      </div>
    </form>
  );
}

// 密码保管: the list shows sites and user names; a password goes in and never comes back out.
// The vault's own password (开箱密码): 6 to 32 letters or digits.
const VAULT_PASSWORD = /^[A-Za-z0-9]{6,32}$/;

// The closed vault: its password opens it. A forgotten one cannot be got back, so the only way on is to empty it.
function VaultUnlock({ count, onChanged }) {
  const { t } = useI18n();
  const form = useRef(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { unfold(form.current); }, []);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { onChanged(await desktop.vault.unlock(password), 'opened'); }
    catch (failure) { setError(bridgeText(failure)); setPassword(''); shake(form.current); }
    finally { setBusy(false); }
  }
  async function reset() {
    if (!window.confirm(t(`开箱密码忘了就没法找回。清空密码箱会删掉里面的 ${count} 个密码，并取消开箱密码。确定清空吗？`,
      `A forgotten vault password cannot be recovered. Emptying the vault deletes its ${count} saved ${count === 1 ? 'password' : 'passwords'} and removes the vault password. Empty it?`))) return;
    try { onChanged(await desktop.vault.reset(), 'reset'); } catch (failure) { setError(bridgeText(failure)); }
  }
  return (
    <form className="vault-form vault-unlock" ref={form} onSubmit={submit} autoComplete="off">
      <p><Lock size={15} />{t(`密码箱已锁上，里面有 ${count} 个密码。`, `The vault is locked; it holds ${count} ${count === 1 ? 'password' : 'passwords'}.`)}</p>
      <div className="vault-secret">
        <input type="password" value={password} onChange={event => setPassword(event.target.value)} maxLength={32} autoComplete="off" placeholder={t('开箱密码', 'Vault password')} aria-label={t('开箱密码', 'Vault password')} required />
        <button type="submit" className="button primary" disabled={busy}><LockOpen size={15} />{t('打开', 'Open')}</button>
      </div>
      {error ? <p className="notice error">{error}</p> : null}
      <button type="button" className="link" onClick={reset}>{t('忘了开箱密码？', 'Forgot the vault password?')}</button>
    </form>
  );
}

// Setting, changing or taking off the vault password.
function LockForm({ mode, onCancel, onDone }) {
  const { t } = useI18n();
  const form = useRef(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  useDirty(Boolean(current || next || again));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { unfold(form.current); }, []);
  const wrong = message => { setError(message); shake(form.current); };
  async function submit(event) {
    event.preventDefault();
    setError('');
    if (mode !== 'remove' && !VAULT_PASSWORD.test(next)) return wrong(t('开箱密码要 6–32 位，只能用字母或数字。', 'The vault password must be 6 to 32 letters or digits.'));
    if (mode !== 'remove' && next !== again) return wrong(t('两次输入的开箱密码不一样。', 'The two new vault passwords are not the same.'));
    setBusy(true);
    try { onDone(mode === 'remove' ? await desktop.vault.removeLock(current) : await desktop.vault.setLock({ current, next }), mode); }
    catch (failure) { wrong(bridgeText(failure)); }
    finally { setBusy(false); }
  }
  const box = (label, value, set, complete) => (
    <label>{label}<input type="password" value={value} onChange={event => set(event.target.value)} maxLength={32} autoComplete={complete} required /></label>
  );
  return (
    <form className="vault-form" ref={form} onSubmit={submit} autoComplete="off">
      {mode === 'set' ? <p className="hint">{t('设好后，每次打开 Dayjob 都要先输入开箱密码，才能查看、修改、导入或删除密码；自动填写不受影响，上锁时也照样填写。电脑锁屏或睡眠时，密码箱也会锁上。开箱密码忘了没法找回，只能清空密码箱重来。',
        'Once set, the vault must be opened with it each time Dayjob starts before passwords are listed, shown, changed, imported or deleted. Filling in is not affected: it works while the vault is locked too. The vault locks again when the computer locks or sleeps. A forgotten vault password cannot be recovered; the vault can only be emptied.')}</p> : null}
      <div className="form-grid">
        {mode !== 'set' ? box(t('现在的开箱密码', 'Current vault password'), current, setCurrent, 'current-password') : null}
        {mode !== 'remove' ? box(t('新的开箱密码（6–32 位字母或数字）', 'New vault password (6–32 letters or digits)'), next, setNext, 'new-password') : null}
        {mode !== 'remove' ? box(t('再输入一次', 'Type it again'), again, setAgain, 'new-password') : null}
      </div>
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="button" onClick={onCancel}>{t('取消', 'Cancel')}</button>
        <button type="submit" className="button primary" disabled={busy}>{mode === 'remove' ? t('取消开箱密码', 'Remove the vault password') : t('保存', 'Save')}</button>
      </div>
    </form>
  );
}

// What an import of a browser's password export did. The file holds every password in plain text, so it is
// offered to the Recycle Bin (where it can still be restored from).
function ImportResult({ result, onClose }) {
  const { t } = useI18n();
  const box = useRef(null);
  const [trash, setTrash] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { unfold(box.current); }, []);
  const { added, updated, same, skipped } = result;
  const left = skipped.site + skipped.username + skipped.password + skipped.full;
  const reasons = [
    [skipped.site, `${skipped.site} 条不是网页地址（例如手机 App 的）`, `${skipped.site} not for a web address (such as phone apps)`],
    [skipped.username, `${skipped.username} 条没有用户名`, `${skipped.username} without a user name`],
    [skipped.password, `${skipped.password} 条密码为空或太长`, `${skipped.password} with an empty or too long password`],
    [skipped.full, `${skipped.full} 条超出了 2000 个的上限`, `${skipped.full} over the limit of 2000`],
  ].filter(([count]) => count).map(([, zh, en]) => t(zh, en));
  async function toTrash() {
    setError('');
    setTrash('busy');
    try { setTrash(await desktop.vault.trashImport() ? 'done' : ''); cue('note'); }
    catch (failure) { setTrash(''); setError(bridgeText(failure)); }
  }
  const count = (value, zh, en) => <li><b>{value}</b>{t(zh, en)}</li>;
  return (
    <div className="vault-import" ref={box} role="status">
      <p className="vault-import-head"><FileUp size={15} />{t(`已读完 ${result.file}，共 ${result.rows} 条。`, `Read ${result.file}: ${result.rows} ${result.rows === 1 ? 'entry' : 'entries'}.`)}
        <button className="icon-button" title={t('关闭', 'Close')} onClick={onClose}><X size={14} /></button></p>
      <ul className="vault-import-counts">
        {count(added, '新增', 'added')}
        {count(updated, '更新了密码', 'updated')}
        {count(same, '已有，没变', 'already saved')}
        {left ? count(left, '跳过', 'skipped') : null}
      </ul>
      {reasons.length ? <small>{t(`跳过的：${reasons.join('，')}。`, `Skipped: ${reasons.join(', ')}.`)}</small> : null}
      {trash === 'done' ? <p className="vault-note"><CheckCircle2 size={14} />{t('已移到回收站。清空回收站后就彻底删掉了。', 'Moved to the Recycle Bin. Empty the Recycle Bin to delete it for good.')}</p> : (
        <div className="vault-import-warn">
          <ShieldAlert size={16} />
          <span>{t('这个 CSV 文件里的密码都是明文，谁打开都能看到。导入好了，建议把它删掉。', 'This CSV file holds the passwords in plain text, readable by anyone who opens it. Now that they are imported, delete it.')}</span>
          <button className="button small" onClick={toTrash} disabled={trash === 'busy'}><Trash2 size={13} />{t('移到回收站', 'Move to the Recycle Bin')}</button>
        </div>
      )}
      {error ? <p className="notice error">{error}</p> : null}
    </div>
  );
}

// 自动登录 is the Dayjob browser's setting; it is shown here with the passwords it uses.
function AutoLogin() {
  const { t } = useI18n();
  const [on, setOn] = useState(null);
  useEffect(() => {
    if (!desktop?.browser) return undefined;
    desktop.browser.getState().then(state => setOn(state.autoLogin !== false)).catch(() => {});
    return desktop.browser.onState(state => setOn(state.autoLogin !== false));
  }, []);
  if (on === null) return null;
  const toggle = event => desktop.browser.setAutoLogin(event.target.checked).then(state => setOn(state.autoLogin)).catch(() => {});
  return <label className="check-line vault-auto-login"><input type="checkbox" checked={on} onChange={toggle} />{t('在 Dayjob 浏览器打开登录页时，自动填好并登录', 'Fill in and sign in by itself on login pages in the Dayjob browser')}</label>;
}

// 用 Google 注册 is the Dayjob browser's setting too: whether the application profile's email counts as a Google
// account, so that the assistant makes an account with a site's Google button rather than a password.
function GoogleWay() {
  const { t } = useI18n();
  const [way, setWay] = useState(null);
  useEffect(() => {
    if (!desktop?.browser) return undefined;
    desktop.browser.getState().then(state => setWay(state.googleWay || 'auto')).catch(() => {});
    return desktop.browser.onState(state => setWay(state.googleWay || 'auto'));
  }, []);
  if (way === null || !desktop.browser.setGoogleWay) return null;
  const change = event => desktop.browser.setGoogleWay(event.target.value).then(state => setWay(state.googleWay || 'auto')).catch(() => {});
  return (
    <div className="vault-google-way">
      <span>{t('用 Google 注册', 'Sign up with Google')}</span>
      <Select value={way} onChange={change} aria-label={t('用 Google 注册', 'Sign up with Google')}>
        <option value="auto">{t('自动', 'Automatic')}</option>
        <option value="always">{t('总是', 'Always')}</option>
        <option value="never">{t('不用', 'Never')}</option>
      </Select>
      <Tip>{t('网站有“用 Google 注册”按钮，而申请资料里的邮箱是 Google 账号时，助手先用 Google 注册，不设密码。自动：Gmail 地址，或者邮件由 Google 收的学校、公司邮箱（Dayjob 只查邮箱的域名）。总是：把资料邮箱都当作 Google 账号，适合邮件先经过过滤服务、查不出是 Google 的学校或公司邮箱。不用：一律用密码注册。Google 的密码、两步验证和学校登录都由你自己完成，助手看不到 Google 的页面。',
        'When a site has a “Sign up with Google” button and the email in your application profile is a Google account, the assistant signs up with Google first, with no password. Automatic: a Gmail address, or a school or company address whose mail Google receives (Dayjob looks up the domain only). Always: count the profile email as a Google account, for a school or company mailbox whose mail passes a filter first so the lookup cannot tell. Never: always sign up with a password. Google\'s password, 2-step verification and school sign-in stay yours to do; the assistant never sees Google\'s pages.')}</Tip>
    </div>
  );
}

function PasswordVault({ active }) {
  const { t } = useI18n();
  if (!desktop?.vault) return null;
  return (
    <section className="card-section" id="vault" data-guide="vault">
      <h2><KeyRound size={18} />{t('密码保管', 'Passwords')}<GuideHelp id="vault" /></h2>
      {active ? <VaultContents /> : null}
    </section>
  );
}

function VaultContents() {
  const { t } = useI18n();
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null);
  const [lockMode, setLockMode] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [arrived, setArrived] = useState(null);
  const [imported, setImported] = useState(null);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState('');
  // 展开全部 / 收起全部: the list starts folded; a search opens it.
  const [open, setOpen] = useState(false);
  // 显示密码: the open vault's passwords by entry, asked for when the user clicks, dropped when it locks.
  const [secrets, setSecrets] = useState(null);
  const showing = useRef(false);
  useEffect(() => {
    if (!desktop?.vault) return undefined;
    const load = () => desktop.vault.list().then(list => {
      setData(list);
      if (list.locked || !showing.current) { showing.current = false; setSecrets(null); return; }
      desktop.vault.reveal().then(found => { if (showing.current) setSecrets(found); }).catch(() => { showing.current = false; setSecrets(null); });
    }).catch(() => {});
    load();
    const stop = desktop.vault.onChanged(load);
    return () => { showing.current = false; stop(); };
  }, []);
  useEffect(() => {
    if (!note) return undefined;
    const timer = setTimeout(() => setNote(''), 2500);
    return () => clearTimeout(timer);
  }, [note]);
  if (!desktop?.vault) return null;
  const NOTES = { opened: ['密码箱已打开。', 'The vault is open.'], reset: ['密码箱已清空。', 'The vault is empty.'], set: ['开箱密码已设好。', 'The vault password is set.'],
    change: ['开箱密码已修改。', 'The vault password is changed.'], remove: ['开箱密码已取消。', 'The vault password is removed.'], closed: ['密码箱已锁上。', 'The vault is locked.'],
    cleared: ['密码已全部删除。', 'All the passwords are deleted.'] };
  function changed(list, what) {
    setData(list);
    setLockMode(null);
    setEditing(null);
    setNote(NOTES[what] ? t(...NOTES[what]) : '');
    cue('note');
  }
  async function closeVault() {
    try { changed(await desktop.vault.close(), 'closed'); } catch (failure) { setError(bridgeText(failure)); }
  }
  async function saved(entry) {
    setEditing(null);
    setData(await desktop.vault.list());
    setArrived(entry.id);
    cue('note');
  }
  async function importCsv() {
    setError('');
    setImporting(true);
    try {
      const result = await desktop.vault.importCsv();
      if (result) { setImported(result); setData(await desktop.vault.list()); cue('success'); }
    } catch (failure) { setError(bridgeText(failure)); }
    finally { setImporting(false); }
  }
  async function toggleSecrets() {
    setError('');
    if (showing.current) { showing.current = false; setSecrets(null); return; }
    try {
      showing.current = true;
      setSecrets(await desktop.vault.reveal());
      setOpen(true);
    } catch (failure) { showing.current = false; setError(bridgeText(failure)); }
  }
  async function clearAll() {
    const count = data?.entries.length || 0;
    if (!window.confirm(t(`删除密码箱里全部 ${count} 个密码？删除后不能恢复。`, `Delete all ${count} saved ${count === 1 ? 'password' : 'passwords'}? This cannot be undone.`))) return;
    setError('');
    try {
      showing.current = false;
      setSecrets(null);
      changed(await desktop.vault.clear(), 'cleared');
    } catch (failure) { setError(bridgeText(failure)); }
  }
  function remove(entry, row) {
    if (!window.confirm(t(`删除 ${entry.site} 上 ${entry.username} 的密码？`, `Delete the password for ${entry.username} on ${entry.site}?`))) return;
    setError('');
    leaveThen(row, 'fold', async () => {
      try { setData(await desktop.vault.remove(entry.id)); } catch (failure) { setError(bridgeText(failure)); return false; }
      return true;
    });
  }
  const words = query.trim().toLowerCase();
  const matching = (data?.entries || []).filter(entry => !words || entry.site.includes(words) || entry.username.toLowerCase().includes(words));
  return (
    <>
      <Tip>{t('密码只保存在这台电脑上，由系统加密。Dayjob 浏览器打开对应网站的登录页时会自动填进去并登录，密码箱上锁时也照样填写；只有你在这里点“显示密码”时才会显示出来，也不会交给 Claude。助手替你注册新账户时，密码由 Dayjob 生成并存进这里，助手同样看不到；用 Google 注册的账户也记在这里，没有密码，登录时点网站的 Google 按钮。可以从 Edge、Chrome 导出的 CSV 一次导入。',
        'Passwords stay on this computer, encrypted by the system. They are filled into their own site\'s login page in the Dayjob browser to sign in, also while the vault is locked. They show only when you click “Show passwords” here, and are never given to Claude. When the assistant creates an account for you, Dayjob makes the password up and keeps it here; the assistant does not see it either. An account made with Google is kept here too, with no password: it signs in with the site\'s Google button. A CSV exported from Edge or Chrome imports them all at once.')}</Tip>
      {data && !data.available ? <p className="notice error">{t('这台电脑不能加密保存密码，所以暂时不能使用。', 'This computer cannot encrypt saved passwords, so the vault is not available.')}</p> : null}
      {note ? <p className="vault-note"><CheckCircle2 size={14} />{note}</p> : null}
      {data?.locked ? <VaultUnlock count={data.count} onChanged={changed} /> : null}
      {imported && !data?.locked ? <ImportResult key={`${imported.file}${imported.rows}${imported.added}`} result={imported} onClose={() => setImported(null)} /> : null}
      {!data?.locked && data?.entries.length ? (
        <div className="vault-bar">
          <span>{t(`已保存 ${data.entries.length} 个密码`, `${data.entries.length} saved ${data.entries.length === 1 ? 'password' : 'passwords'}`)}</span>
          <button className="link" onClick={() => setOpen(value => !value)} aria-expanded={open || Boolean(words)}>
            {open || words ? <ChevronUp size={14} /> : <ChevronDown size={14} />}{open || words ? t('收起全部', 'Fold all') : t('展开全部', 'Show all')}</button>
          <button className="link" onClick={toggleSecrets}>{secrets ? <EyeOff size={14} /> : <Eye size={14} />}{secrets ? t('隐藏密码', 'Hide passwords') : t('显示密码', 'Show passwords')}</button>
          <button className="link danger" onClick={clearAll}><Trash2 size={14} />{t('全部删除', 'Delete all')}</button>
        </div>
      ) : null}
      {!data?.locked && data?.entries.length > 8 ? (
        <label className="vault-search"><Search size={14} />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t(`在 ${data.entries.length} 个密码里搜索网站或用户名`, `Search ${data.entries.length} passwords by site or user name`)}
            aria-label={t('搜索密码', 'Search passwords')} />
        </label>
      ) : null}
      {data?.locked ? null : !data?.entries.length ? (data?.available ? <p className="hint">{t('还没有保存的密码。', 'No saved passwords yet.')}</p> : null) : open || words ? (
        <ul className={`vault-list${secrets ? ' with-secrets' : ''}`}>
          {matching.map(entry => (
            <li key={entry.id} className={arrived === entry.id ? 'arrived' : undefined}>
              <KeyRound size={14} />
              <span className="vault-site">{entry.site}</span>
              <span className="vault-user">{entry.username}</span>
              {secrets ? <code className="vault-pass">{entry.google ? 'Google' : secrets[entry.id] ?? ''}</code> : null}
              <small>{entry.scope ? t(`公司代号 ${entry.scope.split('=')[1]} · `, `Company ${entry.scope.split('=')[1]} · `) : ''}{entry.google ? t('用 Google 登录，没有密码 · ', 'Signs in with Google, no password · ') : entry.made ? t('Dayjob 生成 · ', 'Made by Dayjob · ') : ''}{entry.usedAt ? t(`上次填写 ${formatTime(entry.usedAt)}`, `Last filled ${formatTime(entry.usedAt)}`) : t('还没填写过', 'Not filled yet')}</small>
              <button className="icon-button" title={t('修改', 'Edit')} onClick={() => setEditing(entry)}><Pencil size={14} /></button>
              <button className="icon-button" title={t('删除', 'Delete')} onClick={event => remove(entry, event.currentTarget.closest('li'))}><Trash2 size={14} /></button>
            </li>
          ))}
          {!matching.length ? <li className="vault-none">{t('没有找到。', 'Nothing found.')}</li> : null}
        </ul>
      ) : null}
      {data?.locked ? null : editing ? <VaultForm key={editing === 'new' ? 'new' : editing.id} entry={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onSaved={saved} />
        : lockMode ? <LockForm key={lockMode} mode={lockMode} onCancel={() => setLockMode(null)} onDone={changed} />
        : (
          <div className="form-actions vault-actions">
            <button className="button" onClick={() => setEditing('new')} disabled={!data?.available}><Plus size={15} />{t('添加密码', 'Add a password')}</button>
            <button className="button" onClick={importCsv} disabled={!data?.available || importing}>{importing ? <LoaderCircle size={15} className="spin" /> : <FileUp size={15} />}{t('从浏览器导入', 'Import from a browser')}</button>
            {data?.lock ? (
              <>
                <button className="button" onClick={closeVault}><Lock size={15} />{t('锁上', 'Lock')}</button>
                <button className="link" onClick={() => setLockMode('change')}>{t('修改开箱密码', 'Change the vault password')}</button>
                <button className="link" onClick={() => setLockMode('remove')}>{t('取消开箱密码', 'Remove the vault password')}</button>
              </>
            ) : <button className="button" onClick={() => setLockMode('set')} disabled={!data?.available}><Lock size={15} />{t('设置开箱密码', 'Set a vault password')}</button>}
          </div>
        )}
      {data?.locked || editing || lockMode ? null : (
        <details className="vault-how">
          <summary>{t('怎么从 Edge 导出密码？', 'How do I export passwords from Edge?')}</summary>
          <ol>
            <li>{t('在 Edge 里打开 设置 → 个人资料 → 密码（新版 Edge 会打开“钱包”里的密码页）。', 'In Edge, open Settings → Profiles → Passwords (newer Edge opens the passwords page in Wallet).')}</li>
            <li>{t('在“已保存的密码”旁边点 ⋯（更多操作），选“导出密码”，按提示验证 Windows 密码或 PIN，存成 CSV 文件。', 'Next to “Saved passwords”, click ⋯ (More actions), choose “Export passwords”, confirm with your Windows password or PIN, and save the CSV file.')}</li>
            <li>{t('回到这里点“从浏览器导入”，选那个文件。Chrome 和 Firefox 导出的 CSV 也可以。', 'Come back here, click “Import from a browser” and choose that file. CSV exports from Chrome and Firefox work too.')}</li>
          </ol>
          <Tip>{t('文件只在这台电脑上读取；密码导入后由系统加密保存，不会显示出来，也不会交给 Claude。', 'The file is read on this computer only; the passwords are kept encrypted by the system, never shown, and never given to Claude.')}</Tip>
        </details>
      )}
      {data?.available && !data?.locked ? <AutoLogin /> : null}
      {data?.available ? <GoogleWay /> : null}
      {error ? <p className="notice error">{error}</p> : null}
    </>
  );
}

function Background({ boot, reload }) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  if (!desktop) return null;
  const save = key => async event => {
    setError('');
    try { await api('/api/settings', { method: 'PATCH', body: { desktop: { [key]: event.target.checked } } }); await reload(); }
    catch (failure) { setError(serverText(failure.message)); }
  };
  return (
    <section className="card-section" id="close" data-guide="close">
      <h2><Power size={18} />{t('后台运行', 'Running in the background')}<GuideHelp id="close" /></h2>
      <Tip>{t('开着这一项，关掉窗口后 Dayjob 留在任务栏右下角的托盘里，按时做每日抓取、发提醒，Claude 也能随时通过 MCP 使用它；要完全退出，在托盘图标的菜单里点“退出 Dayjob”。关掉这一项，关窗口就完全退出，不在后台运行；错过的每日抓取会在当天下次打开 Dayjob 时补上。',
        'With this on, closing the window leaves Dayjob in the tray at the bottom right of the taskbar, so the daily search and reminders still run and Claude can use it through MCP at any time; to quit completely, choose “Quit Dayjob” from the tray icon\'s menu. With it off, closing the window quits Dayjob and nothing keeps running; a daily search it missed runs when you next open Dayjob that day.')}</Tip>
      <div className="form-grid">
        <label className="check-line"><input type="checkbox" checked={boot.settings.desktop.closeToTray} onChange={save('closeToTray')} />{t('关闭窗口后继续在后台运行', 'Keep running in the tray')}</label>
        <label className="check-line"><input type="checkbox" checked={Boolean(boot.settings.desktop.openAtLogin)} onChange={save('openAtLogin')} />{t('开机时启动 Dayjob（留在托盘里）', 'Start Dayjob with the computer (in the tray)')}</label>
      </div>
      <Tip>{t('开机启动后，Dayjob 不弹出窗口，只在托盘里：每日抓取照常进行，“投递追踪”里的申请状态检查也会在开机后自己查一次（如果打开了）。', 'Started with the computer, Dayjob opens no window and sits in the tray: the daily search runs as usual, and the status check under Applications runs once after the computer starts, if it is switched on.')}</Tip>
      {error ? <p className="notice error">{error}</p> : null}
    </section>
  );
}

const UPDATE_STATES = { idle: ['还没有检查', 'Not checked yet'], checking: ['正在检查…', 'Checking…'], latest: ['已是最新版本', 'Dayjob is up to date'],
  error: ['检查失败', 'The check failed'], downloading: ['正在下载新版本…', 'Downloading the new version…'], downloaded: ['新版本已下载，重启即可更新', 'Downloaded; restart to update'],
  installing: ['正在准备安装…', 'Preparing to install…'],
  unsupported: ['开发版不检查更新', 'Development builds do not check for updates'] };

function Updates({ boot, reload, update }) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  if (!desktop?.updates || !update) return null;
  async function toggle(event) {
    setError('');
    try { await api('/api/settings', { method: 'PATCH', body: { updates: { autoCheck: event.target.checked } } }); await reload(); }
    catch (failure) { setError(serverText(failure.message)); }
  }
  const text = update.status === 'available' ? t(`有新版本 v${update.latest}`, `Version ${update.latest} is available`) : t(...(UPDATE_STATES[update.status] || [update.status, update.status]));
  return (
    <section className="card-section" id="updates" data-guide="updates">
      <h2><Download size={18} />{t('更新', 'Updates')}<GuideHelp id="updates" /></h2>
      <Tip>{t('从 GitHub Releases 检查新版本。有新版本时，左侧栏的“检查更新”会变成圆形下载按钮；下载完点“重启并更新”，数据会保留。',
        'Dayjob looks for new versions on GitHub Releases. When one is out, “Check for updates” in the sidebar turns into a round download button; once downloaded, click “Restart to update”. Your data stays.')}</Tip>
      <p className={`status-line ${update.status === 'error' || update.problem ? 'off' : 'ok'}`}>
        {update.status === 'latest' ? <CheckCircle2 size={15} /> : null}{t(`当前 v${update.version} · `, `Current v${update.version} · `)}{text}
        {update.checkedAt ? <span className="muted">{t(` · 上次检查 ${new Date(update.checkedAt).toLocaleString('zh-CN')}`, ` · last checked ${new Date(update.checkedAt).toLocaleString('en-US')}`)}</span> : null}
      </p>
      {update.problem || update.error ? <p className="notice error">{updateProblem(t, update)}</p> : null}
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-grid">
        <label className="check-line"><input type="checkbox" checked={boot.settings.updates.autoCheck} onChange={toggle} />{t('每天自动检查一次', 'Check once a day')}</label>
      </div>
      {update.portable ? <p className="hint">{t('免安装版不能自己替换，下载按钮会在浏览器里下载新的免安装版。', 'The portable app cannot replace itself; its download button gets the new portable app in your browser.')}</p> : null}
      <div className="form-actions">
        <button className="button" data-fx="refresh" onClick={() => desktop.updates.check()} disabled={['checking', 'downloading', 'downloaded', 'installing', 'unsupported'].includes(update.status)}>
          {update.status === 'checking' ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}{t('立即检查', 'Check now')}
        </button>
      </div>
    </section>
  );
}

// After the header switch turned the theme against the clock: until when it holds, and a way back to the clock now.
function HoldNote({ hold }) {
  const { t } = useI18n();
  const at = new Date(hold.until);
  const until = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return (
    <p className="theme-hold">
      {hold.night ? t(`现在临时换成了夜晚，到 ${until} 再按时间切换。`, `Night for now, by the clock again at ${until}.`) : t(`现在临时换成了白天，到 ${until} 再按时间切换。`, `Day for now, by the clock again at ${until}.`)}
      <button className="link" onClick={releaseThemeHold}>{t('现在就按时间', 'Follow the clock now')}</button>
    </p>
  );
}

const SOURCE_MODES = [['search', '按每个搜索', 'By each search'], ['count', '按个数', 'By number'], ['share', '按比例', 'By share']];

// How many results each job board is asked for in one run: as each search says, a number per board, or a share of one total.
function SourceQuota({ value, onChange, sites, searches }) {
  const { t } = useI18n();
  const siteIds = sites.map(site => site.id);
  const enabled = searches.filter(search => search.enabled);
  const plan = sourcePlan(sourceNumbers(value, siteIds), enabled, siteIds);
  const set = patch => onChange({ ...value, ...patch });
  const field = value.mode === 'count' ? 'counts' : 'shares';
  function note(site) {
    const row = plan.sites[site.id];
    if (!row.searches) return t('没有启用的搜索勾选它', 'No enabled search ticks it');
    if (!site.available) return t('需要 JobSpy，现在抓不了', 'Needs JobSpy, which is not there');
    if (!row.asked) return t('不抓', 'Left out');
    const parts = [];
    if (value.mode === 'share') parts.push(`${row.percent}%`, t(`${row.asked} 条`, `${row.asked} results`));
    if (row.searches > 1) {
      const low = Math.floor(row.asked / row.searches);
      const each = row.asked % row.searches ? `${low}–${low + 1}` : `${low}`;
      parts.push(t(`${row.searches} 个搜索平分，每个 ${each} 条`, `shared by ${row.searches} searches, ${each} each`));
    }
    if (row.asked < row.wanted) parts.push(t(`一个搜索最多 ${SEARCH_LIMIT} 条，实际 ${row.asked} 条`, `a search asks for ${SEARCH_LIMIT} at most: ${row.asked} in all`));
    return parts.join(' · ');
  }
  return (
    <div className="source-quota" id="source-quota" data-guide="sources">
      <div className="option-row">
        <span>{t('每个来源抓多少', 'Results per source')}</span>
        <div className="segmented">
          {SOURCE_MODES.map(([mode, zh, en]) => <button key={mode} type="button" className={value.mode === mode ? 'active' : ''} onClick={() => set({ mode })}>{t(zh, en)}</button>)}
        </div>
        <Tip>{value.mode === 'search' ? t('每个搜索用它自己的“每个网站最多”，在“搜索与公司”里改。', 'Each search uses its own “Results per site”, set under Searches.')
          : value.mode === 'count' ? t('整次抓取从每个来源最多带回多少个岗位，由勾了它的搜索平分。0 就是不抓这个来源。', 'The most one whole run brings back from each source, shared by the searches that tick it. 0 leaves the source out.')
            : t('定一个总数，再按比例分给各个来源。数字越大分得越多，比如 3 和 1 就是 75% 和 25%；0 就是不抓。', 'Set one total, shared between the sources. A larger number gets more: 3 and 1 make 75% and 25%; 0 leaves the source out.')}</Tip>
      </div>
      {value.mode === 'share' ? (
        <label className="source-total">{t('每次一共', 'In all, per run')}
          <input type="number" min={1} max={TOTAL_MAX} value={value.total} onChange={event => set({ total: event.target.value })} />
          <span>{t('条', 'results')}</span>
        </label>
      ) : null}
      {value.mode !== 'search' ? (
        <ul className="source-list">
          {sites.map(site => (
            <li key={site.id} className={plan.sites[site.id].searches && site.available ? '' : 'idle'}>
              <label htmlFor={`source-${site.id}`}>{site.label}</label>
              <input id={`source-${site.id}`} type="number" min={0} max={value.mode === 'count' ? COUNT_MAX : SHARE_MAX} value={value[field][site.id]}
                onChange={event => set({ [field]: { ...value[field], [site.id]: event.target.value } })} />
              <span>{note(site)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="hint">{enabled.length
        ? t(`每次抓取最多带回 ${plan.total} 个岗位。`, `A run brings back ${plan.total} jobs at most.`)
        : t('还没有启用的搜索。', 'There is no enabled search yet.')}
        <Tip>{t('在 LinkedIn 和 Indeed 上，已经有的岗位和被筛选条件挡掉的不占这个数，Dayjob 会接着往后翻一段去找新的；其他来源按条数要，重复的和被挡掉的不进列表，所以会少一些。',
          'On LinkedIn and Indeed, jobs Dayjob already has and jobs your filters turn away do not count toward the number: Dayjob reads on for a while to find new ones. The other sources are asked for that many results, and duplicates and filtered jobs are left out, so fewer arrive.')}
        {value.mode !== 'search' ? t('几个搜索勾了同一个来源时，这个来源的数平均分给它们。', ' When several searches tick the same source, they share its number evenly.') : ''}
        {t('关注的公司招聘页不算在内，每次都把在招的岗位全部看一遍。', ' Followed company boards are not counted: every open job on them is read each time.')}</Tip></p>
    </div>
  );
}

function DailyFields({ form, set, sites, searches }) {
  const { t } = useI18n();
  const jobspy = sites.find(site => site.engine === 'jobspy');
  return (
    <>
      <h2 data-guide="daily">{t('每日抓取', 'Daily search')}<GuideHelp id="daily" /></h2>
      <div className="form-grid" data-guide="daily">
        <label className="check-line"><input type="checkbox" checked={form.scheduleEnabled} onChange={event => set('scheduleEnabled', event.target.checked)} />{t('每天自动抓取', 'Search every day')}</label>
        <label>{t('时间', 'Time')}<TimeField value={form.time} onChange={event => set('time', event.target.value)} /><Tip>{t('电脑关机错过时，下次打开 Dayjob 会补上当天的抓取。要按星期几或每隔几小时抓，到“搜索与公司”上方的“定时”里改。', 'If the computer was off, Dayjob catches up when it next opens that day. To search on some days of the week or every few hours, change it under “Schedules” at the top of Searches.')}</Tip></label>
        <label>{t('岗位保留天数', 'Keep jobs (days)')}<input type="number" min={7} max={365} value={form.retentionDays} onChange={event => set('retentionDays', event.target.value)} /><Tip>{t('未收藏、未投递的旧岗位到期清理。', 'Old jobs you did not save or apply to are cleared after this.')}</Tip></label>
      </div>
      <SourceQuota value={form.sources} onChange={value => set('sources', value)} sites={sites} searches={searches} />
      <h2 id="jobspy" data-guide="jobspy">{jobspy?.builtIn ? 'JobSpy' : t('JobSpy（可选）', 'JobSpy (optional)')}<GuideHelp id="jobspy" /></h2>
      {jobspy?.builtIn ? (
        <>
          <Tip>{t('Glassdoor、ZipRecruiter、Google Jobs 通过 JobSpy 抓取。Dayjob 自带 JobSpy，装好就能用，不需要另外安装 Python。LinkedIn、Indeed 和公司招聘页不经过它。',
            'Glassdoor, ZipRecruiter and Google Jobs are fetched through JobSpy. Dayjob carries its own, ready to use: no Python to install. LinkedIn, Indeed and company boards do not go through it.')}</Tip>
          <div className="option-row" data-guide="jobspy">
            <span>{t('用哪一个', 'Which one')}</span>
            <div className="segmented">
              <button type="button" className={form.runner === 'own' ? '' : 'active'} onClick={() => set('runner', 'builtin')}>{t('Dayjob 自带的', 'The one inside Dayjob')}</button>
              <button type="button" className={form.runner === 'own' ? 'active' : ''} onClick={() => set('runner', 'own')}>{t('我自己的 Python', 'My own Python')}</button>
            </div>
            {form.runner === 'own' ? <small>{t('你的 Python 里要先装好 JobSpy：', 'Your Python needs JobSpy first: ')}<code>pip install python-jobspy</code></small> : null}
          </div>
        </>
      ) : (
        <p className="hint" data-guide="jobspy">{t('Glassdoor、ZipRecruiter、Google Jobs 需要 Python 版 JobSpy：安装 Python 后运行 ', 'Glassdoor, ZipRecruiter and Google Jobs need the Python JobSpy: install Python, then run ')}<code>pip install python-jobspy</code>
          {t('。LinkedIn、Indeed 和公司招聘页不需要。Windows 安装版自带 JobSpy，不用装。', '. LinkedIn, Indeed and company boards do not need it. The installed Windows app carries its own.')}</p>
      )}
      {!jobspy?.builtIn || form.runner === 'own' ? (
        <div className="form-grid" data-guide="jobspy">
          <label>{t('Python 命令', 'Python command')}<input value={form.pythonCommand} onChange={event => set('pythonCommand', event.target.value)} maxLength={1024} placeholder="python" /></label>
        </div>
      ) : null}
      <p className={`status-line ${jobspy?.available ? 'ok' : 'off'}`} data-guide="jobspy">{jobspy?.available ? <CheckCircle2 size={15} /> : null}{jobspy?.available
        ? `${jobspy.detail}${jobspy.using === 'builtin' ? t('（Dayjob 自带）', ' (inside Dayjob)') : ''}${jobspy.builtIn && (form.runner === 'own') !== (jobspy.using === 'own') ? t('。点“保存设置”后改用所选的，并重新检测。', '. “Save settings” switches to your choice and checks it.') : ''}`
        : jobspy?.using === 'builtin' ? t('Dayjob 自带的 JobSpy 没能启动。重新安装 Dayjob 可以把它放回来；也可以先改用自己的 Python。', 'The JobSpy inside Dayjob did not start. Installing Dayjob again puts it back; or use your own Python meanwhile.')
          : /No module named '?jobspy/i.test(jobspy?.reason || '')
            ? t(`这个 Python 里没有装 JobSpy（${jobspy.reason}）。电脑上有几个 Python 时，JobSpy 要装进 Dayjob 用的这一个：${jobspy.command} -m pip install python-jobspy；或者把 Python 命令改成装了 JobSpy 的那个，比如 py。改好后点“保存设置”重新检测。`,
              `This Python has no JobSpy in it (${jobspy.reason}). On a computer with several Pythons, JobSpy has to go into the one Dayjob runs: ${jobspy.command} -m pip install python-jobspy. Or change the Python command to the one that has it, py for example. Then click “Save settings” to check again.`)
            : jobspy?.reason ? t(`未检测到 JobSpy（${jobspy.reason}）。装好后点“保存设置”会重新检测。`, `JobSpy was not found (${jobspy.reason}). Install it, then click “Save settings” to check again.`)
              : t('未检测到 JobSpy。装好后点“保存设置”会重新检测。', 'JobSpy was not found. Install it, then click “Save settings” to check again.')}</p>
    </>
  );
}

function SearchSettings({ screen, boot, reload, active }) {
  const { t } = useI18n();
  const stored = searchForm(screen, boot);
  const { form, set, saved: clearSaved } = useSettingsDraft(stored);
  const [sites, setSites] = useState(boot.sites);
  useEffect(() => { setSites(boot.sites); }, [boot.sites]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, flashSaved] = useSaved();
  async function save(event) {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      const body = searchPatch(screen, stored, form, sites);
      if (Object.keys(body).length) await api('/api/settings', { method: 'PATCH', body });
      await reload();
      clearSaved();
      if (screen === 'daily') setSites(await api('/api/sites?refresh=1'));
      flashSaved();
    } catch (failure) { setError(failure.message); } finally { setSaving(false); }
  }

  return (
    <form className="card-section" onSubmit={save}>
      {screen === 'daily' ? <DailyFields form={form} set={set} sites={sites} searches={boot.searches} /> : null}
      {screen === 'tracking' ? (
        <>
          <h2 data-guide="tracking">{t('投递追踪', 'Application tracking')}<GuideHelp id="tracking" /></h2>
          <div className="form-grid" data-guide="tracking">
            <label>{t('跟进提醒（天）', 'Follow-up reminder (days)')}<input type="number" min={0} max={90} value={form.followUpDays} onChange={event => set('followUpDays', event.target.value)} /><Tip>{t('投递或状态变化后多少天提醒你跟进；0 为关闭。', 'Days after applying or a status change before Dayjob reminds you; 0 turns it off.')}</Tip></label>
            <label>{t('无回音提示（天）', 'No-reply flag (days)')}<input type="number" min={0} max={180} value={form.ghostDays} onChange={event => set('ghostDays', event.target.value)} /><Tip>{t('“已投递”状态超过这么多天没有变化时提示。', 'Flag an application still at “Applied” after this many days.')}</Tip></label>
            <label className="check-line"><input type="checkbox" checked={form.checkClosed} onChange={event => set('checkClosed', event.target.checked)} />{t('每天检查已投递和已收藏的岗位是否关闭', 'Check daily whether applied and saved jobs have closed')}<Tip>{t('它是“定时”里的“岗位还在吗”：查哪些、每次多少、什么时候查，在那里改。', 'This is “Are the jobs still open” under “Schedules”: what it checks, how many and when are changed there.')}</Tip></label>
          </div>
        </>
      ) : null}
      {screen === 'notify' ? (
        <>
          <h2 data-guide="notify">{t('通知', 'Notifications')}<GuideHelp id="notify" /></h2>
          <div className="form-grid" data-guide="notify">
            <label className="check-line"><input type="checkbox" checked={form.desktop} onChange={event => set('desktop', event.target.checked)} />{t('Windows 桌面通知', 'Windows desktop notifications')}</label>
            <label>{t('高匹配分数线', 'Strong-match score')}<input type="number" min={0} max={100} value={form.minScore} onChange={event => set('minScore', event.target.value)} /><Tip>{t('每日汇总里单独列出高于这个分数的新岗位。', 'The daily summary lists new jobs scoring at least this.')}</Tip></label>
          </div>
        </>
      ) : null}
      {error ? <p className="notice error">{error}</p> : null}
      <div className="form-actions"><button className="button primary" type="submit" disabled={saving}><SavedLabel saved={saved}>{t('保存设置', 'Save settings')}</SavedLabel></button></div>
      {screen === 'tracking' && active ? <StatusCheckSettings /> : null}
    </form>
  );
}

function Appearance({ boot }) {
  const { t } = useI18n();
  const look = useThemeSettings();
  const groove = usePrefs();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { desktop?.getInfo().then(setInfo).catch(() => {}); }, []);
  return (
    <section className="card-section" data-guide="look">
      <h2>{t('语言、外观与数据', 'Language, look and data')}<GuideHelp id="look" /></h2>
      <div className="option-row">
        <span>{t('界面语言', 'Language')}</span>
        <LanguageSwitch />
        <Tip>{t('通知和托盘菜单也会跟着切换。AI 分析的语言在“设置 → AI → 打分”里设置。', 'Notifications and the tray menu follow it. Set the AI analysis language under Settings → AI → Scoring.')}</Tip>
      </div>
      <div className="option-row">
        <span>{t('外观', 'Appearance')}</span>
        <div className="segmented">
          {[['time', '按时间', 'By the clock', Clock3, 'hourglass'], ['system', '跟随系统', 'System', Monitor, 'screen'], ['light', '浅色', 'Light', Sun, 'sunrise'], ['dark', '深色', 'Dark', LampDesk, 'lamp']].map(([value, zh, en, Icon, fx]) => (
            <button key={value} className={look.choice === value ? 'active' : ''} data-fx={fx} onClick={() => setThemeChoice(value)}><Icon size={14} />{t(zh, en)}</button>
          ))}
        </div>
        {look.choice === 'time' ? (
          <div className="theme-hours">
            <label><Sun size={14} />{t('白天从', 'Day from')}<TimeField value={look.hours.day} onChange={event => setThemeHours({ day: event.target.value })} /></label>
            <label><LampDesk size={14} />{t('黑夜从', 'Night from')}<TimeField value={look.hours.night} onChange={event => setThemeHours({ night: event.target.value })} /></label>
            {look.hold ? <HoldNote hold={look.hold} /> : null}
          </div>
        ) : null}
      </div>
      <div className="option-row">
        <span>{t('打开动画', 'Opening')}</span>
        <label className="check-line opening-line"><input type="checkbox" checked={groove.opening} onChange={event => prefs.set({ opening: event.target.checked })} />{t('打开 Dayjob 时放一小段', 'Play a short opening when Dayjob opens')}</label>
        <Tip>{t('三款像素开场：大喇叭播放、文件汇成音浪、文件装进公文包，每次随机放一款。点一下或按任意键跳过；系统开了“减少动画”时不放。',
          'Three pixel openings (the gramophone plays, sheets become a wave, sheets go into the briefcase), one at random each time. Click or press any key to skip it; it does not play when Windows asks for less motion.')}</Tip>
      </div>
      <p className="hint" title={`${t('数据库：', 'Database: ')}${boot.dataFile}`}>Dayjob {boot.version}</p>
      {desktop ? <button className="button" data-fx="folder" onClick={() => desktop.openDataFolder().catch(failure => setError(failure.message))}><FolderOpen size={15} />{t('打开数据文件夹', 'Open data folder')}</button> : null}
      {info?.portable ? <p className="hint">{t('便携版不会写入 Claude 配置；安装版才能稳定连接 MCP。', 'The portable version does not write Claude\'s config; install Dayjob for a lasting MCP connection.')}</p> : null}
      {error ? <p className="notice error">{error}</p> : null}
    </section>
  );
}

const screens = {
  models: [Cpu, '模型', 'Models'],
  scoring: [Sparkles, '打分', 'Scoring'],
  accounts: [Wallet, '账号与花费', 'Accounts & spending'],
  mcp: [Link2, '连接 Claude（MCP）', 'Connect Claude (MCP)'],
  daily: [Search, '每日抓取', 'Daily search'],
  tracking: [BriefcaseBusiness, '投递追踪', 'Application tracking'],
  notify: [Bell, '通知', 'Notifications'],
  assistant: [Bot, '助手', 'Assistant'],
  vault: [KeyRound, '密码保管', 'Passwords'],
  browser: [Globe, '浏览器', 'Browser'],
  look: [Palette, '语言、外观与数据', 'Language, look and data'],
  performance: [Layers, '性能与本地模型', 'Performance & local models'],
  sound: [Volume2, '声音', 'Sound'],
  background: [Power, '后台与更新', 'Background & updates'],
};

const available = groups.map(([group, label, ids]) => [group, label,
  ids.filter(id => desktop || !['vault', 'browser', 'background', 'performance'].includes(id))]);
const screenIds = available.flatMap(([, , ids]) => ids);
// Like the selected sidebar page, keep this only for the current window.
function lastScreen() {
  try {
    const saved = sessionStorage.getItem('dayjob-settings-screen');
    if (screenIds.includes(saved)) return saved;
  } catch { /* storage may be disabled */ }
  return 'models';
}

export function SettingsMenu({ current, choose, dirty }) {
  const { t } = useI18n();
  const label = t('设置页面', 'Settings screen');
  const name = id => {
    const [Icon, zh, en] = screens[id];
    return (
      <>
        <Icon size={16} aria-hidden="true" />{t(zh, en)}
        {dirty[id] ? <span className="settings-dot"><span>{t('未保存的更改', 'Unsaved changes')}</span></span> : null}
      </>
    );
  };
  function move(event) {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    buttons[(buttons.indexOf(event.target) + by + buttons.length) % buttons.length].focus();
  }
  return (
    <>
      <nav className="settings-menu" aria-label={label} onKeyDown={move}>
        {available.map(([group, title, ids]) => (
          <section key={group} aria-labelledby={`group-${group}`}>
            <h2 id={`group-${group}`}>{t(...title)}</h2>
            {ids.map(id => (
              <button key={id} type="button" aria-controls={`screen-${id}`} aria-current={current === id ? 'page' : undefined}
                onClick={() => choose(id)}>{name(id)}</button>
            ))}
          </section>
        ))}
      </nav>
      <Select repick className="settings-picker" aria-label={label} value={current} onChange={event => choose(event.target.value)}>
        {available.map(([group, title, ids]) => (
          <optgroup key={group} label={t(...title)}>
            {ids.map(id => <option key={id} value={id}>{name(id)}</option>)}
          </optgroup>
        ))}
      </Select>
    </>
  );
}

function SettingsScreen({ id, active, setDirty, children }) {
  const report = useCallback((field, changed) => setDirty(previous => {
    const next = new Set(previous[id]);
    if (changed) next.add(field); else next.delete(field);
    return { ...previous, [id]: next.size ? next : null };
  }), [id, setDirty]);
  return (
    <div className="settings-screen" data-screen={id} id={`screen-${id}`} hidden={!active}>
      <DraftScreen.Provider value={report}>
        {children}
        {id === 'models' && <ReviewSettings active={active}/>}
        {id === 'accounts' && <ReviewStatus active={active} detail/>}
      </DraftScreen.Provider>
    </div>
  );
}

export function SettingsView({ boot, reload, update, status, focus, focusAt = 0, openItem, browser }) {
  const { t } = useI18n();
  const { ai } = boot.settings;
  const { info } = useAssistant();
  const tour = useGuide();
  const step = tour.on && tour.tour === 'settings' ? tour.at || 'models' : null;
  const pane = useRef(null);
  const [dirty, setDirty] = useState({});
  const destination = () => {
    const id = step ? guideScreen(step) : screenFor(focus);
    return { id: screenIds.includes(id) ? id : lastScreen(), target: step ? null : focus, focus, focusAt, step };
  };
  const [selection, select] = useState(destination);
  // New pointings, including repeats, take precedence over local menu choices.
  if (selection.focusAt !== focusAt || selection.focus !== focus || (step && step !== selection.step)) select(destination());
  const { id, target } = selection;
  const waiting = id === 'assistant' && !info;
  useEffect(() => { void assistant.refresh(); }, [ai.hasApiKey, ai.claudeCommand]);
  const [codex, setCodex] = useState(null);
  useEffect(() => {
    if (id !== 'models' && id !== 'scoring') return;
    let cancelled = false;
    api('/api/scoring/status?provider=codex-cli').then(state => {
      if (!cancelled) setCodex(state);
    }).catch(() => { if (!cancelled) setCodex(null); });
    return () => { cancelled = true; };
  }, [id, ai.codexCommand]);
  useLayoutEffect(() => {
    try { sessionStorage.setItem('dayjob-settings-screen', id); } catch { /* optional */ }
    if (selection.step || waiting) return;
    const page = pane.current;
    const screen = page.querySelector('[data-screen]:not([hidden])');
    page.scrollTop = 0;
    const part = target !== id && target && document.getElementById(target);
    const deep = part && screen.contains(part);
    const heading = deep ? (part.matches('h2') ? part : part.querySelector('h2') || part) : screen.querySelector('h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    if (deep) {
      part.scrollIntoView({ block: 'start' });
      return followHeading(heading, part);
    }
  }, [selection, waiting]);

  const content = {
    models: <ModelSettings ai={ai} codex={codex} reload={reload} openItem={openItem} signedOut={status?.claude?.signedOut || boot.claude?.signedOut} />,
    scoring: <>
      <ScoringSettings boot={boot} codex={codex} reload={reload} scoring={status?.scoring || boot.scoring} openItem={openItem} active={id === 'scoring'} />
      <SkillWordsSettings active={id === 'scoring'} reload={reload} />
    </>,
    accounts: (
      <section className="card-section accounts" id="accounts">
        <h2><Wallet size={18} />{t('账号与花费', 'Accounts & spending')}</h2>
        <ApiKeys boot={boot} reload={reload} active={id === 'accounts'} />
        <AccountStatus ai={ai} status={status || boot} reload={reload} />
        <Spend boot={boot} reload={reload} active={id === 'accounts'} focused={target === 'api-spend'} />
      </section>
    ),
    mcp: <ClaudeConnection />,
    assistant: <AssistantSettings focus={target} focusAt={focusAt} active={id==='assistant'} reload={reload}/>,
    vault: <PasswordVault active={id === 'vault'} />,
    browser: <BrowserData browser={browser} active={id === 'browser'} />,
    look: <Appearance boot={boot} />,
    performance: <TierSettings active={id === 'performance'}/>,
    sound: <SoundSettings />,
    background: <>
      <h2 className="background-heading">{t('后台与更新', 'Background & updates')}</h2>
      <Background boot={boot} reload={reload} />
      <Updates boot={boot} reload={reload} update={update} />
    </>,
  };

  return (
    <section className="settings-page settings-hub">
      <header className="view-header"><ListenWave /><div className="title-block"><ViewDate /><h1>{t('设置', 'Settings')}</h1></div>
        {/* The guide of the first day, again: the assistant shows what each page is for and where its settings are. */}
        <div className="header-actions">
          {/* The Settings guide: what each group of settings on this page does, in plain words. */}
          <button type="button" className="button" title={t('让助手一组一组讲清楚这些设置管什么', 'Have the assistant say what each group of settings does')} onClick={() => guide.start({ tour: 'settings' })}><CircleHelp size={15} />{t('讲解设置', 'Explain settings')}</button>
          <button type="button" className="button" title={t('让助手带你把 Dayjob 看一遍', 'Have the assistant show you around Dayjob')} onClick={() => guide.start()}><BookOpen size={15} />{t('用户指南', 'User guide')}</button>
        </div>
      </header>
      <div className="settings-layout">
        <SettingsMenu current={id} dirty={dirty} choose={next => select({ focus, focusAt, id: next })} />
        <div className="settings-pane" ref={pane}>
          {screenIds.map(screen => (
            <SettingsScreen key={screen} id={screen} active={screen === id} setDirty={setDirty}>
              {content[screen] || <SearchSettings screen={screen} active={screen === id} boot={boot} reload={reload} />}
            </SettingsScreen>
          ))}
        </div>
      </div>
    </section>
  );
}
