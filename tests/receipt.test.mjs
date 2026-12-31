import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import autofill from '../desktop/autofill.cjs';
import guard from '../desktop/application-guard.cjs';
import reader from '../desktop/receipt.cjs';

const cases = {
  strong: [
    'We have received your application.',
    'We have received your application and will contact you soon.',
    "We've received your application!",
    'Your application has been submitted.',
    'Your application has been successfully submitted.',
    'Your application was submitted.',
    'Your application was successfully submitted.',
    'Application submitted',
    'Application received',
    'Application sent.',
    'Your application has been sent.',
    'You have successfully applied to this job.',
    'Successfully applied!',
    '申请已提交。',
    '申请已收到！',
    '申请已发送',
    '您的申请已成功提交。',
    '我们已收到您的申请。',
    '投递成功！',
    '申请成功',
    '已成功投递',
    'Thank you for applying. We have received your application.',
    'Please keep this copy.\nYour application was submitted!',
    '如果需要帮助请联系我们。申请已提交。',
  ],
  weak: [
    'Thank you for applying.',
    'Thank you for applying to Juniper Kite!',
    'Thanks for your application.',
    'Thank you for your application.',
    "You've applied",
    'You’ve applied to this job.',
    'You have applied for Analyst.',
    'Application complete',
    'Your application is complete.',
    'Your application is complete. Please review and click Submit to send.',
    '感谢您的申请。',
    '感谢您的投递！',
    '感谢你的申请',
  ],
  '': [
    "Receive updates from companies you've applied to.",
    'Receive updates from companies.',
    'Jobs you’ve applied to',
    'Roles you have applied to',
    'Thank you for your interest.',
    'Thank you for your interest in applying.',
    'Once your application has been submitted, check your inbox.',
    'After your application is sent, we reply.',
    'When your application is received we will write.',
    'If you have applied for this job, sign in.',
    'Before your application is complete, review all answers.',
    'Wait until your application is submitted.',
    'Your application will be submitted.',
    'You will have successfully applied by then.',
    'Application to be sent.',
    'Your application was not submitted.',
    'Your application has not been received.',
    "We haven't received your application.",
    'You have not successfully applied.',
    'Please make sure your application is complete.',
    'Click here once you have applied.',
    'Have you successfully applied?',
    'Application submitted?',
    'Your application is complete? Please review and click Submit.',
    '你申请过的公司',
    '申请已提交之后，您会收到通知。',
    '如果申请已提交，可以关闭页面。',
    '当申请已提交时',
    '尚未申请成功',
    '申请尚未提交',
    '申请将被提交',
    '请确认申请已提交',
    '点击查看申请已提交的岗位',
    '申请已收到吗？',
    '投递成功？',
    '申请成功之后会收到邮件！请检查申请已提交。',
  ],
};
for (const [expected, lines] of Object.entries(cases)) for (const line of lines) {
  test(`receipt: ${expected || 'none'} — ${line}`, () => assert.equal(reader.strength(line), expected));
}

test('an advance needs a clear receipt, a send can end with thanks or a separate survey', () => {
  for (const label of ['Next', 'Continue', 'Save and continue', 'Review', 'Preview', 'Back', 'Save', '下一步', '继续', '保存', '预览', '核对']) {
    assert.ok(reader.advances(label), label);
  }
  for (const label of ['Submit', 'Submit application', 'Send application', '提交', '提交申请', '投递']) {
    assert.ok(!reader.advances(label), label);
  }
  for (const left of [{ step: true }, { form: true }]) {
    assert.equal(reader.accepts({ proof: 'weak', ...left }), false);
    assert.equal(reader.accepts({ proof: 'strong', ...left }), true);
    assert.equal(reader.accepts({ proof: 'strong', ...left }, '', true), false);
  }
  assert.equal(reader.accepts({ proof: 'weak' }, '', true), false);
  assert.equal(reader.accepts({ proof: 'strong' }, '', true), true);
  assert.equal(reader.accepts({ proof: 'weak' }), true);
  assert.equal(reader.accepts({ proof: 'weak' }, 'weak'), false);
  assert.equal(reader.accepts({ proof: 'strong' }, 'strong'), false);
  assert.equal(reader.accepts({ proof: 'strong' }, 'weak'), true);
});

test('an application frame and its host share the remaining steps and the strongest evidence', () => {
  const page = { proof: 'weak' };
  reader.merge(page, { step: true });
  assert.equal(reader.accepts(page), false);
  reader.merge(page, { proof: 'strong' });
  assert.equal(reader.accepts(page), true);
  assert.equal(reader.accepts(page, '', true), false);
});

test('a submit without a preceding click is classified by its submitter in the page and the guard', () => {
  const listeners = {};
  const document = {
    body: { childNodes: [] }, querySelectorAll: () => [],
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const context = vm.createContext({ document, location: new URL('https://juniper-kite.example.test/apply') });
  const watch = () => vm.runInContext(autofill.autofillScript('testWatch', 'watch'), context);
  watch();
  const page = { fields: [{}], actions: [{ ref: 'submit', submits: true }], browse: [] };
  for (const name of ['Next', 'Save and continue', 'Review', 'Preview', 'Back', 'Save', '核对', '继续', 'Submit application']) {
    listeners.submit({ submitter: { innerText: name } });
    const { sentAt, advancedAt } = watch();
    const sends = name === 'Submit application';
    assert.equal(Boolean(sentAt), sends, name);
    assert.equal(Boolean(advancedAt), !sends, name);
    assert.equal(guard.reviewAction(page, { name, ref: 'submit' }), sends ? 'send' : 'advance', name);
  }
  vm.runInContext(autofill.autofillScript('testWatch', 'watch', { forget: true }), context);
  listeners.submit({ submitter: { innerText: 'Apply externally' } });
  assert.equal(watch().sentAt, 0);
});
