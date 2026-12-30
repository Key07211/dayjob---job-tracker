import { z } from 'zod';
import { ASSISTANT_ENGINES, modelInfo, modelFor, validModelId } from '../jobs/scoring/models.mjs';
import { reviewerModels, legacyService } from './provider.mjs';

const model = z.string().max(100);
const config = z.object({
  mode: z.enum(['basic', 'smart', 'independent']),
  service: z.enum(ASSISTANT_ENGINES),
  model,
  organize: z.boolean(),
  organizer: z.enum(reviewerModels),
  limit: z.number().min(0.01).max(25),
  daily: z.number().min(0.01).max(500),
}).strict().refine(p => !p.model || (!p.model.startsWith('-') && validModelId(p.service, p.model)
  && (p.service === 'compatible-api' || !!modelInfo(p.service, p.model))));
const defaults = { mode: 'basic', service: 'claude-cli', model: '', organize: false, organizer: reviewerModels[0], limit: 2, daily: 10 };

export function parsePolicy(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (Object.hasOwn(input, 'review')) {
    const { review, ...rest } = input;
    if (typeof review !== 'boolean' || 'mode' in rest || 'service' in rest) return null;
    const model = rest.model ?? reviewerModels[0];
    if (!legacyService(model)) return null;
    input = { ...rest, model, service: legacyService(model), mode: review ? 'independent' : 'basic' };
  }
  const result = config.safeParse({ ...defaults, ...input });
  return result.success ? result.data : null;
}
export const readPolicy = input => parsePolicy(input) ?? { ...defaults };

export function assistantChannel(repo) {
  const saved = repo.getMeta('assistant') || {};
  const service = ASSISTANT_ENGINES.includes(saved.engine) ? saved.engine : 'claude-cli';
  return resolveChannel(repo, service, saved.models?.[service]);
}
export function resolveChannel(repo, service, selection) {
  const model = modelFor(service, selection) || (service === 'compatible-api' ? repo.getSettings().ai.compatibleModel : '');
  return { service, model: model || '' };
}
