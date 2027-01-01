import { useEffect, useRef, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { KIND_NAMES, SCOPE_NAMES, batchFullText, batchLimitsText, batchText, ruleText, taskLimitsText } from '../schedule-text.js';
import { cue } from '../groove/sound.js';
import { assistant } from './store.js';

// 助手设定时: the question before the assistant makes, changes, removes or runs a schedule (server/assistant/
// schedule-tools.mjs). Nothing is saved until the user presses Save here: not by the assistant, not by anything it
// read. It says in words what the schedule does, when, and whether it spends the allowance; a change shows what it
// was and what it becomes.
// ask: { id, action: create | change | remove | run, before, after, minutes }; before and after: { kind, name, rule,
// options, enabled, usesAllowance }.

// The lines of a schedule as the card shows them: what, when, and on or paused.
function lines(schedule, t, lang) {
  if (!schedule) return {};
  const options = schedule.options || {};
  const what = schedule.kind === 'assistant_task' ? t(`让助手做：${options.task}`, `The assistant does: ${options.task}`)
    : schedule.kind === 'apply_batch' ? `${t(...KIND_NAMES.apply_batch)} · ${batchText(options, lang)}`
    : schedule.kind === 'posting_check' && options.scope ? `${t(...KIND_NAMES.posting_check)} · ${options.scope.map(scope => t(...SCOPE_NAMES[scope])).join(t('、', ', '))} · ${t(`每次最多 ${options.limit}`, `at most ${options.limit}`)}`
      : t(...(KIND_NAMES[schedule.kind] || [schedule.kind, schedule.kind]));
  return {
    name: schedule.name || '',
    what,
    when: ruleText(schedule.rule, lang, { atStart: options.atStart }),
    state: schedule.enabled === false ? t('暂停', 'Paused') : t('开', 'On'),
  };
}
const ROWS = [['what', ['做什么', 'What']], ['when', ['什么时候', 'When']], ['name', ['名称', 'Name']], ['state', ['开关', 'Switch']]];

export function ScheduleCard({ ask }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const card = useRef(null);
  useEffect(() => { card.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const answer = async save => {
    setBusy(true);
    if (save) cue('success');
    await assistant.answer(ask.id, save);
  };
  const before = lines(ask.before, t, lang);
  const after = lines(ask.after, t, lang);
  const shown = ask.after || ask.before;
  const heading = { create: t('保存这个定时？', 'Save this schedule?'), change: t('修改这个定时？', 'Change this schedule?'),
    remove: t('移除这个定时？', 'Remove this schedule?'), run: t('现在运行这个定时？', 'Run this schedule now?') }[ask.action];
  const yes = { create: t('保存', 'Save'), change: t('保存修改', 'Save the change'), remove: t('移除', 'Remove'), run: t('运行', 'Run') }[ask.action];
  // A change shows each line that changes as it was and as it becomes; the others once.
  const rows = ROWS.filter(([key]) => (ask.action === 'change' ? before[key] || after[key] : (after[key] || before[key])));
  return (
    <div className="asst-confirm asst-schedule-card" ref={card} role="alertdialog" aria-live="assertive" aria-label={heading} data-action={ask.action}>
      <strong><CalendarClock size={15} />{heading}</strong>
      <dl>
        {rows.map(([key, label]) => {
          const changed = ask.action === 'change' && before[key] !== after[key];
          return (
            <div key={key} className={changed ? 'changed' : ''}>
              <dt>{t(...label)}</dt>
              <dd>{changed ? <><s>{before[key] || t('（无）', '(none)')}</s> → <b>{after[key] || t('（无）', '(none)')}</b></> : (after[key] || before[key])}</dd>
            </div>
          );
        })}
      </dl>
      <p className={`asst-schedule-cost${shown?.usesAllowance ? ' costs' : ''}`}>{shown?.usesAllowance
        ? t('会消耗额度：每次运行都会用你的 AI 额度。', 'Uses your allowance: each run spends your AI allowance.')
        : t('不花额度：不用 AI。', 'No allowance spent: no AI is used.')}</p>
      {shown?.kind === 'assistant_task' ? <p className="asst-schedule-limits">{taskLimitsText(lang)}</p> : null}
      {shown?.kind === 'apply_batch' ? (
        <>
          {shown.options?.access === 'full' ? <p className="asst-schedule-full">{batchFullText(lang)}</p> : null}
          <p className="asst-schedule-sends">{t('到时间会以你的名义直接提交申请，不再逐个问你，也没有人在旁边看。遇到人机验证、测评、学校或公司的单点登录、或者资料里没有答案的必填问题，就先放在一边等你处理，接着投下一个。',
            'At its time it sends applications in your name without asking you about each one, with nobody watching. A human check, an assessment, a school\'s or a company\'s single sign-on, or a required question your profile does not answer is left for you.')}</p>
          <p className="asst-schedule-limits">{batchLimitsText(lang)}</p>
        </>
      ) : null}
      <div className="asst-confirm-actions">
        <button type="button" className="button primary" disabled={busy} onClick={() => answer(true)}>{yes}</button>
        <button type="button" className="button" disabled={busy} onClick={() => answer(false)}>{t('取消', 'Cancel')}</button>
      </div>
      <small>{t(`助手设定时只有你按了“${yes}”才算。${ask.minutes || 10} 分钟没有回答，就什么都不改。`,
        `Only your press on “${yes}” saves anything. With no answer in ${ask.minutes || 10} minutes, nothing changes.`)}</small>
    </div>
  );
}
