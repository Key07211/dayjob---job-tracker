// 定时 in words: a rule, a schedule's name, and how its last run went, for the 定时 page. lang: 'zh' | 'en'.

import { BATCH_DEFAULTS, BATCH_LIMITS, TASK_LIMITS } from '../../server/jobs/schedule-rules.mjs';

const DAYS = { zh: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'], en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] };
const pick = (lang, zh, en) => (lang === 'en' ? en : zh);

export const KIND_NAMES = {
  search: ['每日抓取', 'Daily search'],
  status_check: ['申请状态检查', 'Status check'],
  posting_check: ['岗位还在吗', 'Are the jobs still open'],
  assistant_task: ['助手定时任务', 'Assistant task'],
  digest: ['每日摘要', 'Daily digest'],
  apply_batch: ['定时投递', 'Scheduled applying'],
};
export const SCOPE_NAMES = {
  applied: ['已投递的', 'Applied'],
  saved: ['已收藏的', 'Saved'],
  new_today: ['今天新抓到的', 'New today'],
  open: ['全部未关闭的', 'Every open one'],
};

// 定时投递: which postings a batch may pick (server/jobs/batch-pick.mjs).
export const BATCH_SCOPE_NAMES = { saved: ['已收藏的', 'Saved'], new: ['新抓到的', 'New'] };

// 定时投递: what a batch does, in a line. options: { count, scope, minScore, perCompany, budget,
// perApplication, signUp, access }
// (a kept one without access is limited).
export const batchText = (options = {}, lang = 'zh') => {
  const scope = (options.scope || []).map(item => pick(lang, ...(BATCH_SCOPE_NAMES[item] || [item, item]))).join(pick(lang, '、', ', '));
  const full = options.access === 'full';
  const each = options.perApplication ?? BATCH_DEFAULTS.perApplication;
  return pick(lang,
    `每次投出 ${options.count} 个 · ${scope}（新岗位匹配度 ≥ ${options.minScore}）· 每家公司最多 ${options.perCompany} 个 · 预算 $${options.budget}（每个岗位 $${each}）· ${full ? '全部权限' : `限制权限 · ${options.signUp ? '可以注册账号' : '不注册账号'}`}`,
    `Sends ${options.count} a run · ${scope} (new ones scoring ${options.minScore} or more) · at most ${options.perCompany} per company · budget $${options.budget} ($${each} each) · ${full ? 'full access' : `limited access · ${options.signUp ? 'may create accounts' : 'creates no account'}`}`);
};
// 定时投递 with full access: what it does beyond a limited one, for the confirmation in the page and the card in the chat.
export const batchFullText = (lang = 'zh') => pick(lang,
  '全部权限：网站不接受保存的登录时，它还会去重设这个账号的密码（新密码存进密码保管，每个网站每天最多一次）；即使设置里“邮箱验证码”关着，也会读邮箱里的验证码和验证链接；会在网站要求时注册账号；可以打开任何网址。下面这些照样留给你。',
  'Full access: where a site refuses the saved sign-in, it also resets that account\'s password (the new one is kept in the password vault, at most once a site a day); it reads verification codes and links from your mailbox even when Codes by mail is off in Settings; it creates accounts where a site asks for one; and it may open any address. What follows is still left for you.');
// 定时投递: what a try did beyond filling in (server/assistant/batch.mjs DID), as the run's list shows it.
export const BATCH_DID_WORDS = { account: ['注册了账号', 'Made an account'], reset: ['重设了登录', 'Reset a sign-in'], code: ['读了邮件验证码', 'Read a mailed code'],
  link: ['用了邮件链接', 'Followed a mailed link'], opened: ['打开了别的网站', 'Opened another site'] };

// 定时投递: the limits every batch keeps (BATCH_LIMITS), in a line.
export const batchLimitsText = (lang = 'zh') => pick(lang,
  `每个申请最多工作 ${BATCH_LIMITS.minutes} 分钟（等你处理的时间不算）；每次运行最多 ${BATCH_LIMITS.runHours} 小时；每个定时每天最多运行 ${BATCH_LIMITS.perDay} 次；每天最多投出的数量在“设置 → 助手与投递”里改。Claude Code 按 API 价格计入预算。预算无法限制价格未知的调用。`,
  `Each application: at most ${BATCH_LIMITS.minutes} minutes of work (waiting for you does not count); each run at most ${BATCH_LIMITS.runHours} hours; each schedule runs at most ${BATCH_LIMITS.perDay} times a day; how many are sent a day is set under Settings → Assistant & applications. With the Claude Code engine the cost counts against the budget the same way, at API prices. The budget cannot limit calls with unknown prices.`);

// 定时投递: how a run came out, "投出 14 · 待核实 1 · 需要你 4 · 没成 2 · $6.10".
export const batchCounts = (result, lang = 'zh') => pick(lang,
  `投出 ${result.sent || 0} · 待核实 ${result.unconfirmed || 0}${result.needsUser || !result.parked ? ` · 需要你 ${result.needsUser || 0}` : ''}${result.parked ? ` · 等待处理 ${result.parked}` : ''} · 没成 ${result.failed || 0}${result.closed ? ` · 已关闭 ${result.closed}` : ''} · ${result.cost == null ? '费用未知' : '$' + Number(result.cost).toFixed(2)}`,
  `Sent ${result.sent || 0} · to check ${result.unconfirmed || 0}${result.needsUser || !result.parked ? ` · needs you ${result.needsUser || 0}` : ''}${result.parked ? ` · waiting for you ${result.parked}` : ''} · did not go through ${result.failed || 0}${result.closed ? ` · closed ${result.closed}` : ''} · ${result.cost == null ? 'Cost unknown' : '$' + Number(result.cost).toFixed(2)}`);
// Why a batch ended, in words; '' for the usual (it sent its count) and for a stop.
const BATCH_ENDED = { budget: ['预算用完', 'budget used up'], hours: [`到了 ${BATCH_LIMITS.runHours} 小时上限`, `hit the ${BATCH_LIMITS.runHours}-hour limit`],
  day: ['今天的数量已投满', 'today\'s number is sent'], tries: ['尝试次数到了上限', 'hit its number of tries'], none: ['没有更多可投的岗位', 'no more jobs to apply to'],
  browser: ['浏览器没有响应', 'the browser stopped answering'],
  room: ['浏览器没有空位了', 'no room left in the browser'] };

// 定时任务: what one run may use and how many a day, in a line (TASK_LIMITS, server/jobs/schedule-rules.mjs).
export const taskLimitsText = (lang = 'zh') => pick(lang,
  `每次最多 ${TASK_LIMITS.steps} 步、${TASK_LIMITS.minutes} 分钟、约 ${TASK_LIMITS.cost} 美元；每天最多运行 ${TASK_LIMITS.perDay} 次。金额限制不适用于价格未知的调用。`,
  `Each run: at most ${TASK_LIMITS.steps} steps, ${TASK_LIMITS.minutes} minutes and about ${TASK_LIMITS.cost} dollar; at most ${TASK_LIMITS.perDay} runs a day. Cost limits cannot cover calls with unknown prices.`);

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
    skipped: result.reason === 'day-limit' ? ['今天已运行到上限', 'Ran as often as it may today'] : result.reason === 'still-running' ? ['上一次还在运行，这次跳过', 'Skipped: the last run was still going']
      : result.reason === 'no-room' ? ['浏览器一整天都没有空位，这次跳过', 'Skipped: the browser had no room all day']
      : ['今天已查过', 'Already done today'],
    // 标签页分组 (T7): due, and waiting for room in the browser.
    waiting: [`等浏览器腾出空位：已有 ${result.open} 个标签页（上限 ${result.max}），关掉 ${Math.max(1, (result.needed || 0) - (result.free || 0))} 个后会自己开始`,
      `Waiting for room in the browser: ${result.open} tabs open (at most ${result.max}); close ${Math.max(1, (result.needed || 0) - (result.free || 0))} and it starts by itself`],
    running: ['正在运行', 'Running'],
    'needs-you': ['等你确认', 'Waits for you'], limit: ['没有做完', 'Not finished'] }[result.state];
  const parts = [state ? pick(lang, ...state) : result.state];
  // 定时投递: its counts, and why it ended when that was not the usual.
  if (result.sent !== undefined) {
    parts.push(batchCounts(result, lang));
    if (BATCH_ENDED[result.ended]) parts.push(pick(lang, ...BATCH_ENDED[result.ended]));
    return parts.join(pick(lang, '，', ', '));
  }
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
