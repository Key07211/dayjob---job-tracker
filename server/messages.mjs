import { BATCH_LIMITS, BROWSER_TABS } from './jobs/schedule-rules.mjs';
// Notification and timeline text, in the interface language the user picked
// (settings.language). API errors and MCP replies stay in English; the
// interface translates the ones it shows.
const cut = text => (String(text).length > 40 ? `${String(text).slice(0, 40)}…` : String(text));
const serviceName = (service, other) => ({ openai: 'OpenAI API', anthropic: 'Claude API', gemini: 'Gemini API' })[service] || other;
const TEXT = {
  zh: {
    postingClosed: ({ company, title }) => ({ title: `${company || ''} 岗位已关闭`.trim(), body: `${title}：招聘页面已下线，申请仍在追踪中。` }),
    followUp: ({ company, title, days }) => ({ title: `该跟进了：${company}`, body: `${title} 已经 ${days} 天没有进展。` }),
    ghost: ({ company, title, days }) => ({ title: `可能没有回音：${company}`, body: `${title} 投递 ${days} 天无回复，可在 Dayjob 中标记为无回音或继续等待。` }),
    daily: ({ newCount, strong, names }) => ({ title: `Dayjob：${newCount} 个新岗位${strong ? `，${strong} 个高匹配` : ''}`,
      body: names.length ? names.join('；') : '打开 Dayjob 查看今天的新岗位。' }),
    scored: ({ scored, reason }) => ({ title: `AI 打分完成：${scored} 个岗位`, body: reason ? `部分未完成：${reason}` : '打开 Dayjob 查看匹配度。' }),
    scoringFailed: ({ reason }) => ({ title: 'AI 打分没有完成', body: reason }),
    claudeSignedOut: () => ({ title: 'Claude Code 登录已过期', body: '请重新登录，或稍后到“设置 → AI → 账号与花费”登录。' }),
    allowanceLow: ({ name, service, left, percent }) => ({ title: `API 额度不多了：${name || serviceName(service, '其他模型')}`,
      body: `按 Dayjob 的记录还剩约 $${left.toFixed(2)}（${percent}%）。充值后在“设置 → AI → 账号与花费 → API 消费”里更新额度。` }),
    allowanceEmpty: ({ name, service }) => ({ title: `API 额度用完了：${name || serviceName(service, '其他模型')}`,
      body: '按 Dayjob 的记录，这把 key 的额度已经用完，打分和助手可能会失败。请到服务商的控制台看一下余额。' }),
    statusNews: ({ count, names }) => ({ title: `Dayjob：${count} 个申请有新进展`, body: names.length ? names.join('；') : '打开 Dayjob 的“投递追踪”查看。' }),
    statusCheckFailed: ({ reason }) => ({ title: '申请状态检查没有完成', body: reason }),
    taskDone: ({ task, said }) => ({ title: `定时任务完成：${cut(task)}`, body: said || '打开 Dayjob 的助手查看。' }),
    taskNeedsYou: ({ task }) => ({ title: `定时任务等你确认：${cut(task)}`, body: '有一步要你确认，30 分钟没有回答，这次先停下了，什么都没做。打开助手看看。' }),
    taskEnded: ({ task, limit, why }) => ({ title: `定时任务没有做完：${cut(task)}`,
      body: { steps: '到了步数上限，先停下了。', minutes: '到了时间上限，先停下了。', cost: '到了花费上限，先停下了。' }[limit] || why || '打开 Dayjob 的助手查看。' }),
    batchDone: ({ name, sent, unconfirmed, needsUser, failed, closed, resets, cost, ended, tried, parked, sentPerDay = BATCH_LIMITS.sentPerDay }) => ({ title: `定时投递结束：${cut(name || '定时投递')}`,
      body: `投出 ${sent} · 待核实 ${unconfirmed} · 需要你 ${needsUser} · 没成 ${failed}${parked ? ` · 等待处理 ${parked}` : ''}${closed ? ` · 已关闭 ${closed}` : ''}${resets ? ` · 重设了 ${resets} 个登录` : ''} · ${cost == null ? '费用未知' : '$' + Number(cost).toFixed(2)}`
        + ({ budget: '。预算用完了。', hours: '。到了 4 小时上限。', day: `。今天的 ${sentPerDay} 个已投满。`, tries: '。尝试次数到了上限。', none: '。没有更多可投的岗位了。', room: `。浏览器里没有空位了（上限 ${BROWSER_TABS.max} 个标签页，睡着的也算），先停下；关掉一些后下次会照常开始。`, browser: `。连续 ${BATCH_LIMITS.silentTries} 个申请卡在浏览器里的网页上（网页没有响应），恢复浏览器后仍无响应，本轮停止。一共试了 ${tried || 0} 个。` }[ended] || '') }),
    batchWaiting: ({ name, open, max, needed, free }) => ({ title: `定时投递还没开始：${cut(name || '定时投递')}`,
      body: `没有开始：浏览器已有 ${open} 个标签页（上限 ${max}，睡着的也算），腾出 ${Math.max(1, needed - free)} 个后会自己开始。今天一直没有空位，这次就跳过。` }),
    digest: ({ newCount, closed, followUps }) => ({ title: 'Dayjob 每日摘要', body: `新岗位 ${newCount} 个 · 关闭 ${closed} 个 · 待跟进 ${followUps} 个` }),
    noteClosed: () => '岗位已停止接受申请。',
    noteReopened: () => '岗位重新开放申请。',
    noteFollowUp: () => '跟进提醒。',
    noteGhost: ({ days }) => `${days} 天没有回复。`,
  },
  en: {
    postingClosed: ({ company, title }) => ({ title: `${company ? `${company}: ` : ''}posting closed`, body: `${title} is no longer listed. Dayjob keeps tracking your application.` }),
    followUp: ({ company, title, days }) => ({ title: `Time to follow up: ${company}`, body: `${title} has had no update for ${days} days.` }),
    ghost: ({ company, title, days }) => ({ title: `No reply yet: ${company}`, body: `${title}: no response ${days} days after applying. Mark it as ghosted in Dayjob, or keep waiting.` }),
    daily: ({ newCount, strong, names }) => ({ title: `Dayjob: ${newCount} new ${newCount === 1 ? 'job' : 'jobs'}${strong ? `, ${strong} strong ${strong === 1 ? 'match' : 'matches'}` : ''}`,
      body: names.length ? names.join('; ') : 'Open Dayjob to see today\'s new jobs.' }),
    scored: ({ scored, reason }) => ({ title: `AI scored ${scored} ${scored === 1 ? 'job' : 'jobs'}`, body: reason ? `Some were not scored: ${reason}` : 'Open Dayjob to see how they match.' }),
    scoringFailed: ({ reason }) => ({ title: 'AI scoring did not finish', body: reason }),
    claudeSignedOut: () => ({ title: 'Claude Code\'s sign-in has expired', body: 'Sign in again now or later under Settings → AI → Accounts & spending.' }),
    allowanceLow: ({ name, service, left, percent }) => ({ title: `API allowance is running low: ${name || serviceName(service, 'Other models')}`,
      body: `By Dayjob's record about $${left.toFixed(2)} (${percent}%) is left. After topping up, update the allowance under Settings → AI → Accounts & spending → API spending.` }),
    allowanceEmpty: ({ name, service }) => ({ title: `API allowance used up: ${name || serviceName(service, 'Other models')}`,
      body: 'By Dayjob\'s record this key has used all of its allowance, so scoring and the assistant may fail. Check the balance in the service\'s console.' }),
    statusNews: ({ count, names }) => ({ title: `Dayjob: news on ${count} ${count === 1 ? 'application' : 'applications'}`, body: names.length ? names.join('; ') : 'Open Applications in Dayjob to see it.' }),
    statusCheckFailed: ({ reason }) => ({ title: 'The status check did not finish', body: reason }),
    taskDone: ({ task, said }) => ({ title: `Scheduled task done: ${cut(task)}`, body: said || 'Open the assistant in Dayjob to see it.' }),
    taskNeedsYou: ({ task }) => ({ title: `Scheduled task waits for you: ${cut(task)}`, body: 'A step needed your OK and nobody answered in 30 minutes, so it stopped there and did nothing. Open the assistant to see it.' }),
    taskEnded: ({ task, why }) => ({ title: `Scheduled task not finished: ${cut(task)}`, body: why || 'Open the assistant in Dayjob to see it.' }),
    batchDone: ({ name, sent, unconfirmed, needsUser, failed, closed, resets, cost, ended, tried, parked, sentPerDay = BATCH_LIMITS.sentPerDay }) => ({ title: `Scheduled applying finished: ${cut(name || 'scheduled applying')}`,
      body: `Sent ${sent} · to check ${unconfirmed} · needs you ${needsUser} · did not go through ${failed}${parked ? ` · waiting for you ${parked}` : ''}${closed ? ` · closed ${closed}` : ''}${resets ? ` · ${resets} ${resets === 1 ? 'sign-in' : 'sign-ins'} reset` : ''} · ${cost == null ? 'Cost unknown' : '$' + Number(cost).toFixed(2)}`
        + ({ budget: '. The budget is used up.', hours: '. It reached the 4-hour limit.', day: `. Today's ${sentPerDay} are sent.`, tries: '. It reached its number of tries.', none: '. No more jobs were left to apply to.', room: `. The Dayjob browser had no room left (at most ${BROWSER_TABS.max} tabs, sleeping ones included), so it stopped; close some and the next run starts as usual.`, browser: `. ${BATCH_LIMITS.silentTries} applications in a row were held up by a page in the browser that did not answer, and the browser did not recover. ${tried || 0} ${tried === 1 ? 'was' : 'were'} tried.` }[ended] || '') }),
    batchWaiting: ({ name, open, max, needed, free }) => ({ title: `Scheduled applying has not started: ${cut(name || 'scheduled applying')}`,
      body: `It did not start: the browser has ${open} tabs open (at most ${max}, sleeping ones included). Close ${Math.max(1, needed - free)} and it starts by itself. With no room all day, this one is skipped.` }),
    digest: ({ newCount, closed, followUps }) => ({ title: 'Dayjob daily digest', body: `${newCount} new ${newCount === 1 ? 'job' : 'jobs'} · ${closed} closed · ${followUps} ${followUps === 1 ? 'follow-up' : 'follow-ups'} due` }),
    noteClosed: () => 'The posting is no longer accepting applications.',
    noteReopened: () => 'The posting is accepting applications again.',
    noteFollowUp: () => 'Follow-up reminder.',
    noteGhost: ({ days }) => `No response for ${days} days.`,
  },
};

export const LANGUAGES = ['zh', 'en'];

export function message(language, key, params = {}) {
  return (TEXT[language] || TEXT.zh)[key](params);
}
