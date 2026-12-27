import { RotateCcw, Scale, TriangleAlert } from 'lucide-react';
import { ADJUST_LIMIT, DEFAULT_ADJUST_MAX, DEFAULT_BLOCKER_CAP, DEFAULT_WEIGHTS, SCORE_PARTS, WEIGHT_MAX, adjustMaxOf, adjustWithin, capOf, shareShown, shares, totalScore, weightsOf } from '../../server/jobs/scoring/formula.mjs';
import { useI18n } from '../i18n.jsx';
import { Tip } from './Tip.jsx';

// 评分公式. The parts of a fit score: what each is called, and what it rates (the tooltip).
const PARTS = {
  skills: { name: ['技能', 'Skills'], means: ['岗位要求的技能、工具和方法，简历里有多少。', 'How much of the required skills, tools and methods the resume shows.'] },
  experience: { name: ['经验', 'Experience'], means: ['岗位要求的经验年限和类型：做过类似的工作或项目吗。', 'The amount and kind of experience asked for: years, comparable work or projects.'] },
  level: { name: ['级别', 'Level'], means: ['岗位的级别（实习、应届、中级、高级、负责人）和你现在的位置是否对得上。', 'The seniority asked for (intern, new grad, mid, senior, lead) against where you stand.'] },
  domain: { name: ['领域', 'Domain'], means: ['岗位所在的行业或业务领域。', 'The industry or subject area the job works in.'] },
  education: { name: ['学历', 'Education'], means: ['要求的学位、专业、执照或证书。简历写明预计在未来 12 个月内毕业，学历按已取得计算。', 'Required degree, field of study, licences or certificates. A degree due within 12 months counts as complete for education.'] },
  logistics: { name: ['地点与身份', 'Location & authorization'], means: ['工作地点、到岗或远程的要求、入职时间、工作许可。', 'Location, onsite or remote rules, start date, and work authorization.'] },
};
export const partName = (t, part) => t(...PARTS[part].name);

const whole = value => { const number = Number(value); return value !== '' && Number.isInteger(number) ? number : null; };
// What is in the boxes, as the formula's settings; null where a box does not hold a whole number in range.
export function formulaFrom(form) {
  const weights = Object.fromEntries(SCORE_PARTS.map(part => [part, whole(form.scoreWeights[part])]));
  const cap = whole(form.blockerCap);
  const adjust = whole(form.scoreAdjust);
  if (adjust === null || adjust < 0 || adjust > ADJUST_LIMIT) return null;
  if (SCORE_PARTS.some(part => weights[part] === null || weights[part] < 0 || weights[part] > WEIGHT_MAX)) return null;
  if (!SCORE_PARTS.some(part => weights[part] > 0) || cap === null || cap < 0 || cap > 100) return null;
  return { scoreWeights: weights, blockerCap: cap, scoreAdjust: adjust };
}
export const formulaForm = ai => ({ scoreWeights: weightsOf(ai?.scoreWeights), blockerCap: capOf(ai?.blockerCap), scoreAdjust: adjustMaxOf(ai?.scoreAdjust) });

const percent = share => `${shareShown(share)}%`;

