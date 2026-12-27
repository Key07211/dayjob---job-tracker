import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, LoaderCircle, Paperclip, Plus, RefreshCw, Sparkles, Trash2, UserRound } from 'lucide-react';
import { api } from '../api.js';
import { ClaudeSignInButton } from './ClaudeSignIn.jsx';
import { formatTime, usd } from './format.js';
import { useI18n } from '../i18n.jsx';
import { serverText } from './server-text.js';
import { BEAT, cue } from './groove/sound.js';
import { leaveThen, pop, shake, typeIn, unfold } from './groove/fx.js';
import { SavedLabel, useSaved } from './groove/Fx.jsx';
import { ScoreFormula, formulaForm, formulaFrom } from './ScoreFormula.jsx';
import { ViewDate } from './ViewDate.jsx';
import { ListenWave } from './groove/ListenWave.jsx';
import { CoverLetters } from './CoverLetters.jsx';
import { Transcripts } from './Transcripts.jsx';
import { Select } from './groove/Picker.jsx';
import { EFFORTS, PROVIDERS, effortFor, modelInfo } from '../../server/jobs/scoring/models.mjs';
import { EMPTY_EDUCATION, EMPTY_EXPERIENCE, MAX_EDUCATION, MAX_EXPERIENCE, monthOf } from '../../server/jobs/applicant.mjs';
import { Tip } from './Tip.jsx';
import { Fold } from './Fold.jsx';
import { holdReason, profileChanged, profileSummary } from './fold-rules.js';
import { SkillsModelSwitch } from './SkillsView.jsx';

const MAX_BYTES = 8 * 1024 * 1024;

function toBase64(file, failed) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error(failed));
    reader.readAsDataURL(file);
  });
}

const MAX_RESUMES = 3;
const RESUME_TYPES = '.pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain';

