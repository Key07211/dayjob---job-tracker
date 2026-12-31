import { createAgentPrompt } from '../assistant/engine-agent.mjs';
import { KEY_SERVICE } from '../jobs/scoring/prices.mjs';
import { ASSISTANT_ENGINES, PLANNER_IDS } from '../jobs/scoring/models.mjs';
import { assistantChannel, resolveChannel } from './settings.mjs';
import { legacyService } from './provider.mjs';
import { reasonFor } from '../jobs/scoring/availability.mjs';

// These adapters have no conversation id, message history, tool definitions or browser handle.
export function createChannels(repo, options, signal) {
  const agents = Object.fromEntries(PLANNER_IDS.map(id =>
    [id, (!options.reviewAgent && options.agentPrompts?.[id]) ||
      createAgentPrompt({ dataDir: options.dataDir, ...options.reviewAgent, id, cliUpdates: options.cliUpdates, getSettings: () => repo.getSettings() })]));
  function select(policy, organize = false) {
    if (organize) return { service: legacyService(policy.organizer), model: policy.organizer };
    if (policy.mode === 'smart') return assistantChannel(repo);
    return resolveChannel(repo, policy.service, policy.model);
  }
  async function status(service, stop = signal) {
    if (KEY_SERVICE[service]) return { billing: 'api', available: true };
    if (options.reviewTransport) return { billing: 'unknown', available: true };
    try {
      if (agents[service]) {
        const info = await agents[service].status(stop);
        return { available: !!info.available, update: !!info.update, signedOut: !!info.signedOut, billing: info.billing || 'unknown',
          ...(!info.available ? { reason: reasonFor(info) } : {}) };
      }
      const auth = await options.reviewAuth?.();
      return { available: auth?.loggedIn !== false, signedOut: auth?.loggedIn === false, billing: auth?.billing || 'unknown',
        ...(auth?.loggedIn === false ? { reason: 'signed-out' } : {}) };
    } catch {
      return { available: false, reason: 'other', billing: 'unknown' };
    }
  }
  return {
    select, status,
    async list() {
      return Object.fromEntries(await Promise.all(ASSISTANT_ENGINES.map(async service => [service, await status(service)])));
    },
    ask(service, input) {
      if (agents[service]) return agents[service].ask(input);
      return options.reviewAsk(service, input);
    },
  };
}
