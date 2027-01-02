import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { ASSISTANT_PROVIDERS } from '../../../server/jobs/scoring/models.mjs';
import { Tip } from '../Tip.jsx';
import { pop, shake } from '../groove/fx.js';
import { cue } from '../groove/sound.js';
import { serverText } from '../server-text.js';
import { Cables } from './Cables.jsx';
import { ActionRow, Group, Lamp, Row } from './controls.jsx';

// 连接 <助手>: lets agents reach Dayjob over MCP: those of the services in use, and any other that is connected.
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
  const { t } = useI18n();
  const [states, setStates] = useState({});
  // What the hand asked for, by end, until its agent has answered.
  const [asked, setAsked] = useState({});
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const lamps = useRef(null);
  const keep = (id, now) => setStates(all => ({ ...all, [id]: now }));
  // Claude is looked at when Dayjob starts; the others when this screen opens.
  useEffect(() => {
    if (!active || !desktop) return undefined;
    let live = true;
    for (const id of Object.keys(AGENTS)) {
      desktop.getAgentStatus(id).then(now => (now.checkedAt ? now : desktop.checkAgent(id))).then(now => { if (live) keep(id, now); }).catch(() => {});
    }
    return () => { live = false; };
  }, [active]);
  if (!desktop) {
    return (
      <div className="set-stack" data-guide="mcp">
        {agents.map(id => (
          <Group key={id} title={AGENTS[id].name}>
            <p className="set-note">{t('在桌面版里可以一键连接。源码运行时，在终端执行：', 'The desktop app connects in one click. When running from source, run this in a terminal:')}</p>
            <pre className="code">{AGENTS[id].command(t('Dayjob 文件夹', 'Dayjob folder'))}</pre>
          </Group>
        ))}
      </div>
    );
  }
  const celebrate = () => { cue('success'); requestAnimationFrame(() => lamps.current?.querySelectorAll('.set-lamp.on').forEach(lamp => pop(lamp, 1.35))); };
  const words = failure => serverText((failure.message || String(failure)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''));
  async function check(button) {
    setChecking(true);
    setError('');
    setNote('');
    const answers = await Promise.allSettled(Object.keys(AGENTS).map(async id => { const now = await desktop.checkAgent(id); keep(id, now); return now; }));
    const failed = answers.find(answer => answer.status === 'rejected');
    if (failed) setError(words(failed.reason));
    if (answers.some(answer => answer.value?.state === 'ready')) celebrate(); else shake(button);
    setChecking(false);
  }
  const shown = agents.concat(Object.keys(AGENTS).filter(id => !agents.includes(id)));
  const ends = shown.flatMap(id => endsOf(id, states[id], agents.includes(id))).map(end => (
    asked[end.key] === undefined ? end : { ...end, plugged: asked[end.key], busy: true }));
  const names = ends.map(end => end.name);
  // A plug put in or drawn out, by the hand or with the row's switch.
  async function plug(key, on) {
    const end = ends.find(item => item.key === key);
    if (!end || end.busy || checking) return;
    setAsked(all => ({ ...all, [key]: on }));
    setError('');
    setNote('');
    cue(on ? 'knock' : 'dismiss');
    try {
      const now = await (on ? desktop.connectAgent : desktop.disconnectAgent)(end.agent, end.client);
      keep(end.agent, now);
      const after = endsOf(end.agent, now, true).find(item => item.key === key);
      if (after?.plugged === on) {
        if (on && after.on) celebrate();
        setNote(t(`重新打开 ${end.name} 后生效。`, `Takes effect once ${end.name} is reopened.`));
      } else setError(now.message ? serverText(now.message) : t('没能改动，请重试。', 'Could not change it. Try again.'));
    } catch (failure) { setError(words(failure)); }
    finally { setAsked(({ [key]: done, ...rest }) => rest); }
  }
  const state = end => (end.busy ? (end.plugged ? t('连接中…', 'Connecting…') : t('断开中…', 'Disconnecting…'))
    : end.state ? t(...(STATES[end.state] || [end.state, end.state])) : t('检查中…', 'Checking…'));
  return (
    <div className="set-stack" data-guide="mcp">
      <section className="set-sheet plate">
        <Cables clients={ends} onPlug={plug} />
        <Tip>{t(`把插头插进插孔就连上，拔出来就断开。连接后，在 ${names.join(' 或 ')} 里可以说“看看今天高匹配的岗位”“对照我的简历分析这个岗位”。需要 Dayjob 保持运行。`,
          `Put a plug into its jack to connect, pull it out to disconnect. Once connected, ask ${names.join(' or ')} things like “show today's strong matches” or “analyse this job against my resume”. Dayjob needs to be running.`)}</Tip>
      </section>
      <div ref={lamps}>
        <Group>
          {ends.map(end => (
            <Row key={end.key} as={end.loose ? 'label' : 'div'} label={end.name} data-end={end.key}
              title={end.loose ? t(`会改 ${AGENTS[end.agent].files[0]}，改之前自动备份。`, `Changes ${AGENTS[end.agent].files[1]}, with a backup made first.`) : undefined}>
              <Lamp on={end.on && !end.busy} off={Boolean(end.state) && !end.on && !end.busy}>{state(end)}</Lamp>
              {end.loose ? <input type="checkbox" checked={end.plugged} disabled={end.busy || checking} onChange={event => plug(end.key, event.target.checked)} /> : null}
            </Row>
          ))}
          {shown.map(id => (['conflict', 'error'].includes(states[id]?.state) && states[id].message && serverText(states[id].message) !== error ? <p key={id} className="set-note">{serverText(states[id].message)}</p> : null))}
          {note ? <p className="set-note" role="status">{note}</p> : null}
          {error ? <p className="notice error" role="alert">{error}</p> : null}
          <ActionRow icon={RefreshCw} data-fx="refresh" onClick={event => check(event.currentTarget)} disabled={checking || Object.keys(asked).length > 0}>{t('重新检查', 'Check again')}</ActionRow>
        </Group>
      </div>
    </div>
  );
}

// What an agent adds at the right end: each of its apps that was found, or its usual ones while none was. An agent
// no service uses shows only once one of its apps was found.
// on: it works. plugged: Dayjob is in its settings. loose: its plug can be put in and drawn out.
export function endsOf(id, status, inUse) {
  const found = status?.clients?.filter(client => client.state !== 'unavailable') || [];
  if (!found.length && !inUse) return [];
  const apps = found.length ? found : AGENTS[id].clients.map(label => ({ label, state: status?.state }));
  return apps.map(app => ({ key: `${id}:${app.label}`, agent: id, client: app.id, name: app.label, state: app.state, on: app.state === 'ready',
    plugged: app.state === 'ready' || (app.state === 'error' && Boolean(app.registered)), loose: found.length > 0 }));
}
