import assert from 'node:assert/strict';
import test from 'node:test';
import reader from '../desktop/receipt.cjs';

const cases = {
  strong: [
    '您已成功提交申请',
    '您已成功提交了申请',
    '申请提交成功',
    '您的申请提交成功，请等待通知',
    'Great! We got your application.',
    'Your application has been submitted successfully.',
    'Your application has been submitted and we will be in touch.',
    "We've received your application and will be in touch if there's a match.",
    'We have received your application, and if your background fits we will contact you.',
    'Your application to Example Co has been submitted.',
    'Your application to Example, Inc. has been submitted.',
    'Your application for Data Analyst was received.',
    'Your application has now been received.',
    'Please note that your application has been submitted.',
    'Your application has been submitted, please check your email.',
    'Your application has been successfully submitted for Data Analyst, but you may still withdraw it.',
    '您的申请已提交，请留意邮箱。',
    '申请已提交，我们将尽快与您联系。',
    '投递成功，请耐心等待',
    'Your application with Example Co has just been received.',
    'Your application at Example Co was already submitted.',
    'We have just received your application.',
    '请注意，您的申请已提交。',
    'Your application was submitted, if necessary keep this email.',
    'Check if ready. Your application was received.',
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
    'Thank you for submitting your application.',
    'Thank you for submitting your application to Example Co.',
    'Thank you for completing your application.',
    'Thank you for your recent application.',
    'Thank you, Sam, for applying.',
    'Thanks for applying to Example Co, we will be in touch if there is a fit!',
    'You have already applied for this job.',
    'We appreciate your application.',
    '感谢您的申请，如果合适我们会联系您。',
    'You have just applied for this job.',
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
    'To get your application submitted, click Next',
    'Error: application submitted too many times',
    '申请提交失败',
    '提交成功后会显示申请提交成功',
    'Once your application has been submitted, you cannot edit it.',
    'Once you are done, your application is submitted.',
    'You will receive an email when your application has been submitted.',
    'Your application has not been submitted.',
    'We have not received your application.',
    'After we have received your application we will email you.',
    'Click Submit to have your application sent.',
    'Applications received after May 1 are not considered.',
    'Your application is submitted only after you click Submit.',
    'Has your application been submitted?',
    'Thank you for starting your application.',
    '提交后，您将看到申请已提交的提示',
    '如果申请已提交，请勿重复',
    'Get notified about your application received status',
    'Your application for Analyst, if approved, has been submitted.',
    'Your application to Example Co has not been sent.',
    'Your application for Analyst will be submitted.',
    'Your application was received when you signed in.',
    'Application submitted once you confirm.',
    'Application submitted after verification.',
    'Application sent if eligible.',
    'Application submitted until midnight.',
    'Application submitted unless cancelled.',
    'Application sent before review.',
    'Application received notification',
    'Your application has been submitted, right?',
    '申请已提交的通知',
    '申请已提交后不能修改。',
    '提交后，您将看到申请已提交',
    'Once you finish, e.g. your application is submitted.',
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
  for (const label of ['Next', 'Next step', 'Next page', 'Continue', 'Save and continue', 'Confirm and continue', 'Review',
    '下一步', '下一页', '继续', '保存并继续', '确认并继续', '核对']) {
    assert.ok(reader.forward(label) && !reader.aside(label), label);
  }
  for (const label of ['Back', 'Save', 'Preview', '返回', '保存', '预览']) {
    assert.ok(reader.aside(label) && !reader.forward(label), label);
  }
  for (const label of ['Submit', 'Submit application', 'Send application', '提交', '提交申请', '投递']) {
    assert.ok(!reader.forward(label) && !reader.aside(label), label);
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
