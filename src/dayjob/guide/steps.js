// The user guide: what the assistant says the first time Dayjob opens, and again whenever it is asked for from
// Settings or from the assistant's own page. It is written out here in full, so it needs no model, no key and no
// network, and it reads the same for everyone.
//
// A step is one thing the assistant shows:
//   id      its name
//   view    the page to bring forward while it is explained (none: the page stays as it is)
//   key     the sidebar key a note flies to (the page's own key; the browser has a key but is not opened)
//   target  what to light up: CSS selectors, whose visible boxes are joined into one (none: nothing is lit and the
//           card stands in the middle of the window)
//   title   [中文, English]
//   say     paragraphs, each { text: [中文, English], when?: selector, state?: name }. One with `when` is said only
//           while that element is in sight; one with `state` only in that state of the assistant (see Guide.jsx)
//   can     the intro's list of what the assistant does: { icon, text }
//   where   where the settings for it are: { what: [中文, English], at: [中文, English], in?: page }. `at` names the
//           place with the words the page itself uses; tests/guide.test.mjs checks each against the page's source.
//   terms   the Settings guide's list of what the settings in a group do: { name: [中文, English], means: [...] }.
//           `name` is the setting's own label on the page, checked the same way.
//   note    a line under the buttons: [中文, English]
//
// There are two guides. guideSteps is the one of the first day: a greeting, then every page of Dayjob. settingsSteps
// goes down the Settings page group by group and says in plain words what each setting does; it is asked for on
// that page ("Explain settings", or the question mark beside a group's title, which starts it at that group).
//
// browser: whether this Dayjob has its own browser (the desktop app does; the page in a web browser does not).

export const GUIDE_VERSION = 1;

const key = view => `.pkey[data-view="${view}"]`;

