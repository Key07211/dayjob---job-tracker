import { z } from 'zod';
import { ASSISTANT_ENGINES, modelInfo, modelFor, validModelId } from '../jobs/scoring/models.mjs';
import { reviewerModels, legacyService } from './provider.mjs';

const model = z.string().max(100);
const config = z.object({
  mode: z.enum(['basic', 'smart']),
  service: z.enum(ASSISTANT_ENGINES),
  model,
  organize: z.boolean(),
  organizer: z.enum(reviewerModels),
  limit: z.number().min(0.01).max(25),
  daily: z.number().min(0.01).max(500),
}).strict().refine(p => !p.model || (!p.model.startsWith('-') && validModelId(p.service, p.model)
  && (p.service === 'compatible-api' || !!modelInfo(p.service, p.model))));
const defaults = { mode: 'basic', service: 'claude-cli', model: '', organize: false, organizer: reviewerModels[0], limit: 2, daily: 10 };

// Only the storage reader accepts retired settings. A new decision must
// explicitly name a current mode, even when resetting to basic.
export function parsePolicy(input, current = defaults) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'mode')) return null;
  const result = config.safeParse({ ...current, ...input });
  return result.success ? result.data : null;
}

export function readPolicy(input) {
  if (input?.mode === 'independent' || typeof input?.review === 'boolean') {
    const { review, ...saved } = input;
    const mode = saved.mode === 'independent' || review ? 'smart' : 'basic';
    if (review !== undefined) {
      saved.model ??= reviewerModels[0];
      saved.service ??= legacyService(saved.model);
      saved.organizer ??= saved.model;
    }
    // A retired model must not undo the mode upgrade or enable a different
    // paid organizer. Keep valid organization preferences when possible.
    return parsePolicy({ ...saved, mode }) ??
      parsePolicy({ mode, organize: saved.organize ?? false, organizer: saved.organizer ?? defaults.organizer,
        limit: saved.limit ?? defaults.limit, daily: saved.daily ?? defaults.daily }) ??
      { ...defaults, mode };
  }
  return parsePolicy(input) ?? { ...defaults };
}

export function assistantChannel(repo) {
  const saved = repo.getMeta('assistant') || {};
  const service = ASSISTANT_ENGINES.includes(saved.engine) ? saved.engine : 'claude-cli';
  return resolveChannel(repo, service, saved.models?.[service]);
}
export function resolveChannel(repo, service, selection) {
  const model = modelFor(service, selection) || (service === 'compatible-api' ? repo.getSettings().ai.compatibleModel : '');
  return { service, model: model || '' };
}
