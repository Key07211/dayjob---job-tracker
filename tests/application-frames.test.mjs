import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationEmbed, embeddedIn } from '../desktop/application-frames.cjs';
import { localBatch, planPage, profileOffer, profileReceipt, resolveProfile } from '../server/assistant/local-fill.mjs';

test('only HTTPS job and application pages can be addressed as embedded forms', () => {
  for (const url of [
    'https://job-boards.greenhouse.io/embed/job_app?for=example',
    'https://careers-example.icims.com/jobs/1357/apply',
    'https://jobs.jobvite.com/example/job/123',
    'https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/abc',
    'https://ats.rippling.com/example/jobs/role/apply',
    'https://example.wd1.myworkdayjobs.com/Example/job/City/Job_123/apply',
    'https://example.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/example/job/123',
    'https://career4.successfactors.com/career?company=Example&career_job_req_id=1923',
    'https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?jobId=213',
  ])
    assert.equal(applicationEmbed(url), true, url);
  for (const url of [
    'http://job-boards.greenhouse.io/embed/job_app',
    'https://job-boards.greenhouse.io.other.example/embed/job_app',
    'https://career4.successfactors.com/career?company=Example',
    'https://other.example/anything',
    'https://example.icims.com/jobs/1/login',
    'https://example.icims.com/jobs/1/sso/callback',
    'https://example.icims.com/jobs/1/payment',
    'https://accounts.google.com/signin',
    'https://foo.oraclecloud.com/account/login',
    'https://job-boards.greenhouse.io/embed/job_application_other',
    'https://job-boards.greenhouse.io:4000/embed/job_app',
    'https://example@job-boards.greenhouse.io/embed/job_app',
    'about:blank',
    'https://jobs.jobvite.com/example/reset-password',
    'https://example.icims.com/jobs/123/captcha',
  ])
    assert.equal(applicationEmbed(url), false, url);
});

test('supported application hosts require a posting or application path', () => {
  for (const [host, paths] of [
    ['example.bamboohr.com', ['/careers/123', '/careers/123/apply']],
    ['apply.workable.com', ['/j/ABC1234567/apply/', '/example/j/ABC1234567/']],
    ['example.breezy.hr', ['/p/1234abcd5678', '/p/1234abcd5678-example/apply']],
    ['example.applytojob.com', ['/apply/Abc1234567', '/apply/Abc1234567/Example']],
    ['example.recruitee.com', ['/o/example', '/o/example/c/new']],
    ['example.teamtailor.com', ['/jobs/123-example', '/jobs/123-example/applications/new?iframe=true']],
    ['recruiting.paylocity.com', ['/Recruiting/Jobs/Details/123', '/recruiting/jobs/apply/123/Example', '/Recruiting/Jobs/Details/123/Example/Role']],
  ]) {
    for (const path of paths) {
      assert.ok(applicationEmbed('https://' + host + path), host + path);
      assert.equal(applicationEmbed('https://' + host + '.example.invalid' + path), false);
      assert.equal(applicationEmbed('http://' + host + path), false);
      assert.equal(applicationEmbed('https://' + host + path.split('?')[0] + '/login'), false);
    }
    assert.equal(applicationEmbed('https://' + host + '/settings'), false);
  }
  for (const url of [
    'https://example.bamboohr.com/careers/list',
    'https://apply.workable.com/example/j/',
    'https://example.breezy.hr/p/',
    'https://example.applytojob.com/apply/jobs/',
    'https://example.recruitee.com/o/example/settings',
    'https://example.teamtailor.com/jobs/other',
    'https://recruiting.paylocity.com/Recruiting/Jobs/All/123',
  ]) assert.equal(applicationEmbed(url), false, url);
});

test('sibling frames share a registrable domain, never just a public or private suffix', () => {
  const allowed = (origin, url) => {
    const main = { origin };
    return embeddedIn(main, { parent: main, origin: new URL(url).origin, url });
  };
  assert.ok(allowed('https://a.example.com', 'https://b.example.com/application'));
  assert.ok(allowed('https://example.co.uk', 'https://forms.example.co.uk/role'));
  assert.equal(allowed('https://example.co.uk', 'https://other.co.uk/role'), false);
  assert.equal(allowed('https://example.uk.com', 'https://other.uk.com/role'), false);
  assert.equal(allowed('https://127.0.0.1', 'https://127.0.0.2/role'), false);
  for (const url of [
    'http://b.example.com/role',
    'https://b.example.com:444/role',
    'https://example@b.example.com/role',
    'https://b.example.com.other.invalid/role',
    'https://b.example.com/sign-in',
    'https://b.example.com/role/payment',
    'https://b.example.com/role/%6cogin',
    'https://b.example.com/oauth/callback',
  ]) assert.equal(allowed('https://a.example.com', url), false, url);
});

test('same-origin wrappers are allowed but an unrelated or detached parent is not', () => {
  const main = { origin: 'https://company.example' };
  const parent = { parent: main, origin: main.origin };
  const child = { origin: 'https://careers-example.icims.com', url: 'https://careers-example.icims.com/jobs/123/apply', parent };
  assert.ok(embeddedIn(main, child));
  parent.origin = 'https://advertising.example';
  assert.equal(embeddedIn(main, child), false);
  parent.origin = main.origin;
  parent.detached = true;
  assert.equal(embeddedIn(main, child), false);
});