export function guideSteps({ browser = true } = {}) {
  const steps = [
    {
      id: 'intro',
      title: ['你好，我是 Dayjob 的助手', 'Hi, I\'m Dayjob\'s assistant'],
      say: [
        { text: ['我就是住在侧边栏里的那台留声机。要做什么，用一句话告诉我，我在 Dayjob 里替你做。', 'I\'m the gramophone that lives in the sidebar. Tell me what you need in a sentence, and I do it in Dayjob for you.'] },
      ],
      can: [
        { icon: 'search', text: ['查岗位：今天哪些是新的，哪些分数高', 'Look up jobs: what is new today and what scores highest'] },
        { icon: 'track', text: ['记下投递、更新状态，告诉你哪些该跟进了', 'Record applications, update their status, and say which need a follow-up'] },
        { icon: 'board', text: ['改搜索条件，找到公司自己的招聘页并加进每日抓取', 'Change your searches, and find a company\'s own job board to add to the daily search'] },
        ...(browser ? [{ icon: 'apply', text: ['在 Dayjob 浏览器里替你投递：填表、附上合适的简历、写求职信，提交前先问你', 'Apply for you in the Dayjob browser: fill in the form, attach the resume that fits and write the cover letter, asking before anything is sent'] }] : []),
        { icon: 'memory', text: ['记住你交代过的偏好，下次不用再说', 'Keep in mind the preferences you tell me, so you only say them once'] },
        { icon: 'undo', text: ['我改动的每一处都能一键撤销', 'Every change I make can be undone in one click'] },
      ],
      lead: ['接下来我带你把 Dayjob 看一遍：每个页面是做什么的，设置在哪里改。大约两分钟。', 'Next I\'ll show you around Dayjob: what each page is for and where its settings are. It takes about two minutes.'],
      foot: ['以后想再看，到“设置”页右上角点“用户指南”。', 'To see this again later, click “User guide” at the top right of Settings.'],
    },
    {
      id: 'home', view: 'home', key: 'home', target: [key('home')],
      title: ['主页', 'Home'],
      say: [
        { text: ['这是总览：这周和这个月投了多少、回复率、每份投递走到了哪一步，还有分数高却还没投的岗位。', 'This is the overview: how many you applied to this week and this month, your reply rate, where each application stands, and strong matches you have not applied to yet.'] },
        { text: ['那排数字下面是当月目标。定一个每月的数，Dayjob 把它分成每周的任务。', 'Under the row of numbers are this month\'s goals. Set a monthly number and Dayjob splits it into weekly tasks.'] },
        { text: ['“技能需求”卡片按简历分开统计：岗位描述里最常要求哪些技能、学历和年限，各占多少。点开看全部；想更准，可以在页上选择让模型来读（默认关闭，先显示费用）。', 'The “Skills in demand” card counts by resume which skills, degrees and years the postings ask for most, and what share. Open it to see them all; for a closer reading you can have the model read them (off by default, the cost shown first).'] },
      ],
      where: [
        { what: ['目标', 'Goals'], at: ['就在本页的目标卡片里添加和修改', 'add and edit them in the goals card on this page'] },
        { what: ['技能统计用的词表', 'The word list skills are counted by'], at: ['主页 → 技能需求 → 词表', 'Home → Skills in demand → Word list'], in: 'skills' },
      ],
    },
    {
      id: 'feed', view: 'feed', key: 'feed', target: [key('feed')],
      title: ['今日岗位', 'Today'],
      say: [
        { text: ['每天抓回来的新岗位都在这里，AI 对照你的简历给每个岗位打一个匹配分。', 'Each day\'s new jobs arrive here, and the AI gives every one a fit score against your resume.'] },
        { text: ['点开看详情，然后“收藏”、“我已投递”，或者“不感兴趣”。在岗位上点右键也是这几样。', 'Open one to read it, then choose Save, I applied or Not interested. A right-click on a job offers the same.'] },
      ],
      where: [
        { what: ['几点抓取、每个来源抓多少', 'When it runs and how many per source'], at: ['设置 → 抓取与提醒 → 每日抓取', 'Settings → Search & alerts → Daily search'], in: 'settings' },
        { what: ['用哪个 AI 和模型', 'Which AI and model'], at: ['设置 → AI → 模型', 'Settings → AI → Models'], in: 'settings' },
        { what: ['低分线、打分上限、时机和用量', 'Low-score line, scoring limits, timing and usage'], at: ['设置 → AI → 打分', 'Settings → AI → Scoring'], in: 'settings' },
      ],
    },
    {
      id: 'saved', view: 'saved', key: 'saved', target: [key('saved')],
      title: ['已收藏', 'Saved'],
      say: [
        { text: ['你收藏的岗位留在这里，不会跟着旧岗位一起被清理。准备好了，就从这里去投。', 'Jobs you save stay here and are not cleared with the old ones. When you are ready, apply from here.'] },
      ],
      where: [
        { what: ['没收藏的旧岗位留多少天', 'How long unsaved jobs are kept'], at: ['设置 → 抓取与提醒 → 每日抓取 → 岗位保留天数', 'Settings → Search & alerts → Daily search → Keep jobs (days)'], in: 'settings' },
        { what: ['每天检查岗位是否已经关闭', 'The daily check for closed jobs'], at: ['设置 → 抓取与提醒 → 投递追踪', 'Settings → Search & alerts → Application tracking'], in: 'settings' },
      ],
    },
    {
      id: 'applications', view: 'applications', key: 'applications', target: [key('applications')],
      title: ['投递追踪', 'Applications'],
      say: [
        { text: ['每一份投递走到哪了：已投递、在线测评、面试中、Offer。每次变化都记在它的时间线上。', 'Where every application stands: Applied, Assessment, Interviewing, Offer. Each change is kept on its timeline.'] },
        browser
          ? { text: ['在 Dayjob 浏览器里投出去的申请会自动记进来；在别处投的，点“手动添加投递”。', 'An application sent in the Dayjob browser is recorded here by itself; for one sent elsewhere, use “Add an application”.'] }
          : { text: ['在岗位上点“我已投递”就记进来了；在别处投的，点“手动添加投递”。', 'Choosing “I applied” on a job records it here; for one sent elsewhere, use “Add an application”.'] },
      ],
      where: [
        { what: ['几天后提醒跟进、多久算没有回音', 'When to remind you, and when to flag no reply'], at: ['设置 → 抓取与提醒 → 投递追踪', 'Settings → Search & alerts → Application tracking'], in: 'settings' },
      ],
    },
    ...(browser ? [{
      id: 'browser', key: 'browser', target: [key('browser')],
      title: ['浏览器', 'Browser'],
      say: [
        { text: ['Dayjob 自带的浏览器，点这个键就打开，和其他页面一样占满整页；想让它和页面并排，点它右上角的“切出”。在里面看招聘页，一键把你的资料填进申请表，并附上合适的简历。', 'Dayjob\'s own browser: this key opens it as a page of its own, as large as any other. To have it beside a page, click “Put at the side” at its top right. Read job pages in it, fill an application form with your details in one click, and attach the resume that fits.'] },
        { text: ['助手打开的网页按对话分组，按开始时间从早到晚排列。点地址栏旁的对话按钮回到助手，点助手里的地球图标回到网页。', 'Pages open in conversation groups, earliest start first. Use the chat button beside the address to return to the assistant, or the globe in chat to see the pages.'] },
        { text: ['网站密码只保存在这台电脑上，登录时自动填好，不会交给任何 AI。', 'Site passwords stay on this computer and are filled in when you sign in. They are never given to any AI.'] },
      ],
      where: [
        { what: ['填表用的个人资料', 'The details used to fill forms'], at: ['简历与资料 → 申请资料', 'Resume & profile → Application profile'], in: 'resume' },
        { what: ['保存的密码', 'Saved passwords'], at: ['设置 → 助手与投递 → 密码保管', 'Settings → Assistant & applications → Passwords'], in: 'settings' },
        { what: ['清除登录状态和缓存', 'Clearing sign-ins and cache'], at: ['设置 → 助手与投递 → 浏览器', 'Settings → Assistant & applications → Browser'], in: 'settings' },
      ],
    }] : []),
    {
      id: 'searches', view: 'searches', key: 'searches', target: [key('searches')],
      title: ['搜索与公司', 'Searches & companies'],
      say: [
        { text: ['每天抓什么，在这里定：“保存的搜索”里是关键词、地点和要看的招聘网站，“关注的公司”里是公司自己的招聘页。', 'What the daily search looks for is decided here: “Saved searches” hold the keywords, the place and the job sites, and “Followed companies” are companies\' own job boards.'] },
        { text: ['每次抓到多少、哪里没成功，看本页的“最近的抓取”。', 'How much each run found, and what failed, is under “Recent searches” on this page.'] },
        { text: ['页面上方切到“定时”：每日抓取、“岗位还在吗”和“申请状态检查”什么时候自己运行，都在那里定，也可以立即运行一次。还能加每日摘要，或者让我到点做一件事。', 'Switch to “Schedules” at the top of the page: when the daily search, “Are the jobs still open” and the “Status check” run by themselves is set there, and each can be run at once. A daily digest can be added there too, or a task for me to do at a set time.'] },
        { text: ['“定时投递”也在那里：到点 Dayjob 自己挑岗位，由我一个个申请并直接提交，不再逐个问你。保存前会再问你一次；人机验证、测评、单点登录和资料里没有答案的必填问题都会停下留给你。', '“Scheduled applying” is there too: at its time Dayjob picks jobs and I apply to each and send it without asking you about each one. It asks you once more before it is saved; a human check, an assessment, a single sign-on or a required question your profile does not answer is left for you.'] },
        { text: ['也可以直接跟我说，比如让我每天早上 8 点发一份摘要。我会弹出一张卡片，写清做什么、什么时候、花不花额度，你按了保存才算。', 'Or just tell me, for example to send you a digest every morning at 8. I show a card that says what it does, when, and whether it spends your allowance; nothing is saved until you press Save.'] },
      ],
      where: [
        { what: ['搜索和关注的公司', 'Searches and followed companies'], at: ['就在本页添加、修改和停用', 'add, edit and switch them off on this page'] },
        { what: ['什么时候自己运行', 'When things run by themselves'], at: ['搜索与公司 → 定时', 'Searches → Schedules'], in: 'schedules' },
        { what: ['每个来源抓多少', 'Results per source'], at: ['设置 → 抓取与提醒 → 每日抓取 → 每个来源抓多少', 'Settings → Search & alerts → Daily search → Results per source'], in: 'settings' },
      ],
    },
    {
      id: 'resume', view: 'resume', key: 'resume', target: [key('resume')],
      title: ['简历与资料', 'Resume & profile'],
      say: [
        { text: ['这里最多放三份简历，AI 打分时给每个岗位挑最合适的那一份。', 'Keep up to three resumes here; when the AI scores a job it picks the one that fits best.'] },
        browser
          ? { text: ['“申请资料”也在这页：姓名、联系方式、教育和工作经历，浏览器填表时用的就是它。', 'The “Application profile” is on this page too: your name, contact details, education and work history, which is what the browser fills forms with.'] }
          : { text: ['“申请资料”也在这页：姓名、联系方式、教育和工作经历。', 'The “Application profile” is on this page too: your name, contact details, education and work history.'] },
        { text: ['求职信、成绩单和申请资料一开始是收起的，点它们的标题就展开。', 'Cover letters, transcripts and the application profile start folded; press a title to open one.'] },
      ],
      where: [
        { what: ['用哪个 AI 和模型', 'Which AI and model'], at: ['设置 → AI → 模型', 'Settings → AI → Models'], in: 'settings' },
        { what: ['打分上限、时机和用量', 'Scoring limits, timing and usage'], at: ['设置 → AI → 打分', 'Settings → AI → Scoring'], in: 'settings' },
        { what: ['API key 和花费提醒', 'API keys and spending alerts'], at: ['设置 → AI → 账号与花费', 'Settings → AI → Accounts & spending'], in: 'settings' },
      ],
    },
    {
      id: 'settings', view: 'settings', key: 'settings', target: [key('settings')],
      title: ['设置', 'Settings'],
      say: [
        { text: ['从左侧分组菜单选择一个设置页面。窗口较窄时，在顶部选择。圆点表示还有未保存的修改。', 'Choose a screen from the groups on the left, or from the picker at the top in a narrow window. A dot marks unsaved changes.'] },
        { text: ['选模型时自动保存。改打分规则后点“保存”，改抓取和提醒后点“保存设置”。', 'Model choices save immediately. Click “Save” for scoring rules and “Save settings” for search and alert changes.'] },
      ],
      where: [
        { what: ['哪一组设置看不懂', 'A group of settings you are not sure about'], at: ['点它标题右边的问号，或本页右上角的“讲解设置”，我一项一项讲', 'click the question mark beside its title, or “Explain settings” at the top right of this page, and I go through it'], in: 'settings' },
        { what: ['让电脑上的 Claude 也能用 Dayjob', 'Letting Claude on this computer use Dayjob'], at: ['设置 → AI → 连接 Claude（MCP）', 'Settings → AI → Connect Claude (MCP)'], in: 'settings' },
        { what: ['关窗口时退出还是留在托盘', 'Quit or stay in the tray when the window closes'], at: ['设置 → 应用 → 后台与更新', 'Settings → App → Background & updates'], in: 'settings', desktop: true },
      ].filter(item => browser || !item.desktop),
    },
    {
      id: 'deck', target: ['.sidebar-foot .turntable'],
      title: ['唱片机', 'The record player'],
      say: [
        { text: ['点一下唱片，马上开始一次抓取；抓取中再点一下就停下，已经抓到的会留着。', 'Click the record to start a search now. Click it again while it runs to stop it; what it has found is kept.'] },
        { text: ['唱片旁边那行小字，是下一次自动抓取的时间，或者正在抓取的进度。', 'The small line by the record is when the next daily search runs, or how far the one under way has come.'] },
      ],
      where: [
        { what: ['每天自动抓取的时间', 'The time of the daily search'], at: ['设置 → 抓取与提醒 → 每日抓取', 'Settings → Search & alerts → Daily search'], in: 'settings' },
      ],
    },
    {
      id: 'bell', target: ['.sidebar-foot [data-fx="bell"]'],
      title: ['通知', 'Notifications'],
      say: [
        { text: ['每天抓取的结果、分数高的新岗位、该跟进的投递、已经关闭的岗位，都会在这里告诉你。', 'The result of each day\'s search, new jobs that score high, applications due a follow-up and jobs that have closed are all reported here.'] },
      ],
      where: [
        { what: ['Windows 桌面通知、多少分算高匹配', 'Desktop notifications and the strong-match score'], at: ['设置 → 抓取与提醒 → 通知', 'Settings → Search & alerts → Notifications'], in: 'settings' },
      ],
    },
    {
      id: 'look', target: ['.sidebar .brand'],
      title: ['外观与声音', 'Look and sound'],
      say: [
        { text: ['左上角这一排：点标志回到主页，小喇叭开关提示音，旁边的按钮切换中文和 English。', 'This row at the top left: the logo goes back to Home, the speaker turns sounds on and off, and the button beside it switches between 中文 and English.'] },
        { text: ['每页标题上方的时钟旁边，是白天和黑夜的开关。默认按时间自己换。', 'Beside the clock above each page\'s title is the day and night switch. By default it follows the time of day.'] },
      ],
      where: [
        { what: ['外观、打开动画', 'The look and the opening'], at: ['设置 → 应用 → 语言、外观与数据', 'Settings → App → Language, look and data'], in: 'settings' },
        { what: ['提示音、琴键音效、跟随正在播放的音乐', 'Sounds, key sounds and following the music that is playing'], at: ['设置 → 应用 → 声音', 'Settings → App → Sound'], in: 'settings' },
      ],
    },
    {
      id: 'assistant', target: ['.sidebar-foot .assistant-card'],
      title: ['我就住在这里', 'This is where I live'],
      say: [
        { text: ['点“小对话”，窗口向右变宽一块，我在那里陪着你，页面不会被挤窄；点“全屏”，整页都用来聊。对话默认不保存，想留下的点“保留这段对话”。', 'Click “Side chat” and the window grows at the right to make room for me, so the page is not squeezed; click “Full page” to give the conversation the whole page. Conversations are not saved unless you click “Keep”.'] },
        { text: ['现在还找不到 Claude Code，所以我暂时回答不了。装好并登录它，或者到“设置 → AI → 模型”改用 Claude API。', 'Claude Code was not found, so I cannot answer yet. Install it and sign in, or switch to the Claude API under Settings → AI → Models.'], state: 'no-cli' },
        { text: ['所选服务还需要设置。请到“设置 → AI → 账号与花费”检查 API key 和连接信息。', 'The selected service needs setup. Check its key and connection under Settings → AI → Accounts & spending.'], state: 'no-key' },
      ],
      where: [
        { what: ['选择助手和跑腿的服务与模型', 'Choose services and models for the assistant and helper'], at: ['设置 → AI → 模型', 'Settings → AI → Models'], in: 'settings' },
        { what: ['我替你记着的东西', 'What I keep in mind for you'], at: ['设置 → 助手与投递 → 助手 → 助手的记忆', 'Settings → Assistant & applications → Assistant → What the assistant keeps in mind'], in: 'settings' },
        ...(browser ? [{ what: ['投递前先问你，还是全交给我', 'Ask before sending, or leave it all to me'], at: ['对话框旁的“手动确认 / 全权接管”', '“Ask me first / Full takeover” beside the chat box'], in: 'chat' }] : []),
      ],
    },
  ];
  return steps;
}

