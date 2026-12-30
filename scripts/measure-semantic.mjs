// Explicitly supply an already verified E5 folder. No setup, downloads,
// employer traffic or persistent applicant data in this benchmark.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createEmbedding, keywords, retrieve } from '../server/local/embedding.mjs';
import { createModelFiles } from '../server/local/model-files.mjs';
import { openDatabase } from '../server/jobs/db.mjs';

const samples = [
  [
    'Resolved incidents in a distributed database using PostgreSQL and replication.',
    '数据库高可用与故障恢复',
    'PostgreSQL failover and disaster recovery',
  ],
  [
    'Designed an onboarding journey and ran usability interviews with mobile customers.',
    '移动端交互设计和用户研究',
    'Mobile product research',
  ],
  [
    'Coordinated inventory planning and routing for a regional distribution center.',
    '物流仓储和供应链规划',
    'Supply chain and warehouse operations',
  ],
  [
    'Worked with forecasting models to predict demand and visualize sales in SQL.',
    '数据分析和销量预测',
    'Sales forecasting dashboards',
  ],
  [
    'Built test harnesses and automated software quality checks before each release.',
    '软件质量保障和自动化测试',
    'Automated regression testing',
  ],
  ['为新同事安排培训，维护员工档案并支持人事招聘。', 'Human resources and recruiting', '人力资源与入职培训'],
  ['制作宣传视频，负责镜头剪辑、配色和字幕设计。', 'Video production, editing and subtitling', '剪辑制作与画面设计'],
  ['协调建筑项目现场检查、施工进度和材料验收。', 'Construction site management', '施工项目质量与进度管理'],
  ['筹备财务审计，核对会计账簿并制作季度报表。', 'Accounting and financial reporting', '财务与会计审计'],
  ['为网络产品答复客户咨询，办理售后服务和退款。', 'Customer support and refund operations', '售后服务和客户支持'],
];
const entries = samples.map(([text], index) => ({ source: 'sample-' + index, text }));
const jobs = samples.flatMap(([, cross, same], index) => [
  { query: cross, index, cross: true },
  { query: same, index, cross: false },
]);
const run = async dir => {
  assert.ok(await createModelFiles(dir).verify(), 'Supply a valid E5 directory');
  const { db } = openDatabase(':memory:');
  const rounds = [];
  const rss = () => Math.round(process.memoryUsage().rss / 1024 / 1024);
  const base = rss();
  let peak = base;
  const sample = setInterval(() => {
    peak = Math.max(peak, rss());
  }, 40);
  let revision = 1;
  try {
    for (let trial = 0; trial < 5; trial++) {
      const start = performance.now();
      const embed = createEmbedding(dir);
      const tests = [];
      try {
        const first = await embed.vector('query check', true);
        assert.equal(first.length, 384);
        const cold = performance.now() - start;
        const started = performance.now();
        for (const { query, index, cross } of jobs) {
          const expected = entries[index].source;
          const from = performance.now();
          const got = await retrieve({ db, embed, revision, current: () => revision, query, entries });
          const lexical = keywords(query, entries).slice(0, 3);
          tests.push({
            cross,
            ms: +(performance.now() - from).toFixed(2),
            keyword: lexical.some(x => x.index === index),
            top1: got[0]?.source === expected,
            top3: got.some(x => x.source === expected),
          });
        }
        rounds.push({ coldMs: Math.round(cold), timeMs: Math.round(performance.now() - started), tests });
        const old = revision;
        const cancelled = retrieve({ db, embed, revision, current: () => revision, query: 'Edited', entries });
        revision++;
        await assert.rejects(cancelled, /PROFILE_STALE/);
        db.prepare('DELETE FROM semantic_vectors WHERE revision=?').run(old);
      } finally {
        await embed.close();
      }
    }
  } finally {
    clearInterval(sample);
    db.close();
  }
  console.log(JSON.stringify({ base, peak, rounds }));
};
await run(resolve(process.argv[2] || 'missing-e5-directory'));
