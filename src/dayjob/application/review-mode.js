import { useEffect, useState } from 'react';
import { ASSISTANT_ENGINES, ASSISTANT_NAMES, ASSISTANT_PROVIDERS, modelInfo } from '../../../server/jobs/scoring/models.mjs';
import { desktopReview } from './control.js';

export const modes = ['basic', 'smart', 'independent'];
export function modeCopy(t) {
  return {
    basic: [t('基础审核', 'Basic review'), t('本地规则、资料校验、填写读回', 'Local rules, profile checks, and readback after filling'),
      t('额外 API 费用为零', 'No extra API cost')],
    smart: [t('智能审核（推荐）', 'Smart review (recommended)'), t('本地校验后，由当前助手模型复核重要问题', 'Local checks plus one review of important questions by your current assistant model'),
      t('可使用现有订阅额度', 'Can use your existing subscription allowance')],
    independent: [t('独立高级审核', 'Independent advanced review'), t('单独选择高级模型，在填写前后独立复核重要问题', 'Choose a separate model to check important questions before and after filling'),
      t('费用取决于所选服务', 'Cost depends on your chosen service')],
  };
}

export function wording(t) {
  return {
    title: t('审核模式', 'Review mode'), tier: t('性能档位', 'Performance tier'),
    combination: t('当前组合', 'Current combination'),
    tip: t('切换档位只改变本地处理方式。审核模式单独设置，切换任何一项都不会提交申请。', 'Tiers change local processing only. Choose review separately. Changing either setting never submits an application.'),
    basicNote: t('默认使用基础审核，不调用模型。', 'Basic review runs locally. Model checks are off by default.'),
    model: t('审核模型', 'Review model'), service: t('审核服务', 'Review service'),
    limit: t('每次申请上限（美元）', 'Per application (USD)'), daily: t('每日上限（美元）', 'Daily limit (USD)'),
    limits: t('上限只适用于按量付费的服务。', 'Limits apply only to metered services.'),
    fallback: t('复核不可用时继续使用本地校验。有疑问的答案留给你确认。投递审批保持不变。', 'If review is unavailable, local checks continue. You decide uncertain answers. Submission approvals stay in place.'),
    update: t('请更新命令行工具以使用无工具复核。仍可使用基础审核。', 'Update the CLI to enable tool-free review. Basic checks remain available.'),
    signIn: t('请先登录所选服务。', 'Sign in to the selected service.'),
    organize: t('整理记忆', 'Organize saved notes'),
    notes: t('单独开启后，会将相关记忆发送给整理服务，可能产生 API 费用。新建议由你确认。', 'This separate opt-in sends relevant notes to the organizing service and may incur API charges. You confirm suggestions.'),
    defaultModel: t('服务默认模型', 'Service default'),
    tierNote: t('审核模式与档位分开设置。默认使用本地基础审核，不调用模型。切换档位不会提交申请。',
      'Model review is optional and off by default. Basic review runs locally. Switching tiers never submits an application.'),
  };
}

export function combination(t, tier, policy, assistant, channels = {}) {
  const copy = wording(t);
  const smart = policy.mode === 'smart';
  const basic = policy.mode === 'basic';
  const reviewer = smart ? assistant : policy;
  const api = reviewer.service.endsWith('-api');
  const billing = api ? 'api' : channels[reviewer.service]?.billing || 'unknown';
  const unknown = t('取决于该工具的登录方式', 'Depends on how the tool is signed in');
  const none = t('无需', 'Not needed');
  const describe = ({ service, model }) => [ASSISTANT_NAMES[service], modelInfo(service, model)?.name || model].filter(Boolean).join(' · ');
  const reuse = api ? t('复用当前助手的 API', 'Reuses the assistant’s API')
    : billing === 'subscription' ? t('复用当前助手的订阅渠道', 'Reuses the assistant’s subscription channel')
      : t('复用当前助手的命令行工具', 'Reuses the assistant’s CLI');
  const key = api && !smart && assistant.service !== reviewer.service ? t('需要所选服务的密钥', 'Key for the chosen service') : none;
  const cost = billing === 'subscription' ? none : billing !== 'api' ? unknown
    : !api ? t('有，计入工具使用的 API Key', 'Yes, charged to the CLI’s API key')
    : smart || assistant.service === reviewer.service ? t('有，计入助手的 API Key', 'Yes, charged to the assistant’s API key')
    : t('有，计入所选服务的 API Key', 'Yes, charged to the chosen service’s API key');
  return [
    [copy.tier, { low: 'Low', ultra: 'Ultra', persistent: 'Persistent' }[tier]],
    [copy.title, smart ? t('智能审核', 'Smart review') : modeCopy(t)[policy.mode][0]],
    [t('助手模型', 'Assistant model'), describe(assistant)],
    [copy.model, basic ? t('不使用', 'Not used') : smart ? reuse : describe(reviewer)],
    [t('额外 API Key', 'Extra API key'), basic ? none : key],
    [t('额外按量付费', 'Extra pay-as-you-go'), basic ? t('无', 'None') : cost],
  ];
}

export function changePolicy(policy, patch) {
  const next = { ...policy, ...patch };
  if (next.service !== policy.service) next.model = '';
  return next;
}

export function useReviewMode(state, active, t) {
  const [channels, setChannels] = useState({});
  const api = desktopReview();
  const { data, working, act } = state;
  useEffect(() => {
    if (!active || !api) return;
    let live = true;
    api({ type: 'channels' }).then(result => { if (live && result) setChannels(result); }, () => {});
    return () => { live = false; };
  }, [active, api, data?.review.mode, data?.review.service, data?.assistant?.service]);
  const policy = data?.review;
  if (!policy) return null;
  const assistant = data.assistant || { service: 'claude-cli', model: '' };
  const chosen = policy.mode === 'smart' ? assistant.service : policy.service;
  const services = ASSISTANT_ENGINES.map(service => ({
    service, name: ASSISTANT_NAMES[service], disabled: ['codex-cli', 'gemini-cli'].includes(service) && !channels[service]?.available,
  }));
  const models = ASSISTANT_PROVIDERS[policy.service].models;
  const custom = policy.service === 'compatible-api' ? data.compatibleModel : '';
  return {
    policy, services, models, custom, copy: wording(t), rows: modeCopy(t), working,
    summary: combination(t, data.local?.selected || 'ultra', policy, assistant, channels),
    update: services.filter(s => s.disabled && channels[s.service]?.update &&
      (policy.mode === 'independent' || chosen === s.service)).map(s => s.name),
    signedOut: channels[chosen]?.signedOut,
    patch: patch => act({ type: 'policy', settings: changePolicy(policy, patch) }),
  };
}