test('an ambiguous, stale, non-field or file plan cannot take the local batch path', () => {
  const field = { ref: 'e11', name: 'Email', role: 'textbox' };
  const reading = item => planPage({ page: { id: 'tab-1', url: 'https://careers.example/form' }, elements: [item] });
  const target = { ref: field.ref, label: field.name, value: 'test@example.invalid' };
  const plan = { fields: [target] };
  const known = reading(field);
  assert.equal(localBatch(plan, known, 40).answers.length, 1);
  for (const changed of [
    { resume: true },
    { transcript: true },
    { fields: [target, target] },
    { fields: [{ ...target, label: 'First name' }] },
    { fields: [{ ...target, ref: 'e2' }] },
  ]) {
    assert.equal(localBatch({ ...plan, ...changed }, known, 40), null);
  }
  for (const changed of [{ disabled: true }, { trap: true }, { type: 'password' }, { role: 'button' }, { value: 'Edited' }]) {
    assert.equal(localBatch(plan, reading({ ...field, ...changed }), 40), null);
  }
  assert.equal(localBatch(plan, null, 40), null);
  assert.equal(localBatch(plan, known, 0), null);
});

test('profile selections are single-use and cannot mix other actions or cross form readings', () => {
  const profile = { firstName: 'Pat', lastName: 'Example', email: 'pat@example.invalid', phone: '+1 416 555 0111' };
  const elements = ['First name', 'Last name', 'Email', 'Phone', 'Signature', 'Date of birth'].map((name, i) => ({
    ref: 'e' + (i + 1),
    name,
    role: 'textbox',
  }));
  const page = { id: 'tab-2', url: 'https://jobs.example/apply' };
  const reading = planPage({ page, elements });
  const offer = profileOffer(reading, elements, profile);
  assert.deepEqual(offer.refs, { e1: 'firstName', e2: 'lastName', e3: 'email', e4: 'phone' });
  const choice = { profile: offer.id, profileRefs: ['e1'] };
  for (const change of [
    { profile: '9999' },
    { profileRefs: ['e5'] },
    { profileRefs: ['e2', 'e2'] },
    { profileRefs: ['e4', 'e3', 'e1'] },
    { next: { text: 'Continue' } },
    { resume: true },
    { fields: [] },
  ]) {
    assert.equal(resolveProfile({ ...choice, ...change }, reading, profile, 2), null);
  }
  const other = planPage({ page, elements });
  profileOffer(other, elements, profile);
  assert.equal(resolveProfile(choice, other, profile, 40), null);
  assert.equal(resolveProfile(choice, reading, { ...profile, firstName: '' }, 40), null);
  assert.deepEqual(resolveProfile(choice, reading, profile, 40).fields, [{ ref: 'e1', label: 'First name', value: 'Pat' }]);
  assert.equal(resolveProfile(choice, reading, profile, 40), null, 'reject repeats even before the browser replies');
  assert.equal(profileOffer(reading, [...elements, { name: 'Login', type: 'password' }], profile), null);
  assert.equal(profileOffer(reading, [...elements, { ...elements[2], ref: 'e7' }], profile), null);
  const dial = profileOffer(reading, [...elements, { name: 'Country code', role: 'combobox' }], profile);
  assert.ok(!dial.refs.e4);
  const reset = planPage({ page: { ...page, url: 'https://jobs.example/reset/password' }, elements });
  assert.equal(profileOffer(reset, elements, profile), null);
});

test('an application cannot borrow an email from the host page or a sibling form', () => {
  const page = { id: 'tab-3', url: 'https://careers.example/apply' };
  const profile = { firstName: 'Pat', lastName: 'Sample', email: 'pat@example.invalid' };
  const elements = ['First name', 'Last name', 'Email'].map((name, i) => ({ ref: 'e' + (i + 1), role: 'textbox', name }));
  for (const owners of [
    { e1: 'e001-form1', e2: 'e001-form1', e3: 'e-form1' },
    { e1: 'e-form1', e2: 'e-form1', e3: 'e-form2' },
  ]) {
    assert.equal(profileOffer(planPage({ page, elements, formOwners: owners }), elements, profile), null);
  }
  const withNewsletter = [...elements, { ref: 'e4', role: 'textbox', name: 'Email' }];
  const reading = planPage({ page, elements: withNewsletter, formOwners: { e1: 'a', e2: 'a', e3: 'a', e4: 'b' } });
  assert.deepEqual(profileOffer(reading, withNewsletter, profile).refs, { e1: 'firstName', e2: 'lastName', e3: 'email' });
});

test('a new frame or changed page always gets full outstanding labels, even for reused refs', () => {
  const page = { id: 'apply', url: 'https://company.example/job', formVersion: 4 };
  const reading = { page, required: new Map([['e10', 'Country']]) };
  const result = { check: '1 of 1 match', requiredEmpty: [{ ref: 'e10', label: 'Country' }] };
  assert.deepEqual(profileReceipt(result, reading, page), { check: result.check, requiredEmptyRefs: ['e10'] });
  for (const change of [{ id: 'other' }, { url: page.url + '/next' }, { formVersion: 5 }]) {
    assert.deepEqual(profileReceipt(result, reading, { ...page, ...change }), result);
  }
  assert.deepEqual(profileReceipt(result, reading, null), result);
  assert.equal(result.requiredEmpty.length, 1);
});