// The formula as it is edited, in the AI scoring card: one weight per part with the share it gives, the cap, and
// how far the AI may move a total for a special statement in the posting.
// value: { scoreWeights, blockerCap, scoreAdjust } as typed (strings while a box is being edited); onChange gets the next one.
export function ScoreFormula({ value, onChange }) {
  const { t } = useI18n();
  const typed = formulaFrom(value);
  const weights = Object.fromEntries(SCORE_PARTS.map(part => [part, Math.max(0, whole(value.scoreWeights[part]) ?? 0)]));
  const sum = SCORE_PARTS.reduce((all, part) => all + weights[part], 0);
  const share = sum ? shares(weights) : Object.fromEntries(SCORE_PARTS.map(part => [part, 0]));
  const isDefault = SCORE_PARTS.every(part => weights[part] === DEFAULT_WEIGHTS[part]) && whole(value.blockerCap) === DEFAULT_BLOCKER_CAP && whole(value.scoreAdjust) === DEFAULT_ADJUST_MAX;
  const leeway = Math.max(0, whole(value.scoreAdjust) ?? 0);
  // The line shows what each part comes to once the weights are shared out: change one box, and every coefficient
  // in it moves with the shares beside the boxes. A part weighted 0 does not count, and is not in the line.
  const counted = SCORE_PARTS.filter(part => weights[part] > 0);
  const setWeight = (part, next) => onChange({ ...value, scoreWeights: { ...value.scoreWeights, [part]: next } });
  return (
    <div className="score-formula">
      <h3 className="choice-title">{t('评分公式', 'Score formula')}
        <Tip>{t('AI 给每个分项打 0 到 100 分，Dayjob 按这里的权重加权平均算出总分。权重不必加起来等于 100：上面的公式和每项右边的百分比，是这一项按权重分摊后实际占的比例，改一个框，其余各项跟着变。权重填 0 的分项，以及岗位没有提到的分项，都不计入，它的份额由其余分项按各自的权重分摊。公式只是参考：岗位描述里有特殊说明时，AI 可以在下面允许的范围内加减分。改动保存后，已有的分数按新公式重新计算，不会再调用 AI；没有分项的旧分数保持原样。',
          'The AI rates each part from 0 to 100, and Dayjob works the total out as the weighted mean with these weights. The weights need not add up to 100: the formula above and the percentage beside each box show what the part comes to once the weights are shared out, and changing one box moves all of them. A part weighted 0, like a part the posting says nothing about, is left out, and the others share what it had in proportion to their own weights. The formula is a reference: when the posting says something special, the AI may add or take away points within the range allowed below. After a change is saved, the scores you have are worked out again by the new formula with no AI call; older scores that have no parts stay as they are.')}</Tip>
      </h3>
      <p className="formula-line" aria-label={t('总分的算法', 'How the total is worked out')}>
        <span>{t('总分', 'Total')} = </span>
        {counted.length ? counted.map((part, index) => <span key={part}>{index ? ' + ' : ''}<b>{percent(share[part])}</b> × {partName(t, part)}</span>) : <span>?</span>}
        {leeway ? <span> ± {t('AI 调整', 'AI adjustment')}</span> : null}
      </p>
      <div className="formula-rows">
        {SCORE_PARTS.map(part => (
          <label key={part} className="formula-row">
            <span className="formula-name">{partName(t, part)}<Tip>{t(...PARTS[part].means)}</Tip></span>
            <input type="number" min={0} max={WEIGHT_MAX} step={1} inputMode="numeric" value={value.scoreWeights[part]} onChange={event => setWeight(part, event.target.value)}
              aria-label={t(`${partName(t, part)}的权重`, `Weight of ${partName(t, part)}`)} />
            <span className="formula-bar" aria-hidden="true"><i style={{ width: `${share[part]}%` }} /></span>
            <span className="formula-share">{percent(share[part])}</span>
          </label>
        ))}
      </div>
      <label className="formula-cap">
        <TriangleAlert size={15} />
        <span>{t('硬性条件不满足时，总分不超过', 'With a hard requirement unmet, the total is no more than')}</span>
        <input type="number" min={0} max={100} step={1} inputMode="numeric" value={value.blockerCap} onChange={event => onChange({ ...value, blockerCap: event.target.value })}
          aria-label={t('硬性条件不满足时的总分上限', 'Score cap with a hard requirement unmet')} />
        <Tip>{t('只有岗位明确要求、简历又明确显示无法满足的身份或许可、必要执照、学位层次或明显超出当前阶段的职级才触发上限。简历没写的情况不触发上限。填 100 等于不设上限。',
          'The job must require it and your resume must show you cannot meet it. This covers citizenship, authorization, clearance, essential licences, degree level and clearly out-of-reach seniority. Missing information never triggers the cap. Set 100 for no cap.')}</Tip>
      </label>
      <label className="formula-cap formula-adjust">
        <Scale size={15} />
        <span>{t('岗位描述有特殊说明时，AI 最多加减', 'For a special statement in the posting, the AI may add or take away up to')}</span>
        <input type="number" min={0} max={ADJUST_LIMIT} step={1} inputMode="numeric" value={value.scoreAdjust} onChange={event => onChange({ ...value, scoreAdjust: event.target.value })}
          aria-label={t('AI 可以调整的分数', 'Points the AI may adjust by')} />
        <span className="formula-unit">{t('分', 'points')}</span>
        <Tip>{t('公式只是参考。岗位描述里写了权重体现不出来的内容时，例如点明最看重哪一项、写了优先条件或加分项、或者是轮岗、可转行这类特别的岗位，AI 会在公式算出的分数上加减，并写明依据的是哪句话；没有这样的说明就不调整。填 0 表示完全按公式。硬性条件的上限仍然有效。',
          'The formula is a reference. When the posting says something the weights cannot show (which requirement matters most, a stated preference or bonus, an unusual kind of role such as a rotation programme or one open to career changers), the AI adds or takes away points from what the formula gives and names the statement it rests on; without one it changes nothing. 0 keeps to the formula. The cap for a hard requirement still holds.')}</Tip>
      </label>
      <p className="formula-bands">{t('85 分起高度匹配，65 分起匹配，40 分起有差距，40 分以下不太匹配。', '85 and up is a strong match, 65 a good match, 40 a stretch, and below 40 a weak match.')}</p>
      {typed ? null : <p className="notice error">{t(`每个权重填 0 到 ${WEIGHT_MAX} 的整数，至少一项大于 0；上限填 0 到 100 的整数；AI 调整填 0 到 ${ADJUST_LIMIT} 的整数。`, `Each weight is a whole number from 0 to ${WEIGHT_MAX}, with at least one above 0; the cap is a whole number from 0 to 100; the AI adjustment is a whole number from 0 to ${ADJUST_LIMIT}.`)}</p>}
      {isDefault ? null : (
        <button type="button" className="link formula-reset" onClick={() => onChange({ scoreWeights: { ...DEFAULT_WEIGHTS }, blockerCap: DEFAULT_BLOCKER_CAP, scoreAdjust: DEFAULT_ADJUST_MAX })}>
          <RotateCcw size={13} />{t('恢复默认权重', 'Restore the default weights')}
        </button>
      )}
    </div>
  );
}

