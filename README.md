# Dayjob · 求职追踪

**简体中文** · [English](README.en.md)

[![Release](https://img.shields.io/github/v/release/Key07211/dayjob---job-tracker?label=release)](https://github.com/Key07211/dayjob---job-tracker/releases/latest) [![Downloads](https://img.shields.io/github/downloads/Key07211/dayjob---job-tracker/total)](https://github.com/Key07211/dayjob---job-tracker/releases) [![Build](https://img.shields.io/github/actions/workflow/status/Key07211/dayjob---job-tracker/windows.yml?branch=main&label=build)](https://github.com/Key07211/dayjob---job-tracker/actions/workflows/windows.yml) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4)

每天自动抓取你想要的岗位，按你的简历用 AI 打分；助手能在内置浏览器里替你填表、投递；点“我已投递”之后，Dayjob 接着追踪这份申请：提醒跟进、发现长时间无回音、检查岗位是否已经关闭。所有数据都保存在本机。

## 下载

- **[下载安装版（Dayjob-Setup.exe）](https://github.com/Key07211/dayjob---job-tracker/releases/latest/download/Dayjob-Setup.exe)**，装好后从开始菜单打开，之后会自己更新。
- **[下载免安装版（Dayjob-Portable.exe）](https://github.com/Key07211/dayjob---job-tracker/releases/latest/download/Dayjob-Portable.exe)**，双击直接运行。

Windows x64。程序还没有签名，第一次打开时点“更多信息 → 仍要运行”。每个版本的说明和校验文件在 [Releases](https://github.com/Key07211/dayjob---job-tracker/releases/latest)。

## 产品演示

<a href="https://key07211.github.io/dayjob---job-tracker/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/sim-cover-dark.webp">
    <img alt="Dayjob 的今日岗位页，中间一个按钮：打开可操作的产品演示" src="docs/media/sim-cover.webp">
  </picture>
</a>

**[打开可操作的产品演示](https://key07211.github.io/dayjob---job-tracker/)**：网页里是真的 Dayjob 界面，接在演示数据上，助手的回答是预先写好的。它会自己演示，也可以直接上手点。一共九个模块，翻页切换：

| | 模块 | 演示什么 |
| --- | --- | --- |
| 1 | [今日岗位](https://key07211.github.io/dayjob---job-tracker/#zh-today) | 每天抓到的新岗位，每个岗位的分数、匹配点和差距，收藏和标记已投递 |
| 2 | [助手代投](https://key07211.github.io/dayjob---job-tracker/#zh-assistant) | 用一句话让助手查岗位，再让它打开申请页、按你的资料填表 |
| 3 | [浏览器填表](https://key07211.github.io/dayjob---job-tracker/#zh-browser) | 自己投的时候，在内置浏览器里一键自动填写 |
| 4 | [追踪与目标](https://key07211.github.io/dayjob---job-tracker/#zh-track) | 每份申请的状态和时间线，主页上的进度和每月目标 |
| 5 | [搜索与公司](https://key07211.github.io/dayjob---job-tracker/#zh-searches) | 保存的搜索、关注的公司、AI 按简历推荐、每次抓取的记录 |
| 6 | [定时](https://key07211.github.io/dayjob---job-tracker/#zh-schedules) | 每日抓取、岗位还在吗、定时投递 |
| 7 | [简历与资料](https://key07211.github.io/dayjob---job-tracker/#zh-resume) | 简历、求职信、成绩单和申请资料 |
| 8 | [技能需求](https://key07211.github.io/dayjob---job-tracker/#zh-skills) | 抓到的岗位最常要哪些技能，点一个技能看是哪些岗位 |
| 9 | [设置](https://key07211.github.io/dayjob---job-tracker/#zh-settings) | 模型选择、打分规则、连接 Claude / Codex / Gemini（MCP）、密码保管、外观与语言 |

演示里的公司、岗位、投递记录和简历都是虚构的。演示页的做法见 [sim/](sim/README.md)。

## 浏览岗位和打分

在 **今日岗位** 和 **已收藏** 里，窗口够宽、够高时，列表和详情可以分别滚动。换个岗位，详情会从头显示。

桌面版设置分为四组、14 个页面。从左侧菜单选择或直接搜索，窗口窄时用顶部选择器。改动马上生效，API key、密码和邮箱授权要确认才存。

在 **简历与资料** 上传简历，页首会显示打分模型和每次上限。到 **设置 → AI → 模型** 分别选择打分、助手和跑腿用的模型。选好马上生效，手填模型 ID 时按回车或点到框外保存。

打分、技能读取、助手和跑腿都可选 **Claude、ChatGPT、Gemini、其他模型**。在 **设置 → AI → 模型** 中可以为助手和跑腿分别选择服务。跑腿默认用 Claude Haiku 5.5。切换服务商后，下一条消息会把当前对话的文字交给新服务商。

助手和跑腿可以分别选择本机 Codex、Gemini CLI、Claude Code 或各家 API。切换助手不改变打分服务。邮箱可以直连 Gmail 或 Outlook / Microsoft 365，也可以继续使用 Claude Code 的连接器。直连需要注册桌面 OAuth 客户端。见[连接只读邮箱](docs/guide.md#连接只读邮箱)。升级保留已选模型。OpenAI API 默认用 GPT-6.2 Sol，Gemini API 默认用 Helium。技能读取跟随打分服务。

到 **设置 → AI → 账号与花费** 添加密钥。Gemini 免费层发送的内容（包括简历）可能用于改进 Google 产品，付费密钥不会。Carbon 和 Neon 仅限付费层。选择 **其他模型** 时填写可信的 Chat Completions 基础地址、密钥和模型 ID。请按模型填写 **上下文大小**，默认 128,000 个 token。填写申请表至少需要 64,000 个 token。Dayjob 记录 token 用量，费用未知，预算无法限制。

在 **设置 → AI → 打分** 里，默认每次最多打 40 个，同时打 4 个。每次可设为 1 到 1000 个或 **不限数量**，同时可打 1 到 8 个。手动勾选的岗位会全部打分，每个岗位用一次 AI 额度。API key、登录状态和消费记录在 **设置 → AI → 账号与花费**。

简历写明预计在未来 12 个月内毕业，学历就按已取得计算。只有岗位明确要求、简历也明确显示无法满足的硬性条件才可能把分数限制在 39 分以内。详见[评分规则](docs/guide.md#ai-打分)。

## 申请表与附件

点 **让助手申请** 或开始定时投递时，Dayjob 先用内置浏览器检查链接。确认岗位已撤下就直接说明原因，省下这次申请的模型调用。普通聊天里让助手投递，识别请求仍可能用到模型。误关时可在对话里点 **撤销自动关闭**。详见[投递前的检查](docs/guide.md#替你投递)和[如何恢复申请](docs/guide.md#同时申请多个岗位)。

默认使用基础审核，在本机核对申请资料和填写结果，不调用模型，也不产生 API 费用。智能审核使用当前助手渠道复核一次重要问题。独立高级审核使用单独选择的模型，在填写前后各复核一次。三种模式可与任意性能挡位组合。详见[审核模式和本地模型](docs/guide.md#申请资料与审核模式)。

Dayjob 可以直接读取受支持的 Greenhouse 和 iCIMS 嵌入表单。简历匹配并列时会请你选择。开启跑腿模型后，简单计划在本机批量执行并核对。对于可识别的联系信息，助手可以只指定栏位，由本机从申请资料取值。自动填写也能同时返回更新后的表单。详见[表单处理](docs/guide.md#嵌入表单与填写核对)。

## 浏览器里的对话分组

助手在自己的分组里打开网页，定时投递每次运行一组。各组按开始时间从早到晚排列。点地址栏旁的对话按钮回到仍可打开的对话，点助手里的地球图标回到网页。
申请投出并记录后，正在看的页面会等你切走再关。如果你接着浏览，页面会留给你。普通对话的页面不会按天数清理。
重启 Claude Code 后，新的外部连接也会各自分组。

## 批量撤销与浏览器

剔除低分岗位会处理所有符合条件的新岗位。撤销能恢复整批，自动保留你后来编辑过的岗位。普通职位链接连续点击时会切换到正在打开的标签页。登录、上传和提交仍按各自的权限处理。

## 独立后台

桌面版把数据库、抓取、打分、定时任务和本地 HTTP 服务放在独立进程。窗口、内置浏览器和提交确认留在桌面端。后台中断时保留已打开的网页，恢复后请核对中断的申请。[恢复、回退与测试](docs/guide.md#独立后台与故障恢复)

## 从源码运行

需要 Node.js 22.13 或更新版本。

```bash
npm install
npm run build
npm start                 # 打开 http://127.0.0.1:4318
npm run desktop:preview   # 桌面版：构建界面并用 Electron 打开
```

## 更多

- **[完整说明](docs/guide.md)**：每个功能的细节，包括 [第一次使用](docs/guide.md#第一次使用)、[AI 打分](docs/guide.md#ai-打分)、[助手](docs/guide.md#助手)、[定时](docs/guide.md#定时)、[内置浏览器](docs/guide.md#内置浏览器)、[数据保存在哪里](docs/guide.md#数据保存在哪里)、[测试](docs/guide.md#测试)和[发布新版本](docs/guide.md#发布新版本)。
- **不能打分了？** 多半是 Claude Code 的登录过期了：Dayjob 会弹出“Claude Code 登录已过期”，点 **去终端登录** 重新登录即可，见[第一次使用](docs/guide.md#第一次使用)。
- Dayjob 是 [Daylight](https://github.com/Key07211/daylight) 的求职模式，先作为独立项目开发，功能全部完成并验证后再合并进 Daylight。
- 抓取逻辑参考了 [JobSpy](https://github.com/speedyapply/JobSpy)（MIT）。安装包里带的 Python、JobSpy 和它用到的包，各自的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
