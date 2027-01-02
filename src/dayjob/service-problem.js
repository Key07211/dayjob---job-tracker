import { ASSISTANT_NAMES } from '../../server/jobs/scoring/models.mjs';
import { serverText } from './server-text.js';

const INSTALL = {
  'claude-cli': ['安装 Claude Code 并登录，或填写它的路径。', 'Install Claude Code and sign in, or fill in its path.'],
  'codex-cli': ['安装 Codex 并用 ChatGPT 登录，或填写它的路径。', 'Install Codex and sign in with ChatGPT, or fill in its path.'],
  'gemini-cli': ['安装 Gemini CLI 并登录。', 'Install Gemini CLI and sign in.'],
  'antigravity-cli': ['在 PowerShell 运行 irm https://antigravity.google/cli/install.ps1 | iex，再运行 agy login 登录。',
    'In PowerShell run irm https://antigravity.google/cli/install.ps1 | iex, then agy login to sign in.'],
};
export const LOGIN = { 'codex-cli': 'codex login', 'gemini-cli': 'gemini', 'antigravity-cli': 'agy login' };

// Why the chosen service cannot work now and what to do about it, in one line; '' while it can, or is still being looked at.
export function serviceProblem(id, state, t) {
  if (!state || state.available || state.unchecked) return '';
  const name = id === 'compatible-api' ? t('其他模型', 'Other models') : ASSISTANT_NAMES[id] || id;
  const install = INSTALL[id] ? t(...INSTALL[id]) : '';
  switch (state.reason) {
    case 'not-installed': return t(`没有找到 ${name}。${install}`, `${name} was not found. ${install}`);
    case 'cli-missing': return t(`已装 ${name} 桌面版，但 Dayjob 要用它的命令行。${install}`, `The ${name} app is installed, but Dayjob needs its command line. ${install}`);
    case 'signed-out': return LOGIN[id] ? t(`${name} 还没有登录。在终端运行 ${LOGIN[id]}。`, `${name} is not signed in. Run ${LOGIN[id]} in a terminal.`)
      : t(`${name} 需要重新登录。`, `Sign in to ${name} again.`);
    case 'update': return t(`${name} 版本太旧，用不了。到“设置 → AI → 账号与花费 → 命令行更新”更新。`, `This version of ${name} is too old. Update it under Settings → AI → Accounts & spending → Command line updates.`);
    case 'unsafe-tools': return t(`${name} 关不掉自带的工具，不能安全地交给它。请换一个服务。`, `${name} cannot turn off its own tools, so it is not safe to use here. Choose another service.`);
    case 'managed': return t(`${name} 由管理员管理，Dayjob 不能使用。请改用 API。`, `${name} is managed by an administrator, so Dayjob cannot use it. Use an API instead.`);
    case 'no-tool-calls': return t(`${name} 的这个模型不能调用 Dayjob 的功能，当不了助手。请换一个模型或服务。`, `This model from ${name} cannot call Dayjob's functions, so it cannot be the assistant. Choose another model or service.`);
    default: return serverText(state.detail) || t(`${name} 现在不可用。`, `${name} is not available now.`);
  }
}
