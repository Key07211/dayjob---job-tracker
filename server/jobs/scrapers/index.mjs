import { linkedin } from './linkedin.mjs';
import { indeed } from './indeed.mjs';

export const BOARD_SCRAPERS = { linkedin, indeed };

export const SITES = [
  { id: 'linkedin', label: 'LinkedIn', engine: 'native' },
  { id: 'indeed', label: 'Indeed', engine: 'native' },
  { id: 'glassdoor', label: 'Glassdoor', engine: 'browser' },
  { id: 'zip_recruiter', label: 'ZipRecruiter', engine: 'browser' },
  { id: 'google', label: 'Google Jobs', engine: 'browser' },
];
export const SITE_IDS = SITES.map(site => site.id);
export const BROWSER_SITES = SITES.filter(site => site.engine === 'browser').map(site => site.id);
