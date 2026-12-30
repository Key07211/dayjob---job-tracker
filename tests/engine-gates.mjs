import test from 'node:test';
import { ASSISTANT_ENGINES } from '../server/jobs/scoring/models.mjs';

// The browser and vault enforce the same rules for every caller. Run their
// checks for the same matrix as the assistant dispatch and schedule suites.
export function gateTest(title, check) {
  for (const engine of ASSISTANT_ENGINES) test(engine + ' ' + title, t => check(t, engine));
}