function Resumes({ resumes, reload }) {
  const { t } = useI18n();
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  // The resume just read: the wave turns into a ✓ and the new card drops into the list.
  const [arrived, setArrived] = useState(null);
  useEffect(() => {
    if (!arrived) return undefined;
    const timer = setTimeout(() => setArrived(null), BEAT * 3);
    return () => clearTimeout(timer);
  }, [arrived]);
  const full = resumes.length >= MAX_RESUMES;
  async function upload(file) {
    if (!file || full) return;
    setError('');
    if (file.size > MAX_BYTES) { setError(t('文件超过 8 MB。', 'The file is larger than 8 MB.')); return; }
    setBusy(true);
    try {
      const created = await api('/api/resumes', { method: 'POST', body: { name: file.name, mime: file.type, data: await toBase64(file, t('读取文件失败。', 'Could not read the file.')) } });
      await reload();
      setArrived(created?.id || true);
      cue('done');
    } catch (failure) { setError(serverText(failure.message)); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  }
  // The file for a resume that has only its text (saved before files were kept). One that reads as a different
  // resume is kept only when the user says so: the text, and with it every score, stays as it was.
  const fileInput = useRef(null);
  const fileFor = useRef(null);
  const [adding, setAdding] = useState(null);
  async function addFile(file) {
    const resume = fileFor.current;
    if (fileInput.current) fileInput.current.value = '';
    if (!file || !resume) return;
    setError('');
    if (file.size > MAX_BYTES) { setError(t('文件超过 8 MB。', 'The file is larger than 8 MB.')); return; }
    setAdding(resume.id);
    try {
      const body = { name: file.name, mime: file.type, data: await toBase64(file, t('读取文件失败。', 'Could not read the file.')) };
      try { await api(`/api/resumes/${resume.id}/file`, { method: 'POST', body }); }
      catch (failure) {
        if (failure.status !== 409) throw failure;
        if (!window.confirm(t(`“${file.name}”读出来的内容和“${resume.name}”保存的文字差别很大，可能不是同一份简历。仍然把它作为这份简历的原件吗？（打分用的文字不会变。）`,
          `“${file.name}” reads quite differently from the text saved for “${resume.name}”, so it may be another resume. Keep it as this resume's file anyway? (The text used for scoring stays as it is.)`))) return;
        await api(`/api/resumes/${resume.id}/file`, { method: 'POST', body: { ...body, force: true } });
      }
      await reload();
      cue('done');
    } catch (failure) { setError(serverText(failure.message)); } finally { setAdding(null); }
  }
  // The resume shrinks away and the others move up; it comes back if the delete fails.
  async function remove(resume, row) {
    if (!window.confirm(t(`删除简历“${resume.name}”？基于它的打分也会删除，相关岗位会改用其他简历。`, `Delete the resume “${resume.name}”? Scores based on it are deleted too, and its jobs move to your other resumes.`))) return;
    leaveThen(row, 'shrink', async () => {
      try { await api(`/api/resumes/${resume.id}`, { method: 'DELETE' }); await reload(); return true; }
      catch (failure) { setError(serverText(failure.message)); return false; }
    });
  }
  return (
    <section className="card-section">
      <h2>{t(`简历（${resumes.length}/${MAX_RESUMES}）`, `Resumes (${resumes.length}/${MAX_RESUMES})`)}</h2>
      <Tip>{t('最多 3 份，比如分别针对数据分析和软件工程。Dayjob 会给每个岗位自动选关键词重合度最高的那份简历：打分用它的文字，投递时把它的原件附到申请表里。支持 PDF、Word（.docx）和纯文本；文字和原件都只保存在本机。',
        'Up to 3, for example one for data roles and one for software roles. Each job gets the resume that shares the most keywords with it: its text is what the job is scored against, and its file is what goes into the application form. PDF, Word (.docx) or plain text; the text and the file are kept on this computer only.')}</Tip>
      {full ? <p className="notice">{t('已经有 3 份简历。删除一份后才能再上传。', 'You have 3 resumes. Delete one to upload another.')}</p> : (
        <div className={`dropzone${dragging ? ' dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files[0]); }}>
          {busy ? <span className="rec-wave" aria-hidden="true">{[0, 1, 2, 3, 4, 5, 6].map(bar => <i key={bar} />)}</span>
            : arrived ? <CheckCircle2 size={24} className="pop-in ok-icon" /> : <FileUp size={24} />}
          <p>{busy ? t('正在读取简历…', 'Reading your resume…') : t('把简历拖到这里，或', 'Drop a resume here, or')}</p>
          <button className="button" data-fx="press" onClick={() => input.current?.click()} disabled={busy}>{t('选择文件', 'Choose a file')}</button>
          <input ref={input} type="file" hidden accept={RESUME_TYPES} onChange={event => upload(event.target.files[0])} />
        </div>
      )}
      {error ? <p className="notice error">{error}</p> : null}
      <input ref={fileInput} type="file" hidden accept={RESUME_TYPES} onChange={event => addFile(event.target.files[0])} />
      {resumes.length ? (
        <ul className="resume-list">
          {resumes.map(resume => (
            <li key={resume.id} className={arrived === resume.id ? 'dropped' : undefined}>
              <div><strong>{resume.name}</strong><span>{formatTime(resume.uploadedAt)} · {t(`${resume.characters.toLocaleString()} 字符`, `${resume.characters.toLocaleString()} characters`)}</span>
                {resume.hasFile ? (
                  <span className="resume-file"><Paperclip size={13} />{t('原件已保存，投递时可以直接附上', 'The file is kept and can be attached to applications')}
                    <a className="link" href={`/api/resumes/${resume.id}/file`} download={resume.name}><Download size={13} />{t('下载', 'Download')}</a></span>
                ) : (
                  <span className="resume-file missing">{t('只有文字，没有原件，所以还不能附到申请表里。', 'Only the text is kept, so it cannot be attached to applications yet.')}
                    <button className="link" disabled={adding === resume.id} onClick={() => { fileFor.current = resume; fileInput.current?.click(); }}>
                      {adding === resume.id ? <LoaderCircle size={13} className="spin" /> : <FileUp size={13} />}{t('补上原件', 'Add the file')}</button></span>
                )}
                <details className="resume-preview"><summary>{t('查看提取出的文字（前 600 字）', 'Show the extracted text (first 600 characters)')}</summary><pre>{resume.preview}</pre></details>
              </div>
              <button className="icon-button" title={t('删除', 'Delete')} onClick={event => remove(resume, event.currentTarget.closest('li'))}><Trash2 size={15} /></button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const SCORE_MODES = [
  { id: 'auto', label: ['每次抓取后自动打分', 'After every search'],
    detail: ['先给新岗位打分，再补以前没打分的岗位，直到达到每次上限。', 'Score new jobs first, then older unscored jobs, up to the limit you set.'] },
  { id: 'saved', label: ['只给收藏的岗位打分', 'Only jobs I save'],
    detail: ['收藏时打分。每次抓取后只补打还没打分的收藏岗位。', 'Score a job when you save it. After a search, catch up on unscored saved jobs only.'] },
  { id: 'manual', label: ['只在我点的时候打分', 'Only when I ask'],
    detail: ['在岗位详情点“AI 打分”，或在列表里勾选几个一起打分。', 'Click “Score with AI” on a job, or tick a few in the list and score them together.'] },
];

const PROVIDER_GROUPS = [
  { name: 'Claude', items: [
    { id: 'claude-cli', name: ['本机 Claude Code', 'Claude Code on this computer'],
      detail: ['用你已登录的 Claude Code（claude -p），不需要 API key。', 'Uses your signed-in Claude Code (claude -p). No API key needed.'] },
    { id: 'anthropic-api', name: ['Claude API', 'Claude API'], detail: ['用你自己的 Anthropic API key，按用量计费。', 'Uses your own Anthropic API key, billed by usage.'] },
  ] },
  { name: 'ChatGPT', items: [
    { id: 'codex-cli', name: ['本机 Codex', 'Codex on this computer'],
      detail: ['用你以 ChatGPT 账号登录的 Codex（codex exec），不需要 API key。', 'Uses Codex signed in with your ChatGPT account (codex exec). No API key needed.'] },
    { id: 'openai-api', name: ['OpenAI API', 'OpenAI API'], detail: ['用你自己的 OpenAI API key，按用量计费。', 'Uses your own OpenAI API key, billed by usage.'] },
  ] },
];
const MODEL_TAGS = { recommended: ['推荐', 'recommended'], top: ['最强', 'most capable'], fast: ['快、省', 'fast, cheap'], older: ['旧版', 'older'] };
const EFFORT_LABELS = { low: ['低（更快更省）', 'Low (faster, cheaper)'], medium: ['中', 'Medium'], high: ['高（更细致）', 'High (more thorough)'],
  xhigh: ['很高', 'Extra high'], max: ['最高（最慢、用量最多）', 'Max (slowest, uses the most)'] };
const CLI_DEFAULT = { 'claude-cli': ['跟随 Claude Code 的设置', 'Claude Code\'s own setting'], 'codex-cli': ['跟随 Codex 的设置', 'Codex\'s own setting'] };
const CUSTOM = 'custom';
const listed = (provider, model) => PROVIDERS[provider].models.some(item => item.id === model);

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
        <button type="button" className="link" onClick={() => openItem('settings', 'api-spend')}>{t('看 API 消费和剩余额度', 'See API spending and what is left')}</button></Tip>
    </>
  );
}

// 技能需求 read by the model (settings skills.model, off by default), saved as soon as it is ticked.
function SkillsModelSetting({ boot, reload }) {
  const [perPosting, setPerPosting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const on = boot.settings.skills?.model === true;
  useEffect(() => {
    let cancelled = false;
    api('/api/skills/model?resume=all').then(value => { if (!cancelled) setPerPosting(value.perPosting); }).catch(() => {});
    return () => { cancelled = true; };
  }, [boot.settings.ai.provider, boot.settings.ai.model]);
  async function change(value) {
    setBusy(true);
    try { await api('/api/settings', { method: 'PATCH', body: { skills: { model: value } } }); await reload(); setError(''); }
    catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  return (
    <div className="skills-model-setting">
      <SkillsModelSwitch on={on} perPosting={perPosting} onChange={change} disabled={busy} />
      {error ? <p className="notice error">{error}</p> : null}
    </div>
  );
}

function AiSettings({ boot, reload, status, openItem }) {
  const { t } = useI18n();
  const ai = boot.settings.ai;
  const [form, setForm] = useState({ provider: ai.provider, claudeCommand: ai.claudeCommand, codexCommand: ai.codexCommand || '', model: ai.model,
    effort: ai.effort || '', language: ai.language, scoreMode: ai.scoreMode, maxPerRun: ai.maxPerRun || 40, noLimit: ai.maxPerRun === 0, parallel: ai.parallel });
  const limit = form.noLimit ? 0 : Number(form.maxPerRun);
  const validLimit = form.noLimit || (Number.isInteger(limit) && limit >= 1 && limit <= 1000);
  // 评分公式: the weights and the cap as typed, saved with the rest of this card.
  const [formula, setFormula] = useState(() => formulaForm(ai));
  // The formula changed somewhere else (the assistant set it): the boxes show it, so that saving this card does
  // not put the old one back.
  const keptFormula = JSON.stringify(formulaForm(ai));
  useEffect(() => { setFormula(JSON.parse(keptFormula)); }, [keptFormula]);
  const [custom, setCustom] = useState(Boolean(ai.model) && !listed(ai.provider, ai.model));
  const [scoring, setScoring] = useState(boot.scoring);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saved, flashSaved] = useSaved();
  const check = useRef(null);
  const statusIcon = useRef(null);
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const provider = PROVIDERS[form.provider];
  const model = modelInfo(form.provider, form.model);
  const efforts = model ? model.efforts : EFFORTS;
  const usesKey = form.provider.endsWith('-api');

  // A model from the other family would fail every score, so switching
  // between Claude and ChatGPT starts from that provider's default model.
  function chooseProvider(id) {
    const next = PROVIDERS[id].family === provider.family ? form.model : '';
    if (!next) setCustom(false);
    setForm({ ...form, provider: id, model: next, effort: effortFor(id, next, form.effort) });
  }
  function chooseModel(value) {
    if (value === CUSTOM) { setCustom(true); return; }
    setCustom(false);
    setForm({ ...form, model: value, effort: effortFor(form.provider, value, form.effort) });
  }

  // Checked by hand: found answers with a ✓ that pops and two rising notes, not found with a small shake of the button.
  async function refresh({ loud = false } = {}) {
    setChecking(true);
    try {
      const next = await api('/api/scoring/status?refresh=1');
      setScoring(next);
      if (loud && next.available) { cue('success'); requestAnimationFrame(() => pop(statusIcon.current, 1.35)); }
      else if (loud) shake(check.current);
    } catch (failure) { setError(failure.message); } finally { setChecking(false); }
  }
  useEffect(() => { if (status?.scoring) setScoring(status.scoring); }, [status?.scoring]);

  async function save(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    const body = { provider: form.provider, claudeCommand: form.claudeCommand, codexCommand: form.codexCommand, model: form.model.trim(), effort: form.effort,
      language: form.language, scoreMode: form.scoreMode, maxPerRun: limit, parallel: Number(form.parallel) };
    // A box that does not hold a usable number: the formula says so itself, and nothing is saved.
    const typed = formulaFrom(formula);
    if (!typed) return;
    Object.assign(body, typed);
    try {
      await api('/api/settings', { method: 'PATCH', body: { ai: body } });
      await reload();
      await refresh();
      flashSaved();
    } catch (failure) { setError(failure.message); }
  }
  async function scoreAll() {
    setMessage('');
    try { await api('/api/scores', { method: 'POST', body: { limit } }); setMessage(t('已开始给未打分的岗位打分。', 'Scoring the unscored jobs.')); }
    catch (failure) { setError(failure.message); }
  }

  // The key itself is kept under Settings → API key; here it only says which one is in use.
  const keyService = form.provider === 'anthropic-api' ? 'anthropic' : 'openai';
  const keyInUse = (boot.settings.apiKeys || []).find(item => item.service === keyService && item.active);
  const keyFromEnv = form.provider === 'anthropic-api' ? ai.apiKeyFromEnv && 'ANTHROPIC_API_KEY' : ai.openaiKeyFromEnv && 'OPENAI_API_KEY';
  const cliPath = form.provider === 'claude-cli'
    ? { key: 'claudeCommand', label: t('Claude Code 路径（可选）', 'Claude Code path (optional)'), find: 'claude', example: 'C:\\Users\\{you}\\.local\\bin\\claude.exe' }
    : { key: 'codexCommand', label: t('Codex 路径（可选）', 'Codex path (optional)'), find: 'codex', example: 'C:\\Users\\{you}\\AppData\\Roaming\\npm\\codex.cmd' };
  const modelValue = custom ? CUSTOM : form.model || provider.defaultModel;

  return (
    <form className="card-section" onSubmit={save}>
      <h2><Sparkles size={18} />{t('AI 打分', 'AI scoring')}</h2>
      <p className={`status-line ${scoring.available ? 'ok' : 'off'}`}>
        {scoring.available ? <CheckCircle2 size={15} ref={statusIcon} /> : null}{serverText(scoring.detail)}
        <button type="button" className="icon-button" ref={check} title={t('重新检测', 'Check again')} onClick={() => refresh({ loud: true })} disabled={checking}>{checking ? <span className="dots" aria-hidden="true"><i /><i /><i /></span> : <RefreshCw size={14} />}</button>
      </p>
      {scoring.signedOut && scoring.provider === 'claude-cli' ? <div className="claude-sign-in-line"><ClaudeSignInButton className="button small" /></div> : null}
      {PROVIDER_GROUPS.map(group => (
        <div key={group.name} className="provider-group">
          <h3 className="choice-title">{group.name}</h3>
          <div className="choice-row">
            {group.items.map(item => (
              <label key={item.id} className={form.provider === item.id ? 'selected' : ''}>
                <input type="radio" name="provider" checked={form.provider === item.id} onChange={() => chooseProvider(item.id)} />
                <strong>{t(...item.name)}</strong><Tip>{t(...item.detail)}</Tip>
              </label>
            ))}
          </div>
        </div>
      ))}
      <div className="form-grid scoring-settings">
        {usesKey ? (
          <div className="key-in-use">{form.provider === 'anthropic-api' ? 'Anthropic API key' : 'OpenAI API key'}
            <strong>{keyInUse ? `${keyInUse.name ? `${keyInUse.name} · ` : ''}${keyInUse.hint}` : keyFromEnv ? t(`使用环境变量 ${keyFromEnv}`, `Using ${keyFromEnv} from the environment`) : t('还没有 key', 'No key yet')}</strong>
            <button type="button" className="link" onClick={() => openItem('settings', 'api-keys')}>{keyInUse ? t('在设置里更换或添加', 'Change or add one in Settings') : t('去设置里添加', 'Add one in Settings')}</button>
          </div>
        ) : (
          <label>{cliPath.label}<input value={form[cliPath.key]} onChange={event => set(cliPath.key, event.target.value)} placeholder={t(`自动查找 ${cliPath.find}`, `Finds ${cliPath.find} automatically`)} maxLength={1024} />
            <Tip>{t(`找不到时填写，例如 ${cliPath.example.replace('{you}', '你')}`, `Fill in if it is not found, e.g. ${cliPath.example.replace('{you}', 'you')}`)}</Tip></label>
        )}
        <label>{t('分析语言', 'Analysis language')}
          <Select value={form.language} onChange={event => set('language', event.target.value)}>
            <option value="zh">中文</option><option value="en">English</option>
          </Select>
        </label>
        <label>{t('模型', 'Model')}
          <Select value={modelValue} onChange={event => chooseModel(event.target.value)}>
            {CLI_DEFAULT[form.provider] ? <option value="">{t(...CLI_DEFAULT[form.provider])}</option> : null}
            {provider.models.map(item => <option key={item.id} value={item.id}>{item.name}{item.tag ? ` · ${t(...MODEL_TAGS[item.tag])}` : ''}</option>)}
            <option value={CUSTOM}>{t('其他（输入模型 ID）', 'Other (type a model id)')}</option>
          </Select>
          {custom ? <input value={form.model} onChange={event => set('model', event.target.value)} placeholder={provider.family === 'claude' ? 'claude-opus-5-6' : 'gpt-6.1-sol'}
            maxLength={100} aria-label={t('模型 ID', 'Model id')} autoFocus /> : null}
        </label>
        <label>{t('推理强度', 'Reasoning effort')}
          <Select value={efforts.length ? form.effort : ''} onChange={event => set('effort', event.target.value)} disabled={!efforts.length}>
            <option value="">{efforts.length ? t('模型默认', 'Model default') : t('这个模型不支持', 'Not supported by this model')}</option>
            {efforts.map(level => <option key={level} value={level}>{t(...EFFORT_LABELS[level])}</option>)}
          </Select>
          <Tip>{t('越高分析越细，但更慢、用量更多。', 'Higher looks closer, but is slower and uses more.')}</Tip>
        </label>
        <div className="score-limit">
          <label>{t('每次最多打分', 'Scores per run')}
            <input type="number" min={1} max={1000} required disabled={form.noLimit} value={form.noLimit ? '' : form.maxPerRun} onChange={event => set('maxPerRun', event.target.value)} />
            <Tip>{t('每次抓取或批量打分可设为 1 到 1000 个。手动勾选的岗位会全部打分。', 'Choose 1–1000 jobs per search or batch. Every job you tick by hand is scored.')}</Tip>
          </label>
          <label className="check"><input type="checkbox" checked={form.noLimit} onChange={event => set('noLimit', event.target.checked)} />{t('不限', 'No limit')}</label>
        </div>
        <label>{t('同时打几个', 'At the same time')}
          <input type="number" min={1} max={8} required value={form.parallel} onChange={event => set('parallel', event.target.value)} />
          <Tip>{t('可设为 1 到 8 个。每个岗位调用一次 AI，消耗你的订阅额度或 API 余额。', 'Choose 1–8 jobs at a time. Each job uses one AI call against your plan allowance or API credit.')}</Tip>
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
      <ScoreFormula value={formula} onChange={setFormula} />
      <SkillsModelSetting boot={boot} reload={reload} />
      <Tip>{t('每打一个岗位调用一次 AI，会用掉 Claude Code 或 Codex 的额度（或 API 费用）。选哪份简历是在本机比较关键词，不用额度。',
        'Each scored job is one AI call and uses your Claude Code or Codex allowance (or API credit). Choosing the resume is a keyword comparison on this computer and uses none.')}</Tip>
      <Usage landed={scoring.landed?.at(-1)?.seq ?? 0} provider={ai.provider} openItem={openItem} />
      {form.provider === 'codex-cli' ? <Tip>{t('ChatGPT Free 和 Go 方案在 Codex 里只能用 GPT-6 Luna；Plus、Pro、Business、Enterprise、Edu 可以用列表里的全部模型。没登录时，在终端运行 codex 并选择用 ChatGPT 登录。',
        'On ChatGPT Free and Go, Codex offers GPT-6 Luna only; Plus, Pro, Business, Enterprise and Edu get every model listed. To sign in, run codex in a terminal and choose Sign in with ChatGPT.')}</Tip> : null}
      {form.provider === 'anthropic-api' && model?.fallback ? <Tip>{t('使用 Claude API 时开启了服务器端回退：如果所选模型拒绝了某次请求，Anthropic 会自动换用备用模型重试一次。',
        'Server-side fallback is on for the Claude API: if the chosen model declines a request, Anthropic retries it once with a fallback model.')}</Tip> : null}
      <Tip>{t('也可以在 Claude Code / Claude Desktop 里通过 Dayjob MCP 让 Claude 读取岗位和简历、直接写回分析（设置 → 连接 Claude）。',
        'You can also ask Claude in Claude Code or Claude Desktop to read jobs and your resume through the Dayjob MCP and write its analysis back (Settings → Connect Claude).')}</Tip>
      {error ? <p className="notice error">{error}</p> : null}
      {message ? <p className="notice">{message}</p> : null}
      <div className="form-actions">
        <button type="button" className="button" data-fx="sparkle" onClick={scoreAll} disabled={!boot.resumes.length || !validLimit} title={boot.resumes.length ? undefined : t('先上传简历', 'Upload a resume first')}><Sparkles size={15} />{t('给未打分的岗位打分', 'Score unscored jobs')}</button>
        <button type="submit" className="button primary"><SavedLabel saved={saved}>{t('保存', 'Save')}</SavedLabel></button>
      </div>
    </form>
  );
}

// 申请资料: what 自动填写 in the Dayjob browser puts into application forms.
const PROFILE_GROUPS = [
  { title: ['基本信息', 'About you'], fields: [
    ['firstName', '名', 'First name', 80], ['lastName', '姓', 'Last name', 80], ['preferredName', '常用名（可选）', 'Preferred name (optional)', 80],
    ['email', '邮箱', 'Email', 200, 'email'], ['phone', '电话', 'Phone', 40, 'tel'],
  ] },
  { title: ['地址', 'Address'], fields: [
    ['address', '街道地址', 'Street address', 200], ['city', '城市', 'City', 100], ['state', '州 / 省', 'State / province', 100],
    ['postalCode', '邮编', 'ZIP / postal code', 20], ['country', '国家', 'Country', 100],
  ] },
  // LinkedIn can be just the handle; GitHub and the website may be typed without https://.
  { title: ['链接', 'Links'], fields: [['linkedin', 'LinkedIn', 'LinkedIn', 300, 'text', ['用户名或链接', 'Username or link']],
    ['github', 'GitHub', 'GitHub', 300, 'link'], ['website', '个人网站 / 作品集', 'Website / portfolio', 300, 'link']] },
];
const QUESTIONS = { title: ['常见问题', 'Common questions'], fields: [
  ['yearsExperience', '工作年限', 'Years of experience', 10],
  ['workAuthorized', '在岗位所在国家有工作许可', 'Authorized to work in the job’s country', 'yes-no'], ['needsSponsorship', '需要签证担保', 'Need visa sponsorship', 'yes-no'],
  ['willingToRelocate', '愿意搬迁', 'Willing to relocate', 'yes-no'], ['salary', '期望薪资', 'Expected salary', 100],
  ['startDate', '最早入职时间', 'Earliest start date', 100], ['heardFrom', '从哪里看到岗位（如 LinkedIn）', 'Where you found jobs (e.g. LinkedIn)', 100],
] };
const EDUCATION_INPUTS = [['school', '学校', 'School', 160], ['degree', '学位', 'Degree', 100], ['major', '专业', 'Major', 160],
  ['start', '开始', 'Start', 'month'], ['end', '毕业（或预计）', 'Graduation (or expected)', 'month'], ['gpa', 'GPA', 'GPA', 20]];
const EXPERIENCE_INPUTS = [['company', '公司', 'Company', 160], ['title', '职位', 'Title', 160], ['location', '地点', 'Location', 120],
  ['start', '开始', 'Start', 'month'], ['end', '结束', 'End', 'month']];

let entryCount = 0;
const withKey = entry => ({ ...entry, _key: `entry-${(entryCount += 1)}` });
const withKeys = applicant => ({ ...applicant, education: (applicant.education || []).map(withKey), experience: (applicant.experience || []).map(withKey) });
const sameName = (a, b) => {
  const x = String(a || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const y = String(b || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return Boolean(x && y) && (x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))));
};

function ProfileField({ name, rule, type, placeholder, value, onChange, disabled }) {
  const { t } = useI18n();
  if (rule === 'yes-no') {
    return (
      <Select name={name} value={value} onChange={event => onChange(event.target.value)}>
        <option value="">{t('不填', 'Leave blank')}</option><option value="yes">{t('是', 'Yes')}</option><option value="no">{t('否', 'No')}</option>
      </Select>
    );
  }
  // A month (2024-08) or a year; "Aug 2024" and the like turn into that when the box is left.
  if (rule === 'month') {
    return <input name={name} value={value} maxLength={20} placeholder={disabled ? t('至今', 'Present') : '2024-08'} disabled={disabled} onChange={event => onChange(event.target.value)}
      onBlur={event => { const month = monthOf(event.target.value); if (month && month !== event.target.value) onChange(month); }} />;
  }
  return <input type={type === 'link' ? 'text' : type || 'text'} inputMode={type === 'link' ? 'url' : undefined} name={name} value={value} maxLength={rule}
    placeholder={placeholder ? t(...placeholder) : undefined} onChange={event => onChange(event.target.value)} />;
}

// Schools or jobs, newest first, each a small card that can be removed.
function ProfileEntries({ kind, items, setItems, inputs, blank, max, legend, addText, children }) {
  const { t } = useI18n();
  const list = useRef(null);
  const [arrived, setArrived] = useState(null);
  useEffect(() => {
    if (!arrived) return;
    const entry = list.current?.querySelector(`[data-entry="${arrived}"]`);
    unfold(entry);
    entry?.querySelector('input')?.focus({ preventScroll: true });
    setArrived(null);
  }, [arrived]);
  const update = (key, field, value) => setItems(current => current.map(item => (item._key === key ? { ...item, [field]: value, ...(field === 'current' && value ? { end: '' } : {}) } : item)));
  const add = () => {
    const entry = withKey(blank);
    setItems(current => [...current, entry]);
    setArrived(entry._key);
  };
  const remove = (key, button) => leaveThen(button.closest('.profile-entry'), 'fold', () => setItems(current => current.filter(item => item._key !== key)));
  return (
    <fieldset className="profile-group">
      <legend>{legend}</legend>
      {children}
      <div className="profile-entries" ref={list}>
        {items.map((item, index) => (
          <div className="profile-entry" key={item._key} data-entry={item._key}>
            <div className="form-grid">
              {inputs.map(([field, zh, en, rule]) => (
                <label key={field}>{t(zh, en)}
                  <ProfileField name={`${kind}.${index}.${field}`} rule={rule} value={item[field]} disabled={field === 'end' && item.current} onChange={value => update(item._key, field, value)} />
                </label>
              ))}
            </div>
            {kind === 'experience' ? (
              <>
                <label className="check"><input type="checkbox" checked={item.current} onChange={event => update(item._key, 'current', event.target.checked)} />{t('目前在职', 'I work here now')}</label>
                <label className="profile-letter">{t('工作内容', 'What you did')}
                  <textarea name={`${kind}.${index}.summary`} rows={3} maxLength={2000} value={item.summary} onChange={event => update(item._key, 'summary', event.target.value)} />
                </label>
              </>
            ) : null}
            <button type="button" className="icon-button entry-remove" title={t('删除这一段', 'Remove this one')} onClick={event => remove(item._key, event.currentTarget)}><Trash2 size={15} /></button>
          </div>
        ))}
      </div>
      {items.length < max ? <button type="button" className="button small entry-add" onClick={add}><Plus size={14} />{addText}</button> : null}
    </fieldset>
  );
}

// pointed: a number that changes each time something points here (0: nothing does).
function ApplicantProfile({ boot, reload, pointed }) {
  const { t } = useI18n();
  const card = useRef(null);
  const [form, setForm] = useState(() => withKeys(boot.settings.applicant));
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saved, flashSaved] = useSaved();
  // What was last stored, to tell changes not yet saved (the box does not fold over them).
  const [stored, setStored] = useState(() => boot.settings.applicant);
  const set = (key, value) => { setForm(current => ({ ...current, [key]: value })); setMessage(''); };
  const setList = kind => change => { setForm(current => ({ ...current, [kind]: change(current[kind]) })); setMessage(''); };

  // The AI reads every resume. What it finds goes into empty boxes, and
  // schools and jobs not listed yet are added, for the user to check and save.
  async function fromResume() {
    setError('');
    setMessage('');
    setReading(true);
    try {
      const { profile, ai, reason } = await api('/api/applicant/extract', { method: 'POST', body: {} });
      const filled = Object.entries(profile).filter(([key, value]) => typeof value === 'string' && value && !String(form[key] || '').trim());
      const merge = (current, found, same, max) => {
        const next = current.map(item => {
          const match = found.find(entry => same(item, entry));
          return match ? { ...item, ...Object.fromEntries(Object.entries(match).filter(([key, value]) => value && !item[key])) } : item;
        });
        const added = found.filter(entry => !current.some(item => same(item, entry))).slice(0, Math.max(0, max - current.length)).map(withKey);
        return { list: [...next, ...added], added };
      };
      const education = merge(form.education, profile.education || [], (a, b) => sameName(a.school, b.school), 6);
      const experience = merge(form.experience, profile.experience || [], (a, b) => sameName(a.company, b.company) && (!a.title || !b.title || sameName(a.title, b.title)), 10);
      setForm(current => ({ ...current, ...Object.fromEntries(filled), education: education.list, experience: experience.list }));
      const fresh = [...education.added, ...experience.added].map(entry => entry._key);
      requestAnimationFrame(() => {
        typeIn(card.current.querySelectorAll(filled.map(([key]) => `[name="${key}"]`).join(',') || ':not(*)'));
        fresh.forEach((key, index) => unfold(card.current.querySelector(`[data-entry="${key}"]`), index * 80));
      });
      const count = filled.length + education.added.length + experience.added.length;
      setMessage(!ai ? t(`AI 现在用不了（${serverText(reason)}），只读出了联系方式${filled.length ? `，填入 ${filled.length} 项` : ''}。`, `The AI is not available (${reason}), so only contact details were read${filled.length ? `: ${filled.length} filled in` : ''}.`)
        : count ? t(`读完了简历：填入 ${filled.length} 项，新增 ${education.added.length} 段教育、${experience.added.length} 段工作经历。检查后点保存。`,
          `Read your resume: ${filled.length} filled in, ${education.added.length} schools and ${experience.added.length} jobs added. Check them, then save.`)
          : t('简历里的内容都已经填好了。', 'Everything in your resume is already filled in.'));
    } catch (failure) { setError(serverText(failure.message)); } finally { setReading(false); }
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const stored = await api('/api/settings', { method: 'PATCH', body: { applicant: form } });
      setForm(withKeys(stored.applicant));
      setStored(stored.applicant);
      await reload();
      flashSaved();
    } catch (failure) { setError(serverText(failure.message)); } finally { setBusy(false); }
  }
  const group = ({ title, fields }) => (
    <fieldset key={title[0]} className="profile-group">
      <legend>{t(...title)}</legend>
      <div className="form-grid">
        {fields.map(([key, zh, en, rule, type, placeholder]) => (
          <label key={key}>{t(zh, en)}<ProfileField name={key} rule={rule} type={type} placeholder={placeholder} value={form[key]} onChange={value => set(key, value)} /></label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <form className="card-section" id="applicant" ref={card} onSubmit={save}>
      <Fold name="applicant" title={<><UserRound size={18} />{t('申请资料', 'Application profile')}</>} summary={profileSummary(form)} want={pointed}
        hold={holdReason({ unsaved: profileChanged(form, stored), busy: reading || busy, error: Boolean(error) })}
        tip={<Tip>{t('在 Dayjob 浏览器里点“自动填写”时，Dayjob 按申请表上的问题把这些内容填进空着的格子。申请表有简历栏时，会一并附上和岗位最匹配的那份简历的原件。只保存在这台电脑上；提交前的检查始终由你来。',
        'When you click “Autofill” in the Dayjob browser, Dayjob puts these into the empty boxes of an application form by their questions. When the form has a resume field, the file of the resume that fits the job goes in with them. They stay on this computer; the final check is always yours.')}</Tip>}>
      {PROFILE_GROUPS.map(group)}
      <ProfileEntries kind="education" items={form.education} setItems={setList('education')} inputs={EDUCATION_INPUTS} blank={EMPTY_EDUCATION} max={MAX_EDUCATION}
        legend={t('教育经历', 'Education')} addText={t('添加教育经历', 'Add a school')} />
      <ProfileEntries kind="experience" items={form.experience} setItems={setList('experience')} inputs={EXPERIENCE_INPUTS} blank={EMPTY_EXPERIENCE} max={MAX_EXPERIENCE}
        legend={t('工作经历', 'Work experience')} addText={t('添加工作经历', 'Add a job')} />
      {group(QUESTIONS)}
      <label className="profile-letter">{t('求职信（只填进求职信文本框）', 'Cover letter (only goes into cover-letter boxes)')}
        <textarea rows={4} maxLength={5000} value={form.coverLetter} onChange={event => set('coverLetter', event.target.value)} />
      </label>
      <label className="check"><input type="checkbox" checked={form.declineEeo} onChange={event => set('declineEeo', event.target.checked)} />
        {t('性别、种族、退伍军人、残障等自愿填写的问题，选“不愿透露”', 'Answer voluntary self-identification questions (gender, race, veteran, disability) with “decline to answer”')}</label>
      {error ? <p className="notice error" onClick={() => setError('')}>{error}</p> : null}
      {message ? <p className="notice">{message}</p> : null}
      <div className="form-actions">
        <button type="button" className="button" data-fx="sparkle" onClick={fromResume} disabled={!boot.resumes.length || reading} title={boot.resumes.length ? undefined : t('先上传简历', 'Upload a resume first')}>
          {reading ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}{reading ? t('正在读简历…', 'Reading your resume…') : t('读简历填写', 'Fill in from my resume')}
        </button>
        <button type="submit" className="button primary" disabled={busy}><SavedLabel saved={saved}>{t('保存', 'Save')}</SavedLabel></button>
      </div>
      </Fold>
    </form>
  );
}

export function ResumeView({ boot, reload, status, focus, focusAt = 0, openItem }) {
  const { t } = useI18n();
  return (
    <section className="settings-page">
      <header className="view-header"><ListenWave /><div className="title-block"><ViewDate /><h1>{t('简历与 AI', 'Resume & AI')}</h1></div></header>
      {/* One column, or two side by side in a wide window: the resumes and the profile, then how the AI scores. */}
      <div className="page-columns">
        <div className="page-column">
          <Resumes resumes={boot.resumes} reload={reload} />
          <CoverLetters />
          <Transcripts reload={reload} />
          <ApplicantProfile boot={boot} reload={reload} pointed={focus === 'applicant' ? focusAt || 1 : 0} />
        </div>
        <div className="page-column">
          <AiSettings boot={boot} reload={reload} status={status} openItem={openItem} />
        </div>
      </div>
    </section>
  );
}
