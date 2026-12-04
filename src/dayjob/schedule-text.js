// 定时 in words: a rule, a schedule's name, and how its last run went, for the 定时 page. lang: 'zh' | 'en'.

import { TASK_LIMITS } from '../../server/jobs/schedule-rules.mjs';

const DAYS = { zh: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'], en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] };
const pick = (lang, zh, en) => (lang === 'en' ? en : zh);

export const KIND_NAMES = {
  search: ['每日抓取', 'Daily search'],
  status_check: ['申请状态检查', 'Status check'],
  posting_check: ['岗位还在吗', 'Are the jobs still open'],
  assistant_task: ['助手定时任务', 'Assistant task'],
  digest: ['每日摘要', 'Daily digest'],
};
export const SCOPE_NAMES = {
  applied: ['已投递的', 'Applied'],
  saved: ['已收藏的', 'Saved'],
  new_today: ['今天新抓到的', 'New today'],
  open: ['全部未关闭的', 'Every open one'],
};

// 定时任务: what one run may use and how many a day, in a line (TASK_LIMITS, server/jobs/schedule-rules.mjs).
export const taskLimitsText = (lang = 'zh') => pick(lang,
  `每次最多 ${TASK_LIMITS.steps} 步、${TASK_LIMITS.minutes} 分钟、约 ${TASK_LIMITS.cost} 美元；每天最多运行 ${TASK_LIMITS.perDay} 次。`,
  `Each run: at most ${TASK_LIMITS.steps} steps, ${TASK_LIMITS.minutes} minutes and about ${TASK_LIMITS.cost} dollar; at most ${TASK_LIMITS.perDay} runs a day.`);

// "每天 08:30", "周一、周三、周五 09:00", "每 6 小时", "2026-10-25 14:00 一次".
export function ruleText(rule, lang = 'zh', { atStart = false } = {}) {
  if (!rule) return '';
  if (atStart) return pick(lang, `每天一次：Dayjob 启动后，开着时 ${rule.time}`, `Once a day: after Dayjob starts, or at ${rule.time} if it is open`);
  if (rule.kind === 'daily') return pick(lang, `每天 ${rule.time}`, `Every day at ${rule.time}`);
  if (rule.kind === 'weekdays') {
    const days = [...rule.days].sort((a, b) => a - b);
    const workdays = days.join() === '1,2,3,4,5';
    const weekend = days.join() === '6,7';
    const named = workdays ? pick(lang, '工作日', 'Weekdays') : weekend ? pick(lang, '周末', 'Weekends')
      : days.map(day => DAYS[lang === 'en' ? 'en' : 'zh'][day - 1]).join(pick(lang, '、', ', '));
    return pick(lang, `${named} ${rule.time}`, `${named} at ${rule.time}`);
  }
  if (rule.kind === 'every') return rule.hours === 1 ? pick(lang, '每小时', 'Every hour') : pick(lang, `每 ${rule.hours} 小时`, `Every ${rule.hours} hours`);
  if (rule.kind === 'once') return pick(lang, `${rule.at.replace('T', ' ')} 一次`, `Once, ${rule.at.replace('T', ' ')}`);
  return '';
}

export const scheduleName = (schedule, lang = 'zh') => schedule.name || pick(lang, ...(KIND_NAMES[schedule.kind] || [schedule.kind, schedule.kind]));

// What an assistant task stopped at, in words.
const LIMITS = { steps: ['到了步数上限', 'hit the step limit'], minutes: ['到了时间上限', 'hit the time limit'], cost: ['到了花费上限', 'hit the cost limit'] };

// What the last run came to, in a line. null when it has not run.
export function resultText(result, lang = 'zh') {
  if (!result) return null;
  const state = { done: ['完成', 'Done'], failed: ['失败', 'Failed'], stopped: ['已停止', 'Stopped'], missed: ['已错过', 'Missed'],
    skipped: result.reason === 'day-limit' ? ['今天已运行 4 次', 'Ran 4 times today already'] : ['今天已查过', 'Already done today'],
    'needs-you': ['等你确认', 'Waits for you'], limit: ['没有做完', 'Not finished'] }[result.state];
  const parts = [state ? pick(lang, ...state) : result.state];
  if (result.checked !== undefined) {
    parts.push(pick(lang, `查了 ${result.checked} 个，关闭 ${result.closed || 0} 个，不确定 ${result.unknown || 0} 个`,
      `${result.checked} checked, ${result.closed || 0} closed, ${result.unknown || 0} unknown`));
    if (result.reopened) parts.push(pick(lang, `${result.reopened} 个重新开放`, `${result.reopened} open again`));
    if (result.cannot) parts.push(pick(lang, `${result.cannot} 个无法自动确认`, `${result.cannot} cannot be checked`));
  }
  if (result.newCount !== undefined) parts.push(pick(lang, `新岗位 ${result.newCount} 个`, `${result.newCount} new`));
  // 每日摘要.
  if (result.followUps !== undefined) parts.push(pick(lang, `关闭 ${result.closed || 0} 个，待跟进 ${result.followUps} 个`, `${result.closed || 0} closed, ${result.followUps} to follow up`));
  // 助手定时任务: where it stopped.
  if (result.limit && LIMITS[result.limit]) parts.push(pick(lang, ...LIMITS[result.limit]));
  if (result.state === 'needs-you') parts.push(pick(lang, '30 分钟没人确认，什么都没做', 'nobody answered in 30 minutes, so nothing was done'));
  if (result.changes !== undefined && !result.nothing) parts.push(pick(lang, `更新 ${result.changes} 处`, `${result.changes} updated`));
  if (result.nothing) parts.push(pick(lang, '没有要查的申请', 'no applications to check'));
  if (result.stillRunning) parts.push(pick(lang, '检查仍在后台进行，可以在申请状态检查卡片上停止', 'the check goes on in the background; its card can stop it'));
  return parts.join(pick(lang, '，', ', '));
}
