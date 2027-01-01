// 等待处理: an application that waits for a step only the user can take. parked: { kind, since, tab, missing }
// (server/assistant/run-store.mjs). Its words are the same in the list, the conversation and the schedule's runs.
const STEPS = {
  human: ['完成人机验证', 'Complete the human check'],
  sso: ['登录学校或公司的账号', 'Sign in with your school or company account'],
  assessment: ['完成测评', 'Take the assessment'],
  payment: ['处理付款', 'Handle the payment'],
  missing: ['补上必填的答案', 'Answer the required questions'],
  signup: ['注册这个网站的账号', 'Create an account on this site'],
  reset: ['重设这个网站的密码', 'Reset your password on this site'],
  signin: ['登录这个网站', 'Sign in to this site'],
  mail: ['处理邮箱验证', 'Confirm your email'],
  terms: ['确认条款', 'Review the terms'],
};

export const isParked = run => run?.state === 'parked';
// ready: the user has continued it, and it waits for a place under today's number.
export const parkedText = (parked, t) => parked?.ready ? t('已准备好，等今天的名额', 'Ready, waiting for a place today') : t(...(STEPS[parked?.kind] || ['在网页上处理一步', 'Take a step on the page']));
// The questions of the form the profile has no answer to, as the page words them.
export const missingLabels = parked => [...new Set((parked?.missing || []).map(item => String(item?.label || '').trim()).filter(Boolean))];
