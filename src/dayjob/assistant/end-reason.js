import { serverText } from '../server-text.js';

// 为什么停下: how a reply or an application ended, in the user's language. The list of applications (Runs.jsx) and the
// conversation (AssistantPane.jsx) both take their words from here, so they never tell it differently. ended: a turn's
// endReason or a run, either way { outcome, reason }. What comes back is plain text, never Markdown: a reason may
// quote a web page.
const OUTCOMES = { unconfirmed: ['助手说已提交，但没有看到确认页（待核实）', 'It says it was sent, but no confirmation page was seen (to check)'], 'needs-user': ['需要你来处理', 'It needs you'], failed: ['失败了', 'It failed'], skipped: ['跳过了', 'Skipped'],
  stopped: ['你停止了它', 'You stopped it'], error: ['助手出错了', 'The assistant ran into an error'], unclear: ['没有投出去', 'It was not sent'], limit: ['到了上限', 'It reached its limit'],
  window: ['Dayjob 的窗口没有显示', 'The Dayjob window was not shown'], interrupted: ['已中断', 'Interrupted'], gone: ['岗位已关闭或撤下', 'The job is closed or removed'] };
// Dayjob's own reasons of interrupted and window only say the outcome again, so those show the outcome's words alone.
const OWN_WORDS = new Set(['interrupted', 'window']);
// What Dayjob's check of a posting says when it leaves the decision to the user.
const REASONS = {
  'The site returned repeated not-found pages. Check the site before applying.': ['网站多次返回“找不到页面”。投递前请先到网站上看一下。', 'The site returned repeated not-found pages. Check the site before applying.'],
  'Another saved listing may match. Check its identity before applying.': ['已保存的另一个岗位可能和它是同一个。投递前请先核对。', 'Another saved listing may match. Check its identity before applying.'],
  'The posting changed during the check. Review it before applying.': ['检查期间这个岗位有了变化。投递前请先看一遍。', 'The posting changed during the check. Review it before applying.'],
};
const HTTP = { 404: ['岗位页面返回 404（找不到页面）', 'its page returned 404 (not found)'], 410: ['岗位页面返回 410（页面已删除）', 'its page returned 410 (page removed)'] };
const LONGEST = 300;

// Which limit it was. The number is shown only when the reason has just one, so a count is never taken for the limit.
function limitWords(reason) {
  const numbers = [...new Set(reason.match(/\d+(?:[.,]\d+)*/g))];
  const n = numbers.length === 1 ? numbers[0] : '';
  const kinds = [
    /\bsteps?\b|步数|步骤|\d\s*步/i.test(reason) ? (n ? [`${n} 步`, `${n} steps`] : ['步数', 'steps']) : null,
    /\bmin(?:ute)?s?\b|\bhours?\b|\btime (?:limit|is up)|\bout of time\b|分钟|小时|时间/i.test(reason) ? (n && /\bmin|分钟/i.test(reason) ? [`${n} 分钟`, `${n} minutes`] : ['时间', 'time']) : null,
    /\$|\bcosts?\b|\bspen[dt]\b|\bspending\b|\bbudget\b|\busd\b|花费|费用|美元/i.test(reason) ? (n && /\$|\busd\b|美元/i.test(reason) ? [`花费 $${n}`, `$${n} spent`] : ['花费', 'spending']) : null,
  ].filter(Boolean);
  return kinds.length === 1 ? kinds[0] : null;
}

// Words nobody translated stay out of the Chinese window: a name or two in Latin letters is fine, a sentence is not.
function readable(text, t) {
  if (t('中', 'en') === 'en') return true;
  return (text.match(/\p{Script=Han}/gu) || []).length >= Math.max(1, (text.match(/[A-Za-z]+/g) || []).length);
}

function detailOf({ outcome, reason }, t) {
  const said = String(reason || '').replace(/\s+/g, ' ').trim();
  if (!said || OWN_WORDS.has(outcome)) return '';
  if (Object.hasOwn(REASONS, said)) return t(...REASONS[said]);
  if (outcome === 'gone') {
    const code = /(?:^|[^\d.,#$])(404|410)(?![\d.,]*\d)/.exec(said)?.[1];
    if (code) return t(...HTTP[code]);
  }
  const limit = outcome === 'limit' ? limitWords(said) : null;
  if (limit) return t(...limit);
  // A bare code ("withdrawn") is for the program, not for reading.
  if (/^[a-z0-9-]+$/.test(said)) return '';
  const text = serverText(said);
  if (!readable(text, t)) return '';
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text;
}

export function endText(ended, t) {
  return [t(...(OUTCOMES[ended.outcome] || OUTCOMES.unclear)), detailOf(ended, t)].filter(Boolean).join(t('：', ': '));
}

// The reply that tells how the application (run, one that is over) ended, so that questions asked afterwards leave the
// result where it is. -1: no reply does, and it has to be told by itself.
export function resultTurn(turns, run) {
  const reply = turns[run.turn];
  if (reply?.endReason?.outcome === run.outcome) return run.turn;
  const told = turns.findLastIndex(turn => (turn.endReason ? turn.endReason.outcome === run.outcome : run.outcome === 'stopped' && turn.stopped));
  if (told >= 0) return told;
  return reply && !reply.endReason && reply.role !== 'user' && reply.role !== 'compact' ? run.turn : -1;
}
