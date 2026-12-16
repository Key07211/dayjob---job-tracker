// What the assistant says in the simulation. Each reply is written out here and played back as if a model were
// answering: the words come in pieces, and where the real assistant would use one of its tools the same thing
// happens in the window (the browser opens the job's page, the form gets filled in). No model is asked anything.
(() => {
  'use strict';
  const JOB = 'li-4100000005';
  const SCRIPTS = [
    { id: 'jobs', match: /高分|新岗位|score highest|high|new jobs/i,
      ask: ['今天有哪些高分的新岗位？', 'Which of today’s new jobs score highest?'],
      parts: [
        { say: ['我看一下今天的岗位。', 'Let me look at today’s jobs.'] },
        { tool: 'list_postings', tier: 'read', view: 'feed', label: ['查了岗位（3 个）', 'Looked up jobs (3)'] },
        { say: ['还没投的岗位里，有 2 个在 70 分以上：\n\n1. **Cobalt Bank · Data Analyst**（81 分）：SQL、Tableau 和岗位一致，你已经收藏了。\n2. **Northwind AI · Machine Learning Engineer, New Grad**（76 分）：PyTorch 和模型训练经验对口，岗位更看重分布式训练。\n\nHarbor Logistics 的 Data Scientist I 是 69 分，差一点。要我先帮你投分数最高的 Cobalt Bank 吗？',
          'Two of the jobs you have not applied to score 70 or more:\n\n1. **Cobalt Bank · Data Analyst** (81): SQL and Tableau match the role, and you have saved it.\n2. **Northwind AI · Machine Learning Engineer, New Grad** (76): your PyTorch and model training work fits; the role leans on distributed training.\n\nHarbor Logistics’ Data Scientist I is at 69, just under. Shall I start with the highest one, Cobalt Bank?'] },
      ] },
    { id: 'apply', match: /帮我投|替我投|去投|申请这|apply (to|for)/i,
      ask: ['帮我投今天分数最高的那个岗位', 'Apply to today’s highest-scoring job for me'],
      parts: [
        { say: ['分数最高的是 Cobalt Bank 的 Data Analyst（81 分）。我先打开它的申请页。', 'The highest is Cobalt Bank’s Data Analyst (81). I will open its application page first.'] },
        { tool: 'open_application', tier: 'browser', view: 'browser', step: 'open', facts: { job: 'Cobalt Bank · Data Analyst', postingId: JOB },
          label: ['打开投递页：Cobalt Bank · Data Analyst', 'Opened the application page: Cobalt Bank · Data Analyst'],
          async act(sim) {
            const posting = sim.posting(JOB);
            const url = posting.applyUrl || posting.jobUrl;
            if (sim.browser.activeTab()?.url !== url) sim.browser.open(url);
            sim.browser.reveal();
            await sim.wait(1500 / sim.speed);
          } },
        { say: ['页面就是这个岗位。我按你的申请资料来填表。', 'The page is this job. I will fill in the form from your application profile.'] },
        { tool: 'browser_autofill', tier: 'browser', view: 'browser', step: 'fill', facts: { filled: 6 }, label: ['填好 6 项', 'Filled 6 fields'],
          async act(sim) { await sim.browser.autofill().catch(() => {}); } },
        { say: ['表填好了：姓名、邮箱、电话和 LinkedIn 都按你的申请资料填进去了，工作许可选了 Yes。\n\n还剩两项要你看一下：\n- **Resume/CV**：要附哪份简历？\n- **Why do you want to work at Cobalt Bank?**：要我根据你的简历先写一段吗？\n\n提交之前我会再问你一次。',
          'The form is filled in: your name, email, phone and LinkedIn come from your application profile, and work authorization is set to Yes.\n\nTwo things are left for you:\n- **Resume/CV**: which resume should I attach?\n- **Why do you want to work at Cobalt Bank?**: shall I draft it from your resume?\n\nI will ask you once more before anything is submitted.'] },
      ] },
  ];
  const OTHER = { id: 'other', parts: [{ say: ['这里是模拟演示：助手的回答是预先写好的，不会连到真实的模型。可以试试这两句：\n\n- 今天有哪些高分的新岗位？\n- 帮我投今天分数最高的那个岗位',
    'This is a simulation: the assistant’s replies are written beforehand and no real model is asked. Try one of these:\n\n- Which of today’s new jobs score highest?\n- Apply to today’s highest-scoring job for me'] }] };
  window.SIM_CHAT = { scripts: SCRIPTS, pick: text => SCRIPTS.find(script => script.match.test(text)) || OTHER };
})();
