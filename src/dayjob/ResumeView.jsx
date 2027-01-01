import { ProfileFields } from './application/ReviewSettings.jsx';
import { desktopReview, useControl } from './application/control.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, LoaderCircle, Paperclip, Plus, Sparkles, Trash2, Undo2, UserRound } from 'lucide-react';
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
import { entryLabel, fillSummary, sameEntries, takeResume } from './profile-fill.js';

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
const FIELD_LABELS = Object.fromEntries([...PROFILE_GROUPS.flatMap(group => group.fields), ...QUESTIONS.fields].map(([key, zh, en]) => [key, [zh, en]]));
const ENTRY_LABELS = Object.fromEntries([...EDUCATION_INPUTS, ...EXPERIENCE_INPUTS, ['summary', '工作内容', 'What you did'], ['current', '目前在职', 'I work here now']].map(([key, zh, en]) => [key, [zh, en]]));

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
  const reviewing = control.data?.review.mode === 'smart';
  const card = useRef(null);
  const stored = useMemo(() => withKeys(boot.settings.applicant), [boot.settings.applicant]);
  const { form, edit, set: setField, saved: clearSaved } = useSettingsDraft(stored);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [fill, setFill] = useState(null);
  const [saved, flashSaved] = useSaved();
  const set = setField;
  // The schools (or jobs) are saved as one list. The assistant may change them while an edit
  // waits here, so an edit remembers the list it started from.
  const from = useRef({});
  const [behind, setBehind] = useState([]);
  const setList = kind => change => {
    from.current[kind] ??= boot.settings.applicant[kind];
    edit(current => ({ [kind]: change(current[kind]) }));
  };

  // The AI reads every resume. Dayjob puts what it finds into the empty boxes and
  // saves it; a box that already says something else is listed, to pick from.
  async function fromResume() {
    setError('');
    setFill(null);
    setReading(true);
    try {
      const result = await api('/api/applicant/fill', { method: 'POST', body: {} });
      await reload();
      setFill(result);
      requestAnimationFrame(() => {
        const boxes = names => (names.length ? [...(card.current?.querySelectorAll(names.map(name => `[name="${name}"]`).join(',')) || [])] : []);
        const first = { education: 'school', experience: 'company' };
        const entries = how => Object.entries(first).flatMap(([list, field]) => boxes(result[list][how].map(n => `${list}.${n - 1}.${field}`)));
        typeIn([...boxes(result.filled), ...entries('completed')]);
        entries('added').forEach((box, index) => unfold(box.closest('.profile-entry'), index * 80));
      });
    } catch (failure) { setError(serverText(failure.message)); } finally { setReading(false); }
  }
  async function undoFill() {
    setError('');
    setBusy(true);
    try {
      await api('/api/applicant/undo', { method: 'POST', body: { before: fill.before, after: fill.after } });
      await reload();
      setFill(null);
    } catch (failure) { setError(serverText(failure.message)); } finally { setBusy(false); }
  }
  // One difference settled: what is stored stays, or the resume's words replace it.
  const settle = item => setFill(current => current && { ...current, kept: current.kept.filter(other => other !== item) });
  async function useResume(item) {
    const applicant = takeResume(boot.settings.applicant, item);
    if (!applicant) { settle(item); return; }
    setError('');
    setBusy(true);
    try {
      const { applicant: now } = await api('/api/settings', { method: 'PATCH', body: { applicant } });
      const [key] = Object.keys(applicant);
      const old = boot.settings.applicant[key];
      setFill(current => current && { ...current, before: { [key]: old, ...current.before }, after: { ...current.after, [key]: now[key] } });
      settle(item);
      await reload();
    } catch (failure) { setError(serverText(failure.message)); } finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const applicant = changes(stored, form);
    const late = ['education', 'experience'].filter(kind => applicant[kind] && from.current[kind] && !sameEntries(from.current[kind], boot.settings.applicant[kind]));
    if (late.length && !behind.length) { setBehind(late); setBusy(false); return; }
    try {
      if (reviewing) {
        const manage = desktopReview();
        const { nonce } = await manage({ type: 'view' });
        await manage({ type: 'save-profile', nonce, applicant, baseRevision: boot.profileRevision, changeId: crypto.randomUUID() });
      } else await api('/api/settings', { method: 'PATCH', body: { applicant } });
      await reload();
      clearSaved();
      from.current = {};
      setBehind([]);
      setFill(null);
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
  const discard = () => {
    edit(Object.fromEntries(behind.map(kind => [kind, stored[kind]])));
    behind.forEach(kind => { delete from.current[kind]; });
    setBehind([]);
  };
  const unsaved = profileChanged(form, stored);
  useEffect(() => { if (!unsaved) { from.current = {}; setBehind([]); } }, [unsaved]);
  const shown = value => (typeof value === 'boolean' ? t(...(value ? ['是', 'Yes'] : ['否', 'No'])) : value || '—');
  return (
    <form className="card-section" id="applicant" ref={card} onSubmit={save}>
      <Fold name="applicant" title={<><UserRound size={18} />{t('申请资料', 'Application profile')}</>} summary={profileSummary(form)} want={pointed}
        hold={holdReason({ unsaved, busy: reading || busy, error: Boolean(error) })}
        tip={<Tip>{t('在 Dayjob 浏览器里点“自动填写”时，Dayjob 按申请表上的问题把这些内容填进空着的格子。申请表有简历栏时，会一并附上和岗位最匹配的那份简历的原件。只保存在这台电脑上；提交前的检查始终由你来。',
        'When you click “Autofill” in the Dayjob browser, Dayjob puts these into the empty boxes of an application form by their questions. When the form has a resume field, the file of the resume that fits the job goes in with them. They stay on this computer; the final check is always yours.')}</Tip>}>
      <div className="profile-fill">
        <button type="button" className="button" data-fx="sparkle" onClick={fromResume} disabled={!boot.resumes.length || reading || busy || unsaved}
          title={!boot.resumes.length ? t('先上传简历', 'Upload a resume first') : unsaved ? t('先保存修改', 'Save your changes first') : undefined}>
          {reading ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}{reading ? t('正在读简历…', 'Reading your resume…') : t('按简历填写', 'Fill in from my resume')}
        </button>
        {fill ? <p className="profile-filled" role="status">{t(...fillSummary(fill, serverText))}</p> : null}
        {fill && Object.keys(fill.before).length ? <button type="button" className="button small" onClick={undoFill} disabled={busy || unsaved}><Undo2 size={14} />{t('撤销', 'Undo')}</button> : null}
      </div>
      {fill?.kept.length ? (
        <ul className="profile-kept" aria-label={t('简历里写得不一样的', 'Different in your resume')}>
          {fill.kept.map(item => (
            <li key={`${item.list || ''}.${item.n || ''}.${item.key}`}>
              <strong>{entryLabel(item, t(...((item.list ? ENTRY_LABELS : FIELD_LABELS)[item.key] || [item.key, item.key])), boot.settings.applicant)}</strong>
              <button type="button" onClick={() => settle(item)} disabled={busy}><small>{t('现在的', 'Saved')}</small><span>{shown(item.stored)}</span></button>
              <button type="button" onClick={() => useResume(item)} disabled={busy || unsaved}><small>{t('简历里', 'Resume')}</small><span>{shown(item.resume)}</span></button>
            </li>
          ))}
        </ul>
      ) : null}
      <fieldset className="profile-fields" disabled={reading}>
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
      </fieldset>
      {error ? <p className="notice error" onClick={() => setError('')}>{error}</p> : null}
      {behind.length ? <p className="notice">{t('这部分刚被助手改过。再点保存会用你这里的内容替换。', 'The assistant has just changed this part. Saving again replaces it with yours.')}{' '}
        <button type="button" className="link" onClick={discard}>{t('用助手改的', 'Keep the assistant’s')}</button></p> : null}
      <div className="form-actions">
        <button type="submit" className="button primary" disabled={busy || reading}><SavedLabel saved={saved}>{t('保存', 'Save')}</SavedLabel></button>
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