// The Settings guide: one step for each group of settings on the page, top to bottom. A group is marked on the page
// with data-guide="<id>" (on its card, or on each of its parts where several groups share a card), and that is what
// the step lights. Groups the page does not show (the desktop app's own, in a web browser) are left out by Guide.jsx.
const group = id => [`[data-guide="${id}"]`];

export function settingsSteps({ browser = true } = {}) {
  const steps = [
    {
      id: 'models', target: group('models'),
      title: ['模型', 'Models'],
      say: [
        { text: ['打分和助手可以各用一个模型。选好就保存，手填模型 ID 时按回车或点到框外。', 'Scoring and the assistant can use different models. Each choice saves straight away. For a typed model ID, press Enter or leave the box.'] },
      ],
      terms: [
        { name: ['用哪个 AI', 'Provider'], means: ['Claude Code 和 Codex 使用订阅额度。Claude、OpenAI 和 Gemini 的 API 按用量计费。其他模型使用你自己的服务。', 'Claude Code and Codex use your subscription. Claude, OpenAI and Gemini APIs bill by usage. Other models use your own service.'] },
        { name: ['推理强度', 'Reasoning effort'], means: ['只列出所选模型支持的档位。越高越细致，也越慢。', 'Only choices the model supports appear. Higher levels take a closer look and take longer.'] },
        { name: ['助手引擎', 'Assistant engine'], means: ['可选 Claude、ChatGPT、Gemini 或其他模型。换服务商后，对话文字会交给新服务商。', 'Choose Claude, ChatGPT, Gemini or Other models. Switching providers sends the conversation text to the new provider.'] },
        { name: ['跑腿模型', 'Helper model'], means: browser
          ? ['跑腿可以用另一家服务填表。选择关闭后由助手填写。Claude 读取技能时仍用 Claude 模型。', 'The helper can fill forms using a separate service. When off, the assistant fills them. Claude skills reading stays with Claude.']
          : ['Claude 读取技能时仍用 Claude 跑腿模型，默认 Haiku 5.5。', 'Claude reads skills with a Claude helper, Haiku 5.5 by default.'] },
      ],
    },
    {
      id: 'scoring', target: group('scoring'),
      title: ['打分', 'Scoring'],
      say: [
        { text: ['选好打分的数量、时机和分析语言，改完点“保存”。下面能查看用量，也可以给未打分的岗位打分。', 'Choose how many jobs to score, when and in which language, then click “Save”. Below you can check usage and score unscored jobs.'] },
        { text: ['低分线用来筛选今日岗位。点剔除按钮会移走低于这条线的新岗位，已收藏的岗位不动。', 'Use the low-score line to filter Today. The Remove button moves new jobs below the line to Not interested. Saved jobs stay.'] },
      ],
      terms: [
        { name: ['每次最多打分', 'Scores per run'], means: ['每次抓取或批量打分最多打几个。勾选“不限”就打完全部，手动勾选的岗位始终全部打分。', 'Limits a search or batch. “No limit” scores them all. Every job picked by hand is always scored.'] },
        { name: ['同时打几个', 'At the same time'], means: ['最多同时打 1 到 8 个，每个岗位用一次 AI。', 'Score 1 to 8 jobs at once. Each job uses one AI call.'] },
        { name: ['什么时候打分', 'When to score'], means: ['每次抓取后自动打、只打收藏的，或者只在你点的时候打。', 'Score after every search, only saved jobs or only when you ask.'] },
        { name: ['评分公式', 'Score formula'], means: ['改权重、硬性条件上限和调整范围。已有分项的岗位会重新计算，不再调用 AI。', 'Edit weights, the hard requirement cap and the adjustment range. Scores with parts are recalculated without another AI call.'] },
      ],
      note: ['打开技能需求的模型读取后，新打分的岗位会多读一次职位描述。', 'With model reading on for skills, newly scored jobs get one extra reading of the description.'],
    },
    {
      id: 'keys', target: group('keys'),
      title: ['API key（密钥）', 'API key'],
      say: [
        { text: ['API key 用于 Claude、OpenAI、Gemini 和其他模型。已登录的本机 Claude Code 和 Codex 使用订阅额度。', 'Keys connect Claude, OpenAI, Gemini and other models. Signed-in Claude Code and Codex use your subscription.'] },
      ],
      terms: [
        { name: ['使用中', 'In use'], means: ['存了好几把时，每种服务只用标着“使用中”的那一把；点“用这个”换一把。', 'With several keys saved, each service uses the one marked “In use”. Click “Use this” to switch.'] },
        { name: ['检查', 'Check'], means: ['问一下 Claude 这把 key 能不能用，不花钱。', 'Asks Claude whether the key works. It costs nothing.'] },
        { name: ['工作区 ID', 'Workspace ID'], means: ['只有能用于所有工作区的 key 才要填，在 Claude Console 的 Workspaces 页能查到。', 'Needed only for a key that works in every workspace. It is on the Workspaces page of the Claude Console.'] },
      ],
    },
    {
      id: 'accounts', target: group('accounts'),
      title: ['路径与状态', 'Paths & status'],
      say: [
        { text: ['这里显示打分和助手是否可用。Claude Code 登录过期时，可以从这里重新登录。', 'Check whether scoring and the assistant are ready. If your Claude Code sign-in expires, you can sign in again here.'] },
      ],
      terms: [
        { name: ['Claude Code 路径（可选）', 'Claude Code path (optional)'], means: ['找不到 Claude Code 时填完整路径，打分和助手共用。', 'If Claude Code is missing, enter its full path for both scoring and the assistant.'] },
        { name: ['Codex 路径（可选）', 'Codex path (optional)'], means: ['找不到 Codex 时填完整路径，改好点“保存路径”。', 'If Codex is missing, enter its full path and click “Save paths”.'] },
      ],
    },
    {
      id: 'spend', target: group('spend'),
      title: ['API 消费', 'API spending'],
      say: [
        { text: ['Dayjob 自己记的一本账：用 API key 打分和聊天，折成美元花了多少。走订阅的 Claude Code 不花这里的钱。', 'Dayjob\'s own tally of what scoring and chatting with your API keys cost, in US dollars. Claude Code on a subscription costs nothing here.'] },
        { text: ['这些数只算 Dayjob 里的调用，同一把 key 在别处用掉的不在内，实际以服务商的账单为准。', 'The sums count only calls made in Dayjob, not what the same key spends elsewhere. The service\'s bill is what counts.'] },
      ],
      terms: [
        { name: ['设置额度', 'Set allowance'], means: ['给一把 key 定一个预算。填了以后能看到还剩百分之几，快用完时发通知。', 'A budget for one key. With it you see what share is left, and a notification says when it runs low.'] },
      ],
    },
    {
      id: 'mcp', target: group('mcp'),
      title: ['连接 Claude（MCP）', 'Connect Claude (MCP)'],
      say: [
        { text: ['MCP 是让别的 AI 程序使用 Dayjob 的接口。连上以后，在 Claude Code 或 Claude Desktop 里说一句话，Claude 就能查看和修改 Dayjob 里的岗位和投递。', 'MCP is how other AI apps use Dayjob. Once connected, Claude Code or Claude Desktop can look up and change the jobs and applications in Dayjob when you ask.'] },
        { text: ['侧边栏里的助手用不着它，不连也照常工作。', 'The assistant in the sidebar does not need it and works without it.'] },
      ],
      terms: [
        { name: ['连接到 Claude', 'Connect to Claude'], means: ['把 Dayjob 写进 Claude 的配置文件，改之前自动备份。', 'Writes Dayjob into Claude\'s config files, with a backup made first.'] },
        { name: ['重新检查', 'Check again'], means: ['再看一眼现在连上了没有。', 'Looks again at whether it is connected.'] },
      ],
    },
    {
      id: 'daily', target: group('daily'),
      title: ['每日抓取', 'Daily search'],
      say: [
        { text: ['Dayjob 每天自己去招聘网站找一遍新岗位。这一组定它什么时候去、旧岗位留多久。', 'Each day Dayjob goes to the job sites by itself to look for new jobs. This group sets when it goes and how long old jobs are kept.'] },
      ],
      terms: [
        { name: ['每天自动抓取', 'Search every day'], means: ['关掉后，只有你点侧边栏的唱片时才抓。', 'Off, a search runs only when you click the record in the sidebar.'] },
        { name: ['时间', 'Time'], means: ['每天几点开始。那时电脑关着也不要紧，当天再打开 Dayjob 会补上。', 'When it starts each day. If the computer is off at that time, Dayjob catches up when it next opens that day.'] },
        { name: ['岗位保留天数', 'Keep jobs (days)'], means: ['没收藏、没投递的岗位，过了这么多天自动清掉。', 'Jobs you neither saved nor applied to are cleared after this many days.'] },
      ],
      note: ['每日抓取、投递追踪和通知各自保存。点“保存设置”只保存当前页的修改。', 'Daily search, Application tracking and Notifications each have a “Save settings” button for that screen.'],
    },
    {
      id: 'sources', target: group('sources'),
      title: ['每个来源抓多少', 'Results per source'],
      say: [
        { text: ['来源指的是各个招聘网站。这里定每次抓取最多从每个网站带回多少个岗位。LinkedIn 和 Indeed 上已经有的岗位不占这个数，会接着往后翻去找新的。', 'A source is a job site. This sets how many jobs one run brings back from each site, at most. On LinkedIn and Indeed, jobs Dayjob already has do not count: it reads on to find new ones.'] },
      ],
      terms: [
        { name: ['按每个搜索', 'By each search'], means: ['每个搜索用它自己填的数，在“搜索与公司”里改。最省心。', 'Each search uses its own number, set under “Searches”. The simplest choice.'] },
        { name: ['按个数', 'By number'], means: ['给每个网站定一个整次抓取的数，比如 LinkedIn 50、Indeed 20，由用它的搜索平分。0 就是不抓它。', 'Give each site a number for the whole run, say 50 from LinkedIn and 20 from Indeed, shared by the searches that use it. 0 leaves a site out.'] },
        { name: ['按比例', 'By share'], means: ['只定一个总数，再按份数分：填 3 和 1，就是 75% 和 25%。', 'Set one total and split it by shares: 3 and 1 make 75% and 25%.'] },
      ],
    },
    {
      id: 'jobspy', target: group('jobspy'),
      title: ['JobSpy 抓取工具', 'JobSpy'],
      say: [
        { text: ['JobSpy 是替 Dayjob 去 Glassdoor、ZipRecruiter 和 Google Jobs 抓岗位的小工具。安装版自带，一般不用动。', 'JobSpy is a small tool that fetches jobs from Glassdoor, ZipRecruiter and Google Jobs for Dayjob. The installed app carries its own, so there is usually nothing to change.'] },
      ],
      terms: [
        { name: ['Dayjob 自带的', 'The one inside Dayjob'], means: ['推荐。装好 Dayjob 就能用，不需要另外安装 Python。', 'Recommended. It works as soon as Dayjob is installed, with no Python to set up.'] },
        { name: ['我自己的 Python', 'My own Python'], means: ['只有你自己装了 Python 和 JobSpy、想用自己那一份时才选。', 'Only if you installed Python and JobSpy yourself and want to use that copy.'] },
        { name: ['Python 命令', 'Python command'], means: ['用自己的 Python 时，填启动它的命令，比如 python 或 py。', 'With your own Python, the command that starts it, such as python or py.'] },
      ],
    },
    {
      id: 'tracking', target: group('tracking'),
      title: ['投递追踪', 'Application tracking'],
      say: [
        { text: ['投出去以后，Dayjob 替你盯着：该跟进了提醒你，太久没消息的标出来。', 'After you apply, Dayjob keeps watch for you: it reminds you to follow up and flags the applications that have gone quiet.'] },
      ],
      terms: [
        { name: ['申请状态检查', 'Status check'], means: ['选择是否每天检查、读邮件或查看申请页面。这三个开关自动保存。', 'Choose whether to check daily, read mail or look at application pages. These switches save immediately.'] },
        { name: ['跟进提醒（天）', 'Follow-up reminder (days)'], means: ['投递或状态变化后过这么多天，通知你去问一声。填 0 就不提醒。', 'This many days after you apply or a status changes, a notification suggests you follow up. 0 turns it off.'] },
        { name: ['无回音提示（天）', 'No-reply flag (days)'], means: ['一份投递停在“已投递”超过这么多天，就标成没有回音。', 'An application still at “Applied” after this many days is flagged as having no reply.'] },
        { name: ['每天检查已投递和已收藏的岗位是否关闭', 'Check daily whether applied and saved jobs have closed'], means: ['去招聘网站看一眼原帖，岗位下架了就告诉你。它就是“定时”里的“岗位还在吗”，查哪些、多少、什么时候查在那里改。', 'Dayjob looks at the original postings and tells you when one has been taken down. It is “Are the jobs still open” under “Schedules”, where what it checks, how many and when are set.'] },
      ],
    },
    {
      id: 'notify', target: group('notify'),
      title: ['通知', 'Notifications'],
      say: [
        { text: ['Dayjob 有消息时怎么告诉你，以及多少分的岗位值得单独提一句。', 'How Dayjob tells you its news, and which score makes a job worth a line of its own.'] },
      ],
      terms: [
        { name: ['Windows 桌面通知', 'Windows desktop notifications'], means: ['开着，消息从屏幕右下角弹出来；关掉，就只在侧边栏的“通知”里看。', 'On, messages pop up at the corner of the screen. Off, you read them under “Notifications” in the sidebar.'] },
        { name: ['高匹配分数线', 'Strong-match score'], means: ['AI 给每个岗位打 0 到 100 分。达到这个分数的新岗位，在每日汇总里单独列出来。', 'The AI scores every job from 0 to 100. New jobs at or above this score are listed by name in the daily summary.'] },
      ],
    },
    {
      id: 'assistant', target: group('assistant'),
      title: ['助手', 'Assistant'],
      say: [
        { text: ['这里管理助手替你做的事。引擎和模型在“设置 → AI → 模型”里选。', 'Manage what the assistant does for you here. Choose its engine and model under Settings → AI → Models.'] },
      ],
      terms: [
        ...(browser ? [
          { name: ['替你投递', 'Applying for you'], means: ['“手动确认”是提交前先问你；“全权接管”是助手自己点提交。', '“Ask me first” asks before anything is sent. “Full takeover” lets the assistant click Submit itself.'] },
          { name: ['邮箱验证码', 'Codes by mail'], means: ['允许助手用 Claude Code 的 Gmail 连接器读取验证码和验证链接。', 'Lets the assistant use the Gmail connector in Claude Code to read codes and verification links.'] },
          { name: ['同时申请', 'At the same time'], means: ['同时进行的申请数，超过的会排队。', 'How many applications run together. Any others wait their turn.'] },
        ] : []),
        { name: ['助手的记忆', 'What the assistant keeps in mind'], means: ['点开查看或编辑助手记住的内容。', 'Open this to read or edit the notes the assistant keeps for you.'] },
      ],
    },
    {
      id: 'memory', target: group('memory'),
      title: ['助手的记忆', 'What the assistant keeps in mind'],
      say: [
        { text: ['把每次都一样的答案写在这里，比如需不需要签证担保。助手填申请表时照着答，不再每次问你。', 'Write down the answers that never change, such as whether you need visa sponsorship. The assistant uses them when it fills in forms and stops asking each time.'] },
        { text: ['这些内容会随对话发给模型，所以不要写密码。', 'These notes go to the model with a conversation, so do not write passwords here.'] },
        { text: ['平时这一组是收起的，标题旁写着有几条，点标题就展开。', 'Most of the time this group is folded, with the number of notes beside its title; press the title to open it.'] },
      ],
      terms: [
        { name: ['记住', 'Remember'], means: ['把输入框里那一行存成一条记忆。在对话里让助手记住什么，它也会自己记到这里。', 'Saves the line in the box as a note. Tell the assistant to remember something in a chat and it adds a note here itself.'] },
      ],
    },
    ...(browser ? [{
      id: 'vault', target: group('vault'),
      title: ['密码保管', 'Passwords'],
      say: [
        { text: ['招聘网站的账号和密码存在这里，只留在这台电脑上，由系统加密。在 Dayjob 浏览器里打开登录页时自动填好，不会交给任何 AI。', 'Your job-site accounts are kept here, on this computer only, encrypted by the system. They are filled in on login pages in the Dayjob browser and are never given to any AI.'] },
      ],
      terms: [
        { name: ['设置开箱密码', 'Set a vault password'], means: ['给密码箱加一把锁：要在这里查看或修改密码，得先输入它。上了锁，浏览器照样自动填。', 'Puts a lock on the vault: you enter it before passwords can be seen or changed here. The browser still fills them in while it is locked.'] },
        { name: ['从浏览器导入', 'Import from a browser'], means: ['把 Edge 或 Chrome 导出的密码文件一次导进来。', 'Brings in, all at once, the password file exported from Edge or Chrome.'] },
      ],
    }, {
      id: 'browser', target: group('browser'),
      title: ['浏览器', 'Browser'],
      say: [
        { text: ['Dayjob 自带的浏览器有它自己的一份登录状态，和 Chrome、Edge 互不相干。', 'Dayjob\'s own browser keeps its own sign-ins, apart from Chrome and Edge.'] },
      ],
      terms: [
        { name: ['自动提交', 'Auto-submit'], means: ['自动收录会记下已投出的申请。开启自动提交后，填完必填项就会提交，Claude 也不再询问。重启后自动提交会关闭。', 'Record sent applications automatically. Auto-submit sends completed forms and lets Claude submit without asking. It turns off at restart.'] },
        { name: ['允许 Claude 使用', 'Let Claude use it'], means: ['关闭后 Claude 不能打开或操作浏览器。', 'Turn this off to prevent Claude from opening or using the browser.'] },
        { name: ['清除登录状态和缓存', 'Clear sign-ins and cache'], means: ['让里面所有网站都退出登录，并清空缓存。某个网站打不开或登录出错时可以试试；密码保管里的密码不受影响。', 'Signs you out of every site in it and empties the cache. Worth a try when a site will not load or a sign-in goes wrong. Passwords kept in the vault are not touched.'] },
        { name: ['记录申请页面的结构', 'Record how application pages are built'], means: ['打开时，见过的申请页面记成结构：几步、每步有哪些框和按钮、谁做了什么、成没成，留在本机做以后的测试。不记填的内容、选的答案、文件名和密码，资料里的名字换成占位符。旁边的按钮打开记录文件夹。',
          'When on, the application pages it sees are kept as structure: how many steps, which boxes and buttons each has, who did what and whether it worked, on this computer, for tests later. What is typed, the answers chosen, file names and passwords are never kept, and names from your profile become placeholders. The button beside it opens the records folder.'] },
      ],
    }] : []),
    {
      id: 'look', target: group('look'),
      title: ['语言、外观与数据', 'Language, look and data'],
      say: [
        { text: ['界面用什么语言、什么明暗，还有你的数据放在哪里。', 'The language and the look of the interface, and where your data is kept.'] },
      ],
      terms: [
        { name: ['界面语言', 'Language'], means: browser ? ['界面用中文还是 English，通知和托盘菜单跟着换。', 'The interface in 中文 or English. Notifications and the tray menu follow it.'] : ['界面用中文还是 English，通知跟着换。', 'The interface in 中文 or English. Notifications follow it.'] },
        { name: ['外观', 'Appearance'], means: ['“按时间”是白天浅色、晚上深色，到点自己换；也可以跟随系统，或者固定一种。', '“By the clock” is light by day and dark by night, changing by itself. Or follow the system, or keep one look.'] },
        { name: ['打开动画', 'Opening'], means: ['打开 Dayjob 时那一小段像素动画，不想看可以关掉。', 'The short pixel animation when Dayjob opens. Turn it off if you would rather not see it.'] },
        { name: ['数据库', 'Database'], means: ['你的岗位、投递和设置都存在这台电脑上的这个文件里。', 'Your jobs, applications and settings are kept in this file, on this computer.'] },
      ],
    },
    ...(browser ? [{
      id: 'performance', target: group('performance'),
      title: ['性能与本地模型','Performance & local models'],
      say: [{text:['默认选中 Ultra。点击下载后才会启用本地语义模型，唱针显示当前可用档位。','Ultra is selected initially. Download to enable semantic search. The needle shows the active tier.']}],
      terms: [
        {name:['卸载并降级','Uninstall & downgrade'],means:['移除专用模型时保留资料和共享模型。','Removing managed models preserves your profile and shared models.']},
        {name:['审核模式','Review mode'],means:['基础审核默认在本地运行。智能审核使用当前助手模型复核重要问题，独立高级审核使用另选的模型在填写前后复核。切换档位不会改变审核模式或提交申请。','Basic review runs locally by default. Smart review rechecks important questions with the current assistant model. Independent advanced review uses a separately selected model before and after filling. Switching tiers never changes the review mode or submits an application.']},
      ],
    }] : []),
    {
      id: 'sound', target: group('sound'),
      title: ['声音', 'Sound'],
      say: [
        { text: ['Dayjob 的提示音，和跟着音乐动的那些效果。全都可以关，不影响任何功能。', 'Dayjob\'s sounds, and the motion that follows your music. All of it can be turned off without losing anything.'] },
      ],
      terms: [
        { name: ['提示音', 'Sounds'], means: ['落分、开始抓取时响的一个短音。', 'A short note when a score lands or a search starts.'] },
        { name: ['琴键音效', 'Key sounds'], means: ['按侧边栏的键时，用哪一套音色。', 'Which set of tones the sidebar keys play.'] },
        { name: ['按键间隔', 'Key gap'], means: ['连着快点侧边栏时，这段时间里只响第一下。', 'When you click sidebar keys quickly, only the first one in this time sounds.'] },
        ...(browser ? [{ name: ['跟随音乐', 'Follow music'], means: ['音乐软件放歌时，唱片机和页面顶上的声浪跟着动。声音只在本机分析，不录音。', 'While a music app plays, the record player and the wave at the top of each page move with it. The sound is analysed on this computer and never recorded.'] }] : []),
      ],
    },
    ...(browser ? [{
      id: 'close', target: group('close'),
      title: ['后台运行', 'Running in the background'],
      say: [
        { text: ['点窗口右上角的关闭按钮时，Dayjob 是留在后台，还是完全退出。', 'Whether Dayjob stays in the background or quits when you close its window.'] },
      ],
      terms: [
        { name: ['关闭窗口后继续在后台运行', 'Keep running in the tray'], means: ['开着：窗口关了，Dayjob 还在屏幕右下角的托盘里，按时抓取、发提醒。关掉：关窗口就是退出，错过的抓取等当天再打开时补上。',
          'On: with the window closed, Dayjob stays in the tray at the corner of the screen, so the daily search and reminders still run. Off: closing the window quits it, and a missed search runs when you next open Dayjob that day.'] },
      ],
    }, {
      id: 'updates', target: group('updates'),
      title: ['更新', 'Updates'],
      say: [
        { text: ['有新版本时，侧边栏的“检查更新”会变成下载按钮；下载完点“重启并更新”，你的数据都会保留。', 'When a new version is out, “Check for updates” in the sidebar turns into a download button. Once it has downloaded, click “Restart to update”. Your data stays.'] },
      ],
      terms: [
        { name: ['每天自动检查一次', 'Check once a day'], means: ['关掉后，只有你点“立即检查”时才检查。', 'Off, Dayjob looks for a new version only when you click “Check now”.'] },
      ],
    }] : []),
  ];
  return steps;
}