// One score's parts, on the job's page: what the AI gave each part and the share it has in this total.
// score: a kept score with parts (older ones have none, and show nothing here); formula: ai settings.
export function ScoreParts({ score, ai }) {
  const { t } = useI18n();
  if (!score?.parts) return null;
  const weights = weightsOf(ai?.scoreWeights);
  const cap = capOf(ai?.blockerCap);
  const share = shares(weights, score.parts);
  // What the formula gives on its own, what the AI moved it by (within the range allowed now), and what that comes
  // to before the cap, so that an adjusted or capped total can be told from a plain one.
  const mean = totalScore(score.parts, { weights });
  const moved = adjustWithin(score.adjust, adjustMaxOf(ai?.scoreAdjust));
  const uncapped = Math.max(0, Math.min(100, mean + moved));
  return (
    <div className="score-parts">
      <h4>{t('分项', 'Parts')}<Tip>{t('总分是各分项按权重的加权平均。右边的百分比是这一项在这个总分里占的权重；岗位没有提到的分项不计入。权重在“设置 → AI → 打分”的评分公式里改。',
        'The total is the weighted mean of the parts. The percentage on the right is the weight this part has in this total; a part the posting says nothing about is left out. Change the weights under Settings → AI → Scoring, Score formula.')}</Tip></h4>
      <ul>
        {SCORE_PARTS.map(part => {
          const rated = score.parts[part];
          return (
            <li key={part} className={rated === null ? 'unrated' : ''}>
              <span className="part-name">{partName(t, part)}<Tip>{t(...PARTS[part].means)}</Tip></span>
              <span className="part-bar" aria-hidden="true">{rated === null ? null : <i style={{ width: `${rated}%` }} />}</span>
              <span className="part-value">{rated === null ? t('未提及', 'Not stated') : rated}</span>
              <span className="part-share">{rated === null ? '' : `× ${percent(share[part])}`}</span>
            </li>
          );
        })}
      </ul>
      {moved ? <p className="part-adjust"><Scale size={14} /><span>{t(`公式算出 ${mean} 分，AI ${moved > 0 ? '加' : '减'} ${Math.abs(moved)} 分：`, `The formula gives ${mean}; the AI ${moved > 0 ? 'adds' : 'takes away'} ${Math.abs(moved)}: `)}{score.adjustReason}</span></p> : null}
      {score.blocker ? <p className="part-blocker"><TriangleAlert size={14} />{uncapped > cap ? t(`有硬性条件不满足：算出来是 ${uncapped} 分，总分按上限记 ${cap} 分。`, `A hard requirement is unmet: the score comes to ${uncapped}, and the total is held at the cap of ${cap}.`)
        : t(`有硬性条件不满足（总分上限 ${cap}）。`, `A hard requirement is unmet (the total is capped at ${cap}).`)}</p> : null}
    </div>
  );
}
