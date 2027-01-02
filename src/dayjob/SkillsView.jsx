import { pollAfter } from '../requests/read-queue.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChartColumn, Check, CircleStop, EyeOff, Minus, Play, RefreshCw, Sparkles, Table2, X } from 'lucide-react';
import { api, query } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { Select } from './groove/Picker.jsx';
import { useDirty } from './settings-draft.js';
import { Fold } from './Fold.jsx';
import { Row } from './settings/controls.jsx';
import { Tip } from './Tip.jsx';
import { ScoreBadge } from './ScoreBadge.jsx';
import { PostingDetail } from './PostingDetail.jsx';
import { BeatLoader } from './groove/BrandMark.jsx';

// 技能需求: which skills and requirements the job descriptions of one resume's postings share, and what share of them
// asks for each (server/jobs/skills.mjs, read on this computer from a word list). Reached from the home page's card.
// The user may also have the model read the descriptions (server/jobs/skill-model.mjs): off until they turn it on, and
// the postings found before only once the page has shown the count and the cost and they pressed the button.

const GROUPS = {
  languages: ['编程语言', 'Languages'],
  tools: ['数据与云工具', 'Data and cloud tools'],
  methods: ['统计与机器学习方法', 'Statistics and ML methods'],
  engineering: ['工程实践', 'Engineering practice'],
  business: ['业务与沟通', 'Business and people skills'],
  other: ['其他', 'Other'],
};
const STATES = {
  all: ['全部状态', 'Every state'], new: ['新岗位', 'New'], saved: ['已收藏', 'Saved'], dismissed: ['不感兴趣', 'Not interested'],
  applied: ['已投递', 'Applied'], unconfirmed: ['待核实', 'To check'], closed: ['已关闭', 'Closed'],
};
const DAYS = { 0: ['全部时间', 'Any time'], 30: ['近 30 天找到的', 'Found in 30 days'], 90: ['近 90 天找到的', 'Found in 90 days'] };
const SCORES = { 0: ['全部分数', 'Any score'], 65: ['65 分以上', 'Score 65 and up'], 85: ['85 分以上', 'Score 85 and up'] };
const REQUIREMENTS = {
  degree: { title: ['学历', 'Degree'], items: { bachelor: ['本科', "Bachelor's"], master: ['硕士', "Master's"], phd: ['博士', 'PhD'], none: ['未写明', 'Not stated'] } },
  years: { title: ['工作年限', 'Years of experience'], items: { '0-1': ['0–1 年', '0–1 years'], '2-3': ['2–3 年', '2–3 years'], '4-5': ['4–5 年', '4–5 years'], '6+': ['6 年以上', '6+ years'], none: ['未写明', 'Not stated'] } },
  auth: { title: ['工作许可', 'Work authorization'], items: { 'no-sponsorship': ['不提供签证担保', 'No visa sponsorship'], citizen: ['需公民或绿卡', 'Citizen or green card'], clearance: ['需安全许可', 'Security clearance'], none: ['未写明', 'Not stated'] } },
};
// Shares from here up are "shared by most".
const SHARED = 50;
// Under this many postings, a share says little.
const FEW = 10;
const LINES = [3, 5, 10];

const groupName = (group, t) => (group.id === 'all' ? t('全部岗位', 'All postings') : group.name || t('简历', 'Resume'));
const bandsOf = (skills, line) => ({
  shared: skills.filter(skill => skill.share >= SHARED),
  common: skills.filter(skill => skill.share >= line && skill.share < SHARED),
  rare: skills.filter(skill => skill.share < line),
});
const byGroup = (skills, order) => order.map(group => [group, skills.filter(skill => skill.group === group)]).filter(([, list]) => list.length);

function InResume({ value }) {
  const { t } = useI18n();
  if (value === undefined) return null;
  return value
    ? <span className="in-resume yes" title={t('简历里写了', 'Your resume names it')} aria-label={t('简历里写了', 'In your resume')}><Check size={14} /></span>
    : <span className="in-resume no" title={t('简历里没写', 'Your resume does not name it')} aria-label={t('简历里没写', 'Not in your resume')}><X size={14} /></span>;
}

