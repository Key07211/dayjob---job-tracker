// 组件化表单: a form built of web components, whose two upload boxes read alike ("Choose a file or drop it
// here") and differ only by the part of the form each is in. One is the form's resume field; the other only reads a
// resume to fill the form in (预填框), and Dayjob never puts a file there. The page side (reading through shadow
// roots, choosing a suggestion with the keyboard) is in the smoke run: see shadowResume and the steps after it.
import { gateTest as test } from './engine-gates.mjs';
import assert from 'node:assert/strict';
import autofill from '../desktop/autofill.cjs';

const { pickFileField, pickUploader, prefillOnly } = autofill;

let next = 0;
const upload = (label, extra = {}) => ({ index: next++, frame: 0, label, section: '', name: '', id: '', hint: '', area: '', accept: '', multiple: false, filled: false, shown: true, ...extra });
const spot = (name, about = '', extra = {}) => ({ ref: `e${next++}`, name, about, ...extra });
const DROP = 'Choose a file or drop it here';
// The prefill box as the page reads once it can see out of the box's shadow root: its own words say only how, its
// code's names and the box around it say what it is for.
const prefill = (extra = {}) => upload(DROP, { hint: 'dropzone-input apply-with-resume-container', area: 'Easy Apply – Choose an option to autocomplete your application Apply With Indeed Choose a file or drop it here 10MB size limit', ...extra });

test('R1: of two upload boxes that read alike, the one under "Resume" takes the resume', () => {
  const underTitle = upload(DROP, { section: 'Resume' });
  assert.equal(pickFileField([upload(DROP), underTitle]), underTitle);
  // Named by the line over its box, once that line can be read from inside the box's shadow root.
  const named = upload('Resume');
  assert.equal(pickFileField([prefill(), named]), named);
  assert.equal(pickFileField([named, prefill()]), named);
  // The same with the section only: the prefill box's code names a resume, and still loses.
  const bySection = upload(DROP, { section: 'Resume', area: 'Resume Choose a file or drop it here 10MB size limit' });
  assert.equal(pickFileField([prefill(), bySection]), bySection);
});

test('R2: a box that reads a resume to fill the form in is never taken, for any file', () => {
  // Alone on the page: nothing is taken, for the resume or anything else.
  for (const want of ['resume', 'coverLetter', 'transcript']) assert.equal(pickFileField([prefill()], want), null, want);
  // Beside one box that says nothing of what it is for: that one is the form's only upload once the prefill box
  // is left out, so it takes the resume.
  const plain = upload('Upload file');
  assert.equal(pickFileField([prefill(), plain]), plain);
  assert.equal(pickFileField([plain, prefill()]), plain);
  assert.equal(pickFileField([prefill(), plain], 'coverLetter'), null);
  // Told by its words, by its code's names or by the box around it, in other wordings too.
  const ways = [
    { label: 'Apply with your resume' },
    { label: 'Upload your CV to autofill your application' },
    { hint: 'resume-prefill-upload' },
    { hint: 'applyWithResumeContainer' },
    { hint: 'easyApplyPrefillDropzone' },
    { area: 'Import your resume to save time. Choose a file' },
    { area: 'Let us parse your résumé: Choose a file or drop it here' },
    { area: 'Fill in the form with your resume' },
    { area: '用简历自动填写申请 选择文件' },
  ];
  for (const way of ways) {
    assert.equal(pickFileField([upload(DROP, way)]), null, JSON.stringify(way));
    const resume = upload('Resume/CV');
    assert.equal(pickFileField([upload(DROP, way), resume]), resume, JSON.stringify(way));
  }
  // Two plain boxes beside a prefill box are still two: no guessing.
  assert.equal(pickFileField([prefill(), upload('Upload file'), upload('Attach')]), null);
});

