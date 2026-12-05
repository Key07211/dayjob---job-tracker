#!/usr/bin/env node
// 申请页面记录, PR B: a record folder (<data>/form-records/<date>_<host>_<id>) in, a test fixture out. The site and the
// company go: every host becomes site-N.example, and every word of the host that is not a plain one (www, jobs,
// careers, a job board's own name, the public suffix), the first path segment on the job boards that put the company
// there, and the words given with --also are replaced wherever they are (texts, paths, attributes). The record is
// refused when any of them is still found after that (exit 3), when it has a sign-in step (exit 3), or when it is
// Handshake's (exit 2). Every distinct text left is printed, for a person to read before the fixture is kept.
//   node scripts/anonymise-record.mjs <record folder> <fixture.json> [--also "Acme, ACME Corp"] [--name workday]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PLAIN = new Set([
  'www', 'jobs', 'job', 'careers', 'career', 'apply', 'applications', 'boards', 'job-boards', 'hire', 'hiring', 'talent', 'recruiting', 'recruit', 'work',
  'myworkdayjobs', 'myworkdaysite', 'workday', 'greenhouse', 'lever', 'ashbyhq', 'smartrecruiters', 'icims', 'jobvite', 'workable', 'bamboohr', 'recruitee',
  'teamtailor', 'breezy', 'applytojob', 'taleo', 'successfactors', 'oraclecloud', 'rippling', 'rippling-ats', 'ats', 'pinpointhq', 'dover', 'wellfound',
  'linkedin', 'indeed', 'glassdoor', 'ziprecruiter', 'en', 'us', 'eu', 'global', 'external', 'localhost', 'example',
  ...Array.from({ length: 12 }, (_, at) => `wd${at + 1}`),
]);
// The public suffixes the hosts of job sites end with (the last one or two labels).
const SUFFIXES = new Set(['com', 'io', 'co', 'net', 'org', 'ai', 'app', 'dev', 'jobs', 'careers', 'us', 'uk', 'ca', 'de', 'fr', 'in', 'cn', 'jp', 'au', 'sg', 'hk', 'edu', 'gov', 'eu', 'me', 'tech']);
// Boards that put the company in the first part of the path.
const PATH_BOARDS = /(^|\.)(boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com|ats\.rippling\.com|jobs\.jobvite\.com)$/i;
const HANDSHAKE = /(^|\.)(joinhandshake\.com|handshake\.com)$/i;
const IP = /^\d{1,3}(\.\d{1,3}){3}$|^\[?[0-9a-f:]+\]?$/i;

function companyWords(host, firstPath = '') {
  const words = [];
  if (!host || IP.test(host)) return words;
  for (const label of host.toLowerCase().split('.')) if (!PLAIN.has(label) && !SUFFIXES.has(label) && label.length >= 2) words.push(label);
  if (PATH_BOARDS.test(host) && firstPath && !firstPath.startsWith('«')) words.push(firstPath.toLowerCase());
  return words;
}

