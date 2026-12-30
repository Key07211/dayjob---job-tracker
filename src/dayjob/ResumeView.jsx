import { ProfileFields } from './application/ReviewSettings.jsx';
import { desktopReview, useControl } from './application/control.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, LoaderCircle, Paperclip, Plus, Sparkles, Trash2, UserRound } from 'lucide-react';
import { api } from '../api.js';
import { formatTime } from './format.js';
import { useI18n } from '../i18n.jsx';
import { serverText } from './server-text.js';
import { BEAT, cue } from './groove/sound.js';
import { leaveThen, typeIn, unfold } from './groove/fx.js';
import { SavedLabel, useSaved } from './groove/Fx.jsx';
import { ViewDate } from './ViewDate.jsx';
import { ListenWave } from './groove/ListenWave.jsx';
import { CoverLetters } from './CoverLetters.jsx';
import { Transcripts } from './Transcripts.jsx';
import { Select } from './groove/Picker.jsx';
import { changes, useSettingsDraft } from './settings-draft.js';
import { modelInfo } from '../../server/jobs/scoring/models.mjs';
import { EMPTY_EDUCATION, EMPTY_EXPERIENCE, MAX_EDUCATION, MAX_EXPERIENCE, monthOf } from '../../server/jobs/applicant.mjs';
import { Tip } from './Tip.jsx';
import { Fold } from './Fold.jsx';
import { holdReason, profileChanged, profileSummary } from './fold-rules.js';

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
  const control = useControl();
  const reviewing = ['smart', 'independent'].includes(control.data?.review.mode);
  const card = useRef(null);
  const stored = useMemo(() => withKeys(boot.settings.applicant), [boot.settings.applicant]);
  const { form, edit, set: setField, saved: clearSaved } = useSettingsDraft(stored);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saved, flashSaved] = useSaved();
  const set = (key, value) => { setField(key, value); setMessage(''); };
  const setList = kind => change => { edit(current => ({ [kind]: change(current[kind]) })); setMessage(''); };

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
      edit({ ...Object.fromEntries(filled), education: education.list, experience: experience.list });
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
      const applicant = changes(stored, form);
      if (reviewing) {
        const manage = desktopReview();
        const { nonce } = await manage({ type: 'view' });
        await manage({ type: 'save-profile', nonce, applicant, baseRevision: boot.profileRevision, changeId: crypto.randomUUID() });
      } else await api('/api/settings', { method: 'PATCH', body: { applicant } });
      await reload();
      clearSaved();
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
      {group(reviewing ? { ...QUESTIONS, fields: QUESTIONS.fields.filter(([name]) => !['workAuthorized','needsSponsorship'].includes(name)) } : QUESTIONS)}
      {reviewing && <ProfileFields state={control} after={reload} />}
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

export function ResumeView({ boot, reload, focus, focusAt = 0, openItem }) {
  const { t } = useI18n();
  const { provider, model, maxPerRun } = boot.settings.ai;
  const name = modelInfo(provider, model)?.name || model || (provider === 'compatible-api' ? boot.settings.ai.compatibleModel || t('其他模型', 'Other models') : '') || (provider === 'codex-cli'
    ? t('Codex 默认模型', 'Codex default') : t('Claude Code 默认模型', 'Claude Code default'));
  return (
    <section className="settings-page">
      <header className="view-header"><ListenWave /><div className="title-block"><ViewDate /><h1>{t('简历与资料', 'Resume & profile')}</h1></div></header>
      <p className="resume-scoring">
        <Sparkles size={15} />
        <span>{t(`打分用 ${name} · ${maxPerRun === 0 ? '每次不限' : '每次最多 ' + maxPerRun + ' 个'}`,
          `Scored by ${name} · ${maxPerRun === 0 ? 'No limit per run' : 'Up to ' + maxPerRun + ' per run'}`)}</span>
        <button type="button" className="link" onClick={() => openItem('settings', 'ai')}>{t('设置 → AI → 模型', 'Settings → AI → Models')}</button>
      </p>
      <div className="page-columns">
        <div className="page-column">
          <Resumes resumes={boot.resumes} reload={reload} />
          <CoverLetters />
          <Transcripts reload={reload} />
        </div>
        <div className="page-column">
          <ApplicantProfile boot={boot} reload={reload} pointed={focus === 'applicant' ? focusAt || 1 : 0} />
        </div>
      </div>
    </section>
  );
}