function SkillRows({ skills, order, asTable, picked, onPick, tagged = false }) {
  const { t } = useI18n();
  if (asTable) {
    return (
      <div className="table-scroll">
        <table className="home-table skills-table">
          <thead><tr><th>{t('技能', 'Skill')}</th><th>{t('类别', 'Group')}</th><th>{t('占比', 'Share')}</th><th>{t('岗位数', 'Postings')}</th><th>{t('只是加分', 'Only a plus')}</th>
            {skills.some(skill => skill.inResume !== undefined) ? <th>{t('简历里', 'In resume')}</th> : null}</tr></thead>
          <tbody>{skills.map(skill => (
            <tr key={skill.id} data-skill={skill.id} className={picked === skill.id ? 'current' : undefined}>
              <td><button type="button" className="link-button" onClick={() => onPick(skill)}>{skill.name}</button></td>
              <td>{t(...GROUPS[skill.group])}</td><td>{skill.share}%</td><td>{skill.count}</td><td>{skill.preferredOnly || '—'}</td>
              {skill.inResume !== undefined ? <td><InResume value={skill.inResume} /></td> : null}
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }
  const row = skill => (
    <li key={skill.id} data-skill={skill.id}>
      <button type="button" className={`skill-row${picked === skill.id ? ' picked' : ''}`} aria-pressed={picked === skill.id} onClick={() => onPick(skill)}>
        <span className="name">{skill.name}{skill.learned ? <em>{t('学到的', 'learned')}</em> : null}{skill.added ? <em>{t('自己加的', 'yours')}</em> : null}</span>
        <span className="track"><i style={{ width: `${Math.max(skill.share, 1)}%` }} /></span>
        <span className="count"><strong>{skill.share}%</strong><small>{skill.count}</small></span>
        <InResume value={skill.inResume} />
      </button>
      {skill.preferredOnly ? <small className="preferred">{t(`其中 ${skill.preferredOnly} 个只算加分`, `${skill.preferredOnly} only as a plus`)}</small> : null}
    </li>
  );
  if (tagged) return <ul className="skill-bars">{skills.map(row)}</ul>;
  return byGroup(skills, order).map(([group, list]) => (
    <div key={group} className="skill-group" data-group={group}>
      <h4>{t(...GROUPS[group])}</h4>
      <ul className="skill-bars">{list.map(row)}</ul>
    </div>
  ));
}

// Two resumes side by side: each skill with a bar for each, the one the first asks for more first, the ones only
// the second asks for at the end.
function CompareRows({ rows, asTable, picked, onPick, names }) {
  const { t } = useI18n();
  if (asTable) {
    return (
      <div className="table-scroll">
        <table className="home-table skills-table">
          <thead><tr><th>{t('技能', 'Skill')}</th><th>{names[0]}</th><th>{names[1]}</th><th>{t('相差', 'Gap')}</th></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.id} data-skill={row.id} className={picked === row.id ? 'current' : undefined}>
              <td><button type="button" className="link-button" onClick={() => onPick(row)}>{row.name}</button></td>
              <td>{row.a}%</td><td>{row.b}%</td><td>{row.a - row.b > 0 ? '+' : ''}{row.a - row.b}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }
  return (
    <ul className="skill-bars compare">
      {rows.map(row => (
        <li key={row.id} data-skill={row.id}>
          <button type="button" className={`skill-row${picked === row.id ? ' picked' : ''}`} aria-pressed={picked === row.id} onClick={() => onPick(row)}>
            <span className="name">{row.name}{!row.a || !row.b ? <em>{t('只有一边', 'one side only')}</em> : null}</span>
            <span className="pair">
              <span className="track a"><i style={{ width: `${Math.max(row.a, row.a ? 1 : 0)}%` }} /></span>
              <span className="track b"><i style={{ width: `${Math.max(row.b, row.b ? 1 : 0)}%` }} /></span>
            </span>
            <span className="count pair-count"><strong className="a">{row.a}%</strong><strong className="b">{row.b}%</strong></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Requirements({ group }) {
  const { t } = useI18n();
  return (
    <div className="skill-requirements">
      {Object.entries(REQUIREMENTS).map(([key, block]) => (
        <section key={key} className="home-card requirement" data-requirement={key}>
          <header><h2>{t(...block.title)}</h2></header>
          <ul className="skill-bars plain">
            {group.requirements[key].map(item => (
              <li key={item.id} data-item={item.id}><div className={`skill-row still${item.id === 'none' ? ' unstated' : ''}`}>
                <span className="name">{t(...block.items[item.id])}</span>
                <span className="track"><i style={{ width: `${Math.max(item.share, 1)}%` }} /></span>
                <span className="count"><strong>{item.share}%</strong><small>{item.count}</small></span>
              </div></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// The postings of one skill, and one of them opened in place (a posting marked not interested, applied or closed
// is in no list of the side keys, so it opens here).
function SkillPostings({ skill, groups, filters, version, boot, browser, setView, onHide, onClose, onChanged }) {
  const { t } = useI18n();
  const [lists, setLists] = useState(null);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(null);
  const about = [skill.id, groups.map(group => group.id).join(), filters.state, filters.days, filters.minScore, filters.source];
  useEffect(() => {
    setLists(null);
    setOpened(null);
  }, about);
  // New data (version) refreshes the list in place: the posting being read stays open.
  useEffect(() => {
    let cancelled = false;
    Promise.all(groups.map(group => api(`/api/skills/${encodeURIComponent(skill.id)}/postings${query({ resume: group.id, ...filters })}`)))
      .then(answers => { if (!cancelled) { setLists(answers.map(answer => answer.postings)); setError(''); } })
      .catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [...about, version]);
  return (
    <aside className="skill-postings" aria-label={t(`提到 ${skill.name} 的岗位`, `Postings that name ${skill.name}`)}>
      <header>
        <h2>{skill.name}</h2>
        {!String(skill.id).startsWith('added:') ? (
          <button type="button" className="button small" onClick={() => onHide(skill)} title={t('不再在这页统计这个技能，可以在“词表”里找回', 'Leave this skill out of the page; the word list brings it back')}>
            <EyeOff size={14} />{t('隐藏', 'Hide')}
          </button>
        ) : null}
        <button type="button" className="icon-button" onClick={onClose} title={t('关闭', 'Close')}><X size={16} /></button>
      </header>
      {error ? <p className="notice error">{error}</p> : null}
      {opened ? (
        <div className="skill-posting-open">
          <button type="button" className="button small" onClick={() => setOpened(null)}><ArrowLeft size={14} />{t('回到列表', 'Back to the list')}</button>
          <PostingDetail id={opened} onChanged={onChanged} setView={setView} hasResume={boot.resumes.length > 0} mode="all" scoreMode={boot.settings.ai.scoreMode || 'auto'}
            ai={boot.settings.ai} approvals={browser?.approvals || []} />
        </div>
      ) : !lists ? (error ? null : <div className="list-empty"><BeatLoader /></div>) : groups.map((group, index) => (
        <div key={group.id} className="skill-posting-group">
          {groups.length > 1 ? <h3>{groupName(group, t)}<span>{lists[index].length}</span></h3>
            : <p className="hint">{t(`${groupName(group, t)}：${lists[index].length} 个岗位提到 ${skill.name}`, `${groupName(group, t)}: ${lists[index].length} ${lists[index].length === 1 ? 'posting names' : 'postings name'} ${skill.name}`)}</p>}
          <ul className="home-list">
            {lists[index].map(item => (
              <li key={item.id} data-posting={item.id}><button type="button" onClick={() => setOpened(item.id)}>
                {item.score !== null ? <ScoreBadge score={{ score: item.score }} compact /> : null}
                <span className="item-main"><strong>{item.title}</strong><small>{item.company}{item.preferred ? t(' · 只算加分', ' · a plus only') : ''}</small></span>
                <span className="item-side"><span className={`status-pill ${item.closed ? 'closed' : item.status}`}>{t(...STATES[item.closed ? 'closed' : item.status])}</span></span>
              </button></li>
            ))}
          </ul>
        </div>
      ))}
    </aside>
  );
}

// rows: as two rows of a settings group; otherwise the two dropdowns alone, for the page's own bar.
export function SkillsChoices({ line, source, setLine, setSource, saving, rows = false }) {
  const { t } = useI18n();
  const place = (label, control) => (rows ? <Row label={label}>{control}</Row> : control);
  return (
    <>
      {place(t('少见技能', 'Rare skills'),
        <Select value={String(line)} onChange={event => setLine(Number(event.target.value))} aria-label={t('少见技能的分界', 'Line for rare skills')} data-pick="line" disabled={saving}>
          {LINES.map(value => <option key={value} value={value}>{rows ? t(`低于 ${value}%`, `Under ${value}%`) : t(`低于 ${value}% 算少见`, `Rare under ${value}%`)}</option>)}
        </Select>)}
      {place(t('来源', 'Source'),
        <Select value={source} onChange={event => setSource(event.target.value)} aria-label={t('统计来源', 'Source')} data-pick="source" disabled={saving}>
          <option value="words">{rows ? t('词表', 'Word list') : t('来源：词表', 'Source: word list')}</option>
          <option value="model">{rows ? t('模型读取', 'Read by the model') : t('来源：模型读取', 'Source: read by the model')}</option>
        </Select>)}
    </>
  );
}

// Reuse the editor outside the scoring form. Its own actions save only
// the dictionary, leaving the scoring draft untouched.
export function SkillWordsSettings({ active, reload }) {
  const [words, setWords] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active || saving) return;
    let live = true;
    api('/api/skills').then(report => { if (live) setWords(report.words); })
      .catch(failure => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [active, saving]);
  async function save(patch) {
    setSaving(true);
    setError('');
    try {
      await api('/api/settings', { method: 'PATCH', body: { skills: patch } });
      await reload();
      return true;
    } catch (failure) { setError(failure.message); return false; }
    finally { setSaving(false); }
  }
  if (!words && !error) return null;
  return (
    <section className="set-sheet set-fold">
      {words ? <Words words={words} onSave={save} saving={saving} /> : null}
      {error ? <p className="notice error">{error}</p> : null}
    </section>
  );
}

// The word list as the user keeps it: their own entries, words learned from the scores (merge or hide), hidden ones.
function Words({ words, onSave, saving }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [aliases, setAliases] = useState('');
  useDirty(Boolean(name || aliases));
  const added = words.added;
  const save = patch => onSave({ added: added.map(item => ({ name: item.name, aliases: item.aliases })), merged: words.merged, hidden: words.hidden.map(item => item.id), ...patch });
  const add = event => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    save({ added: [...added.map(item => ({ name: item.name, aliases: item.aliases })), { name: clean, aliases: aliases.split(/[,，;；]/).map(item => item.trim()).filter(Boolean) }] })
      .then(done => { if (done) { setName(''); setAliases(''); } });
  };
  const fromModel = words.fromModel || [];
  const nameOf = id => words.entries.find(entry => entry.id === id)?.name || words.learned.find(entry => entry.id === id)?.name
    || fromModel.find(entry => entry.id === id)?.name || id.replace(/^(added|learned|model):/, '');
  // A word the scores or the model found: merge it into an entry, or leave it out of the page.
  const tidy = (list, title) => (list.length ? (
    <div><h4>{title}</h4>
      <ul className="word-rows">{list.map(item => (
        <li key={item.id} data-word={item.id}><span>{item.name}</span>
          <Select value="" onChange={event => event.target.value && save({ merged: [...words.merged, { from: item.id, to: event.target.value }] })} aria-label={t(`把 ${item.name} 合并到`, `Merge ${item.name} into`)} disabled={saving}>
            <option value="">{t('合并到…', 'Merge into…')}</option>
            {words.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </Select>
          <button type="button" className="button small" disabled={saving} onClick={() => save({ hidden: [...words.hidden.map(other => other.id), item.id] })}><EyeOff size={13} />{t('隐藏', 'Hide')}</button>
        </li>
      ))}</ul></div>
  ) : null);
  return (
    <Fold name="skills-words" title={t('词表', 'Word list')}
      summary={[`自己加的 ${added.length} · 学到的 ${words.learned.length}${fromModel.length ? ` · 模型读出 ${fromModel.length}` : ''} · 隐藏 ${words.hidden.length}`,
        `${added.length} yours · ${words.learned.length} learned${fromModel.length ? ` · ${fromModel.length} from the model` : ''} · ${words.hidden.length} hidden`]}
      tip={<Tip>{t('来源选“词表”时，统计用的是 Dayjob 自带的词表，只在这台电脑上比对职位描述，不调用模型。打分时经常被列为“缺少”的词（至少 5 次）会自动加进来，标为“学到的”。来源选“模型”时，模型读出的技能名会先对到词表里的写法，对不上的列在“模型读出”里，可以合并或隐藏。',
        'With the word list as the source, the page counts by the list built into Dayjob, matched against the descriptions on this computer, with no model. A word the scores list as missing at least 5 times joins it, marked "learned". With the model as the source, the names it reads are matched to the list\'s spellings first; the rest are listed under "from the model", to merge or hide.')}</Tip>}>
      <div className="skill-words">
        <form className="skill-word-add" onSubmit={add}>
          <label>{t('技能名称', 'Skill name')}<input value={name} onChange={event => setName(event.target.value)} maxLength={40} placeholder="Looker Studio" /></label>
          <label>{t('其他写法（逗号分开，可不填）', 'Other spellings (commas, optional)')}<input value={aliases} onChange={event => setAliases(event.target.value)} maxLength={300} placeholder="Data Studio" /></label>
          <button type="submit" className="button primary" disabled={saving || !name.trim()}>{t('加入词表', 'Add to the list')}</button>
        </form>
        {added.length ? (
          <div><h4>{t('自己加的', 'Yours')}</h4>
            <ul className="word-chips">{added.map(item => (
              <li key={item.id}>{item.name}{item.aliases.length ? <small>{item.aliases.join(', ')}</small> : null}
                <button type="button" className="icon-button" title={t('从词表拿掉', 'Take it off the list')} disabled={saving}
                  onClick={() => save({ added: added.filter(other => other.id !== item.id).map(other => ({ name: other.name, aliases: other.aliases })) })}><X size={13} /></button></li>
            ))}</ul></div>
        ) : null}
        {tidy(words.learned, t('学到的', 'Learned'))}
        {tidy(fromModel, t('模型读出、词表里没有的', 'Found by the model, not in the list'))}
        {words.fromModelSingles ? <p className="hint" data-word-singles={words.fromModelSingles}>{t(`其余 ${words.fromModelSingles} 个只在一个岗位里出现`, `${words.fromModelSingles} more in a single posting each`)}</p> : null}
        {words.merged.length ? (
          <div><h4>{t('合并过的', 'Merged')}</h4>
            <ul className="word-chips">{words.merged.map(item => (
              <li key={`${item.from}>${item.to}`}>{nameOf(item.from)} → {nameOf(item.to)}
                <button type="button" className="icon-button" title={t('撤销合并', 'Undo the merge')} disabled={saving}
                  onClick={() => save({ merged: words.merged.filter(other => other !== item) })}><X size={13} /></button></li>
            ))}</ul></div>
        ) : null}
        {words.hidden.length ? (
          <div><h4>{t('隐藏的', 'Hidden')}</h4>
            <ul className="word-chips">{words.hidden.map(item => (
              <li key={item.id}>{nameOf(item.id)}
                <button type="button" className="icon-button" title={t('重新统计', 'Count it again')} disabled={saving}
                  onClick={() => save({ hidden: words.hidden.filter(other => other.id !== item.id).map(other => other.id) })}><Minus size={13} /></button></li>
            ))}</ul></div>
        ) : null}
      </div>
    </Fold>
  );
}

const PROVIDERS = { 'claude-cli': 'Claude Code', 'codex-cli': 'Codex', 'anthropic-api': 'Claude API', 'openai-api': 'OpenAI API', 'gemini-api': 'Gemini API' };
const STOPPED = {
  user: ['已停止', 'Stopped'],
  off: ['模型读取已关闭，停在这里', 'Reading with the model was turned off'],
  paused: ['AI 打分已暂停，停在这里', 'AI scoring is paused, so reading stopped'],
  allowance: ['正在用的 API key 额度用完了，停在这里', 'The API key in use has spent its allowance'],
  error: ['出错停下了', 'Stopped by an error'],
};
const tokens = value => (value >= 10000 ? `${Math.round(value / 1000)}k` : String(value));
const dollars = value => (value === null || value === undefined ? '' : `$${value.toFixed(2)}`);

// What reading costs, in one line: tokens, and dollars where a price is known (a reference only on a subscription).
export function costLine(estimate, t) {
  const usd = dollars(estimate.usd);
  const tiny = estimate.usd !== null && estimate.usd !== undefined && estimate.usd < 0.01;
  const amount = tiny ? t('不到 $0.01', 'under $0.01') : t(`约 ${usd}`, `about ${usd}`);
  const money = !usd ? t('，费用未知', ', cost unknown') : estimate.metered ? t(`，${amount}`, `, ${amount}`) : t(`（按 API 价${amount}，用订阅额度时只作参考）`, ` (${amount} at API prices; a reference only on a subscription)`);
  return t(`约 ${tokens(estimate.inputTokens)} 输入 + ${tokens(estimate.outputTokens)} 输出 tokens${money}`, `about ${tokens(estimate.inputTokens)} input + ${tokens(estimate.outputTokens)} output tokens${money}`);
}

// The switch for reading with the model (settings skills.model, off by default): on the skills page and beside the
// scoring settings. perPosting: what one posting of average length takes, when known.
export function SkillsModelSwitch({ on, perPosting = null, onChange, disabled = false }) {
  const { t } = useI18n();
  return (
    <label className="check-line skills-model-switch">
      <input type="checkbox" checked={on} disabled={disabled} onChange={event => onChange(event.target.checked)} data-skills-model="switch" />
      <span>{t('技能需求：允许用模型读职位描述', 'Skills in demand: let the model read the descriptions')}
        <small>{perPosting ? t(`每个岗位${costLine(perPosting, t)}。`, `Each posting takes ${costLine(perPosting, t)}.`) : null}
          {t('打开后，新打分的岗位会顺带读一次；以前的岗位要在技能需求页看过数量和费用、点了按钮才读。只发职位描述，不发简历。',
            'Once on, each newly scored posting is read once; the earlier ones only after the skills page shows their count and cost and you press its button. Only the description goes out, never your resume.')}</small></span>
    </label>
  );
}

// The model as the source: the switch, how many of the group it has read, reading the rest (with the count and the
// cost shown first), the run's k of n and its stop button. Asks the server only while a run goes on.
function ModelPanel({ report, group, filters, onChanged, onSwitch, saving, openItem }) {
  const { t } = useI18n();
  const [info, setInfo] = useState(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const seen = useRef(null);
  const params = { resume: group?.id || 'all', state: filters.state, days: filters.days, minScore: filters.minScore };
  const generation = useRef(0);
  const load = async () => {
    const own = ++generation.current;
    const value = await api(`/api/skills/model${query(params)}`);
    if (own === generation.current) setInfo(value);
  };
  useEffect(() => {
    let cancelled = false;
    setAsking(false);
    setInfo(null);
    load().then(() => { if (!cancelled) setError(''); }).catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; generation.current++; };
  }, [params.resume, params.state, params.days, params.minScore, group?.modelRead?.total, report?.modelOn, saving]);
  const running = info?.run?.state === 'running';
  useEffect(() => {
    if (!running) return undefined;
    let last = Date.now();
    seen.current = info.run.done;
    return pollAfter(async live => {
      const value = await api('/api/skills/model/progress', { low: true });
      if (!live()) return;
      setInfo(current => current && { ...current, ...value });
      if (value.run?.state !== 'running') {
        onChanged();
        await load();
      } else if (seen.current !== value.run.done && Date.now() - last >= 5000) {
        last = Date.now();
        seen.current = value.run.done;
        onChanged();
      }
    }, 1500);
  }, [running, info?.run?.id, params.resume, params.state, params.days, params.minScore]);
  if (!info) return error ? <p className="notice error">{error}</p> : null;
  const read = group?.modelRead;
  const run = info.run && info.run.resume === params.resume ? info.run : info.run?.state === 'running' ? info.run : null;
  async function start() {
    setBusy(true);
    try {
      const value = await api('/api/skills/model/run', { method: 'POST', body: { ...params, count: info.unread } });
      setInfo(value);
      setAsking(false);
      setError('');
    } catch (failure) {
      setError(failure.message);
      setAsking(false);
      load().catch(() => {});
    } finally { setBusy(false); }
  }
  async function stop() {
    setBusy(true);
    try { await api('/api/skills/model/stop', { method: 'POST' }); await load(); onChanged(); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  const who = [info.model, PROVIDERS[info.provider] || t('其他模型', 'Other models')].filter(Boolean).join(' · ');
  return (
    <section className="home-card skill-band skills-model" data-band="model" data-run={run?.state || 'none'}>
      <header><h2><Sparkles size={16} />{t('模型读取', 'Read by the model')}
        <span>{read ? t(`模型已读 ${read.read} / ${read.total}`, `Read by the model: ${read.read} of ${read.total}`) : who}</span></h2></header>
      <button type="button" className="link" onClick={() => openItem('settings', 'scoring')}>{t('更改技能读取模型（与打分共用）', 'Change skills model (shared with scoring)')}</button>
      {!info.on ? (
        <SkillsModelSwitch on={false} perPosting={info.perPosting} onChange={onSwitch} disabled={saving} />
      ) : (
        <>
          <p className="hint">{t(`用 ${who} 读职位描述，读出每个岗位要求的技能、学历、年限和工作许可。占比只算模型读过的岗位。`,
            `${who} reads each description for the skills, degree, years and work authorization it asks for. Shares count only the postings it has read.`)}</p>
          {running ? (
            <div className="skills-model-run" role="status">
              <BeatLoader />
              <span>{t(`正在读取 ${run.done + run.failed} / ${run.total}`, `Reading ${run.done + run.failed} of ${run.total}`)}{run.failed ? t(`（${run.failed} 个没读成）`, ` (${run.failed} not read)`) : ''}</span>
              <button type="button" className="button small" onClick={stop} disabled={busy} data-skills-model="stop"><CircleStop size={14} />{t('停止', 'Stop')}</button>
            </div>
          ) : (
            <>
              {run && run.state !== 'running' ? (
                <p className="notice" data-skills-model="ended">{run.state === 'done'
                  ? t(`读完了：${run.done} 个岗位${run.failed ? `，${run.failed} 个没读成，下次会再试` : ''}。`, `Done: ${run.done} ${run.done === 1 ? 'posting' : 'postings'} read${run.failed ? `; ${run.failed} not read, tried again next time` : ''}.`)
                  : t(`${t(...(STOPPED[run.why] || STOPPED.user))}：读了 ${run.done} / ${run.total} 个，读过的会保留。`, `${t(...(STOPPED[run.why] || STOPPED.user))}: ${run.done} of ${run.total} read; what was read is kept.`)}</p>
              ) : null}
              {info.paused ? <p className="notice">{t('AI 打分已暂停，继续打分后才能读取。', 'AI scoring is paused; resume it to read.')}</p> : null}
              {!info.unread ? <p className="hint" data-skills-model="all-read">{t('这一组的岗位都读过了。新打分的岗位会自动读。', 'Every posting here has been read. Newly scored postings are read by themselves.')}</p>
                : asking ? (
                  <div className="skills-model-ask" data-skills-model="ask">
                    <p>{t(`将用 ${who} 读 ${info.unread} 个岗位的职位描述：${costLine(info.estimate, t)}。只发职位描述，不发简历；可以随时停止，读过的会保留。`,
                      `${who} will read the descriptions of ${info.unread} ${info.unread === 1 ? 'posting' : 'postings'}: ${costLine(info.estimate, t)}. Only the descriptions go out, never your resume; you can stop at any time and keep what was read.`)}</p>
                    <div className="form-actions">
                      <button type="button" className="button" onClick={() => setAsking(false)} disabled={busy} data-skills-model="cancel">{t('取消', 'Cancel')}</button>
                      <button type="button" className="button primary" onClick={start} disabled={busy || info.paused} data-skills-model="start"><Play size={14} />{t('开始读取', 'Start reading')}</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="button" onClick={() => { setError(''); setAsking(true); }} disabled={info.paused} data-skills-model="read">
                    <Sparkles size={14} />{t(`用模型读取 ${info.unread} 个岗位`, `Read ${info.unread} ${info.unread === 1 ? 'posting' : 'postings'} with the model`)}</button>
                )}
              <div className="skills-model-off"><SkillsModelSwitch on perPosting={null} onChange={onSwitch} disabled={saving} /></div>
            </>
          )}
        </>
      )}
      {error ? <p className="notice error">{error}</p> : null}
    </section>
  );
}

export function SkillsView({ boot, dataVersion, setView, openItem, reload = null, browser = null }) {
  const { t } = useI18n();
  // Which postings: one resume (the page opens on the one with the most postings), all, or two compared.
  const [pick, setPick] = useState({ mode: 'one', a: null, b: null });
  const [filters, setFilters] = useState({ state: 'all', days: 0, minScore: 0 });
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [asTable, setAsTable] = useState(false);
  const [picked, setPicked] = useState(null);
  const [saving, setSaving] = useState(false);

  const asked = pick.mode === 'compare' ? [pick.a, pick.b] : [pick.a];
  useEffect(() => {
    let cancelled = false;
    api(`/api/skills${query({ resume: asked.filter(Boolean).join(',') || undefined, ...filters })}`)
      .then(value => {
        if (cancelled) return;
        setReport(value);
        if (pick.a && !value.groups.some(group => group.id === pick.a)) {
          setPick({ mode: 'one', a: value.groups[0]?.id || 'all', b: null });
        }
        setError('');
      })
      .catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [asked.join(), filters.state, filters.days, filters.minScore, dataVersion, reloadKey]);

  async function saveWords(patch) {
    setSaving(true);
    try {
      await api('/api/settings', { method: 'PATCH', body: { skills: patch } });
      setReloadKey(key => key + 1);
      if (reload) await reload();
      setError('');
      return true;
    } catch (failure) { setError(failure.message); return false; } finally { setSaving(false); }
  }
  const setLine = line => saveWords({ line });
  const setSource = source => { setPicked(null); return saveWords({ source }); };
  const setModel = on => saveWords({ model: on });

  const resumes = report?.resumes || [];
  const options = id => [
    ...resumes.map(item => <option key={item.id} value={item.id}>{t(`${item.name} · ${item.postings} 个岗位`, `${item.name} · ${item.postings} ${item.postings === 1 ? 'posting' : 'postings'}`)}</option>),
    <option key="all" value="all">{t('全部岗位', 'All postings')}</option>,
    ...(id === 'a' && resumes.length >= 1 ? [<option key="compare" value="compare">{t('对比两份…', 'Compare two…')}</option>] : []),
  ];
  const choose = value => {
    setPicked(null);
    if (value === 'compare') {
      const first = pick.a || report?.groups[0]?.id || resumes[0]?.id || 'all';
      setPick({ mode: 'compare', a: first, b: resumes.find(item => item.id !== first)?.id || 'all' });
    } else setPick({ mode: 'one', a: value, b: null });
  };
  const groups = report?.groups || [];
  const line = report?.line || 5;
  const order = report?.groupsOrder || Object.keys(GROUPS);
  const compareRows = useMemo(() => {
    if (pick.mode !== 'compare' || groups.length < 2) return null;
    const [a, b] = groups;
    const shareIn = (group, id) => group.skills.find(skill => skill.id === id)?.share || 0;
    const ids = [...new Set([...a.skills, ...b.skills].map(skill => skill.id))];
    const rows = ids.map(id => {
      const skill = a.skills.find(item => item.id === id) || b.skills.find(item => item.id === id);
      return { id, name: skill.name, group: skill.group, a: shareIn(a, id), b: shareIn(b, id) };
    }).sort((x, y) => (y.a - y.b) - (x.a - x.b) || Math.max(y.a, y.b) - Math.max(x.a, x.b) || x.name.localeCompare(y.name));
    return { shown: rows.filter(row => Math.max(row.a, row.b) >= line), rare: rows.filter(row => Math.max(row.a, row.b) < line) };
  }, [report, pick.mode, line]);
  const one = pick.mode === 'one' ? groups[0] : null;
  const source = report?.source || 'words';
  const byModel = source === 'model';
  const bands = one ? bandsOf(one.skills, line) : null;
  const pickSkill = skill => setPicked(current => (current?.id === skill.id ? null : { id: skill.id, name: skill.name }));

  return (
    <section className="skills-page">
      <header className="view-header">
        <div className="title-block">
          <button type="button" className="button small back" onClick={() => setView('home')}><ArrowLeft size={14} />{t('主页', 'Home')}</button>
          <h1>{t('技能需求', 'Skills in demand')}</h1>
          <p>{t('按简历分开看：这些岗位的职位描述里，大多数都要求哪些技能和条件。', 'By resume: which skills and requirements most of its postings ask for.')}</p>
        </div>
        <div className="header-actions">
          <button className="icon-button" data-fx="flip" title={asTable ? t('看条形图', 'Show bars') : t('看表格', 'Show table')} aria-pressed={asTable} onClick={() => setAsTable(value => !value)}>
            {asTable ? <ChartColumn size={16} /> : <Table2 size={16} />}
          </button>
          <button className="icon-button" data-fx="refresh" title={t('刷新', 'Refresh')} onClick={() => setReloadKey(key => key + 1)}><RefreshCw size={16} /></button>
        </div>
      </header>
      {error ? <p className="notice error">{error}</p> : null}
      {!report ? (error ? null : <div className="list-empty"><BeatLoader /></div>) : (
        <>
          <div className="filters skills-filters">
            <Select value={pick.mode === 'compare' ? 'compare' : pick.a || report.groups[0]?.id || ''} onChange={event => choose(event.target.value)} aria-label={t('简历', 'Resume')} data-pick="resume">{options('a')}</Select>
            {pick.mode === 'compare' ? (
              <>
                <Select value={pick.a || ''} onChange={event => { setPicked(null); setPick(current => ({ ...current, a: event.target.value })); }} aria-label={t('第一份', 'First')} data-pick="first">{options('b')}</Select>
                <span className="versus">{t('对比', 'vs')}</span>
                <Select value={pick.b || ''} onChange={event => { setPicked(null); setPick(current => ({ ...current, b: event.target.value })); }} aria-label={t('第二份', 'Second')} data-pick="second">{options('b')}</Select>
                <button type="button" className="button small" onClick={() => choose(pick.a)}>{t('不对比', 'Stop comparing')}</button>
              </>
            ) : null}
            <Select value={filters.state} onChange={event => setFilters(current => ({ ...current, state: event.target.value }))} aria-label={t('状态', 'State')} data-pick="state">
              {Object.entries(STATES).map(([id, words]) => <option key={id} value={id}>{t(...words)}</option>)}
            </Select>
            <Select value={String(filters.days)} onChange={event => setFilters(current => ({ ...current, days: Number(event.target.value) }))} aria-label={t('时间', 'Time')} data-pick="days">
              {Object.entries(DAYS).map(([id, words]) => <option key={id} value={id}>{t(...words)}</option>)}
            </Select>
            <Select value={String(filters.minScore)} onChange={event => setFilters(current => ({ ...current, minScore: Number(event.target.value) }))} aria-label={t('分数', 'Score')} data-pick="score">
              {Object.entries(SCORES).map(([id, words]) => <option key={id} value={id}>{t(...words)}</option>)}
            </Select>
            <SkillsChoices {...{ line, source, setLine, setSource, saving }} />
          </div>
          {!resumes.length ? <p className="hint">{t('还没有简历，下面是全部岗位。上传简历后可以按简历分开看。', 'No resume yet, so this is every posting. Upload resumes to see each one\'s postings.')}
            <button type="button" className="link-button" onClick={() => setView('resume')}>{t('去上传', 'Upload one')}</button></p> : null}
          <p className="skills-size">
            {groups.map(group => (
              <span key={group.id} data-size={group.size}>{group.modelRead
                ? t(`${groupName(group, t)}：模型已读 ${group.modelRead.read} / ${group.modelRead.total} 个岗位`, `${groupName(group, t)}: ${group.modelRead.read} of ${group.modelRead.total} postings read by the model`)
                : t(`${groupName(group, t)}：${group.size} 个岗位`, `${groupName(group, t)}: ${group.size} ${group.size === 1 ? 'posting' : 'postings'}`)}
                {group.leftOut ? <small>{t(`（另有 ${group.leftOut} 个没有职位描述，未计入）`, ` (${group.leftOut} without a description left out)`)}</small> : null}</span>
            ))}
            <Tip>{t('每个岗位只算一次（同一岗位在不同网站上的副本合并），各种状态都算：新岗位、已收藏、不感兴趣、已投递和已关闭的。占比 = 提到这个技能的岗位 / 有职位描述的岗位。一个技能只出现在“加分项、优先”之类的段落里时，算作“只算加分”，这是按段落标题和句子判断的，不一定准。',
              'Each posting counts once (copies of one job on several boards fold into one), in every state: new, saved, not interested, applied and closed. Share = postings that name the skill / postings with a description. A skill named only under "nice to have", "a plus" and the like counts as "only a plus"; that is read from the headings and sentences, a rule of thumb.')}</Tip>
          </p>
          {groups.some(group => group.size > 0 && group.size < FEW) ? <p className="notice skills-few">{t(`岗位少于 ${FEW} 个时，占比只能粗看。`, `With fewer than ${FEW} postings, the shares say little.`)}</p> : null}
          <div className={`skills-body${picked ? ' with-postings' : ''}`}>
            <div className="skills-main">
              {byModel && one ? <ModelPanel openItem={openItem} report={report} group={one} filters={filters} onChanged={() => setReloadKey(key => key + 1)} onSwitch={setModel} saving={saving} /> : null}
              {byModel && !one ? <p className="hint">{t('选一份简历或“全部岗位”，就能让模型读还没读过的岗位。', 'Pick one resume or "All postings" to have the model read the postings it has not read.')}</p> : null}
              {groups.every(group => !group.size) ? (
                <div className="list-empty"><p>{byModel && groups.some(group => group.modelRead?.total)
                  ? t('模型还没读过这些岗位。可以用上面的按钮读取，或把来源换回词表。', 'The model has not read these postings yet. Read them with the button above, or switch the source back to the word list.')
                  : t('这里还没有带职位描述的岗位。抓取岗位后再来看。', 'No postings with a description here yet. Come back after a search.')}</p></div>
              ) : one ? (
                <>
                  <Requirements group={one} />
                  {[['shared', ['共有', 'Shared by most'], [`至少 ${SHARED}% 的岗位要求`, `Asked by ${SHARED}% or more`]], ['common', ['常见', 'Common'], [`${line}% 到 ${SHARED}%`, `${line}% to ${SHARED}%`]]].map(([band, title, note]) => (
                    <section key={band} className="home-card skill-band" data-band={band}>
                      <header><h2>{t(...title)}<span>{t(...note)} · {bands[band].length}</span></h2></header>
                      {bands[band].length ? <SkillRows skills={bands[band]} order={order} asTable={asTable} picked={picked?.id} onPick={pickSkill} />
                        : <p className="hint">{band === 'shared' ? t('没有一半以上岗位都要求的技能。', 'No skill is asked by half of the postings or more.') : t('这一档没有技能。', 'No skills in this band.')}</p>}
                    </section>
                  ))}
                  {bands.rare.length ? (
                    <section className="home-card skill-band" data-band="rare">
                      <Fold name="skills-rare" title={t(`更多技能 (${bands.rare.length})`, `More skills (${bands.rare.length})`)} summary={[`低于 ${line}%`, `under ${line}%`]}>
                        <SkillRows skills={bands.rare} order={order} asTable={asTable} picked={picked?.id} onPick={pickSkill} />
                        {one.modelSingles ? <p className="hint" data-singles={one.modelSingles}>{t(`其余 ${one.modelSingles} 个只在一个岗位里出现（模型读出、词表里没有）`, `${one.modelSingles} more in a single posting each (found by the model, not in the list)`)}</p> : null}
                      </Fold>
                    </section>
                  ) : one.modelSingles ? <p className="hint" data-singles={one.modelSingles}>{t(`其余 ${one.modelSingles} 个只在一个岗位里出现（模型读出、词表里没有）`, `${one.modelSingles} more in a single posting each (found by the model, not in the list)`)}</p> : null}
                </>
              ) : compareRows ? (
                <>
                  <p className="chart-legend compare-legend"><i className="a" />{groupName(groups[0], t)}<i className="b" />{groupName(groups[1], t)}</p>
                  <section className="home-card skill-band" data-band="compare">
                    <header><h2>{t('两边对比', 'Side by side')}<span>{t('按相差排序：上面是第一份要求得多的，下面是第二份要求得多的', 'By the gap: the first resume\'s postings ask more at the top, the second\'s at the bottom')}</span></h2></header>
                    <CompareRows rows={compareRows.shown} asTable={asTable} picked={picked?.id} onPick={pickSkill} names={groups.map(group => groupName(group, t))} />
                  </section>
                  {compareRows.rare.length ? (
                    <section className="home-card skill-band" data-band="rare">
                      <Fold name="skills-rare" title={t(`更多技能 (${compareRows.rare.length})`, `More skills (${compareRows.rare.length})`)} summary={[`两边都低于 ${line}%`, `under ${line}% on both sides`]}>
                        <CompareRows rows={compareRows.rare} asTable={asTable} picked={picked?.id} onPick={pickSkill} names={groups.map(group => groupName(group, t))} />
                      </Fold>
                    </section>
                  ) : null}
                </>
              ) : null}
              <section className="home-card skill-band" data-band="words"><Words words={report.words} onSave={saveWords} saving={saving} /></section>
            </div>
            {picked ? (
              <SkillPostings skill={picked} groups={groups} filters={{ ...filters, source }} version={dataVersion + reloadKey} boot={boot} browser={browser} setView={setView}
                onHide={skill => { setPicked(null); saveWords({ hidden: [...report.words.hidden.map(item => item.id), skill.id] }); }}
                onClose={() => setPicked(null)} onChanged={() => setReloadKey(key => key + 1)} />
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

// The home page's card: the five skills most asked for by the postings of the resume the page opens on.
export function SkillsCard({ version, onOpen }) {
  const { t } = useI18n();
  const [top, setTop] = useState(null);
  useEffect(() => {
    let cancelled = false;
    api('/api/skills/top').then(value => { if (!cancelled) setTop(value); }).catch(() => { if (!cancelled) setTop({ skills: [], size: 0 }); });
    return () => { cancelled = true; };
  }, [version]);
  return (
    <section className="home-card skills-card" role="button" tabIndex={0} onClick={onOpen} aria-label={t('打开技能需求', 'Open Skills in demand')}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(); } }}>
      <header><h2>{t('技能需求', 'Skills in demand')}<span>{!top?.size ? '' : top.modelRead
        ? t(`${top.name || '全部岗位'} · 模型已读 ${top.modelRead.read} / ${top.modelRead.total}`, `${top.name || 'All postings'} · read by the model: ${top.modelRead.read} of ${top.modelRead.total}`)
        : t(`${top.name || '全部岗位'} · ${top.size} 个岗位`, `${top.name || 'All postings'} · ${top.size} ${top.size === 1 ? 'posting' : 'postings'}`)}</span></h2></header>
      {!top ? <span className="hint">…</span> : !top.skills.length ? (
        <span className="hint">{t('有了带职位描述的岗位后，这里显示它们最常要求的技能。', 'Once postings with descriptions come in, the skills they ask for most show here.')}</span>
      ) : (
        <span className="skill-bars top">
          {top.skills.map(skill => (
            <span key={skill.id} className="skill-row still" data-skill={skill.id}>
              <span className="name">{skill.name}</span>
              <span className="track"><i style={{ width: `${Math.max(skill.share, 1)}%` }} /></span>
              <span className="count"><strong>{skill.share}%</strong></span>
            </span>
          ))}
        </span>
      )}
      <span className="more">{t('看全部技能和要求', 'See every skill and requirement')} →</span>
    </section>
  );
}
