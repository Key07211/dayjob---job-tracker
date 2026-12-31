import { useEffect, useRef, useState } from 'react';
import { Link2, RefreshCw } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { ASSISTANT_PROVIDERS } from '../../../server/jobs/scoring/models.mjs';
import { Tip } from '../Tip.jsx';
import { pop, shake } from '../groove/fx.js';
import { cue } from '../groove/sound.js';
import { serverText } from '../server-text.js';
import { Cables } from './art.jsx';
import { ActionRow, Group, Lamp, Row } from './controls.jsx';

// 连接 <助手>: lets the agent of the service in use reach Dayjob over MCP.
const desktop = typeof window !== 'undefined' ? window.dayjobDesktop : undefined;
const bridge = where => `node <${where}>/integrations/mcp-server.mjs`;
const ORIGIN = 'DAYJOB_URL=http://127.0.0.1:4318';
const AGENTS = {
  claude: { name: 'Claude', clients: ['Claude Code', 'Claude Desktop'], files: ['Claude Code 的 ~/.claude.json 和 Claude Desktop 的配置文件', 'Claude Code\'s ~/.claude.json and Claude Desktop\'s config file'],
    command: where => `claude mcp add dayjob -s user -e ${ORIGIN} -- ${bridge(where)}` },
  codex: { name: 'Codex', clients: ['Codex'], files: ['Codex 的 ~/.codex/config.toml', 'Codex\'s ~/.codex/config.toml'],
    command: where => `codex mcp add dayjob --env ${ORIGIN} -- ${bridge(where)}` },
  gemini: { name: 'Gemini CLI', clients: ['Gemini CLI'], files: ['Gemini CLI 的 ~/.gemini/settings.json', 'Gemini CLI\'s ~/.gemini/settings.json'],
    command: where => `gemini mcp add -s user -e ${ORIGIN} dayjob ${bridge(where)}` },
  antigravity: { name: 'Antigravity', clients: ['Antigravity'], files: ['Antigravity 的 ~/.gemini/config/mcp_config.json', 'Antigravity\'s ~/.gemini/config/mcp_config.json'],
    command: where => `agy mcp add --env ${ORIGIN} dayjob ${bridge(where)}` },
};
const FAMILY_AGENT = { claude: 'claude', openai: 'codex', gemini: 'gemini' };
const agentOf = id => (id === 'antigravity-cli' ? 'antigravity' : FAMILY_AGENT[ASSISTANT_PROVIDERS[id]?.family]);
const STATES = { ready: ['已连接', 'Connected'], missing: ['未连接', 'Not connected'], conflict: ['已有同名连接（未改动）', 'Another Dayjob connection exists (left as is)'],
  error: ['连接异常', 'Connection problem'], unavailable: ['未找到', 'Not found'] };

// The agents behind the services in use, the assistant's first. A service without one of its own leaves Claude.
export function agentsInUse(...services) {
  const agents = services.map(agentOf).filter(Boolean);
  return agents.length ? [...new Set(agents)] : ['claude'];
}
export const connectName = agents => {
  const names = agents.map(id => AGENTS[id].name);
  return [`连接 ${names.join(' 和 ')}`, `Connect ${names.join(' and ')}`];
};

export function Connections({ agents, active }) {
  return <div className="set-stack" data-guide="mcp">{agents.map(id => <Connection key={id} id={id} active={active} />)}</div>;
}

function Connection({ id, active }) {
  const { t } = useI18n();
  const { name, clients: known, files, command } = AGENTS[id];
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lamp = useRef(null);
  // Claude is looked at when Dayjob starts; the others when this screen opens.
  useEffect(() => {
    if (!active || !desktop) return undefined;
    let live = true;
    desktop.getAgentStatus(id).then(now => (now.checkedAt ? now : desktop.checkAgent(id))).then(now => { if (live) setStatus(now); }).catch(() => {});
    return () => { live = false; };
  }, [id, active]);
  if (!desktop) {
    return (
      <Group title={name}>
        <p className="set-note">{t('在桌面版里可以一键连接。源码运行时，在终端执行：', 'The desktop app connects in one click. When running from source, run this in a terminal:')}</p>
        <pre className="code">{command(t('Dayjob 文件夹', 'Dayjob folder'))}</pre>
      </Group>
    );
  }
  // Connected answers with a lamp that pops; anything else shakes the button that was pressed.
  async function run(work, button) {
    setBusy(true);
    setError('');
    try {
      const next = await work();
      setStatus(next);
      if (next?.state === 'ready') { cue('success'); requestAnimationFrame(() => pop(lamp.current, 1.35)); } else shake(button);
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  const ready = status?.state === 'ready';
  const clients = status?.clients?.filter(client => client.state !== 'unavailable') || [];
  const state = value => t(...(STATES[value] || [value, value]));
  return (
    <>
      <section className="set-sheet plate">
        <Cables clients={(clients.length ? clients : known.map(label => ({ label }))).slice(0, 2).map(client => ({ name: client.label, on: ready && client.state === 'ready' }))} />
        <Tip>{t(`连接后，在 ${known.join(' 或 ')} 里可以说“看看今天高匹配的岗位”“对照我的简历分析这个岗位”。需要 Dayjob 保持运行。`,
          `Once connected, ask ${known.join(' or ')} things like “show today's strong matches” or “analyse this job against my resume”. Dayjob needs to be running.`)}</Tip>
      </section>
      <Group>
        <Row label={name}><span ref={lamp}><Lamp on={ready} off={Boolean(status) && !ready}>{status ? state(status.state) : t('检查中…', 'Checking…')}</Lamp></span></Row>
        {clients.length > 1 ? clients.map(client => <Row key={client.id} label={client.label}><Lamp on={client.state === 'ready'} off={client.state !== 'ready'}>{state(client.state)}</Lamp></Row>) : null}
        {status?.message && !ready ? <p className="set-note">{serverText(status.message)}</p> : null}
        {error ? <p className="notice error">{error}</p> : null}
        {ready ? null : <ActionRow icon={Link2} onClick={event => run(() => desktop.connectAgent(id), event.currentTarget)} disabled={busy}
          title={t(`会写入 ${files[0]}（改之前自动备份）。连接后重新打开 ${name}。`, `Writes ${files[1]}, with a backup made first. Reopen ${name} afterwards.`)}>{t(`连接到 ${name}`, `Connect to ${name}`)}</ActionRow>}
        <ActionRow icon={RefreshCw} data-fx="refresh" onClick={event => run(() => desktop.checkAgent(id), event.currentTarget)} disabled={busy}>{t('重新检查', 'Check again')}</ActionRow>
      </Group>
    </>
  );
}
