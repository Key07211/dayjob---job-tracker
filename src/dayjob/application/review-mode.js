import { useEffect, useState } from 'react';
import { ASSISTANT_NAMES, modelInfo } from '../../../server/jobs/scoring/models.mjs';
import { desktopReview } from './control.js';

// 严格审核 is stored as 'smart', the name it had before.
export const modes = ['basic', 'smart'];
export function modeCopy(t) {
  return {
    basic: [t('基础审核', 'Basic review'), t('本地规则、资料校验、填写读回', 'Local rules, profile checks, and readback after filling'),
      t('不花钱', 'No cost')],
    smart: [t('严格审核', 'Strict review'), t('再由当前助手模型复核重要问题', 'Local checks plus one review of important questions by your current assistant model'),
      t('可用现有订阅', 'Can use your subscription')],
  };
}

export function wording(t) {
  return {
    title: t('审核模式', 'Review mode'), tier: t('性能挡位', 'Performance tier'),
    tip: t('切换挡位只改变本地处理方式。审核模式单独设置，切换任何一项都不会提交申请。', 'Tiers change local processing only. Choose review separately. Changing either setting never submits an application.'),
    recommended: t('推荐', 'Recommended'), model: t('审核模型', 'Review model'),
    limit: t('每次申请上限（美元）', 'Per application (USD)'), daily: t('每日上限（美元）', 'Daily limit (USD)'),
    fallback: t('复核不可用时继续使用本地校验。有疑问的答案留给你确认。投递审批保持不变。', 'If review is unavailable, local checks continue. You decide uncertain answers. Submission approvals stay in place.'),
    update: t('请更新命令行工具以使用无工具复核。仍可使用基础审核。', 'Update the CLI to enable tool-free review. Basic checks remain available.'),
    signIn: t('请先登录助手使用的服务。', 'Sign in to the service your assistant uses.'),
    organize: t('整理记忆', 'Organize saved notes'),
    notes: t('单独开启后，会将相关记忆发送给整理服务，可能产生 API 费用。新建议由你确认。', 'This separate opt-in sends relevant notes to the organizing service and may incur API charges. You confirm suggestions.'),
  };
}

// Which model answers, which one checks, and whether that needs a key or costs extra. 严格审核 always checks with the
// assistant's own service, so it never needs a key of its own.
export function combination(t, policy, assistant, channels = {}) {
  const copy = wording(t);
  const basic = policy.mode === 'basic';
  const api = assistant.service.endsWith('-api');
  const billing = api ? 'api' : channels[assistant.service]?.billing || 'unknown';
  const none = t('无需', 'Not needed');
  const answers = [ASSISTANT_NAMES[assistant.service], modelInfo(assistant.service, assistant.model)?.name || assistant.model].filter(Boolean).join(' · ');
  const reuse = api ? t('复用当前助手的 API', 'Reuses the assistant’s API')
    : billing === 'subscription' ? t('复用当前助手的订阅渠道', 'Reuses the assistant’s subscription channel')
      : t('复用当前助手的命令行工具', 'Reuses the assistant’s CLI');
  const cost = billing === 'subscription' ? none : billing !== 'api' ? t('取决于该工具的登录方式', 'Depends on how the tool is signed in')
    : api ? t('有，计入助手的 API Key', 'Yes, charged to the assistant’s API key')
    : t('有，计入工具使用的 API Key', 'Yes, charged to the CLI’s API key');
  return [
    [t('助手模型', 'Assistant model'), answers],
    [copy.model, basic ? t('不使用', 'Not used') : reuse],
    [t('额外 API Key', 'Extra API key'), none],
    [t('额外按量付费', 'Extra pay-as-you-go'), basic ? t('无', 'None') : cost],
  ];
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
  }, [active, api, data?.review.mode, data?.assistant?.service]);
  const policy = data?.review;
  if (!policy) return null;
  const assistant = data.assistant || { service: 'claude-cli', model: '' };
  const { service } = assistant;
  const channel = channels[service];
  return {
    policy, copy: wording(t), rows: modeCopy(t), working,
    summary: combination(t, policy, assistant, channels),
    // A command-line tool too old to check without its tools.
    update: channel?.update && !channel.available && service.endsWith('-cli') && service !== 'claude-cli' ? ASSISTANT_NAMES[service] : '',
    signedOut: channel?.signedOut,
    patch: patch => act({ type: 'policy', settings: { ...policy, ...patch } }),
  };
}
