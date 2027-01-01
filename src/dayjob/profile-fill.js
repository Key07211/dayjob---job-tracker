// 按简历填写 on the application profile (ResumeView.jsx): what a fill says, and taking the resume's side of a
// difference. Plain functions, so that they can be tested without a window.

// -> [zh, en]. say: how the server's reason reads in the user's language.
export function fillSummary({ ai, reason, filled, education, experience, kept = [], skipped = [] }, say = text => text) {
  const schools = education.added.length;
  const jobs = experience.added.length;
  const completed = education.completed.length + experience.completed.length;
  const zh = [filled.length && `填了 ${filled.length} 项`, schools && `新增 ${schools} 段教育`, jobs && `新增 ${jobs} 段工作`, completed && `补全 ${completed} 段经历`].filter(Boolean);
  const en = [filled.length && `${filled.length} filled in`, schools && `${schools} ${schools === 1 ? 'school' : 'schools'} added`, jobs && `${jobs} ${jobs === 1 ? 'job' : 'jobs'} added`,
    completed && `${completed} ${completed === 1 ? 'entry' : 'entries'} completed`].filter(Boolean);
  const done = zh.length ? [`${zh.join('，')}，已保存`, `${en.join(', ')}, saved`] : kept.length || skipped.length ? null : ['没有可填的新内容', 'Nothing new to fill in'];
  const differ = kept.length ? [`${kept.length} 处和简历不同`, `${kept.length} ${kept.length === 1 ? 'differs' : 'differ'} from your resume`] : null;
  const unsure = skipped.filter(item => !item.full).length;
  const full = skipped.length - unsure;
  const left = [unsure && [`${unsure} 项在简历原文里对不上，没填`, `${unsure} not found word for word in your resume, left out`],
    full && [`${full} 段放不下，没加`, `${full} ${full === 1 ? 'entry does' : 'entries do'} not fit, left out`]].filter(Boolean);
  const parts = [ai ? null : [`AI 现在用不了（${say(reason)}），只读了联系方式`, `The AI is not available (${say(reason)}), so only contact details were read`], done, differ, ...left].filter(Boolean);
  return [parts.map(part => part[0]).join('；'), parts.map(part => part[1]).join('; ')];
}

// A school's or job's difference is named by its entry, with its start when two carry the same name.
export function entryLabel(item, field, applicant = {}) {
  if (!item.list || !item.name) return field;
  const name = entry => entry.school ?? entry.company;
  const entries = applicant[item.list] || [];
  const start = entries.filter(entry => name(entry) === item.name).length > 1 ? entries[item.n - 1]?.start : '';
  return `${item.name}${start ? ` ${start}` : ''} · ${field}`;
}

// The change that puts the resume's words in place of what is stored, or null when the stored
// side has changed since the fill, so that nothing newer is overwritten.
export function takeResume(applicant, { list, n, key, stored, resume }) {
  if (!list) return applicant[key] === stored ? { [key]: resume } : null;
  const entry = applicant[list]?.[n - 1];
  if (!entry || entry[key] !== stored) return null;
  // A job that is still going on has no end; one with an end is over.
  const rest = key === 'current' && resume ? { end: '' } : key === 'end' && resume ? { current: false } : {};
  return { [list]: applicant[list].map((item, index) => (index === n - 1 ? { ...item, [key]: resume, ...rest } : item)) };
}

const plain = list => JSON.stringify((list || []).map(entry => Object.entries(entry).filter(([key]) => key !== '_key').sort(([a], [b]) => (a < b ? -1 : 1))));
export const sameEntries = (a, b) => plain(a) === plain(b);
