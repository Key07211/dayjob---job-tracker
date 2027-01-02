import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Each entry upgrades the schema by one version. Never edit a released entry;
// append a new one so existing databases migrate forward in place.
const migrations = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE searches (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    keywords TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    distance INTEGER,
    sites TEXT NOT NULL,
    hours_old INTEGER,
    job_type TEXT,
    is_remote INTEGER NOT NULL DEFAULT 0,
    results_wanted INTEGER NOT NULL DEFAULT 25,
    country TEXT NOT NULL DEFAULT 'usa',
    title_include TEXT NOT NULL DEFAULT '[]',
    exclude_keywords TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_run_at TEXT
  );

  CREATE TABLE companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ats TEXT NOT NULL CHECK (ats IN ('greenhouse', 'lever', 'ashby')),
    slug TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE (ats, slug)
  );

  CREATE TABLE postings (
    id TEXT PRIMARY KEY,
    site TEXT NOT NULL,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    company TEXT,
    company_url TEXT,
    company_logo TEXT,
    location TEXT,
    city TEXT,
    state TEXT,
    country TEXT,
    is_remote INTEGER,
    job_type TEXT,
    job_level TEXT,
    job_function TEXT,
    department TEXT,
    salary_min REAL,
    salary_max REAL,
    salary_interval TEXT,
    salary_currency TEXT,
    salary_source TEXT,
    description TEXT,
    emails TEXT,
    job_url TEXT NOT NULL,
    apply_url TEXT,
    date_posted TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    closed_at TEXT,
    last_checked_at TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'dismissed', 'applied')),
    dedupe_key TEXT,
    duplicate_of TEXT,
    UNIQUE (site, external_id)
  );
  CREATE INDEX postings_status ON postings (status, first_seen_at);
  CREATE INDEX postings_dedupe ON postings (dedupe_key);

  CREATE TABLE posting_searches (
    posting_id TEXT NOT NULL REFERENCES postings (id) ON DELETE CASCADE,
    search_id TEXT NOT NULL,
    matched_at TEXT NOT NULL,
    PRIMARY KEY (posting_id, search_id)
  );

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    trigger TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    found INTEGER NOT NULL DEFAULT 0,
    new_count INTEGER NOT NULL DEFAULT 0,
    scored INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE resumes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    text TEXT NOT NULL,
    uploaded_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE scores (
    posting_id TEXT NOT NULL REFERENCES postings (id) ON DELETE CASCADE,
    resume_id TEXT NOT NULL REFERENCES resumes (id) ON DELETE CASCADE,
    score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
    verdict TEXT NOT NULL,
    summary TEXT NOT NULL,
    strengths TEXT NOT NULL DEFAULT '[]',
    gaps TEXT NOT NULL DEFAULT '[]',
    missing_keywords TEXT NOT NULL DEFAULT '[]',
    provider TEXT NOT NULL,
    model TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (posting_id, resume_id)
  );

  CREATE TABLE applications (
    id TEXT PRIMARY KEY,
    posting_id TEXT UNIQUE REFERENCES postings (id) ON DELETE SET NULL,
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    job_url TEXT,
    status TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    status_changed_at TEXT NOT NULL,
    next_follow_up_at TEXT,
    resume_id TEXT,
    contact TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    flags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE application_events (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    type TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT,
    note TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK (source IN ('user', 'auto', 'mcp'))
  );
  CREATE INDEX events_application ON application_events (application_id, at);

  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    ref_id TEXT,
    created_at TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0
  );
  `,
  // Up to three resumes; each posting is scored against the one that shares
  // the most keywords with it (resumes.active is no longer used).
  `
  ALTER TABLE postings ADD COLUMN resume_id TEXT;
  ALTER TABLE postings ADD COLUMN resume_overlap REAL;
  `,
  // Monthly goals (month is local YYYY-MM); custom goals count goal_logs.
  `
  CREATE TABLE goals (
    id TEXT PRIMARY KEY,
    month TEXT NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN ('applications', 'interviews', 'custom')),
    name TEXT NOT NULL DEFAULT '',
    target INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX goals_month ON goals (month, position);
  CREATE TABLE goal_logs (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    amount INTEGER NOT NULL
  );
  CREATE INDEX goal_logs_goal ON goal_logs (goal_id, at);
  `,
  // One row per AI call that answered. Token counts are null when the
  // provider does not report them. posting_id is not a foreign key, so the
  // log outlives the posting.
  `
  CREATE TABLE ai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    posting_id TEXT,
    provider TEXT NOT NULL,
    model TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    turns INTEGER,
    chars INTEGER,
    duration_ms INTEGER
  );
  CREATE INDEX ai_usage_at ON ai_usage (at);
  `,
  // What each call cost at list prices when it was made, and the API key it
  // was billed to (null for Claude Code, Codex and a key from the environment).
  `
  ALTER TABLE ai_usage ADD COLUMN key_id TEXT;
  ALTER TABLE ai_usage ADD COLUMN cost_usd REAL;
  `,
  // The file a resume was read from (PDF, Word or text), kept so it can be attached to an application. Resumes
  // saved before this have only their text.
  `
  ALTER TABLE resumes ADD COLUMN file BLOB;
  `,
  // What each step of an assistant reply used: one row for every request to the model, with the tools that
  // request then ran. conversation_id and reply_at name the reply; posting_id is the job being applied to, when
  // there is one (not a foreign key, so the log outlives the posting). The reply as a whole is a row in ai_usage.
  `
  CREATE TABLE assistant_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    reply_at TEXT NOT NULL,
    step INTEGER NOT NULL,
    kind TEXT NOT NULL,
    posting_id TEXT,
    provider TEXT NOT NULL,
    model TEXT,
    tools TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    cost_usd REAL
  );
  CREATE INDEX assistant_steps_at ON assistant_steps (at);
  CREATE INDEX assistant_steps_reply ON assistant_steps (conversation_id, reply_at, step);
  `,
  // 求职信: the cover letter written for a posting (one each). The text is here; `file` is the name of its file in
  // the cover letter folder. posting_id is not a foreign key, so a letter outlives its posting.
  `
  CREATE TABLE cover_letters (
    id TEXT PRIMARY KEY,
    posting_id TEXT,
    company TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    file TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX cover_letters_posting ON cover_letters (posting_id) WHERE posting_id IS NOT NULL;
  `,
  // 求职信样本: cover letters of the user's own that new ones are written from, several of them. Only their text
  // is kept. The one template Dayjob kept before (in settings) becomes the first sample.
  `
  CREATE TABLE cover_letter_samples (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  INSERT INTO cover_letter_samples (id, name, text, created_at)
    SELECT lower(hex(randomblob(16))), coalesce(json_extract(value, '$.name'), ''), json_extract(value, '$.text'),
      coalesce(json_extract(value, '$.updatedAt'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    FROM settings WHERE key = 'meta:coverLetterTemplate' AND json_valid(value) AND length(coalesce(json_extract(value, '$.text'), '')) > 0;
  DELETE FROM settings WHERE key = 'meta:coverLetterTemplate';
  `,
  // 成绩单: the transcripts in the transcript folder (PDF files). `file` is a file's name there; the row adds a
  // note on what it is and which one a form gets when it does not say which it wants.
  `
  CREATE TABLE transcripts (
    id TEXT PRIMARY KEY,
    file TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL
  );
  `,
  // The reasoning effort a score was made at ('high', ...); NULL is the model's own default, and every score from
  // before this.
  `
  ALTER TABLE scores ADD COLUMN effort TEXT;
  `,
  // 手动换简历: 1 for a posting whose resume the user chose by hand. Such a posting keeps its resume when postings
  // are matched to resumes again, for as long as that resume is there.
  `
  ALTER TABLE postings ADD COLUMN resume_manual INTEGER NOT NULL DEFAULT 0;
  `,
  // 评分公式: what the AI rated part by part (JSON: skills, experience, level, domain, education, logistics, each
  // 0-100 or null, and blocker), from which the score is worked out with the person's weights (scoring/formula.mjs).
  // NULL for a score from before this, or one written whole: such a score stays as it is when the weights change.
  `
  ALTER TABLE scores ADD COLUMN parts TEXT;
  `,
  // 定时: the schedules (schedule-rules.mjs has the rules) and their last runs (50 kept per schedule). builtin: one
  // of the three that came from the old settings (the daily search, the status check, the posting check); such a
  // schedule can be paused but not removed. last_run_at: the last run of any kind; last_due_at: the last one the
  // rule asked for, which the next run is counted from ("run now" does not move it).
  // open_confirmed_at: when a check last found the posting still open.
  `
  CREATE TABLE schedules (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    rule TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user', 'assistant')),
    builtin TEXT UNIQUE,
    last_run_at TEXT,
    last_result TEXT,
    last_due_at TEXT,
    next_run_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE schedule_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    schedule_id TEXT NOT NULL REFERENCES schedules (id) ON DELETE CASCADE,
    trigger TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    state TEXT NOT NULL DEFAULT 'running',
    result TEXT
  );
  CREATE INDEX schedule_runs_schedule ON schedule_runs (schedule_id, id);
  ALTER TABLE postings ADD COLUMN open_confirmed_at TEXT;
  `,
  // 助手设定时: who changed a schedule last ('user' or 'assistant'; NULL: nobody since it was made), so that the
  // 定时 page can say which ones the assistant made or changed.
  `
  ALTER TABLE schedules ADD COLUMN changed_by TEXT;
  `,
  // 定时投递: each posting a schedule's batch tried, kept for good (the 定时 page's list of a run, and so that a
  // batch never tries a posting again: again_at is set when the user lets it). run_id: the schedule_runs row the
  // try belongs to (those rows are pruned; these are not). outcome, reason (scrubbed, 200 characters), steps and
  // cost come when the application ends. Never a field's value, a password or a file's name.
  `
  CREATE TABLE batch_tries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    schedule_id TEXT NOT NULL,
    run_id INTEGER,
    posting_id TEXT NOT NULL,
    conversation_id TEXT,
    site TEXT NOT NULL DEFAULT '',
    outcome TEXT,
    reason TEXT NOT NULL DEFAULT '',
    steps INTEGER NOT NULL DEFAULT 0,
    cost REAL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    again_at TEXT
  );
  CREATE INDEX batch_tries_posting ON batch_tries (posting_id);
  CREATE INDEX batch_tries_run ON batch_tries (run_id);
  `,
  // 技能需求, read by the model (skill-model.mjs): one reading a posting, by the prompt version it was read with.
  `
  CREATE TABLE posting_skills (
    posting_id TEXT PRIMARY KEY REFERENCES postings (id) ON DELETE CASCADE,
    reading TEXT NOT NULL,
    model TEXT,
    prompt_version INTEGER NOT NULL,
    read_at TEXT NOT NULL
  );
  `,
  // 助手的状态: the applications of the assistant's list, so that they outlive a restart (assistant/run-store.mjs).
  // Never the conversation's text: that is kept only while the user keeps the conversation.
  `
  CREATE TABLE assistant_runs (
    id TEXT PRIMARY KEY,
    posting_id TEXT NOT NULL,
    job TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    outcome TEXT,
    reason TEXT NOT NULL DEFAULT '',
    stopped_at TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT,
    schedule_id TEXT,
    batch_id TEXT,
    last_url TEXT,
    steps INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0,
    cost REAL,
    dropped INTEGER NOT NULL DEFAULT 0,
    resumed INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 定时投递's access: what each try did beyond filling in (batch.mjs DID: account, reset, code, link, opened).
  `
  ALTER TABLE batch_tries ADD COLUMN did TEXT NOT NULL DEFAULT '';
  `,
  // 待核实: an application a schedule said it sent with no confirmation seen, until the user says it went (or not).
  `
  ALTER TABLE applications ADD COLUMN to_check_at TEXT;
  `,
  `CREATE INDEX postings_duplicate_of ON postings(duplicate_of);`,
  // Application safety. No page contents, answers or source text in audit rows.
  `
  CREATE TABLE IF NOT EXISTS profile_changes (
    revision INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profile_facts (
    id TEXT PRIMARY KEY, source TEXT NOT NULL UNIQUE, scope TEXT, status TEXT NOT NULL,
    payload TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS active_scope ON profile_facts(scope) WHERE status='confirmed';
  CREATE TABLE IF NOT EXISTS review_usage (
    id TEXT PRIMARY KEY, task TEXT NOT NULL, phase TEXT NOT NULL, model TEXT NOT NULL,
    status TEXT NOT NULL, reserved REAL NOT NULL, cost REAL, tokens INTEGER, key_id TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS review_receipts (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, phase TEXT NOT NULL, result TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rule_incidents (
    rule TEXT PRIMARY KEY, reason TEXT NOT NULL, hits INTEGER NOT NULL, blocked INTEGER NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS submission_attempts (
    id TEXT PRIMARY KEY, target TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    posting_id TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS application_target ON submission_attempts(target) WHERE state!='cleared';
  CREATE TABLE IF NOT EXISTS submission_aliases (
    alias TEXT PRIMARY KEY, intent TEXT NOT NULL REFERENCES submission_attempts(id)
  );
  CREATE TABLE IF NOT EXISTS semantic_vectors (
    source TEXT NOT NULL, revision INTEGER NOT NULL, model TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY(source,model)
  );
  `,
  // Keep an unfinished scheduled application and its original attempt across restarts.
  `
  ALTER TABLE assistant_runs ADD COLUMN batch_context TEXT;
  ALTER TABLE assistant_runs ADD COLUMN parked TEXT;
  ALTER TABLE batch_tries ADD COLUMN parked TEXT;
  ALTER TABLE batch_tries ADD COLUMN ready INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX batch_tries_conversation ON batch_tries(conversation_id);
  `,
  // Only the explicit waiting marker identifies a pre-v24 pending application.
  // Do not infer delivery from a note, the job's status or a model's prose.
  `
  UPDATE application_events SET to_status = 'unconfirmed'
    WHERE type = 'status' AND from_status IS NULL AND to_status = 'applied'
      AND application_id IN (SELECT id FROM applications WHERE to_check_at IS NOT NULL AND status = 'applied');
  UPDATE applications SET status = 'unconfirmed', next_follow_up_at = NULL
    WHERE to_check_at IS NOT NULL AND status = 'applied';
  `,
  `
  CREATE TABLE IF NOT EXISTS search_details (
    posting_id TEXT PRIMARY KEY REFERENCES postings(id) ON DELETE CASCADE,
    search_id TEXT
  );
  `,
  `
  ALTER TABLE companies ADD COLUMN added_by TEXT;
  CREATE TABLE company_checks (
    key TEXT PRIMARY KEY,
    result TEXT NOT NULL,
    checked_at TEXT NOT NULL
  );
  `,
];

export const SCHEMA_VERSION = migrations.length;

export function openDatabase(directory) {
  let filename = ':memory:';
  if (directory !== ':memory:') {
    fs.mkdirSync(directory, { recursive: true });
    filename = path.join(directory, 'dayjob.sqlite');
  }
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current > migrations.length) {
    db.close();
    throw new Error(`This database was created by a newer Dayjob (schema ${current}). Update Dayjob before opening it.`);
  }
  try {
    if (current > 0 && current < 22 && filename !== ':memory:') {
      // SQLite snapshots include committed WAL pages. Fail before migration
      // if the disk cannot hold a consistent copy of the existing database.
      const base = filename + '.before-22-v' + current;
      // A leftover file might be stale, damaged or from an earlier restore.
      const backup = fs.existsSync(base) ? base + '.' + randomUUID().slice(0, 8) : base;
      const staging = path.join(directory, '.dj-' + randomUUID().slice(0, 12) + '.tmp');
      try {
        db.prepare('VACUUM INTO ?').run(staging);
        const snapshot = new DatabaseSync(staging, { readOnly: true });
        try {
          if (snapshot.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok'
            || snapshot.prepare('PRAGMA user_version').get().user_version !== current) throw new Error('Database backup failed verification.');
        } finally { snapshot.close(); }
        fs.renameSync(staging, backup);
      } catch (error) {
        fs.rmSync(staging, { force: true });
        throw error;
      }
    }
    for (let version = current; version < migrations.length; version += 1) {
      transaction(db, () => {
        db.exec(migrations[version]);
        db.exec(`PRAGMA user_version = ${version + 1}`);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return { db, filename };
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
