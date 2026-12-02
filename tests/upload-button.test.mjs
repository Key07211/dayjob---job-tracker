import test from 'node:test';
import assert from 'node:assert/strict';
import autofill from '../desktop/autofill.cjs';
import pageScript from '../desktop/browser-page.cjs';

const { pickUploader, safeFileName } = autofill;
const spot = (name, about = '', extra = {}) => ({ ref: 'e1', name, about, ...extra });

test('an upload button is told by its own words before the words around it', () => {
  const resume = spot('Browse for résumé', 'Upload your résumé* Drag and drop your résumé or Browse for résumé PDF or DOCX, up to 2 MB', { zone: 'e2' });
  const transcript = spot('Upload', 'Transcript (optional) Upload');
  const letter = spot('Attach', 'Cover letter Attach');
  assert.equal(pickUploader([letter, transcript, resume]), resume);
  assert.equal(pickUploader([letter, transcript, resume], 'transcript'), transcript);
  assert.equal(pickUploader([letter, transcript, resume], 'coverLetter'), letter);
  // The words around a button count when its own say only how to hand a file over, in any language.
  const plain = spot('上传', '简历 上传');
  assert.equal(pickUploader([plain, letter]), plain);
  const cv = spot('Choose file', 'Curriculum vitae (CV)');
  assert.equal(pickUploader([cv]), cv);
  // A drop box with no button is a place too.
  const zone = { ref: null, name: 'Drag and drop your resume here', about: 'Resume Drag and drop your resume here', zone: 'e9' };
  assert.equal(pickUploader([zone]), zone);
});

test('two upload buttons in one dialog each take their own file', () => {
  // A dialog that makes its file field only when a button is pressed: one button for the resume, one for the letter.
  const resume = spot('Upload resume', 'Resume* Select or upload a resume in DOC, DOCX, or PDF format that is less than 2MB Upload resume');
  const letter = spot('Upload cover letter', 'Cover letter Be sure to include an updated cover letter Upload cover letter');
  assert.equal(pickUploader([resume, letter], 'coverLetter'), letter);
  assert.equal(pickUploader([resume, letter]), resume);
  assert.equal(pickUploader([resume, letter], 'transcript'), null);
  assert.equal(pickUploader([resume], 'coverLetter'), null);
});

test('a button for something else is never taken for the resume', () => {
  assert.equal(pickUploader([spot('Upload photo')], 'resume', { loose: true }), null);
  assert.equal(pickUploader([spot('Upload', 'Cover letter Upload')], 'resume', { loose: true }), null);
  assert.equal(pickUploader([spot('Attach', 'Portfolio or writing sample')], 'resume', { loose: true }), null);
  assert.equal(pickUploader([spot('Upload', 'Unofficial transcript')]), null);
  // The button's own words win over a part of the form that names several files.
  const named = spot('Upload resume', 'Resume and cover letter');
  assert.equal(pickUploader([named, spot('Upload cover letter', 'Resume and cover letter')]), named);
});

test('a button that says nothing is the resume\'s only when asked for by name, and only when it is the one there is', () => {
  const bare = spot('Upload', 'Upload a file');
  assert.equal(pickUploader([bare]), null);
  assert.equal(pickUploader([bare], 'resume', { loose: true }), bare);
  assert.equal(pickUploader([bare, spot('Browse', 'Browse')], 'resume', { loose: true }), null);
  assert.equal(pickUploader([bare], 'transcript', { loose: true }), null);
  assert.equal(pickUploader([], 'resume', { loose: true }), null);
  assert.equal(pickUploader(null), null);
});

test('a kept file gets a name a folder of the computer can hold', () => {
  assert.equal(safeFileName('Jane Doe Resume.pdf'), 'Jane Doe Resume.pdf');
  assert.equal(safeFileName('Jane: Doe/Resume?.pdf'), 'Jane Doe Resume.pdf');
  assert.equal(safeFileName('..\\..\\evil.pdf'), 'evil.pdf');
  assert.equal(safeFileName('简历 2026.pdf'), '简历 2026.pdf');
  assert.equal(safeFileName('con.pdf', 'resume.pdf'), 'resume.pdf');
  assert.equal(safeFileName('', 'file-1'), 'file-1');
  assert.equal(safeFileName('...'), 'file');
  const long = safeFileName(`${'a'.repeat(300)}.pdf`);
  assert.ok(long.length <= 120 && long.endsWith('.pdf'));
});

test('the page script carries what finds upload buttons and drops a file', () => {
  for (const method of ['uploaders()', 'dropFile(', 'fileShown(']) assert.ok(pageScript.PAGE_SOURCE.includes(method), method);
});
