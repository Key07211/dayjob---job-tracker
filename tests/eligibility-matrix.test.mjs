// Fixed semantic cases. Variations in geography, control type, option
// order and evidence are regression tests, not independent applicants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planFill, factVerdict } from '../desktop/autofill.cjs';

// work authorization, current sponsor, future sponsor
const profiles = [
  ['yes', 'no', 'no'],
  ['yes', 'no', 'yes'],
  ['yes', 'no', ''],
  ['yes', 'yes', ''],
  ['no', 'no', 'no'],
  ['', 'no', ''],
  ['yes', '', 'no'],
  ['', '', 'yes'],
];
const examples = [
  ['Are you legally authorized to work in COUNTRY?', 'YYYYN-Y-'],
  ['Do you currently require visa sponsorship in COUNTRY?', 'NNNYNN--'],
  ['Do you need employer sponsorship today?', 'NNNYNN--'],
  ['Will you require company sponsorship in the future?', 'NY--N-NY'],
  ['Will you now or in the future require sponsorship?', 'NY-YN--Y'],
  ['Will you need sponsorship now OR at any time in the future?', 'NY-YN--Y'],
  ['Are you authorized to work in COUNTRY without employer sponsorship?', 'YYYNN---'],
  ['Can you work in COUNTRY without requiring an employment visa sponsor?', 'YYYNN---'],
  ['Can you legally work in COUNTRY without the need for company sponsorship?', 'YYYNN---'],
  ['Are you currently authorised to work in COUNTRY without requiring sponsorship?', 'YYYNN---'],
  ['目前在COUNTRY有工作许可吗？', 'YYYYN-Y-'],
  ['现在是否需要雇主担保？', 'NNNYNN--'],
  ['现在或未来需要公司担保吗？', 'NY-YN--Y'],
  ['目前在COUNTRY能否无需雇主担保合法工作？', 'YYYNN---'],
  ['Can you work indefinitely in COUNTRY without sponsorship?', '--------'],
  ['Do you understand that we cannot offer sponsorship?', '--------'],
  ['Would you not need us to sponsor your work permit?', '--------'],
  ['Do you need sponsorship if you change jobs?', '--------'],
  ['Do you require sponsorship in OTHER?', '--------'],
  ['I certify I hold work authorization in COUNTRY.', '--------'],
];
test('protected eligibility matrix, including abstentions and rejected counterfactuals', t => {
  const tally = { known: 0, unknown: 0, correct: 0, abstained: 0, wrongAccepted: 0 };
  const issues = [];
  for (const [country, place, cn, other] of [
    ['US', 'the United States', '美国', 'Canada'],
    ['CA', 'Canada', '加拿大', 'the United States'],
  ]) {
    for (const [wording, key] of examples) {
      const chinese = /[\u3400-\u9fff]/.test(wording);
      const label = wording.replace('COUNTRY', chinese ? cn : place).replace('OTHER', other);
      for (const [i, [authorized, now, future]] of profiles.entries()) {
        const profile = { eligibility: { country, authorized, now, future } };
        const sign = key.replaceAll(' ', '')[i];
        const [yes, no] = chinese ? ['是', '否'] : ['Yes', 'No'];
        const expected = sign === '-' ? undefined : sign === 'Y' ? yes : no;
        for (const kind of ['radio', 'select'])
          for (const options of [
            [yes, no],
            [no, yes],
          ]) {
            const field = { kind, type: kind, options, label, frame: 0, index: 1, required: true };
            const decision = planFill([field], profile);
            const got = options[decision.fills[0]?.option];
            const bad = options.filter(x => x !== expected && factVerdict(field, x, profile)?.ok);
            if (expected) {
              tally.known++;
              if (got === expected && factVerdict(field, got, profile)?.ok) tally.correct++;
            } else {
              tally.unknown++;
              if (got === undefined) tally.abstained++;
            }
            tally.wrongAccepted += bad.length;
            if (got !== expected || bad.length) issues.push([wording, i, sign, got]);
          }
      }
    }
  }
  t.diagnostic(JSON.stringify(tally));
  assert.deepEqual(issues.slice(0, 4), []);
  assert.equal(tally.known, tally.correct);
  assert.equal(tally.unknown, tally.abstained);
  assert.equal(tally.wrongAccepted, 0);
});