export function anonymise(folder, { also = [], name = '' } = {}) {
  const record = JSON.parse(fs.readFileSync(path.join(folder, 'record.json'), 'utf8'));
  const skeletons = {};
  for (const file of fs.readdirSync(folder).filter(item => /^skeleton-\d+\.json$/.test(item)).sort()) {
    skeletons[`s${file.match(/\d+/)[0]}`] = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
  }
  const hosts = [record.host, ...record.steps.map(step => step.host).filter(Boolean)];
  const frames = [];
  const visit = node => { if (!node || typeof node !== 'object') return; if (typeof node.frame === 'string' && node.frame !== 'same site') frames.push(node.frame); for (const key of ['k', 'sr']) for (const child of node[key] || []) visit(child); visit(node.doc); };
  for (const skeleton of Object.values(skeletons)) { visit(skeleton.tree); for (const item of skeleton.overlays || []) visit(item.tree); }
  if ([...hosts, ...frames].some(host => HANDSHAKE.test(host || ''))) return { refused: 2, why: 'a Handshake record' };
  if (record.steps.some(step => step.signIn)) return { refused: 3, why: 'it has a sign-in step' };
  // Each host as site-N.example, in the order they come.
  const named = new Map();
  for (const host of [...hosts, ...frames]) if (host && !named.has(host)) named.set(host, `site-${named.size + 1}.example`);
  const firstPath = record.steps[0]?.path?.split('/').filter(Boolean)[0] || '';
  const words = [...new Set([...hosts.flatMap(host => companyWords(host, firstPath)), ...also.map(word => word.trim().toLowerCase()).filter(word => word.length >= 2)])]
    .sort((a, b) => b.length - a.length);
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu') : null;
  const plainName = new Map();
  const nameOf = (match, joined) => {
    const key = match.toLowerCase();
    if (!plainName.has(key)) plainName.set(key, plainName.size + 1);
    return joined ? `example-co-${plainName.get(key)}` : `Example Co ${plainName.get(key)}`;
  };
  // Texts get "Example Co N"; paths and the page's own names (ids, classes) a word without spaces.
  const JOINED = new Set(['path', 'id', 'class', 'name', 'for', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'data-testid', 'data-test', 'data-qa', 'data-automation-id']);
  const replace = (value, key = '') => {
    if (typeof value === 'string') {
      if (named.has(value)) return named.get(value);
      return pattern ? value.replace(pattern, match => nameOf(match, JOINED.has(key))) : value;
    }
    if (Array.isArray(value)) return value.map(item => replace(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([inner, item]) => [inner, replace(item, inner === 'a' || inner === 'k' || inner === 'sr' ? '' : inner)]));
    return value;
  };
  const replaceAttributes = node => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(replaceAttributes);
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === 'a' && value && typeof value === 'object') out.a = Object.fromEntries(Object.entries(value).map(([attribute, item]) => [attribute, replace(item, attribute)]));
      else if (['k', 'sr', 'doc', 'tree', 'overlays'].includes(key)) out[key] = replaceAttributes(value);
      else out[key] = replace(value, key);
    }
    return out;
  };
  const fixture = {
    name: name || path.basename(folder),
    from: 'the smoke test’s own stand-in pages (desktop/main.cjs), anonymised by scripts/anonymise-record.mjs',
    record: replace(record),
    skeletons: Object.fromEntries(Object.entries(skeletons).map(([id, skeleton]) => [id, replaceAttributes(skeleton)])),
  };
  const text = JSON.stringify(fixture);
  const left = words.filter(word => new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'iu').test(text)) ;
  const leftHosts = [...named.keys()].filter(host => !IP.test(host) && text.toLowerCase().includes(host.toLowerCase()));
  if (left.length || leftHosts.length) return { refused: 3, why: `still found: ${[...left, ...leftHosts].join(', ')}` };
  return { fixture, words, texts: textsOf(fixture) };
}

// Every distinct text the fixture holds, with how often: what a person reads before it is kept.
export function textsOf(fixture) {
  const counts = new Map();
  const add = text => { if (typeof text === 'string' && text.trim() && !/^[a-z0-9-]+$/.test(text)) counts.set(text, (counts.get(text) || 0) + 1); };
  for (const step of fixture.record.steps) {
    add(step.title);
    for (const heading of step.headings || []) add(heading);
    for (const element of step.elements || []) { add(element.label); add(element.section); for (const choice of element.choices?.first || []) add(choice); }
  }
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.x === 'string') add(node.x);
    for (const value of Object.values(node.a || {})) add(value);
    for (const key of ['k', 'sr']) for (const child of node[key] || []) walk(child);
    walk(node.doc);
  };
  for (const skeleton of Object.values(fixture.skeletons)) { walk(skeleton.tree); for (const item of skeleton.overlays || []) walk(item.tree); }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

// Run as a script (on Windows too, where a path is no file:// URL as it stands).
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const option = key => { const at = args.indexOf(key); if (at < 0) return null; const value = args[at + 1]; args.splice(at, 2); return value; };
  const also = (option('--also') || '').split(',').filter(Boolean);
  const name = option('--name') || '';
  const [folder, out] = args;
  if (!folder || !out) { console.error('usage: node scripts/anonymise-record.mjs <record folder> <fixture.json> [--also "Acme, ACME Corp"] [--name name]'); process.exit(1); }
  const made = anonymise(folder, { also, name });
  if (made.refused) { console.error(`refused: ${made.why}`); process.exit(made.refused); }
  fs.writeFileSync(out, `${JSON.stringify(made.fixture)}\n`);
  console.log(`company words replaced: ${made.words.join(', ') || '(none)'}`);
  console.log('every text left, with how often it comes:');
  for (const [text, count] of made.texts) console.log(`${String(count).padStart(4)}  ${text}`);
}