const pick = (pair, lang) => (lang === 'en' ? pair[1] : pair[0]);

// The paragraphs of a step that are said just now: `seen(selector)` tells whether an element is in sight, and
// `state` is the assistant's (ready | no-cli | no-key).
export function spoken(step, lang, { seen = () => true, state = 'ready' } = {}) {
  return step.say.filter(part => (!part.when || seen(part.when)) && (!part.state || part.state === state)).map(part => pick(part.text, lang));
}

// How long a paragraph takes to say, in ms: about as long in either language, a little over a second for a short
// line and never more than a few seconds.
export function sayTime(text, lang) {
  const perChar = lang === 'en' ? 11 : 26;
  return Math.round(Math.max(500, Math.min(3200, text.length * perChar)));
}

// ---------- where things go on the window ----------

const round = value => Math.round(value);

// The lit box: the boxes of the step's targets joined into one, a few pixels larger, kept inside the window.
// rects are { left, top, right, bottom }; boxes with no size (hidden parts) are left out. Null when nothing is left,
// or when what is left lies outside the window.
export function spotBox(rects, view, pad = 6) {
  const shown = rects.filter(rect => rect && rect.right - rect.left >= 1 && rect.bottom - rect.top >= 1);
  if (!shown.length) return null;
  const left = Math.max(0, Math.min(...shown.map(rect => rect.left)) - pad);
  const top = Math.max(0, Math.min(...shown.map(rect => rect.top)) - pad);
  const right = Math.min(view.width, Math.max(...shown.map(rect => rect.right)) + pad);
  const bottom = Math.min(view.height, Math.max(...shown.map(rect => rect.bottom)) + pad);
  // Scrolled out of the window altogether: nothing is lit.
  if (right - left < 1 || bottom - top < 1) return null;
  return { left: round(left), top: round(top), width: round(right - left), height: round(bottom - top) };
}

