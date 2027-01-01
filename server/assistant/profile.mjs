import { z } from 'zod';
import { APPLICANT_FIELDS, EDUCATION_FIELDS, EXPERIENCE_FIELDS } from '../jobs/applicant.mjs';

const fields = rules => Object.fromEntries(Object.entries(rules).map(([key, rule]) => {
  const field = Array.isArray(rule) ? z.enum(rule) : rule === 'boolean' ? z.boolean()
    : rule === 'month' ? z.string().trim().max(40).describe('YYYY-MM or YYYY') : z.string().max(rule).trim();
  return [key, field.optional()];
}));
const entries = rules => z.array(z.strictObject({
  n: z.number().int().positive().optional(), was: z.string().max(160).optional(), remove: z.boolean().optional(),
  ...fields(rules),
})).optional();

export const profileShape = {
  ...fields(APPLICANT_FIELDS), declineEeo: z.boolean().optional(),
  education: entries(EDUCATION_FIELDS), experience: entries(EXPERIENCE_FIELDS),
  from: z.enum(['user', 'resume']).optional(), replace: z.boolean().optional(),
};

const names = {
  firstName: ['名', 'first name'], lastName: ['姓', 'last name'], preferredName: ['常用名', 'preferred name'],
  email: ['邮箱', 'email'], phone: ['电话', 'phone'], address: ['街道地址', 'street address'], city: ['城市', 'city'],
  state: ['州 / 省', 'state / province'], postalCode: ['邮编', 'postal code'], country: ['国家', 'country'],
  linkedin: ['LinkedIn', 'LinkedIn'], github: ['GitHub', 'GitHub'], website: ['个人网站', 'website'],
  yearsExperience: ['工作年限', 'years of experience'], workAuthorized: ['工作许可', 'work authorization'],
  needsSponsorship: ['需要签证担保', 'need for visa sponsorship'], willingToRelocate: ['愿意搬迁', 'willingness to relocate'],
  salary: ['期望薪资', 'expected salary'], startDate: ['最早入职时间', 'earliest start date'], heardFrom: ['岗位来源', 'job source'],
  coverLetter: ['求职信', 'cover letter'], declineEeo: ['拒答自愿身份问题', 'decline self-identification'],
  school: ['学校', 'school'], degree: ['学位', 'degree'], major: ['专业', 'major'], gpa: ['GPA', 'GPA'],
  company: ['公司', 'company'], title: ['职位', 'title'], location: ['地点', 'location'], summary: ['工作内容', 'job description'],
  start: ['开始', 'start'], end: ['结束', 'end'], current: ['目前在职', 'current job'],
};

const lists = ['education', 'experience'];
export function numberedProfile(fields) {
  const profile = { ...fields };
  for (const list of lists) {
    if (profile[list]) profile[list] = profile[list].map((item, i) => ({ ...item, n: i + 1 }));
  }
  return profile;
}

const removedNumbers = changes => new Set(changes?.filter(item => item.remove).map(item => item.n));
export function profileLabel(input, result) {
  const labels = result.filled.map(key => names[key]);
  for (const list of lists) {
    if (!Object.hasOwn(result.saved, list)) continue;
    const count = result[list].added.length + result[list].completed.length + removedNumbers(input[list]).size;
    if (!count) continue;
    const noun = list === 'education' ? 'school' : 'job';
    labels.push([`${count} 段${list === 'education' ? '教育' : '工作'}经历`, `${count} ${noun}${count === 1 ? '' : 's'}`]);
  }
  if (!labels.length) return ['申请资料没有变化', 'No changes to the application profile'];
  const more = labels.length - 4;
  const first = labels.slice(0, 4);
  return [
    '更新申请资料：' + first.map(pair => pair[0]).join('、') + (more > 0 ? `，另有 ${more} 项` : ''),
    'Updated the application profile: ' + first.map(pair => pair[1]).join(', ') + (more > 0 ? ` and ${more} more` : ''),
  ];
}

const show = value => value === true ? '是 / Yes' : value === false ? '否 / No' : value || '—';
const line = (key, before, after) => `${names[key].join(' / ')}   ${show(before)} → ${show(after)}`;
export function profileDetail(input, change) {
  const { before, after, filled } = change;
  const lines = filled.map(key => line(key, before[key], after[key]));
  for (const list of lists) {
    if (!after[list]) continue;
    const removed = removedNumbers(input[list]);
    const retained = before[list].filter((_, i) => !removed.has(i + 1));
    const describe = (n, old, next) => {
      const item = next || old;
      const diff = Object.keys(item).filter(key => (old?.[key] ?? '') !== (next?.[key] ?? ''));
      if (!diff.length) return;
      lines.push(`#${n} ${item.school || item.company || item.title || ''}`);
      for (const key of diff) lines.push(line(key, old?.[key], next?.[key]));
    };
    for (const n of removed) describe(n, before[list][n - 1], null);
    let index = 0;
    after[list].forEach((item, i) => describe(i + 1, change[list].added.includes(i + 1) ? null : retained[index++], item));
  }
  return lines.join('\n');
}
