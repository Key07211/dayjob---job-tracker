// Short, bounded copies of the two *derived* skill responses on one
// connection. Never cache posting text, detail pages, files, or estimates
// used to authorize model work. HTTP still validates the caller on every hit.
const MAX_BYTES = 1024 * 1024;
const MAX_ENTRIES = 16;

export function skillSnapshots(db) {
  const results = new Map();
  let bytes = 0, versions, external;

  function initialize() {
    // Temporary counters participate in the writer's transaction, including
    // rollback. They see SQL from a scheduled job or MCP just like a UI write.
    // Changes to counters/notifications must not re-scan every description.
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS skill_revision (
      core INTEGER, filtered INTEGER
    );
    INSERT INTO skill_revision SELECT 0,0 WHERE NOT EXISTS (SELECT 1 FROM skill_revision);`);
    const watch = (name, table, event, field = 'core', condition = '') => {
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS skill_dirty_${name}
        AFTER ${event} ON main.${table} ${condition}
        BEGIN UPDATE skill_revision SET ${field}=${field}+1; END`);
    };
    for (const table of ['postings', 'resumes', 'scores', 'posting_skills', 'settings']) {
      for (const event of ['INSERT', 'DELETE', 'UPDATE']) {
        if (table === 'postings' && event === 'UPDATE') continue;
        const relevant = table !== 'settings' ? '' : {
          INSERT: "WHEN NEW.key='app'", DELETE: "WHEN OLD.key='app'",
          UPDATE: "WHEN NEW.key='app' OR OLD.key='app'",
        }[event];
        watch(table + '_' + event, table, event, 'core', relevant);
      }
    }
    const onChange = (field, columns) => watch(field, 'postings', 'UPDATE OF ' + columns.join(','), field,
      'WHEN ' + columns.map(col => 'OLD.' + col + ' IS NOT NEW.' + col).join(' OR '));
    onChange('core', ['id', 'description', 'resume_id', 'duplicate_of', 'first_seen_at']);
    onChange('filtered', ['status', 'closed_at']);
    versions = db.prepare('SELECT core, filtered FROM skill_revision');
    external = db.prepare('PRAGMA data_version');
  }

  function read(kind, options, compute = () => undefined) {
    // Rolling cutoffs move even when nothing has been written. Transactions
    // must not publish an intermediate value under a later, reused revision.
    if (options.days || db.isTransaction || process.env.DAYJOB_REPORT_CACHE === 'off') return compute();
    if (!versions) initialize();
    const { core, filtered } = versions.get();
    const state = options.state || 'all';
    const stamp = external.get().data_version + ':' + core + ':' + (state === 'all' ? 0 : filtered);
    const key = JSON.stringify([kind, state, options.source, options.minScore, options.resumes]);
    if (key.length > 1024) return compute();
    const hit = results.get(key);
    if (hit) {
      results.delete(key);
      if (hit.stamp === stamp) {
        results.set(key, hit);
        return hit.value;
      }
      bytes -= hit.size;
    }
    const value = compute();
    if (value === undefined) return;
    const size = Buffer.byteLength(key) + Buffer.byteLength(value);
    if (size > MAX_BYTES) return value;
    while (results.size >= MAX_ENTRIES || bytes + size > MAX_BYTES) {
      const oldest = results.keys().next().value;
      bytes -= results.get(oldest).size;
      results.delete(oldest);
    }
    results.set(key, { value, size, stamp });
    bytes += size;
    return value;
  }
  return { read, stats: () => ({ entries: results.size, bytes }) };
}