// Where the assistant's card stands: in the middle of the window when nothing is lit, otherwise to the right of
// the lit box, level with it, never over the window's edge. `tail` is how far down the card its pointer sits (it
// points at the middle of the lit box), or null when the card stands free.
// `head` is how much of the window's top is not the card's to stand on (the title strip of the desktop window).
export function placeCard({ spot, card, view, gap = 18, margin = 12, head = 0 }) {
  const minTop = Math.max(margin, head);
  const maxLeft = Math.max(margin, view.width - margin - card.width);
  const maxTop = Math.max(minTop, view.height - margin - card.height);
  if (!spot) {
    return { left: round(Math.min(maxLeft, Math.max(margin, (view.width - card.width) / 2))),
      top: round(Math.min(maxTop, Math.max(minTop, (view.height - card.height) / 2))), tail: null };
  }
  const middle = spot.top + spot.height / 2;
  const left = Math.min(maxLeft, spot.left + spot.width + gap);
  // The pointer sits near the card's top, so a card beside a key reads from the key down.
  const top = Math.min(maxTop, Math.max(minTop, middle - Math.min(56, card.height / 2)));
  const beside = left >= spot.left + spot.width;
  return { left: round(left), top: round(top), tail: beside ? round(Math.min(card.height - 24, Math.max(24, middle - top))) : null };
}

// The Settings guide's card stands in the column kept free for it at the window's right (App makes the page
// narrower meanwhile), its top level with the top of the lit group, so the two read side by side. `tail` points at
// the group's title. With nothing lit (the group has been scrolled away) it keeps to the top of that column.
export function dockCard({ spot, card, view, margin = 12, head = 0 }) {
  const minTop = Math.max(margin, head);
  const left = Math.max(margin, view.width - margin - card.width);
  const maxTop = Math.max(minTop, view.height - margin - card.height);
  if (!spot) return { left: round(left), top: minTop, tail: null };
  const top = Math.min(maxTop, Math.max(minTop, spot.top));
  const title = spot.top + Math.min(28, spot.height / 2);
  const beside = left >= spot.left + spot.width;
  return { left: round(left), top: round(top), tail: beside ? round(Math.min(card.height - 24, Math.max(24, title - top))) : null };
}
