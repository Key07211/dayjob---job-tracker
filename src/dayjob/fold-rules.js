// The folding boxes of the long sections (Fold.jsx): what a folded head says, and whether a box may fold now.
// Plain functions, so that they can be tested without a window. A summary is counts only: never a name, an
// address, a note's words or a file name.

// Whether a box comes back as it was left when its page is opened again. false: folded every time the page opens.
// To remember instead, set this to true (Fold.jsx keeps the state per box for the window's life then).
export const FOLD_REMEMBERS = false;

// Each summary is [zh, en].
export function lettersSummary({ samples = 0, letters = 0 } = {}) {
  if (!samples && !letters) return ['还没有', 'None yet'];
  return [`样本 ${samples} · 已写 ${letters} 封`, `${samples} ${samples === 1 ? 'sample' : 'samples'} · ${letters} written`];
}
export function transcriptsSummary(count = 0) {
  return count ? [`${count} 份`, `${count} ${count === 1 ? 'file' : 'files'}`] : ['还没有', 'None yet'];
}
// The boxes of the profile that hold something (the lists of schools and jobs aside), and the two lists' lengths.
export function profileCounts(profile = {}) {
  const filled = Object.entries(profile || {}).filter(([key, value]) => !['education', 'experience'].includes(key) && typeof value === 'string' && value.trim()).length;
  return { filled, education: (profile?.education || []).length, experience: (profile?.experience || []).length };
}
export function profileSummary(profile) {
  const { filled, education, experience } = profileCounts(profile);
  if (!filled && !education && !experience) return ['还没填', 'Not filled in yet'];
  return [`已填 ${filled} 项 · 教育 ${education} · 工作 ${experience}`, `${filled} filled · ${education} ${education === 1 ? 'school' : 'schools'} · ${experience} ${experience === 1 ? 'job' : 'jobs'}`];
}
export function memorySummary(count = 0) {
  return count ? [`${count} 条`, `${count} ${count === 1 ? 'note' : 'notes'}`] : ['还没有', 'None yet'];
}

// The profile as it would be stored: the keys the page gives each school and job (_key) left out.
const bare = value => {
  if (Array.isArray(value)) return value.map(bare);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '_key').map(([key, item]) => [key, bare(item)]));
  return value;
};
const ordered = value => {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  return value;
};
// Whether the profile on the page differs from what was last stored.
export const profileChanged = (form, stored) => JSON.stringify(ordered(bare(form || {}))) !== JSON.stringify(ordered(bare(stored || {})));

// Why a box may not fold now, or null when it may: unsaved changes, work under way, or an error on show.
// -> [zh, en] | null
export function holdReason({ unsaved = false, busy = false, error = false } = {}) {
  if (unsaved) return ['有未保存的修改', 'Unsaved changes'];
  if (busy) return ['正在进行', 'Still working'];
  if (error) return ['有一条错误提示', 'An error is shown'];
  return null;
}