test('R2: an ordinary resume field is not taken for a prefill box', () => {
  const ordinary = [
    upload('Resume/CV', { area: 'Resume/CV * Attach Dropbox Google Drive Enter manually' }),
    upload('Attach', { section: 'Resume', hint: 'resume' }),
    upload(DROP, { area: 'Resume Choose a file or drop it here 10MB size limit' }),
    upload('Resume', { area: 'Autofill with Resume is on the previous page' }),
    // An application that is itself called Easy Apply: its dialog, its ids and test marks say so.
    upload('Upload resume', { id: 'jobs-document-upload-file-input-upload-resume-easyApplyFormElement-1' }),
    upload('Upload resume', { hint: 'easy-apply-resume-upload' }),
    upload('Resume', { area: 'Easy Apply Resume Upload resume DOC, DOCX, PDF (2 MB)' }),
    upload(DROP, { section: 'Resume', area: 'Easy Apply Resume Choose a file or drop it here' }),
    upload('Upload file', { hint: 'easy-apply-file' }),
    upload('Attach', { hint: 'easyApplyDropzone' }),
  ];
  for (const field of ordinary) assert.equal(pickFileField([field]), field, JSON.stringify(field));
  const letter = upload('Upload cover letter', { id: 'easyApplyFormElement-cover-letter' });
  assert.equal(pickFileField([upload('Upload resume', { id: 'easyApplyFormElement-resume' }), letter], 'coverLetter'), letter);
  // The box of the reported form is still left out: its words say it fills the form in, its mark says so too.
  assert.equal(pickFileField([prefill({ hint: '' })]), null);
  assert.equal(pickFileField([prefill({ area: 'Easy Apply Choose a file or drop it here' })]), null);
  assert.equal(pickFileField([prefill(), upload('Resume')]).label, 'Resume');
});

test('R2: a drop box or button that only fills the form in is not an upload place either', () => {
  const easy = spot('', 'Easy Apply – Choose an option to autocomplete your application Choose a file or drop it here', { ref: null, zone: 'e90' });
  const resume = spot('', 'Resume Choose a file or drop it here 10MB size limit', { ref: null, zone: 'e91' });
  assert.equal(pickUploader([easy, resume]), resume);
  assert.equal(pickUploader([resume, easy]), resume);
  assert.equal(pickUploader([easy], 'resume', { loose: true }), null);
  assert.equal(pickUploader([easy], 'coverLetter'), null);
  // Beside it, the page's only other place counts as its only one when asked for by name.
  const bare = spot('Upload', '');
  assert.equal(pickUploader([easy, bare], 'resume', { loose: true }), bare);
  // The upload buttons of an application that is itself called Easy Apply are upload places.
  const button = spot('Upload resume', 'Easy Apply Resume Be sure to include an updated resume Upload resume');
  assert.equal(pickUploader([button]), button);
  const letter = spot('Upload cover letter', 'Easy Apply Cover letter Upload cover letter');
  assert.equal(pickUploader([button, letter], 'coverLetter'), letter);
});

test('R2: when every file field only fills the form in, the page is said to be so', () => {
  assert.equal(prefillOnly([prefill()]), true);
  assert.equal(prefillOnly([prefill(), prefill({ hint: 'resume-prefill-upload', area: '' })]), true);
  assert.equal(prefillOnly([prefill(), upload('Upload file')]), false);
  assert.equal(prefillOnly([upload('Upload resume', { hint: 'easy-apply-resume-upload' })]), false);
  assert.equal(prefillOnly([]), false);
});

test('R3: Dayjob never presses Apply with LinkedIn or Apply With Indeed', () => {
  const others = [spot('Apply with LinkedIn'), spot('Apply With Indeed'), spot('Continue with Indeed'), spot('Import from LinkedIn'), spot('用领英申请')];
  for (const other of others) {
    assert.equal(pickUploader([other], 'resume', { loose: true }), null, other.name);
    assert.equal(pickUploader([other], 'coverLetter'), null, other.name);
  }
  // Even with a resume named around it.
  assert.equal(pickUploader([spot('Apply with LinkedIn', 'Apply with your LinkedIn profile instead of a resume')], 'resume', { loose: true }), null);
  // Beside them, the real place is taken.
  const zone = spot('', 'Resume Choose a file or drop it here', { ref: null, zone: 'e92' });
  assert.equal(pickUploader([...others, zone]), zone);
  assert.equal(pickUploader([...others, spot('Upload')], 'resume', { loose: true })?.name, 'Upload');
});
