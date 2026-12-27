// Only narrow invalidation when the write's complete effects are known.
// Unknown tools and settings still reconcile every visible consumer.
const jobs = ['home', 'feed', 'saved', 'browser', 'skills'];
const applications = [...jobs, 'applications', 'goals'];
const topics = {
  goals: ['goals', 'home'],
  notifications: [],
  schedules: ['schedules', 'searches'],
  score: jobs,
  postings: [...jobs, 'applications'],
  applications,
};

export function writeTopic(path) {
  const route = path.split('?')[0];
  if (route.startsWith('/api/goals')) return 'goals';
  if (route.startsWith('/api/notifications')) return 'notifications';
  if (/^\/api\/postings\/[^/]+\/apply$/.test(route) || route.startsWith('/api/applications')) return 'applications';
  if (/^\/api\/postings\/[^/]+\/score$/.test(route)) return 'score';
  if (route.startsWith('/api/postings/')) return 'postings';
  return 'all';
}

export function toolTopic(name) {
  if (['set_goal', 'log_goal'].includes(name)) return 'goals';
  if (['mark_applied', 'add_application', 'update_application'].includes(name)) return 'applications';
  if (name === 'set_posting_status') return 'postings';
  if (['change_schedule', 'remove_schedule'].includes(name)) return 'schedules';
  return 'all';
}

export function affects(topic, key) {
  if (!Object.hasOwn(topics, topic)) return true;
  const route = key.split('?')[0];
  if (['/api/bootstrap', '/api/status'].includes(route) || route.startsWith('/api/assistant')) return true;
  const view = { dashboard: 'home', postings: 'feed' }[route.split('/')[2]] || route.split('/')[2];
  return topics[topic].includes(view);
}

export function advance(versions, topic) {
  const next = { ...versions };
  for (const view of topics[topic] || ['all']) next[view] = (versions[view] || 0) + 1;
  return next;
}

export const versionFor = (versions, view) => (versions.all || 0) + (versions[view] || 0);
