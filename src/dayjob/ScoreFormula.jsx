import { RotateCcw, TriangleAlert } from 'lucide-react';
import { DEFAULT_BLOCKER_CAP, DEFAULT_WEIGHTS, SCORE_PARTS, WEIGHT_MAX, capOf, shares, totalScore, weightsOf } from '../../server/jobs/scoring/formula.mjs';
import { useI18n } from '../i18n.jsx';
import { Tip } from './Tip.jsx';

// 评分公式. The parts of a fit score: what each is called, and what it rates (the tooltip).
const PARTS = {
  skills: { name: ['技能', 'Skills'], means: ['岗位要求的技能、工具和方法，简历里有多少。', 'How much of the required skills, tools and methods the resume shows.'] },
  experience: { name: ['经验', 'Experience'], means: ['岗位要求的经验年限和类型：做过类似的工作或项目吗。', 'The amount and kind of experience asked for: years, comparable work or projects.'] },
  level: { name: ['级别', 'Level'], means: ['岗位的级别（实习、应届、中级、高级、负责人）和你现在的位置是否对得上。', 'The seniority asked for (intern, new grad, mid, senior, lead) against where you stand.'] },
  domain: { name: ['领域', 'Domain'], means: ['岗位所在的行业或业务领域。', 'The industry or subject area the job works in.'] },
  education: { name: ['学历', 'Education'], means: ['要求的学位、专业、执照或证书。', 'The degree, field of study, licences or certificates asked for.'] },
  logistics: { name: ['地点与身份', 'Location & authorization'], means: ['工作地点、到岗或远程的要求、入职时间、工作许可。', 'Location, onsite or remote rules, start date, and work authorization.'] },
};
export const partName = (t, part) => t(...PARTS[part].name);

const whole = value => { const number = Number(value); return value !== '' && Number.isInteger(number) ? number : null; };
// What is in the boxes, as the formula's settings; null where a box does not hold a whole number in range.
export function formulaFrom(form) {
  const weights = Object.fromEntries(SCORE_PARTS.map(part => [part, whole(form.scoreWeights[part])]));
  const cap = whole(form.blockerCap);
  if (SCORE_PARTS.some(part => weights[part] === null || weights[part] < 0 || weights[part] > WEIGHT_MAX)) return null;
  if (!SCORE_PARTS.some(part => weights[part] > 0) || cap === null || cap < 0 || cap > 100) return null;
  return { scoreWeights: weights, blockerCap: cap };
}
export const formulaForm = ai => ({ scoreWeights: weightsOf(ai?.scoreWeights), blockerCap: capOf(ai?.blockerCap) });

const percent = share => `${Math.round(share)}%`;

// The formula as it is edited, in the AI scoring card: one weight per part with the share it gives, and the cap.
// value: { scoreWeights, blockerCap } as typed (strings while a box is being edited); onChange gets the next one.
export function ScoreFormula({ value, onChange }) {
  const { t } = useI18n();
  const typed = formulaFrom(value);
  const weights = Object.fromEntries(SCORE_PARTS.map(part => [part, Math.max(0, whole(value.scoreWeights[part]) ?? 0)]));
  const sum = SCORE_PARTS.reduce((all, part) => all + weights[part], 0);
  const share = sum ? shares(weights) : Object.fromEntries(SCORE_PARTS.map(part => [part, 0]));
  const isDefault = SCORE_PARTS.every(part => weights[part] === DEFAULT_WEIGHTS[part]) && whole(value.blockerCap) === DEFAULT_BLOCKER_CAP;
  const setWeight = (part, next) => onChange({ ...value, scoreWeights: { ...value.scoreWeights, [part]: next } });
  return (
    <div className="score-formula">
      <h3 className="choice-title">{t('评分公式', 'Score formula')}
        <Tip>{t('AI 给每个分项打 0 到 100 分，Dayjob 按这里的权重加权平均算出总分。岗位没有提到的分项不计入，它的权重由其余分项分摊。改动保存后，已有的分数按新公式重新计算，不会再调用 AI；没有分项的旧分数保持原样。',
          'The AI rates each part from 0 to 100, and Dayjob works the total out as the weighted mean with these weights. A part the posting says nothing about is left out, and the others share its weight. After a change is saved, the scores you have are worked out again by the new formula with no AI call; older scores that have no parts stay as they are.')}</Tip>
      </h3>
      <p className="formula-line" aria-label={t('总分的算法', 'How the total is worked out')}>
        <span>{t('总分', 'Total')} = (</span>
        {SCORE_PARTS.map((part, index) => <span key={part}>{index ? ' + ' : ''}<b>{weights[part]}</b> × {partName(t, part)}</span>)}
        <span>) ÷ <b>{sum}</b></span>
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
        <Tip>{t('硬性条件指岗位写明、而你明确达不到的要求，例如“必须是美国公民”“不提供签证担保”、必需的执照或学位。填 100 等于不设上限。',
          'A hard requirement is one the posting states and you clearly cannot meet, such as "US citizenship required", "no visa sponsorship", or a required licence or degree. 100 means no cap.')}</Tip>
      </label>
      <p className="formula-bands">{t('85 分起高度匹配，65 分起匹配，40 分起有差距，40 分以下不太匹配。', '85 and up is a strong match, 65 a good match, 40 a stretch, and below 40 a weak match.')}</p>
      {typed ? null : <p className="notice error">{t(`每个权重填 0 到 ${WEIGHT_MAX} 的整数，至少一项大于 0；上限填 0 到 100 的整数。`, `Each weight is a whole number from 0 to ${WEIGHT_MAX}, with at least one above 0; the cap is a whole number from 0 to 100.`)}</p>}
      {isDefault ? null : (
        <button type="button" className="link formula-reset" onClick={() => onChange({ scoreWeights: { ...DEFAULT_WEIGHTS }, blockerCap: DEFAULT_BLOCKER_CAP })}>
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
  // What the parts come to before the cap, so that a capped total can be told from a low one.
  const uncapped = totalScore(score.parts, { weights });
  return (
    <div className="score-parts">
      <h4>{t('分项', 'Parts')}<Tip>{t('总分是各分项按权重的加权平均。右边的百分比是这一项在这个总分里占的权重；岗位没有提到的分项不计入。权重在“简历与 AI”的评分公式里改。',
        'The total is the weighted mean of the parts. The percentage on the right is the weight this part has in this total; a part the posting says nothing about is left out. Change the weights under Resume & AI, Score formula.')}</Tip></h4>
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
      {score.blocker ? <p className="part-blocker"><TriangleAlert size={14} />{uncapped > cap ? t(`有硬性条件不满足：各分项加权是 ${uncapped} 分，总分按上限记 ${cap} 分。`, `A hard requirement is unmet: the parts come to ${uncapped}, and the total is held at the cap of ${cap}.`)
        : t(`有硬性条件不满足（总分上限 ${cap}）。`, `A hard requirement is unmet (the total is capped at ${cap}).`)}</p> : null}
    </div>
  );
}
