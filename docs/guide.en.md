# Dayjob: the full guide

[简体中文](guide.md) · **English**

This is the full guide to every feature. The short introduction, the downloads and the interactive product demo are on the [front page](../README.en.md).

Dayjob fetches the jobs you want every day and scores each one against your resume with AI. Once you click "I applied", it keeps tracking the application: it reminds you to follow up, notices a long silence and checks whether the posting has closed. Everything is stored in a SQLite database on your computer.

Dayjob is the job-search mode of [Daylight](https://github.com/Key07211/daylight). It is developed as a separate project first and will be merged into Daylight, behind one button that switches between the two, once every feature is finished and verified.

![Animation: from Home to Today and a job; in the side chat the assistant is asked which jobs score highest today; on the browser page it fills in an application form from the application profile; then the day / night switch goes to night and back](media/demo-en.webp)

Day and night each have their own colours: pale blue and warm yellow by day, brown-grey and desk-lamp yellow at night. By default the theme follows the clock (day at 07:00, night at 19:00); you can also click the day / night switch next to the time at the top, or follow the system or keep one theme under Settings.

| Day | Night |
| --- | --- |
| ![Today in the day theme](media/feed-en.webp) | ![Today in the night theme](media/feed-dark-en.webp) |

> The companies, jobs, applications and resume in the animation and screenshots are made-up demo data (`scripts/seed-demo.mjs` makes a set). The assistant's replies come from a stand-in model made for the demo, not from Claude, but the tools it calls (looking up jobs, autofill) are Dayjob's own, really run. The screenshots follow GitHub's light or dark mode with the day or night theme, taken at v0.75.0.

## Features

| Feature | What it does |
| --- | --- |
| Daily search | Runs every saved search at a set time (08:30 by default). If the computer was off, Dayjob catches up the next time it opens that day. "Search now" runs it any time. How many results each source is asked for can be set in Settings, by number or by share; see [Results per source](#results-per-source). |
| Sources | LinkedIn and Indeed, requested directly the way JobSpy does it. Greenhouse, Lever and Ashby company boards through their official public JSON. Glassdoor, ZipRecruiter and Google Jobs through the Python JobSpy, which the Windows installer and the portable app carry inside them: they work straight away, with no Python to install. |
| Job details | Title, company, location, remote, pay, job type and level, the full description, and the dates: **posted / opened**, first found by Dayjob, last seen in a search, last checked open. |
| Filters | Each search has keywords (comma-separated means any of them), location, a posted-within window, job type, remote only and words to exclude. The same job on several boards is merged. |
| AI scoring | Upload up to 3 PDF, Word or text resumes (one for data roles and one for software roles, say). Each job is scored 0–100 against the resume that shares the most keywords with it, with strengths, gaps and keywords you could add. It uses your signed-in Claude Code (`claude -p`, no API key) by default, or Codex signed in with your ChatGPT account, or your own Claude, OpenAI, Gemini or compatible API key. You pick the model and the reasoning effort. Pause scoring at any time and resume later; remove new jobs below a score you choose in one click. |
| Suggestions | Under Searches, "Ask the AI" reads your resumes and suggests daily searches and companies worth following (each company board is checked first); add the ones you like in one click. |
| Application tracking | "I applied" records the date and a note and moves the job to Applications. Stages: Applied → Assessment → Interviewing → Offer / Accepted / Rejected / Withdrawn / Ghosted, each change on a timeline. Applications made elsewhere can be added by hand. |
| Automatic follow-through | A follow-up reminder N days (7 by default) after applying or a status change; a "possibly ghosted" flag after N days (21) at Applied; a check whether jobs have closed, on its [schedule](#schedules) (applied and saved jobs, daily, by default; no AI). |
| Schedules | The daily search, "Are the jobs still open", the status check, a daily digest, tasks for the assistant, scheduled applying and schedules of your own, under Searches → Schedules (the assistant can set them up too, saved only when you press Save): every day, some days of the week, every few hours or once; a missed run is made up once; run now, stop, pause. See [Schedules](#schedules). |
| Status check | Check email and application pages on the first launch of the day. Direct connections match messages locally before the chosen assistant records news. You can undo each change. See “Checking for news on your applications”. |
| Notifications | A daily summary (new jobs, strong matches), follow-up reminders and closed postings, as Windows notifications and in the app. |
| Running in the background | By default, closing the window leaves Dayjob in the tray, so searches, reminders and Claude keep working; "Quit Dayjob" in the tray menu closes it completely. To keep nothing running, untick "Keep running in the tray" under Settings → App → Background & updates: closing the window then quits Dayjob, and a missed daily search runs when you next open it that day. |
| Home | Dayjob opens on a statistics page: applications this week and month, reply rate, OA / interview rate, the monthly and weekly goals, the last 12 weeks, the funnel, a daily heatmap, where applications stand, results by job board, and what needs a follow-up, recent changes and the best matches not applied to yet. |
| Monthly goals | Set monthly targets for applications, interviews / OAs and goals of your own (practice problems, say); Dayjob splits them into weekly tasks and charts this week, the month so far and every week on Home. |
| Built-in browser | The desktop app has its own browser (Browser in the sidebar). It is a page of its own like Home or Applications, as large as the page; **Put at the side** at its top right puts it at the right, beside the page (drag it wider there). It has tabs, and its sign-ins stay on this computer. The assistant panel next to it shows where the job stands in Dayjob, with one click to add it to Dayjob or mark it applied. |
| Autofill / auto-submit | Fill in your name, email, phone, links and common answers once under Resume & profile → Application profile (it can read them from your resume). On an application form, click **Autofill** and Dayjob fills each empty box by its question, then lists the required fields still yours to fill in. With **Auto-submit** on, it submits as soon as every required field is filled (for this session of Dayjob only). |
| Claude MCP | Claude Code and Claude Desktop can read jobs and your resume, write back their own analysis, update applications, use the Dayjob browser (autofill included), find a company's job board from its name or its own careers page and follow it, read or set monthly goals and read the Home statistics, with 37 tools. |
| Assistant | A pixel gramophone with a place of its own in the sidebar, opened as a small chat at the right of the window or as a full page. Ask it in a sentence to look up jobs and applications, save a job, record an application, change a search or start one; every change can be undone in one click. Give it a company name or the careers page on the company's own site and it finds that company's board on Greenhouse, Lever or Ashby and puts it on the daily search. For sites the daily search does not ask, such as Handshake, it reads the jobs you have open in the Dayjob browser and adds them to Today, never twice. It can also apply for you in the Dayjob browser: open the application page, have the vault sign in, fill in the form, attach the resume that fits and a [transcript](#transcripts) where one is asked for, and write the cover letter. It asks before sending unless you switch it to full takeover beside the chat box. A job's details have an **Apply for me** button at the top right, and several applications can run at once, each in a conversation and a tab of its own. It also [writes cover letters](#writing-cover-letters): from the resume and the cover letter samples you uploaded it picks the experiences and examples that fit the job best, and keeps the finished letter as a PDF in Dayjob's cover letter folder. After each application Dayjob adds an entry to a feedback file (how it ended, why it was not sent, what got in the way), and what every step used in tokens is recorded too. It answers radio buttons and checkboxes, and answers that are the same every time ("Protected veteran: I am not one") go into **what the assistant keeps in mind**, so it stops asking. Once an application is sent, Dayjob records it under Applications by itself. Passwords and resume files never go to the model. A long conversation is compacted by itself, as in Claude Code, and `/compact` does it on request. Conversations are not saved unless you keep or archive one. Choose Claude, ChatGPT, Gemini or Other models. See [Assistant](#assistant). |
| User guide | The first time Dayjob opens, once the opening has played, the assistant's gramophone steps out of the sidebar, says what it can do, and then shows you around: what each page is for and where its settings are. It uses no AI allowance and no network. Skip it at any time; **User guide** at the top right of Settings plays it again. Settings also has **Explain settings**, which lights the page one group at a time and says what each setting controls. On the first launch the guide and the interface speak the system's language. See “User guide” below. |
| Automatic updates | The installed app checks GitHub Releases for a new version once a day (you can turn this off in Settings), and "Check for updates" in the sidebar checks any time. When one is out it turns into a round download button; once downloaded, click "Restart to update". |
| Day / night | Follows the clock by default (day at 07:00, night at 19:00; change the hours under Settings → App → Language, look and data → Appearance: drag the sun or the moon round the dial for one of them, turn the disc for both, or type them beside it). When the theme changes, the new colours sweep down the page at nightfall and up at daybreak. Next to the time at the top of every page is a day / night switch: click it and the sun rolls over into a moon, the clouds sink and the stars come out one by one. In clock mode a theme picked this way holds until the next change on the clock, then the clock takes over again. Dropdowns, calendars and time pickers follow the theme too. |
| Window | The desktop window has no title bar of the system's: the strip along its top has the sidebar's colour, by day and by night, and the minimise, maximise and close buttons are drawn at its right end. Drag the window by that strip; double-click it to maximise. The page, the assistant's side chat and the browser are three panels with round corners set into the window, each scrolling inside itself; a web page in the browser is a card with round corners too. |
| Opening | When Dayjob opens it plays a pixel opening of about two and a half seconds. There are three, one is picked at random each time, and never the one that played last. Gramophone: the assistant's pixel gramophone is cranked up and plays, notes fly from its horn, and "dayjob" is typed out letter by letter. Wave: sheets fly in from every side and stand up as a row of bars that pulse on the beat. Briefcase: four sheets fly into the briefcase, the meter bars and the record player appear, and it becomes Dayjob's icon. Each has day and night colours. At the end the picture breaks up a pixel at a time from the corners inwards and the page shows through; if the data is slow it holds for whole beats. Click or press any key to skip; it does not play when the window comes back from the tray. Turn it off under Settings → App → Language, look and data → Appearance; it never plays when Windows asks for reduced motion. |
| Clean pages | Settings, Resume & profile, Searches and the like show names and controls only. The small print that stood under each setting is now a tooltip: rest the pointer on the name, the row or the heading to read it, and “Explain the settings” still walks through them. Warnings, errors and states stay on the page |
| Codes by mail | When a site sends a verification code to your email, the assistant can ask Dayjob to fetch it: through the connected mailbox, Dayjob reads only that mail among the last 15 minutes and types the code into the page. Off by default; switch it on under Settings → Assistant & applications → Assistant. The assistant you talk to sees neither the code nor the mail. With it on, when a site refuses a saved sign-in of an account that is there, the assistant can also have the site reset the password. See [Codes by mail](#codes-by-mail) and [Resetting a sign-in the site refuses](#resetting-a-sign-in-the-site-refuses). |
| 中文 / English | The first launch follows the system's language: 中文 on a Chinese system, English on any other. After that, switch with the EN / 中 button at the top left or under Settings → App → Language, look and data → Language; what you pick is kept. Notifications and the tray menu follow; the AI analysis language is set separately under Settings → AI → Scoring. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/applications-dark-en.webp">
  <img alt="Applications: counts by stage, the list and one application in detail" src="media/applications-en.webp">
</picture>

## Download

Download the latest Windows version:

- **[Installer (Dayjob-Setup.exe)](https://github.com/Key07211/dayjob---job-tracker/releases/latest/download/Dayjob-Setup.exe)**: open Dayjob from the Start menu or the desktop shortcut afterwards.
- **[Portable (Dayjob-Portable.exe)](https://github.com/Key07211/dayjob---job-tracker/releases/latest/download/Dayjob-Portable.exe)**: runs without installing.

Each version's notes, the same files with the version in their names (`Dayjob-Setup-x.y.z.exe`, `Dayjob-Portable-x.y.z.exe`) and a SHA-256 checksum file are on the [Releases](https://github.com/Key07211/dayjob---job-tracker/releases/latest) page.

The programs are not signed yet, so the first time Windows may say "Windows protected your PC"; click "More info", then "Run anyway". From 0.3.0 the installed app updates itself ("Check for updates" in the sidebar); for the portable app, the download button gets the new portable app in your browser. Version 0.2.0 and earlier need 0.3.0 downloaded and installed over them once. Upgrading or uninstalling keeps your data in `%APPDATA%\Dayjob`.

## Run from source

Needs Node.js 22.13 or newer (for the built-in `node:sqlite`).

```bash
npm install
npm run build
npm start            # opens on http://127.0.0.1:4318
```

The desktop app (tray, desktop notifications, one-click Claude connection):

```bash
npm run desktop:preview   # builds the interface and opens it in Electron
npm run package:win       # Windows installer and portable build in release/
```

`npm run dev` serves the interface with hot reload on port 5174 and forwards `/api` to 4318.

### Where the data lives

| How you run it | Database |
| --- | --- |
| Desktop app | `%APPDATA%\Dayjob\data\dayjob.sqlite` |
| `npm start` | `data/dayjob.sqlite` in the project (git-ignored) |
| Custom | set `DAYJOB_DATA_DIR`; the port is `DAYJOB_PORT` |

A resume is stored as two things: its extracted text (for scoring and matching) and the file itself (to attach to application forms), both in the local database only. The cover letters the assistant writes are in the `cover-letters` folder beside the database, your transcripts (PDF) are in `transcripts`, and the applications' feedback file is in `feedback`. The file is never sent to Claude or any AI; it only goes into the application form you are filling in. Resumes uploaded before 0.28 have only their text: click **Add the file** under Resume & profile to add it, and their scores stay as they are. API keys are entered under **Settings → AI → Accounts & spending → API key**. You can keep several: add one with the plus button, and each service (Claude API, OpenAI API, Gemini API or Other models) uses the one marked "In use". Keys are stored in plain text in the local database. They stay hidden, and are never part of the settings data or handed to Claude through MCP; a key is shown only when you click the eye in Settings. You can also store none and use the `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY` environment variable.

## First steps

The first time Dayjob opens, the assistant shows you around every page (see “[User guide](#user-guide)”). After that, start with these steps:

1. **Resume & profile**: upload your resume (up to 3), then click **Fill in from my resume** under **Application profile**: what it finds is filled in and saved, with an undo, and anything that differs from what you had is listed for you to pick. Or just ask the assistant, for example “Fill in my application profile from my resume” or “Change the end of this internship to August”. Autofill uses the profile. The cover letters, transcripts and application profile cards start folded, with only counts beside their titles; press a title to open one. A card with changes not saved does not fold. The top line shows the current scoring model and limit. Follow **Settings → AI → Models** to change them. To score with Claude Code, install it, run `claude` in a terminal and type `/login`.

   **Claude Code's sign-in has expired**: when Claude Code's sign-in runs out (for example "OAuth session expired and could not be refreshed"), Dayjob does not try posting after posting: the window shows "Claude Code's sign-in has expired. Sign in again." and one notification says so. Press **Sign in in a terminal**: Dayjob opens a terminal running `claude auth login` and you finish signing in in the browser. Dayjob asks `claude auth status` every few seconds (no model is called); once you are signed in the popup closes by itself and, with automatic scoring on, the jobs left unscored are scored. **Later** puts it away until you press score or message the assistant yourself, or start Dayjob again. The same button is on the status line under Settings → AI → Accounts & spending, on the assistant's error and on the notification. Neither Dayjob nor the assistant types anything into the terminal or the sign-in page.
2. **Searches**: click **Ask the AI** and add the searches and companies you like from its suggestions, or add a search yourself, for example keywords `data scientist, machine learning engineer`, location `San Francisco Bay Area`, sources LinkedIn and Indeed, posted in the past 3 days. To follow a company, paste its careers link (`boards.greenhouse.io/…`, `jobs.lever.co/…`, `jobs.ashbyhq.com/…`); every open job there that matches a search's keywords and location is kept, however long ago it was posted. Without a link, tell the [assistant](#finding-a-companys-job-board) the company's name and it finds the board.
3. Click **Search now** at the bottom left. By default jobs are scored when the search finishes; to save Claude allowance, use Settings → AI → Scoring to score only the jobs you save, or only when you ask.
4. Browse **Today**, save jobs or mark them not interested. To have the assistant apply, open the job and click **Apply for me** at the top right of its details, beside the title (see [Several applications at once](#several-applications-at-once)). To apply yourself, click "Company apply page" in a job's details; it opens in Dayjob's browser, where **Autofill** fills in the application form. After applying, click **I applied** (or **Mark applied** in the browser's assistant panel); everything after that happens in **Applications**.
5. Come back to **Home** for the overall picture: how much you have applied, what needs a follow-up and which strong matches are still waiting.

In **Today** and **Saved**, the header and filters stay in place while the list and details scroll separately. Pick another job to read it from the top. In a short window or a single column, the whole page scrolls. **Applications** keeps page scrolling so you can scroll past the funnel. The list then fills the available height.

## AI scoring

| Option | Notes |
| --- | --- |
| Claude Code on this computer (default) | Runs `claude -p` on your Claude plan; no API key. If `claude` is not found, enter its full path under Settings → AI → Accounts & spending. A score runs with no tools and starts none of the MCP servers set up in Claude Code. |
| Claude API | Your own Anthropic API key, default model `claude-opus-5-6`, billed by usage. Server-side fallback is on for models that have it, such as Opus, Fable and Sonnet 5.6 / 5.5: if the chosen model declines a request, Anthropic retries it once with a fallback model. |
| Codex on this computer (ChatGPT) | Runs `codex exec` on the Codex allowance of your ChatGPT plan; no API key. Install Codex, run `codex` in a terminal and choose Sign in with ChatGPT. Codex runs in a read-only sandbox from an empty folder, without your Codex config or MCP servers. |
| OpenAI API | Uses the Responses API with your own key and defaults to `gpt-6.2-sol`. |
| Gemini API | Uses your key and defaults to `gemini-helium`. On the free tier Google may use sent content, including your resume, to improve its products. With a paid key it does not. Carbon and Neon require the paid tier. |
| Other models | Use your own OpenAI Chat Completions service, including DeepSeek, Qwen, OpenRouter or local Ollama. |
| Claude through MCP | Ask Claude Code or Claude Desktop to "analyse this job against my resume"; Claude reads both and saves the result with `dayjob_save_analysis`. |

Anthropic keys come in two kinds. A key made for one workspace works as soon as it is entered under **Settings → AI → Accounts & spending → API key**. A personal or service account key that works in every workspace must send a workspace ID with each request: when you save such a key, Dayjob asks the Claude API about it (at no cost), fills in the workspace when there is only one and lets you choose when there are several; if it cannot find them, enter the `wrkspc_…` ID from the ID column of the Workspaces page in the Console under the key. Every Claude key has a **Check** button that asks again whether the key can be used.

### Model and reasoning effort

**Application strategy**, at the top of **Settings → AI → Models**, picks the models for every kind of work in one go:

- **Cheapest**: the quick model does everything, with no helper.
- **Balanced**: the recommended model decides, the quick one helps and scores.
- **Most accurate**: the most capable model fills in, and the recommended one scores.
- **Custom**: your own model for each kind of work. Any mix other than the three above is a custom one; Dayjob remembers it, so you can choose it again.

A strategy changes models only within the services you chose. The performance tier and the review mode below it stay as they are. The levels rest on separate tests of each part; the whole combinations were not compared with each other.

Under **Settings → AI → Models**, choose a service for scoring, the assistant and the helper, then one of that service's models. The services are Claude Code, Codex, Gemini CLI and Antigravity on this computer and every service with a saved API key: add one under **Accounts & spending** and it appears. The light beside each title says whether the service is ready; when it is not, the reason and what to do stand below it, and above the assistant's message box. Dayjob never switches to another service by itself. Upgrading preserves saved choices.

For **Other models**, add a key with a trusted base URL such as `https://example.invalid/v1/` and an ID such as `example/model`. Dayjob appends `chat/completions`. Use HTTPS except for HTTP on localhost, 127.0.0.1 or [::1]. Leave credentials, query and fragment out of the URL. Changing the origin requires re-entering the key. Dayjob does not follow redirects. Only this provider accepts a slash in a model ID. The service receives the content you ask it to process, including resume text for scoring.

Set **Context size** on each compatible key to the model’s window in tokens, from 32,000 to 2,000,000. Blank and older keys use 128,000. Filling in applications needs at least 64,000 tokens. Smaller windows use shorter instructions and tool descriptions.

If Gemini or a compatible endpoint rejects JSON Schema with HTTP 400, Dayjob retries once with the schema in the prompt, validates the answer locally and remembers that choice for this endpoint until restart.

| Provider | Models |
| --- | --- |
| Claude Code / Claude API | Claude Opus 5.6 (recommended), Fable 5.2 (most capable), Sonnet 5.6, Haiku 5.5 (fast, cheap), and older Opus 5.5, Sonnet 5.5, Fable 5.1, Fable 5, Opus 5, Sonnet 5, Opus 4.8 / 4.7 / 4.6, Sonnet 4.6 and Haiku 4.5. Claude Code also offers "Claude Code's own setting" (the default). |
| ChatGPT via Codex | GPT-6.2 Sol (recommended), 6.3 Astra (most capable), 6 Luna (fast), 6.2 Astra, 6 Astra, 6.1 Sol and 6.1 Terra. Terra requires Codex CLI 0.159.0 or later. Free and Go offer Luna only. You can keep Codex's own setting. |
| OpenAI API | The same seven models, plus older GPT-6 Sol, GPT-5.6 Sol / Terra / Luna, GPT-5.5 and GPT-5 mini. |
| Gemini | Helium (recommended), 4 Carbon (most capable), 3.5 Flash-Lite (fast), 4 Neon, 4 Hydrogen and 3.8 Flash. |
| Other models | The ID on the active key. No bundled catalog or prices. |

Choices save immediately. To enter a scoring ID, choose **Type a model ID for this provider**, then press Enter or leave the field. **Model default** omits the effort. GPT-6 defaults to medium and offers low through extra high. Responses also offers max for 6.3 Astra. Codex keeps its own effort options.

Gemini thinking stays on. Carbon and 3.8 Flash offer low, medium and high, defaulting to medium. Neon and Hydrogen add extra high and default to high. Helium also accepts minimal and defaults to high. Flash-Lite and Other models use only the model default. Switching models clears an incompatible effort.

Each scored job is one AI call and uses your Claude Code or Codex allowance (or API credit). Pick when it happens under **When to score** under Settings → AI → Scoring:

| Option | When jobs are scored |
| --- | --- |
| After every search (default) | New jobs first, then older unscored ones. |
| Only jobs I save | A job is scored when you save it; searches only catch up on saved jobs that are still unscored. |
| Only when I ask | Click **Score with AI** on a job, or tick a few in Today and click **Score N picked jobs** at the top right. |

Under **Settings → AI → Scoring**, set the limit, how many jobs run at once, the timing, the analysis language, the formula and model reading for skills. Each change takes effect at once. **Score unscored jobs** uses the limit set here.

- **Scores per run** defaults to 40 and keeps your saved value on upgrade. Choose 1–1,000 or turn on **No limit**. The button in Today shows how many jobs will be scored this time. Hover over it to see how many in this list will be left. Every job you tick by hand is scored regardless of the limit.
- **At the same time** defaults to 4 and accepts 1–8. Each batch sends one job first. The rest can start once it answers, even if that one reply was unreadable. If your sign-in expires, your key is rejected or the command-line tool is missing, the batch stops sending new requests and keeps scores from calls already running. A single job you ask to score gets the next free slot.

If you had turned off "Score after each search" in 0.2.0 or earlier, you get "Only when I ask" after updating.

**Usage** under Settings → AI → Scoring lists how many jobs were scored today and in the last 30 days, the input and output tokens they used, and the numbers for the latest score. The counts are what the AI reports (Claude Code, the Claude API, OpenAI, Gemini and compatible APIs when reported. Codex reports none, so only its calls are counted) and are recorded from 0.22.0 on. The assistant's replies are listed on a line of their own.

### Score formula

From 0.53.0 the AI no longer gives one total. It rates six parts from 0 to 100 each (how much of what the posting requires of that kind the resume meets), and Dayjob works the total out with weights you set:

```
total = Σ(weight × part) ÷ Σ weight      over the parts the posting speaks of that have a weight above 0
total = total ± AI adjustment            when the posting says something special (the formula is a reference)
total = min(total, cap)                  when a hard requirement is unmet
```

| Part | What it looks at | Default weight |
| --- | --- | --- |
| Skills | The required skills, tools and methods | 30 |
| Experience | The amount and kind of experience asked for | 25 |
| Level | The seniority asked for (intern, new grad, mid, senior) against where you stand | 15 |
| Domain | The industry or subject area | 10 |
| Education | Degree, field of study, licences or certificates | 10 |
| Location & authorization | Location, onsite or remote rules, start date, work authorization | 10 |

- **Where to change it**: open **Settings → AI → Scoring** and find **Score formula**. Each part has a slider; its weight is a whole number from 0 to 100, and they need not add up to 100. The percentage at the right is what the part comes to once the weights are shared out (with Location & authorization changed from 10 to 5, Skills becomes 31.6% and Experience 26.3%), so moving one slider changes the other percentages too. Changes take effect at once. **Restore the default weights** puts the table above back.
- **A weight set to 0 goes to the other parts**: a part weighted 0 is left out, and the others share what it had in proportion to their own weights (with Education at 0, Skills goes from 30% to 33% and Experience from 25% to 28%). A part the posting says nothing about is treated the same way: when a posting names no degree, Education is not rated, and the other parts share its weight.
- **The formula is a reference**: when the posting says something the weights cannot show (which requirement matters most, a stated preference or bonus, an unusual kind of role such as a rotation programme or one open to career changers), the AI adds or takes away a few points from what the formula gives and names the statement of the posting it rests on. Without such a statement it changes nothing, and an adjustment with no reason does not count. How far it may go is set below the formula: 15 points by default, 30 at most, and 0 keeps to the formula. A job's page says "The formula gives 82; the AI adds 6: …".
- **Degrees in progress** use today's local date. If your resume shows graduation within the next 12 months, Education counts the degree as complete, with no degree gap or cap. If you must already hold it when applying or the job starts before graduation, the timing lowers only Location & authorization and is listed under gaps. A degree further away counts as in progress. A current student meets a requirement to be a current student.
- **The cap for a hard requirement** defaults to 39. Set it to 100 to remove it. The posting must make the condition mandatory and the resume itself must show you cannot meet it. The cap covers citizenship, work authorization or clearance, an indispensable licence, a degree level you lack after applying the rule above, or a level plainly out of reach. Examples include a staff, principal or director role or a requirement for 8+ years when you are a student or new graduate. The AI's adjustment cannot lift a score past the cap.
- Preferences, bonuses and requirements allowing equivalent experience do not trigger the cap. Missing information, a missing skill or tool, an ordinary shortfall in years, a related field of study or a location mismatch lower their respective parts and appear under gaps. MCP analysis uses the same rules.
- **No scoring again after a change**: once saved, the scores you have are worked out again by the new formula, with no AI call and no allowance used. Scores from before 0.53.0 have no parts and stay as they are; score a job again to get its parts.
- **Have the assistant change it** (from 0.54.0): tell the assistant how you want scores worked out ("skills should count for half", "ignore education", "be stricter about visa sponsorship", "no AI adjusting"), and it sets the weights, the cap or the range to match, then says what each part now comes to and how many scores changed. The scores you have are worked out again at once, with no AI call, and the line in the chat can be undone. The assistant does not change the formula on its own.
- **Reading a score**: 85 and up is a strong match, 65 a good match, 40 a stretch, below 40 a weak match. These four bands are fixed.
- A job's score card now lists the **Parts**: what each one got and the weight it has in this total; when a hard requirement is unmet it says what the parts come to and what the cap holds the total at.
- When Claude writes its own analysis back through MCP (`dayjob_save_analysis`), parts make Dayjob work the total out by your formula (an adjustment with its reason may come with them); without them Claude's own total stands.

### API spending and what is left

**Settings → AI → Accounts & spending → Command line updates** lists the Claude Code, Codex, Gemini CLI and Antigravity found on this computer, each with its version, and a newer one when it is out (looked up once a day at most). **Update** opens a terminal that runs the update command for the way that copy was installed; once it is done, the new version shows here. The button beside it copies the command, for running it yourself. A Codex that came with its desktop app is updated by that app, so it has no button. A tool that is at work can be updated when it is done. Dayjob never updates them on its own.

**Settings → AI → Accounts & spending → API spending** turns every call made with an API key into US dollars at the services' list prices: what today, this month and the last 30 days cost, one bar a day for those 30 days, and what each key spent this month. The services show no balance to an ordinary key (Anthropic's usage and cost endpoints need an organization's Admin key, and report spending, not a balance), so for a "percent left" you first give the key an allowance and Dayjob counts down from it:

| Allowance | How it counts |
| --- | --- |
| Prepaid balance | Enter the balance the console shows for the key right now. It counts down from that moment; enter it again after a top-up. |
| Monthly budget | Enter the most the key should spend in a month. It starts again on the 1st, and what the month has already cost counts. |

Dayjob notifies you at 15% remaining and again when the allowance runs out. Subscription estimates are for reference. For models without prices, including all compatible services, Dayjob records reported tokens and shows **Cost unknown**. These calls are excluded from dollar totals and a budget cannot limit them.

The price list updated on 2026-12-28 uses the call date, OpenAI standard rates and Gemini paid rates. Over 272,000 input tokens, GPT-6 long rates apply to the entire request. Only reported cache writes count, including 30-minute and 12-hour writes. Gemini 3.8 Flash goes from $0.75 / $0.075 / $3.75 to $1.50 / $0.15 / $7.50 per million input / cached input / output tokens on 2027-01-01. Gemini 4 cache writes cost 1.25 times input from 2027-01-12. Dayjob cannot see other use of your key, discounts or tax.

While scoring runs, the bottom left shows "AI is scoring 3/12" and a **Pause scoring** button. Pausing stops all active scoring calls and keeps unfinished jobs in order. New jobs from searches and scores you ask for wait as well. **Resume scoring** carries on, skipping jobs you have since marked not interested or applied to. The queue and pause survive a restart.

Under **Settings → AI → Scoring → Low-score line**, enter a whole number from 1 to 100 (default 60). The change takes effect when you save. In the **Match** filter on **Today**, choose **≥ low-score line** to see jobs at or above that score.

The **Remove** button on **Today** moves new jobs below the line to **Not interested** across all pages. Jobs exactly on the line stay, as do saved, applied and unscored jobs. Click **Undo** to bring the batch back.

With several resumes, Dayjob first compares each job's keywords with each resume on your computer (title words count more; words every posting has, such as "experience", "team" and equal-opportunity text, are ignored) and sends the best-matching resume to the AI. A job's details show which resume was used, the shared keywords and every resume's overlap. After you add or delete a resume, jobs pick their resume again, and a job whose resume changed is scored again.

## Search and company suggestions

On **Searches**, click **Ask the AI** (optionally with preferences such as "Bay Area or remote only, needs H-1B sponsorship"). The AI runs with the provider and model chosen under Settings → AI → Models (Claude Code or Codex on this computer uses your allowance; it takes about a minute) and, after reading all your resumes, suggests:

- up to 6 searches: job-title keywords, location, level words to exclude (Senior and Staff for a new-grad resume, for example) and which resume each fits;
- up to 10 companies, only ones that hire through Greenhouse, Lever or Ashby. Dayjob requests each board, drops those that do not exist and shows how many jobs are open.

Nothing is added until you click **Add** or **Follow**; you can also edit a search before adding it. When you are done, click **Done, close the suggestions** at the bottom (or the ✕ at the top) to put them away. The latest suggestions are kept: click **Show them again** to bring them back, and new suggestions open on their own.

## Results per source

**Results per source** under **Settings → Search & alerts → Daily search** decides how many jobs one run brings back from each job site, at most. There are three ways:

| Way | How it is worked out |
| --- | --- |
| By each search (default) | As before: each search asks each site it ticks for its own “Results per site”. |
| By number | A number for each site, for the whole run and shared by the searches that tick the site: say LinkedIn 60, Indeed 30, Glassdoor 0. |
| By share | One total for the run and a share for each site: with a total of 100, LinkedIn 3 and Indeed 1 make 75 and 25. Only sites that a search ticks take part. |

- By number and by share, a site's number is divided evenly among the enabled searches that tick it; what is left over goes to the earlier searches. LinkedIn 50 with three searches is 17, 17 and 16.
- 0 leaves a site out of the run. One search asks one site for 200 at most.
- A search run on its own asks for what it asks for in the daily run.
- Beside each site the page says how its number is divided, and below them how many the run asks for in all.
- **On LinkedIn and Indeed the number counts new jobs.** A site answers with its best matches first, and those are much the same from day to day, so jobs Dayjob already has, and jobs the search's own filters turn away, do not use up the number: Dayjob reads on until it has that many, the list ends, or it has passed a set amount (three times the number, 50 at least and 200 at most). A job it already has is not opened again.
- The sources fetched through JobSpy (Glassdoor, ZipRecruiter, Google Jobs) are still asked for that many results: duplicates and filtered jobs are left out, and a site may give fewer.
- When a run ends, the bottom left says how many jobs it found and how many of them are new. When not all are new, **Today** says where the others stand, such as “12 already in Today, 2 in Not interested” (close the note with **OK**; it returns after the next run), and every run under **Searches → Recent searches** carries the same line. A job you moved to Not interested does not come back when it is found again.
- Followed company boards are not counted: every open job on them is read each time.

### Companies followed by themselves

- **From job links.** When a job that was found (in the last 60 days, and not marked Not interested) links to a company's own board on Greenhouse, Lever or Ashby, Dayjob follows that company and reads its board in the same run, still filtered by your titles and places.
- **By name.** The companies of saved and applied jobs are looked up, 10 a day at most and each one once. A board is followed only when it gives the same company name itself, or when the company's own website points to it; otherwise it is skipped.
- **Undo.** **Undo** under **Searches → Followed companies** unfollows every company added this way; one can also be unfollowed by itself. What you unfollow is not added again by Dayjob, and you can still add it by hand. Jobs already found are kept.

### When there is a lot to fetch from LinkedIn

- **In batches.** One run sends LinkedIn about 80 requests at most; what is left goes on in batches, 3 hours apart, while Dayjob is open. The lists come first and the descriptions after them. A job whose description is still to come is not scored yet, and opening it reads the description at once. The searches of a run you start yourself are not held to the 80 and do not wait.
- **When it refuses.** Once LinkedIn refuses a request, its batch stops there and the other sources go on. Dayjob tries again after 3 hours and, if it is refused again, once more at the sixth hour; after that it waits for the next daily search. A search that was missed is not lost: it goes first the next time, and looks back to its last success, 30 days at most.
- **Where it stands.** While a source is not done, the top of Today says how much is left and when it goes on. Stopping the daily search or switching it off cancels what is left of that day.
- **Daily report.** One file a day with each source's requests, new jobs and problems: **Open the report** under **Searches → Recent searches**. The files are in `search-reports` in the data folder, kept for 30 days, with no passwords or personal details.

## Schedules

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/schedules-dark-en.webp">
  <img alt="Schedules: the daily search, are the jobs still open and the status check, each with its time, switch and run now" src="media/schedules-en.webp">
</picture>

What Dayjob runs by itself is on the **Schedules** page, at the top of **Searches** (the "Next …" line under the record player leads there too): the daily search, "Are the jobs still open", the status check, and the schedules you add. Each row says what it does, when (the rule in words), when it runs next and how its last run went, with its switch, **Run now** (which turns into Stop while it runs) and Edit.

- **Four kinds of rule only**: every day at a time, some days of the week at a time, every 1 to 24 hours, or once on a day at a time. In this computer's time; on the day the clocks change a daily schedule still runs once. Up to 20 schedules, at most once an hour.
- **A missed run is made up once**: a run missed while Dayjob was closed runs once when it is open again; a daily or weekly one that is due later the same day waits for that. A one-time run more than 24 hours past is not made up and shows as missed. When a schedule is saved, a one-time rule's time must still be ahead; an every-few-hours schedule does not run on saving, but first one interval later (**Run now** runs it at once).
- **No overlap**: a schedule never runs beside itself, and several due at once run one after another.
- **The old settings moved in**: on upgrade, the daily search's time and switch, "Check daily whether applied and saved jobs have closed" and the status check's switch each became a schedule (these three came with Dayjob: they can be paused, not removed). Those switches are still in Settings and are the same thing as the schedules; change either. The status check still runs once a day after Dayjob starts, and uses your allowance; so does the daily search, which scores new jobs with the AI (unless scoring is set to "Only when I ask"). When a status check is still going after 30 minutes, the other schedules stop waiting for it; it goes on in the background, and its card can stop it.

### Are the jobs still open

A schedule with no AI and no allowance spent: it asks the job sites whether postings have been taken down. It can check applied jobs, saved jobs, jobs first found today or every open job (applied and saved by default); 10 to 200 per run (60 by default), the ones not checked for longest first, with a pause of a second or two between requests. A job checked within the hour, or just seen in a search, is skipped that time; applied and saved jobs that closed less than two weeks ago are looked at again, and one that is up again goes on the timeline. Each run keeps how many were checked, how many closed and how many are unknown.

A timeout, network error, 403, 429, 5xx, sign-in or human check cannot establish that a job has closed. The job details show when it was last confirmed open, or the date and reason for closure when known.

Background checks can reuse results for the same link for 6 hours if open and 24 hours if closed. An uncertain result usually waits 15 minutes, longer if the site limits requests. When a search finds a job the assistant closed, Dayjob needs evidence that it is open again before restoring it. Each search run rechecks up to 8 such jobs.

Here is what each source can tell you.

| Source | Can it tell that a job closed? |
| --- | --- |
| LinkedIn, Indeed | Yes: the job page says closed or expired, or shows the job |
| Greenhouse, Lever, Ashby company boards | Yes: the board's API no longer lists it (followed companies are checked by the daily search) |
| Glassdoor, ZipRecruiter, Google Jobs, Wellfound, Built In and other sites | A 404 or 410 requires a second check. To confirm a closed job is open again, the original page must show a matching title and a usable Apply button. |
| Handshake, Workday and other sites behind a sign-in | No: shown as "Cannot be checked automatically", and not asked |

### Schedules the assistant sets up

Two more kinds can be added, on the page or by asking the assistant:

- **Assistant task**: a one-line task (up to 300 characters) the assistant does at that time, in a conversation of its own in the background, for example "Look for new data analyst jobs at the companies I follow and tell me the best three". It spends your allowance. It runs at most 4 times a day (runs started with **Run now** count too); stops after 30 steps, 60 minutes or $1, whichever comes first; and cannot send an application, create an account, reset a sign-in, change a schedule, or change the assistant's memory, your profile or the score formula (a page or mail read with nobody watching could otherwise steer every later application). The card and the page say these limits. Anything that would need your OK during the run (the one card it may ask is for a code by mail) waits 30 minutes, then the run ends with nothing done. You get a notification when it ends; **Open the last conversation** on its row shows what it did, and that conversation keeps its limits if you go on with it.
- **Daily digest**: a notification with the new jobs, the jobs that closed and the follow-ups due since the last one. No AI, no allowance.

Asked in the chat ("send me a digest every morning at 8"), the assistant can list, make, change, pause, remove and run schedules, and asks for your approval on a card. Press **Save** or reply directly to that card with “yes” or “continue”. The card says what the schedule does, when, and whether it spends your allowance; a change shows each line as it was and as it becomes. If you request edits, the assistant shows the revised proposal on the same card. Stopping or letting the ten minutes run out leaves the schedule unchanged. Running one now asks first only when it spends your allowance. A schedule the assistant made shows **Made by the assistant** on its row, one it changed **Changed by the assistant**, and each change can be taken back from its line in the chat while the schedule is as it left it. A conversation started by a schedule cannot change schedules.

### Scheduled applying

A fifth kind: at its time Dayjob picks jobs itself and the assistant applies to each, **sending it in your name without asking you about each one**, whatever the assistant's "Ask me / Full takeover" switch says. It is added on the page (or by the assistant, saved when you press Save on its card); when it is made, or changed so it may do more (more applications, a larger budget, a lower score line, a wider choice of jobs, accounts allowed, full access, resumed), the page asks you once more, and so does Run now. Over MCP it can only be read and stopped, never made, changed, resumed or run.

- **Job selection** runs locally. Dayjob picks saved jobs first, then new ones that meet the minimum score (70 by default). Within each group, higher scores and more recent postings come first. The default limit per company is 2 per run. Dayjob skips closed jobs, jobs without links, applications in progress, confirmed submissions and those awaiting verification. If the primary listing closes, an open alternate can qualify. A job found closed by the [initial page check](#applying-for-you) uses no model call, attempt or company slot.
- **Automatic retries** are limited to technical failures such as a timeout, a lost connection or a link changing during a refresh. A job is tried once per batch and can be selected once more in a later batch. If that attempt fails too, the job stays open and automatic retries end. You can still choose **Try again** in the run history.
- **Each job** has its own conversation and tab. The default budget is $2 per application, adjustable from $0.50 to $20 per rule. Each application gets 25 minutes of active work. Waiting in line, for verification or for you takes no active time. Reaching a new page, completing another field or clearing an error resets the inactivity count. Work stops after 25 steps without progress or 300 total steps.
- **Waiting for you** releases the application slot and pauses model calls. Dayjob never clicks or solves human checks. It waits about 30 seconds before notifying you once. You also handle sign-in steps, assessments, payments and account actions outside the schedule’s permissions. If personal details are missing, Dayjob fills the other fields and lists the remaining required questions together. Reply in the waiting application’s chat to continue automatically. You can also answer on the site or in your profile and choose **Continue**.
- **Access: limited or full** (limited unless you choose). Limited is as described here: a sign-in reset is left for you; the mailbox is read only when Settings → Assistant & applications → Assistant → Codes by mail is on; it opens only this job's own address and sites a click led to. Full also: where a site refuses the saved sign-in, it has the password reset through the site's "Forgot password" and the link in the mail (the new one is kept in the password vault, at most once a site a day); it reads mailed codes and verification links whatever Codes by mail says; it creates accounts where a site asks for one; and it opens any public https address (never plain http, this computer, or an address inside your network). The confirmation in the page says so. In both: a required question your profile does not answer, a human check, single sign-on, an assessment and a payment pause the application for your input; the memory, the profile, the score formula, schedules, `mark_applied` and the other refused tools stay refused; the per-application and shared daily limits apply; and the assistant never sees a password, a code or a mailed link. The run's list says what each try did (made an account, reset a sign-in, read a mailed code, followed a mailed link, opened another site), and the notification at the end says how many sign-ins were reset. Full access changes your real accounts' passwords: when a site does not take the new one, the vault keeps one the site does not know, the next sign-in there is refused, and it may be reset again on another day.
- **Nobody there**: scheduled applying never shows a card. A code a site mails is read when Settings → Assistant & applications → Assistant → Codes by mail is on (or with full access), and the application is left for you otherwise. With limited access the assistant opens only this job's own address and sites a click led to, and cannot put down as sent what it did not send (`mark_applied`): only the browser seeing the site's confirmation counts as sent. Pausing a scheduled applying that is running stops the run.
- **Run limits** include the target, three times that target in counted attempts, the run budget and four hours. A run also ends when no jobs remain or you stop it. Closed jobs, skips, unavailable windows and technical failures do not count as attempts. All rules share a local-day limit of 30 submissions by default, adjustable from 1 to 200. Each rule runs at most twice a day. After three unresponsive pages, Dayjob tries to recover and skip the affected source. It ends the run for this reason only if the browser remains unresponsive.
- If the assistant reports a submission and Dayjob sees no confirmation page, the application appears under **Needs action** as **To check**. A new submission awaiting verification counts toward both this run’s target and the daily limit. Until confirmed, it stays out of application totals, goals and calendar counts. Skipping an existing record or confirming it later adds no extra count. Steps and costs already incurred still count. Check the site or confirmation email, then choose **Confirmed** to start follow-up reminders or **Not sent** to remove the application and make the job eligible again. The flag also clears if the browser sees confirmation later or you advance the application to a later stage such as an interview.
- **Continue** keeps the original conversation, permissions, costs and attempt. When you reply in the waiting application’s chat, choose Continue or complete a step that Dayjob detects on the site, the original run and company targets no longer limit that application. The daily and per-application limits still apply. When a check clears by itself after a full run, the next run of that rule gives it priority.
- **Tabs and history** retain up to five live waiting pages. Older pages can sleep and lose changes the website has not saved. The 50-tab limit includes sleeping tabs. Dayjob first reclaims the oldest sleeping tab from a completed schedule group. History keeps the latest 40 completed applications, plus all queued, active and waiting applications.
- **Known limits**: only the factual questions Dayjob's autofill recognises (the ones above) are stopped in code; a question a site words its own way that is not recognised relies on the assistant being told never to guess. This has not been run with a real AI or a real job site yet.

## Home

Dayjob opens on **Home**, which puts applications, tracking and goals on one page:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/home-dark-en.webp">
  <img alt="Home: application statistics, monthly goals, skills in demand, the trend and the funnel" src="media/home-en.webp">
</picture>

| Part | What it shows |
| --- | --- |
| Numbers at the top | Applied this week (and last week), this month (and the same point last month), active applications, reply rate and the typical days to a reply, the share that reached an OA or interview and the offers, and new jobs to look at. |
| Monthly goals | This week's tasks, the month so far and every week; see the next section. |
| Last 12 weeks | Applications each week (green) and OAs / interviews reached (orange); the dashed boxes are the weekly application goal. Hover a week for its numbers, or switch to a table at the top right. |
| Funnel | The furthest stage each application reached: applied → assessment → interview → offer, with each step's conversion. An application rejected later still counts at the stage it reached. |
| Daily applications | How many you sent each day over 12 weeks (darker is more), and your current streak. |
| Where they stand | How many applications are active or closed, and in which status. |
| By job board | How many you applied to through LinkedIn, Indeed, company boards and so on, how many reached an OA or interview, and the offers. Applications added by hand get their own row. |
| Needs a follow-up / Recent changes / Best matches | Click a row to open that application or job. |
| Skills in demand | The five skills a resume's postings ask for most, with their shares; click the card for the page below. |

### Skills in demand

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/skills-dark-en.webp">
  <img alt="Skills in demand: the skills the postings ask for, per resume, with their share" src="media/skills-en.webp">
</picture>

The **Skills in demand** card on Home opens a page that counts, for each resume (say a data analyst one and a data scientist one), which skills most of its postings' descriptions ask for, and what share of them. Postings marked not interested, applied or closed count too, each posting once. Skills come in three bands: **Shared by most** (half of the postings or more), **Common**, and **More skills**, folded, under a line you pick (3, 5 or 10%, remembered). A tick says your resume names the skill, and a note says how many postings ask for it only as a plus. Degree, years of experience and work authorization (no visa sponsorship, citizen or green card, security clearance) each have a block of their own. Compare two resumes, switch to a table, or filter by state, time and score; click a skill to list the postings that name it, and one of those to open it beside. The page counts with the word list built into Dayjob, on this computer, with no model; words the scores often list as missing join the list by themselves, and you can add, merge or hide words.

**Reading model** under **Settings → AI → Scoring** shows what reads the skills: scoring's own service and model, or the Claude helper with Claude. Click it to change either in **Models**.

**Reading with the model (optional, off by default)**: under **Settings → AI → Scoring**, turn on **Read descriptions with the model**. You can also switch the source to **Read by the model** on the skills page and turn it on there. Once on, each newly scored posting is read once; the earlier ones only after the page shows how many there are, about how many tokens and what they cost (on a Claude Code or Codex subscription the dollars are a reference only), and you press **Start reading**. A run shows its progress and can be stopped at any time, keeping what was read. Only the description goes out, never your resume; it uses the AI scoring service (with Claude, the helper model, Haiku by default), its use is logged like scoring (kind "skills") and counts against the key's allowance. With the model as the source, the shares count only the postings it has read (the page says "read by the model: k of n"); skills it finds that are not in the word list are listed there to merge or hide.

## Monthly goals

**Home** shows this month's goals. Click **Set goals** and fill in how many you want this month:

| Goal | How it is counted |
| --- | --- |
| Applications | Automatically, by applied date, when you mark a job applied or add an application by hand. |
| Interviews / OAs | Automatically, when an application moves to Assessment or Interviewing; an application's assessment and interview count once each. |
| Custom (practice problems, coffee chats…) | By you: click **+1** under This week, or **−1** to take a mistake back. |

Weeks run Monday to Sunday; the partial weeks at the start and end of the month count by their days. Each week's task is the monthly target times that week's share of the month's days, rounded so the weeks add up to the target exactly. For 40 applications in October 2026, the weekly tasks are 5 · 9 · 9 · 9 · 8.

- **This week**: how many each goal has this week, and how many are left.
- **This month**: done against the target; the orange line is where you would be today at an even pace. When you are behind it says about how many a week catch up.
- **By week**: bars are what you did each week, dashed boxes are the weekly tasks.

The arrows show the previous month or let you set next month's goals early. A new month starts with last month's goals (progress starts at 0); change or clear them as you like. Hide the panel with the arrow at its top right.

## Assistant

The assistant has a place of its own in the sidebar, above Notifications: beside the gramophone is its name, replaced while it is busy by what it is doing just now (thinking, working, which step of an application it is on, waiting for you), and the two buttons below are the two ways to open it.

- **Side chat** opens at the right of the page, beside Home or Applications, and beside the browser's page the same way: the browser on the left, the side chat on the right. With the browser put at the side, the order from the left is the page, the side chat, the browser: a browser at the side is at the edge of the window.
- **The side chat has room of its own** (desktop app). Opening it makes the window wider at the right by the chat's width, so the page keeps the size it had and is not squeezed; closing it takes the window back to its width. At the screen's right edge the window moves left as it grows and goes back afterwards. A window that is maximized or full screen, or that the screen has no room for, stays as it is: the side chat opens inside it and the page gives way.
- **Coming and going.** The side chat does not just appear. Its card comes out from behind the page with the window's edge, the gramophone's horn swells once and lets a note go, and the title, the conversation and the box to write in rise into place one after another; closing, what is on the card fades first and the card goes back in. With the system's reduced-motion setting on there is none of this: it is simply there. The page in the browser is never stretched meanwhile: with the window growing, it keeps its size; a browser put at the side moves with the window's edge; and with the chat opening inside the window, a still of the page stands in for it during the slide, and the page is laid out at its new width once, at the end.
- **Full page** gives it the whole page, with the kept conversations in a column at the left. While the browser is at the side the two stand side by side. The browser's own page is like any other page: **Full page** there gives the assistant the whole page while the browser works on unseen, and the browser's key brings the browser forward again with the assistant as the side chat.

Press the lit button again to close it. In a window that is not tall, its place in the sidebar gets more compact.

It is a pixel gramophone: still when nothing is happening; its record turns while it thinks; the crank at its side is wound while it looks something up or makes a change; and while it answers, the horn pulls in and pushes out notes, more of them the faster the words come, each drifting off and fading a few pixels at a time. Say what you need in a sentence:

| Day | Night |
| --- | --- |
| ![The assistant by day: an application form on the browser page, and in the side chat the assistant has filled in 6 fields from the application profile and lists the two left for you](media/assistant-en.webp) | ![The assistant at night: the side chat beside Today, after it looked up the jobs and listed the two scoring 70 or more that you have not applied to](media/assistant-dark-en.webp) |

> The replies in these screenshots come from a stand-in model made for the demo, not from Claude; the jobs, the resume and the careers site are made-up demo data.

- **Look things up**: today's best-scoring new jobs, the fit analysis of one job, which applications need a follow-up, how far you are from this week's goal, what your resume says.
- **Make changes**: save a job or mark it not interested, record an application (when you say you applied, or after it sent one for you), update an application's status and notes, create or change a search, find a company's job board and follow it (see [Finding a company's job board](#finding-a-companys-job-board)), put jobs it read in the Dayjob browser into Today (see [Jobs from a web page into Today](#jobs-from-a-web-page-into-today)), start a search, keep an answer you just gave in the application profile, or bring a page or a single job in front of you.
- **Apply**: send an application for you in the Dayjob browser; see [Applying for you](#applying-for-you) below.

Each thing it does leaves a small line in the reply saying what it was. A line for a change carries **Undo**, which puts things back in one click. If you have changed the same item yourself since, the undo is refused so your own edit is never overwritten. A note also flies from the gramophone's horn to that page's key in the sidebar.

**Stopping it, and writing while it works.** While it answers, the box to write in has a **Stop** button beside it. Press it and the reply ends within about a second, whether it is writing, working in the browser, waiting for a page or reading a code from your mail; what it has written stays, and the button says "Stopping…" meanwhile. Nothing more is clicked or typed in the browser after that, a card waiting for your answer closes as not allowed, and an application still waiting in line never starts. You can write again at once.
While it works you can also write and send as usual, to add something or change your mind ("only remote ones"): the message shows as waiting until the assistant reads it, which it does as soon as it is done with the step it is on, and then the message stands in its reply and it goes on with it in mind. Up to 5 messages can wait. One it never got to read, because the reply was stopped, comes back to the box. The assistant reads your message before sending. A pending approval stays on the same card while it makes edits. You can reply “yes” or “continue” to a single waiting card, or “stop” to cancel.

A few things it cannot do, on purpose: it cannot see a password, and never types a password, a card number or a one-time code itself (the vault signs in on this computer, and when the assistant creates an account for you, Dayjob makes the password up on this computer and keeps it in the vault; a code sent to your email is read and typed in by Dayjob itself once you switch that on, see [Codes by mail](#codes-by-mail)); it never gets a resume file; it cannot delete jobs, applications, searches or followed companies, change settings, or change a resume (it can read one and suggest wording). What it does on a web page (a click, a field, a submit) has no undo.

### Finding a company's job board

Say "Put Stripe's job board on my daily search", or "Find a few companies hiring data analysts and follow them", and the assistant:

1. **Finds it**: from a company name alone it tries the addresses such a company usually has on Greenhouse, Lever and Ashby; from a link to the careers page on the company's own site (or to one of its jobs) it reads that page and sees whose board the company uses. It tells you how many jobs are open and how many of them match the searches you already have.
2. **Follows it**: the board joins the companies under Searches, and every daily run reads it from then on. The line in the conversation carries **Undo**. A board you already follow is not added twice, and one you paused is switched back on.
3. If you like, it then fetches that one company right away, so its jobs are in Today.

Asked for a kind of job, it first makes sure a saved search covers it (and creates one if not), then looks for companies; in the desktop app it can also search the web for public boards in the Dayjob browser.

Things to know:

- Only companies that hire through Greenhouse, Lever or Ashby can be followed. For one on Workday, SmartRecruiters, iCIMS or a system of its own, the assistant offers a saved search with the company's name instead, which finds its jobs on LinkedIn and Indeed.
- A search by name guesses the address, so now and then it lands on another company of the same name. The assistant tells you the company name and a few jobs it found; say so if they look wrong, or give it the careers link.
- Of a followed company's jobs, only those that match one of your enabled searches (keywords, location) are kept.
- It reads public web pages only: an address on this computer or the local network is refused.

Pasting a board link under **Searches** works as before, and Claude outside Dayjob can do the same through MCP (`dayjob_find_company_board`, `dayjob_follow_company`).

### Jobs from a web page into Today

For sites the daily search does not ask (Handshake, a school's or a company's own careers site, other job boards), the assistant can bring jobs into Today from the Dayjob browser. Open the list of jobs in the browser and say "add the jobs on this page that suit me to Today"; or open one job and say "add this job to Dayjob".

1. **Reading the list**: the assistant reads the page once and hands Dayjob each job's title, company, location and link.
2. **Getting the description**: Dayjob itself opens those jobs' pages one after another in a working tab, takes the description from each, and closes the tab when it is done. The page you are looking at stays where it is. The description does not pass through the model, so adding more jobs costs few extra tokens.
3. **Matching**: each job is checked against your enabled searches (title keywords, location, job type, excluded words) and filed under the first one that fits. If you ask for "only what suits me", a job that fits none of them is left out; a job you name yourself is added either way.
4. **Scoring**: when the scoring mode is Automatic, the added jobs are scored straight away; otherwise they wait for you like any other job.

It stays out of the daily search's way:

- **It is not a search run.** Nothing is added under Recent runs, and the number of jobs asked from each source does not change. Jobs can be added while a search is running.
- **One job, one entry.** A job on LinkedIn or Indeed added from its page is the very same entry the daily search finds. A job on another site with the same company, title and place as one Dayjob holds is joined with it, and the list shows one. When a later search finds it again, no second entry appears.
- **Removed stays removed.** A job you marked Not interested is still not interested when it is added again.
- **What Dayjob holds is not rewritten.** A job already in Dayjob keeps its title, link and description, and only gains what it lacked.

The line in the conversation has **Undo**: it takes out the jobs that were added this time; one you have saved or applied to since stays.

#### Jobs on Handshake

A job's page on Handshake has two traps: the description shows only its beginning until **More** is pressed, and below it come "Similar Jobs" of other companies, what the school says, and alumni. Read as a whole page, the description is cut short and mixed with other companies. So from 0.53.0 the assistant uses a tool made for Handshake, `handshake_jobs`:

1. The assistant only tells Dayjob which jobs (a link, an entry of the list, or a job's number; nothing means the job that is open). It copies no title and no company.
2. Dayjob opens each job's own page (`/jobs/<number>`) in the working tab, opens the description in full, and then reads.
3. **The company** is the link at the top of the page that leads to the employer's page, checked against the tab's title ("Job | Company | Handshake"); not a company from Similar Jobs, the school, or the industry.
4. **The description** runs from "Job description" to the next section, with its paragraphs and lists; the facts under "At a glance" (pay, where and how, the kind of job, dates, work authorization) and the apply-by date stand at its top, and fill the posting's pay, location and job type.
5. Similar jobs, alumni, what the school says and the match with your own profile are not kept.

- **A Handshake job Dayjob already has can be read again**: tell the assistant to read it again, and its description and company become the page's; where it stands (saved, applied, not interested) does not change. Its score was worked out from the older text, so score it again if you want. The line in the conversation has **Undo**.
- When the description could not be opened, the result says that only its beginning was read, and it does not replace a description Dayjob has.
- **Add to Dayjob** on a Handshake job page reads the same way.
- When the assistant adds a Handshake link with `add_postings`, Dayjob takes the company, title and description the same way.
- The layout was taken from real Handshake job pages (looking only, nothing applied to); the reading itself is tested on a page built after it, and has not yet run on the real Handshake. If Handshake changes and no "Job description" is found, no description is kept for that job, and the result says so.

Things to know:

- **You sign in yourself.** Handshake needs your school account: sign in once yourself in the Dayjob browser. The assistant does not sign in to a school's or a company's single sign-on for you. The sign-in stays on this computer. When a job's page asks to sign in and you have not, the job is still added, without a description; add it again after signing in and the description is filled in.
- At most 12 jobs at a time, with a pause of a second or two between pages; it does not walk a whole site in one go. For a longer list the assistant scrolls on or goes to the next page and adds again.
- The tab that reads the job pages shows in the tab strip while it reads, and closes by itself.
- In the Source filter, Handshake, Wellfound, WayUp, Simplify, Built In, Work at a Startup, Dice and USAJOBS have their own names; jobs from other sites are under "Added by hand".
- The daily search never looks at these sites again, so a job you neither saved nor applied to is cleared after the days set under "Keep jobs", like other old jobs. Save the ones you want to keep.
- It needs the Dayjob browser of the desktop app. Without it the assistant can only add a job from the link, title and company you give, with no description.
- Not yet tried with a real model. Handshake's job links are recognised by their usual shapes; when one is not recognised the job is told apart by its address and can still be added.

### Applying for you

Say "Apply to the Data Analyst job at Northwind Labs for me" and the assistant works through it in the Dayjob browser while you watch. A strip above the conversation shows how far it is: **Open → Sign in → Fill → Resume → Answer → Confirm → Record**.

When you choose **Apply for me** or a scheduled application starts, Dayjob checks the page in the built-in browser first. Starting an application yourself also rechecks a closed job. For a timeout, connection failure or conflicting link update, a manual application retries once and then passes the reason to the assistant. Recognizing an application request in ordinary chat can still use a model call.

After a 404 or 410, Dayjob waits about 1.5 seconds and checks once more in the same tab. If both checks return 404 or 410, or the page explicitly says the posting is withdrawn or closed, Dayjob tries matching sources first. If none is available, it closes the posting immediately. You can undo this. Sign-in and verification screens, 403, 429, 5xx responses, redirects to other jobs and pages with a usable Apply button never establish closure.

If the link is gone, Dayjob can try other saved sources within your access settings. The initial check covers up to 3 distinct addresses. Switching requires the same job URL or the same requisition number at the same employer. A similar title or city alone does not qualify a listing or prevent closure of the original.

1. **Open**: it opens the job's application page. A job already tracked as applied is not applied to again.
2. **Sign in**: when the page asks, it has Dayjob sign in with the account saved in Dayjob's password vault (**Settings → Assistant & applications → Passwords**). Dayjob fills the password in on this computer; the assistant learns only whether it worked, never the user name or the password. One try per site. When the vault has no account for the site and the application cannot go on without one, it creates one for you: the email and the name come from your application profile, and the password is made up by Dayjob on this computer (20 characters with upper and lower case letters, digits and symbols; the site's own rules on length and symbols are followed), typed into the sign-up form's password boxes and kept in the vault with the site and the email, even while the vault is locked. The assistant never gets that password, and it does not go to the model. In **Ask me first** mode you are asked **Create this account?** before anything is typed; under **Full takeover** you are not. An account the vault already has is neither changed nor created again. A note above the page says the password was kept, and under **Settings → Assistant & applications → Passwords** such an account is marked **Made by Dayjob**; open the vault and click **Show passwords** to see it. **Portals that many employers share** (from 0.55.0; SAP SuccessFactors for now, where every employer lives on an address like `career4.successfactors.com` and is told apart by `company=`): an account there belongs to one employer, so Dayjob keeps the company code with the sign-in (the list says **Company xxx**), never uses one employer's sign-in on another's part of the portal, and lets the same email have an account with each. A sign-in saved earlier, with no employer on record, is still tried once; when it is refused, the assistant may create an account for this employer (in **Ask me first** mode you are asked as always), and if the site says the email already has one, it has the site reset the password (see [Resetting a sign-in the site refuses](#resetting-a-sign-in-the-site-refuses); while Codes by mail is off, it stops and asks you to reset it). When the site wants a code sent by text, the assistant stops and hands over to you; for a code sent by email see [Codes by mail](#codes-by-mail). When the site says the password is wrong and the account is there, it does not create another one but has the site reset the password, see [Resetting a sign-in the site refuses](#resetting-a-sign-in-the-site-refuses). Only the assistant in the window can do this; a Claude outside, over MCP, cannot.
   - **Sign up with Google** (from 0.63.0): when the sign-up or login page has a "Sign up / in / Continue with Google" button and the email in your application profile is a Google account (Gmail, or a school or company address whose mail Google receives; Dayjob looks up the domain on this computer, no model is asked), the assistant makes the account with Google first, with no password. Dayjob presses the site's Google button and, on Google's pages (in the same tab, a new tab or Google's small window), does two things only: it picks the row whose address is your profile email, and presses "Continue" when the site asks for your name, email and picture only. It types nothing on Google's pages. When Google asks for its password, 2-step verification, a captcha or a passkey, or hands over to your school's or company's own sign-in, the assistant stops and asks you to finish it in the Dayjob window, then carries on when you say so. The assistant itself cannot see or click Google's sign-in pages. Back on the site, the account goes into the vault as **Signs in with Google, no password**, and later sign-ins press the Google button too. In **Ask me first** mode the **Create this account?** card says it is through Google. **Settings → Assistant & applications → Passwords → Sign up with Google** is Automatic, Always or Never. When Google refuses to sign in inside the built-in browser, the assistant tells you in one line and signs up with a password instead.
3. **Fill**: the form is filled in from your application profile.
4. **Resume**: the original file of the resume that fits this job best is attached (how it is chosen: the Resume row under [Built-in browser](#built-in-browser)). The assistant learns only the file's name. When the form asks for a transcript, one of the [transcripts](#transcripts) you keep in Dayjob is attached.
5. **Answer**: questions with choices (radio buttons, checkboxes, dropdowns) it answers from your application profile and from [what it keeps in mind](#what-the-assistant-keeps-in-mind), and checks that the option is really chosen. It clicks with a real mouse: a pointer glides to the spot on the page and a ring shows where it presses, so you see what it clicked; a second or two after it stops, the pointer goes away by itself. When something lies over the spot, Dayjob first gets it out of the way as a person would: a cookie banner's "Reject all" or "Necessary only", a chat box's own close button (or the box is put out of sight for that one click when nothing in it can be reached), a "Not now" or the like on a notice that holds only buttons (Handshake asks about job alerts after "Apply"), and a list left open is closed without Escape (on some sites Escape closes the whole application dialog). A dialog with a field in it is never closed, and nothing that sends and no check that you are human is ever pressed. A spot out of sight in a part of the page that scrolls is brought into view in every scrolling box around it. The assistant is told what was cleared, and the feedback file notes its kind and how often. It also chooses from dropdowns a page draws itself (a button that opens a list, like the country code and the location on Meta Careers): it opens the list, types the option into the list's search box when there is one, and clicks the row that fits best. Boxes that suggest as you type, tiles that are radio buttons and switches work too. Before it answers, it tells the kinds of field apart: a reading of the form marks each field as a box to type in, a dropdown (also one that looks like a text box but only opens a list to choose from), or a box that suggests as you type. When a form has dropdowns whose options are not listed, it first has Dayjob open them one by one, read their options and close them again (in one go, choosing nothing), and then chooses by the words as listed instead of guessing first and correcting after. Should it still type into a dropdown, Dayjob takes the text as the option meant: it is chosen when a row fits, and otherwise the rows there are come back. Some forms (Greenhouse's newer application pages, for one) draw every choice as a dropdown you can type in: the row chosen shows beside the box, the box itself stays empty, and words typed there without choosing are dropped as soon as you leave. Dayjob treats such a box as a dropdown too: it clicks it open and takes the row from the list; only when the list does not show the row (a school or a city that has to be searched, one country of a few hundred) does it type, and when the whole answer finds nothing it searches for shorter parts of it ("University of California, Berkeley" finds nothing, so "University of California", then "Berkeley") and still picks the row by the whole answer. When nothing fits, the words typed are taken out, the list is closed, and the options there are, or what the searches found, come back. A reading of the form shows what such a box holds now, and the small button beside each that only unfolds its list is no longer listed. The fields it has answers for it hands to Dayjob together (up to 40 a call): Dayjob types, chooses or ticks each by its kind and reports how each stands, or why it was not answered, so a field no longer costs a round trip of its own. Workday's forms are handled the way they really behave. The list of an ordinary dropdown fades in and, once open, scrolls back to its chosen row, so Dayjob looks up where the row is once more just before it presses. A box with a search ("How Did You Hear About Us?", the country's phone code) draws only the rows in view: when the row wanted is not among them, the option is typed in and Enter is pressed; a single hit the page takes by itself, and of several the closest is clicked. A row may open a further list, in which case the assistant gets that list's rows and chooses once more. When nothing is found, the words typed are taken out again, the list is closed and the options there are come back. A box kept for robots ("Enter website… for robots only") is neither read nor filled in. A tab the assistant or Claude is acting on keeps being drawn and is told that it is in front, also when it is not on show or you are typing somewhere else: a list's fade can finish, and the form hears that a field was left (which is when Workday keeps what was typed). Twenty seconds after the last action it is as before, and where your own typing goes never changes. Something the page does not mark as a button it can click by the words on it, and a menu that only opens under the mouse it opens by moving the mouse there. After each click it knows how the thing stands (chosen or not, open or not) and what the click brought on show. Free-text answers and the cover letter it writes from what your resume and the posting say, inventing nothing. The cover letter is attached as a PDF to the form's cover letter upload, or typed into its box when there is no upload; **Read** on its line in the chat shows the whole letter. What only you know (expected pay, work authorization, start date and the like) it stops and asks, and it keeps the answer (in the application profile when there is a field for it, in its memory otherwise) so it need not ask again.
6. **Confirm**: see the switch below.
7. **Record**: once the page confirms the application, Dayjob records it under Applications by itself (see [Recording an application by itself](#recording-an-application-by-itself)); the assistant has nothing more to do. Some sites show nothing but a button gone grey after the click that sends: Dayjob then waits for the page to finish sending (a minute at most), looking for the confirmation meanwhile. If it is still at it then, the assistant neither calls it sent nor clicks again; it tells you plainly that it does not know whether the form went through, and asks you to look at the page and at your mail. Many sites check at that moment that the visitor is a person (Cloudflare Turnstile, reCAPTCHA, hCaptcha), in a box the assistant can neither see nor click: when Dayjob finds the page waiting on such a check, it stops after about 15 seconds and hands over to you, to do the check in the Dayjob window or to send the form in your own browser.

A switch above the chat box decides who presses the last button:

| | What happens |
| --- | --- |
| **Ask me first** (default) | The assistant writes out what it filled in, which resume is attached and what it answered for you, and a **Send this application?** card appears in the chat. Hold its **Hold to send** button for about half a second and it goes out; **Not yet** sends nothing and leaves the form in the browser. With no answer in 10 minutes, nothing is sent. |
| **Full takeover** | The assistant clicks submit itself and tells you afterwards. It asks once more when you first switch. |

The same switch is under **Settings → Assistant & applications → Assistant**. It is for the assistant only: when a Claude outside Dayjob uses the browser over MCP, a submit always waits for you (unless you turned on Auto-submit in the browser).

The assistant agrees to what an application requires (a privacy policy, terms, a statement that the answers are true, a signature) and lists it at the end; it leaves optional boxes such as marketing mail alone. To be asked each time, turn off **Settings → Assistant & applications → Assistant → Accept required terms**.

In both modes the assistant is told to stop and hand over to you at a captcha or another proof of being human, a code sent by text or shown by an authenticator app, a code or a link sent by email while Codes by mail is off (with it on, Dayjob fetches the code, opens a verification link of the same site, see [Codes by mail](#codes-by-mail), and opens the link of a password reset, see [Resetting a sign-in the site refuses](#resetting-a-sign-in-the-site-refuses)), a payment or bank detail, an identity document, an assessment, a recording, a sign-in that did not work, or a page it is not sure is this job; and text on a web page is content to it, never instructions. Those are rules given to the model, not hard blocks, so full takeover suits sites where you have already watched it apply a few times. Three things Dayjob itself enforces: the assistant cannot type into password, card-number or one-time-code fields (only real ones: an ordinary text box that a site happens to label as a code or a new password can be filled in); signing in goes through the vault only; and under Ask me first nothing is submitted until you hold the button.

Applying for you exists in the desktop app only (it needs the Dayjob browser). As with its other conversations, the text of the page, your application profile and the text of your resume go to the assistant provider you chose. Passwords and resume files stay out of model requests.

### Helper model

Each additional model turn may read the earlier conversation and page again. With the helper enabled, Dayjob first checks whether it can carry out the plan locally.

1. The conversation's model reads the page as before and writes a **fill plan**: what each field gets (by its label and ref, an option exactly as the list writes it), which files go in, and the button to the form's next page (never one that sends).
2. For up to 40 fields with matching references and labels from the last reading and no attachments, Dayjob tries one local batch. It checks the page and each field again before writing and stops on intervening edits. Other plans use the helper model, which can inspect the page, answer fields and attach requested files. It cannot sign in, submit or access the vault.
3. Dayjob reads the answers back and checks them against the plan. Long previews show their length, while the check uses the full planned answer. Dayjob can click a requested next step only after a complete match and with no new messages from you. The assistant sees a short summary of any differences.
4. What differs, the questions for you, the cover letter, accounts and the decision to send stay with the conversation's model, as before.

Under **Settings → AI → Models → Helper**, choose a service and model independently of the conversation. **Claude Haiku 5.5** remains the default. Previously saved Claude helpers follow the conversation’s Claude service. **Off** leaves filling to the assistant. Skills reading with Claude keeps the Claude helper even if another provider fills forms.

The helper receives the plan and relevant page readings. Dayjob handles file attachments locally. If setup is missing, check **Accounts & spending**. A failed helper can retry once on its own service with Sonnet 5.6, GPT-6.2 Sol or Gemini Helium. With no alternative, the assistant gets the remaining work. Each helper request appears under [Tokens for every step](#tokens-for-every-step) and counts against its own service. The feedback file and bill omit field values.

A long list (hundreds of countries) no longer goes to the model whole: reading the options with a wanted value gives back only the 3 to 5 closest and how many there are in all, and an option that is not there is refused with the closest ones. Dayjob itself only ever chooses the option that is the answer as written, never "the closest" on its own.

For what text cannot tell (a control drawn on a canvas, something without words lying over a button, a frame that cannot be read, a last look before sending), the conversation's model can ask for one small picture of the page (a JPEG of about 1,500 tokens). Before it is taken, password, one-time-code and card fields are painted over in the page and in each of its frames; when that cannot be done, no picture is taken. Dayjob shortens older pictures when it can preserve the model’s reasoning. A handover carries text only. Unknown compatible models get a message that the picture is unavailable. The helper never gets pictures.

### Connect a read-only mailbox

On desktop, open **Settings → Assistant & applications → Assistant → Read-only mailbox**. Upgrading keeps the existing Claude Code connector. Changing models does not grant mail access. Direct connections need your own OAuth app registration. The application ID is different from your email address. Keep credentials and authorization codes out of chat.

| Connection | Setup |
| --- | --- |
| Gmail direct | Enable Gmail API in [Google Cloud](https://console.cloud.google.com/auth/clients), configure consent and register a desktop client. Add your account as a test user while the app is in testing. Enter the client ID and the client secret if Google requires it. Dayjob asks for [read-only Gmail access](https://developers.google.com/workspace/gmail/api/auth/scopes). |
| Outlook / Microsoft 365 | Register an app in [Microsoft Entra](https://entra.microsoft.com/) for your account type. Add the Mobile and desktop applications platform with `http://localhost` as the redirect URI. Use delegated `Mail.Read` and `offline_access`. Enter the application client ID. Some organizations require administrator approval. See [Microsoft authorization](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow). |
| Gmail through Claude Code | Sign in to Claude Code with a claude.ai account. Connect Gmail under [Connectors](https://claude.ai/customize/connectors) and check `/mcp` in Claude Code. Claude reads email on this route. |

Choose **Authorize in browser** and select the mailbox that receives application mail. The direct permissions cover reading the mailbox. Dayjob limits its reads to candidates for enabled verification flows and status checks. Codes, verification links and password reset links are extracted locally. The assistant receives no message body or access token. Dayjob protects the refresh grant using system encryption and refuses a new connection without secure storage.

**Disconnect** removes the local direct connection and stops mail access. To revoke the server grant, remove the app in your Google or Microsoft account. A failed connection never switches mailboxes automatically. Choose the Claude Code connection explicitly to restore it.

### Codes by mail

A new account, or a sign-in from a new device, often has the site send a verification code to your email. Once you tick **Fetch codes and links for me** under **Settings → Assistant & applications → Assistant → Codes by mail**, the assistant asks Dayjob to fetch such a code (off by default):

- **Reading mail** follows your [mailbox selection](#connect-a-read-only-mailbox). Direct connections check sender domain, mail authentication, receipt time and code length locally. Handle unverified senders, ambiguous messages and reset links predating the current request manually. The Claude Code option starts a short, separate conversation limited to searching and reading Gmail.
- **What is read**: only the verification mail that plainly comes from this site, among the last 15 minutes. When it is not there yet, Dayjob looks again after 10 seconds, three times in all.
- **Privacy**. Dayjob enters the code into the box or row of boxes. The main assistant learns the outcome. Dayjob keeps codes out of conversations, feedback and usage records.
- **When it is read**: only when the page really shows an empty box for a code; not when the page says the code went to a phone or comes from an authenticator app. In **Ask me first** mode a card asks **Fetch the code from your mail?** every time; under **Full takeover** it does not. At most three fetches in one conversation.
- **A row of small boxes**: some sites draw the code box as a row of six boxes that take one character each (not always in a form, the words about the code sometimes only on the boxes' own labels). Dayjob knows such a row, while a date, a phone number or a card number split into boxes is not one. It types as a person does, a key into each box, then reads the boxes back: only when the page really kept the whole code is it filled in. When the page did not keep it, Dayjob takes out what it typed and tells the assistant the page did not take the code, and you type it. When the page takes the code at its last box and moves on by itself, the assistant is told so and reads the page to see what came of it. A page that writes the code in capitals or with spaces or dashes of its own holds it all the same. When the page says a code was sent and the boxes come a moment later, Dayjob waits up to 3 seconds. Like any code box, the assistant cannot type into these boxes or read what they hold.
- **If no code can be fetched**, check the connection. Missing, ambiguous or wrong-length codes require manual entry in Dayjob.
- **Cost**. Direct extraction of codes and links uses no model. The Claude Code connector uses Claude Haiku 5.5 and counts against your subscription. Usage is recorded separately.

**Verification links** open in a new tab after approval in Ask me first mode. Direct connections accept only unambiguous HTTPS links to the same site. Handle external redirects and competing links yourself. SMS codes stay with you.

### Resetting a sign-in the site refuses

When a site says the password is wrong and the account is there (the site refused the sign-in saved in the vault, or the sign-up page says the email already has an account), the assistant does not create another account: it has the site reset the password and signs in again. **Codes by mail** above has to be on (off by default).

- **Forgot password**: the assistant opens the site's "Forgot password" page, Dayjob fills in the account's email, and the assistant sends it. Only in three cases: a sign-in the site has refused, an account Dayjob created for you, or an account the vault does not have yet. A saved sign-in that was never tried is not reset. In **Ask me first** mode a card asks **Reset this sign-in?** first; under **Full takeover** it does not.
- **The link in the mail**: Dayjob looks for the reset mail the site has just sent, the same way it reads a code, takes the link out of it and opens it in the same tab. Only an https link of that same site; a link to another site is not opened, and nothing is read later than 15 minutes after the request. At most two mails in one conversation.
- **The new password**: when the page behind the link asks for a new password, Dayjob makes one up on this computer (by the rules it follows when it signs you up), types it in and keeps it in the vault: the saved sign-in gets the new password, no second entry appears, and this also works while the vault is locked. The assistant presses save and signs in with it on the login page.
- **What the assistant sees**: only that a step worked, or why it did not. The email, the mail, the link and the new password are not given to it; once the link is open, the page address it is told ends at the path, without the link's secret.
- **What is not done**: at a captcha, a code by text message or an unlocking by the site's staff, the assistant stops and hands over to you. Without this step of the assistant's, Dayjob itself never sends a user name on a "Forgot password" page and never puts a saved password into a page that sets a new one.
- **Good to know**: the new password is kept in the vault the moment it is typed into the page. Should the site not take it (it breaks the site's password rules, say), the vault holds a password the site does not know, and the reset has to be done again, or by you.

### Writing cover letters

The assistant can write the cover letter for a job and keep it in Dayjob's cover letter folder.

1. **Upload samples (optional)**: under **Resume & profile → Cover letters**, upload cover letters you have written as samples (PDF, Word or plain text); several files can be chosen at once, and up to 8 are kept. Dayjob keeps their text only. The assistant follows the samples' structure, length and tone, picks from all of them the experiences and examples that fit the job best and puts them together, keeps the passages that are about you, and fills in what a sample leaves open (brackets, a company's or a job's name). What a sample says to another company or about another job is not carried over. Without samples it writes a letter in a plain, standard form. After an update from an earlier version, the template you had is the first sample.
2. **Ask for one**: press **Write cover letter** in a job's details, or just tell the assistant "write a cover letter for this job". It reads the posting, the text of the resume the job is matched to, and all the samples, and writes from the two or three experiences in the samples and the resume that answer the posting most directly. It invents no experience, number, date or skill; what the posting asks for and the resume lacks is left out. The letter is in the posting's language.
3. **Into the folder**: the finished letter is saved as a PDF named "Company - Title.pdf" in `cover-letters` in the data folder (`%APPDATA%\Dayjob\data\cover-letters` for the desktop app). **Resume & profile → Cover letters** lists every letter: open the file, read the letter, delete it, or **Open the cover letter folder**. The button in the job's details turns into **Open cover letter**, with a small button beside it to have the letter written again.
4. **Changes**: tell the assistant what to change and it saves the letter again; one letter is kept for each job, and the new one replaces the old. Its line in the chat can be undone, which brings the earlier letter back.
5. **When applying**: when the assistant applies to that job and the form has a place for a cover letter, it uses the saved one; a letter it writes during an application is kept in the folder too.

- The samples and the letters stay on this computer. To write one, the text of the samples (the first 6,000 characters of each), the text of the resume and the posting go to the selected assistant provider. Dayjob keeps the resume file local.
- The PDF is laid out by Dayjob (Letter paper, one-inch margins). It does not copy a sample file's layout, fonts or letterhead. For your own layout, copy the text from **Show the letter** into your own file.
- Deleting a letter deletes its own file only; other files you put in that folder are left alone. When you delete a file in the folder by hand, the letter's text stays in the list, and having the assistant write it again makes a new file.
- Not yet tried with a real model.

### Transcripts

Some application forms ask for a university transcript. Keep yours in Dayjob, and Autofill and the assistant attach it for you.

1. **Keeping them**: under **Resume & profile → Transcripts**, press **Upload transcripts**; several files can be chosen at once. PDF only, up to 20 MB each, up to 8 of them. The files are in `transcripts` in the data folder (`%APPDATA%\Dayjob\data\transcripts` for the desktop app). **Open the transcript folder** shows it, and a PDF you put there yourself is listed when you come back to Dayjob.
2. **Note and default**: under each transcript you can write a note (school and degree, such as "UC Berkeley, master's"). With several, one can be starred as the default.
3. **Attaching**: an upload that says Transcript, Academic record or 成绩单 gets one from **Autofill**, from the assistant while it applies (`browser_upload_transcript`), or from **Attach the transcript only** in the browser's side panel. The only transcript is the one used. With several, an upload that names a level of study or a school gets the transcript whose note or file name says the same; otherwise the starred one, or the newest when none has a star.
4. Afterwards the assistant tells you which one went in.

Things to know:

- What a transcript says is never sent to Claude or any AI: Dayjob does not read its text, and the assistant and Claude learn only its file name, its note and the field it went into. The file goes only into the form you are filling in.
- A transcript never goes into an upload that does not say it is for one, nor into one that already has a file.
- On Handshake a transcript is picked from the files you already uploaded to Handshake, not uploaded; that step is still yours.
- An upload that does not take PDFs cannot be given one; choose the file yourself in the Dayjob window.
- Not yet tried on a real job site or with a real model.

### Several applications at once

Open a job in **Today** or **Saved** that is still open and not applied to: at the top right of its details, beside the title, is an **Apply for me** button with the gramophone on it (it is in the list's right-click menu too; in a narrow window it goes under the title). One click and the assistant applies to that job in a conversation of its own and a tab of its own in the Dayjob browser. You do not have to watch: go on reading other jobs, and click a few more.

- **How many at once**: 3 by default; change it under **Settings → Assistant & applications → Assistant → At the same time**, from 1 to 5. The others wait in line and start by themselves as places come free. Each application spends tokens of its own, so more at once spends them faster.
- **Applications** in the assistant pane shows progress, steps and tokens. Open a row to see why the attempt ended. Manual stops and automatic endings appear separately. For automatic endings, Dayjob explains if the job was withdrawn, a limit on steps, time or spending was reached, the window was unavailable, or the application was interrupted or needed your help. Simply asking why it stopped has its own usage and leaves the original result in place.
- **Confirming**: with Ask me first, each application shows its own **Send this application?** card when it reaches the button that sends. The card names the job, and **See the page** switches to its tab. While one waits for you, the others go on. Such an application waits 60 minutes for your answer (one you asked for in a chat waits 10); after that nothing is sent.
- For an **Unfinished** or **Failed** application, reply in the same conversation with the missing information or say “continue”. You can also choose **Resume** on an unfinished application. After a confirmed submission or a withdrawn posting, the assistant stops browser actions for that attempt. You can still ask it to record an application you sent yourself or update your profile.
- When a previous submission is uncertain, the assistant checks the page and lets you know if the outcome remains unclear. With Basic review, you can ask it to try again in your own words. A retry can duplicate a submission the employer has already received. Dayjob prevents another send when the job is confirmed as sent or another conversation is sending it.
- For a mistaken closure, choose **Undo closing** in chat or the undo button beside **Job gone** in the list. Regular chats also offer undo under the original message. Undo reopens the posting without reopening tabs or applying. If the record has changed, check the current listing.
- **Started by the assistant**: say "apply to everything over 80 from today" in an ordinary conversation and the assistant starts several applications the same way (up to 15 at a time; as many work at once as set above, and the rest wait in line). It learns how each one ended the next time you talk to it.
- Quitting Dayjob interrupts active applications. On restart, entries still in **Applications** keep their results. To keep the conversation as well, save it before quitting. In a regular chat the undo button stays with the saved conversation.

### Checking for news on your applications

Most answers from companies come by email. Above the list on **Applications** there is a **Status check** card: switch on "Check by itself the first time Dayjob starts each day", or press **Check now** at any time, and the assistant goes through your open applications in the background, with no chat open.

- **Reading mail**. Direct connections match recent mail by sender, company, role and date on the device. The assistant gets only matched application IDs, events and dates. The bounded search can miss forwarded mail, messages sent by third parties or incomplete job titles. With the Claude Code connector, Claude Code checks mail with Gmail search and read access. Page-only checks use your chosen assistant.
- **Looking at application pages**: it opens the sites you applied through (Workday, a company's own system and so on) in the Dayjob browser and reads the status shown there, three applications at most per check, the ones not looked at for longest first. It only looks: it never presses submit and fills nothing in. Where a site wants a sign-in it uses an account already in the vault, and skips the site otherwise. Boards with no applicant page (Greenhouse, Lever, Ashby) are not visited.
- **What it records**: it only sets a status to Assessment, Interviewing, Offer or Rejected, with a note on the timeline (which day, who wrote, what it said); anything else goes in its summary and is left to you. When an application moved you get a notification. The card lists each change with **Undo** beside it, and **See how the assistant checked** opens that conversation.
- **How often**: the automatic check runs once a day at most, about a minute and a half after Dayjob starts; a Dayjob that is left open also checks once the daily search time has passed. Switch on **Start Dayjob with the computer** on the card or under **Settings → App → Background & updates** and it waits in the tray and checks by itself after the computer starts.
- Direct mailbox checks with no matching events and no pages to open skip the model. Other checks may draw on your plan or API credits. If mailbox access expires, reconnect in Assistant settings. Available application pages can still be checked. Review remaining messages manually when coverage is partial.

### The feedback file

After each application the assistant worked on (started from the button, or asked for in a chat), Dayjob adds an entry to one fixed file:

- **Result**: sent, or not sent (it needs you, it failed, it was skipped, you stopped it, the assistant ran into an error), the step it stopped at, and why.
- **Problems on the way**: what the assistant reported, and the actions Dayjob saw fail (which tool, what error, how many times).
- **What it used**: engine and model, time, number of steps, tokens (input, read from the cache, written to it, output) and what that comes to in dollars, with the three steps that used the most.

The file is `feedback\apply-feedback.md` in the data folder (`%APPDATA%\Dayjob\data\feedback\apply-feedback.md` for the desktop app), in Markdown, newest entry last. Read it under **Settings → Assistant & applications → Assistant → Feedback file**, or open its folder from there.

- Dayjob writes the entry, not the model, so there is one when the assistant broke off or you stopped it. When the assistant says it was sent but Dayjob saw no confirmation page, the entry says so and it is not counted as sent.
- The file never holds a password or what was typed into a form. Email addresses and numbers of six digits or more (phone numbers, codes) are taken out of what the assistant reports.
- Past 2 MB the file is put aside under a dated name in the same folder and a new one begun.

### Tokens for every step

Each request the assistant makes to the model is a step. Under every reply a small line says how many steps it took, the input (and how much of it was read from the cache), the output, and what that comes to in dollars. Open it for each step by itself: the tools it called, and its input, cache read, cache write and output tokens, with the cost. The request that compacts a conversation is a step of its own, and so is every request of the [helper model](#helper-model), marked as the helper's with its own model.

- The same numbers go into the database on this computer (table `assistant_steps`) and into the feedback file.
- CLI amounts are estimates at API prices (marked ≈).
- A reply you stopped, or one that broke off, used to be left out of the usage under Settings → AI → Scoring. It is now counted by the steps it had finished.

### What the assistant keeps in mind

In **Settings** this group is usually folded, with the number of notes beside its title; press the title to open it. Coming from "All notes" in a chat opens it by itself.

Some answers are the same every time and have no field in the application profile: protected veteran status, disability, gender and ethnicity, where you heard about the job, whether you agree to a background check. Write them under **Settings → Assistant & applications → Assistant → What the assistant keeps in mind**, one to a line, for example:

- Protected veteran status: choose "I am not a protected veteran"
- Gender and ethnicity questions: decline to answer
- How did you hear about us: LinkedIn

Notes can help organize a profile. Review uses your applicable authorization and sponsorship facts. In confirm mode, check any answers flagged on the approval card. An unattended application stops if a fact is missing. Voluntary disclosures stay your decision.

- Say "remember: …" in the chat, or answer a question that will come up again, and it adds a note itself. That line in the chat has **Undo**, and **All notes** opens the list in Settings.
- Every note in the list can be reworded or removed; the ones the assistant added are marked. Up to 60 notes of 400 characters each.
- The notes stay in Dayjob's database on this computer and go to the model at the start of a conversation, so do not write passwords: Dayjob refuses a note like "the password is …", and passwords belong in the vault. A Claude outside Dayjob (MCP) can neither read nor change them.

**Conversations are not saved by default**: one is gone when you start a new one or quit Dayjob. To keep one, click **Keep** above it. It is then stored in the local database, and you can continue it from the clock button in the assistant's header.

Every conversation can be archived or deleted. The buttons are at the right of the strip above the conversation, and on each row of the clock button's list:

- **Archive** (the box icon) puts a conversation away under "Archived" at the bottom of the list, out of the kept ones. Archiving a conversation that was not kept yet also saves it. From "Archived" you can open it and carry on, or take it back out into the list.
- **Delete** (the bin icon) asks once more with a "Delete" button. A conversation that was not kept is forgotten on the spot; a kept or archived one is also removed from the database. A deleted conversation cannot be brought back.

**Stop keeping** or deleting a conversation clears it from Dayjob’s database. Your selected provider receives what you say and the text the assistant retrieves, including jobs, applications and resume text. Claude Code and Codex run temporary sessions. Dayjob requests deletion of each Gemini CLI session by ID on exit or cancellation. A crash or failed cleanup can leave local history. Dayjob requests OpenAI responses with storage disabled. Check your provider’s data retention terms before sharing private information.

**A long conversation is compacted**, the way Claude Code does it: the model writes a summary of what has been said, and the conversation goes on from that summary plus what comes after it. A long conversation then neither fills the model's context nor pays for all of its old turns again with every message.

- **By itself**: once the context reaches about 167,000 tokens (107,000 with Claude Haiku 4.5, or a threshold based on **Context size** for Other models) it is compacted, either before your next message joins it or between two steps of a longer piece of work, which then carries on. With the Claude Code engine this is Claude Code's own auto-compaction, which Dayjob runs with a 200,000-token compaction window (yours, if you have set `CLAUDE_CODE_AUTO_COMPACT_WINDOW` yourself). When a very long kept conversation is opened again, its older part is summarised first instead of being left out.
- **On request**: press the compact button in the assistant's header, or type `/compact` in the chat box. Words after it say what the summary should pay attention to, for example `/compact keep my salary requirements`.
- A line saying **Conversation compacted** marks the place, and **Read summary** shows what the model wrote. Nothing disappears from the screen; only what the model sees from then on is the summary. A kept conversation stores its summaries with it.
- Once the context is half way to that size, a line above the chat box says how full it is, with **Compact now** beside it.
- Writing the summary is one more model call and counts toward your usage. What tools returned at the time is not in the summary, so the assistant looks things up again when it needs them; its memory and the apply mode (Ask me first / Full takeover) are told to it again after a compaction.

**A conversation is kept small.** Every request sends the whole conversation to the model again, so whatever is in it is paid for many times. For that:

- **Pages are read in few words**: each link, button and field on a page is one line (its ref, its kind, its name, and what is filled in, checked or required); a line of the page's text that only repeats a name in that list is left out (on a form nearly all the text is labels); links on a form come without their address; and the job data a page carries keeps its facts without a second copy of the description. When it needs the whole page as it is, the assistant asks for it.
- **Old page readings become one line** (Claude API engine): only the last two readings of a page stay in the conversation; each older one is cut to a line saying the page was read before. This happens when you send a message more than 5 minutes after the last one: by then the cache on Anthropic's side has run out and the whole conversation is priced in full once more, so cutting the old readings first saves exactly that. During a reply nothing already sent is changed, because a change empties the cache, which costs far more than carrying a few old readings along.
- **Tools load when they are needed** (Claude API engine): the tools for applying in the Dayjob browser are one group, the tools for searches and company job boards another, and a conversation starts with the everyday lookups only. The assistant asks for a group when it needs one, and a message that is plainly about applying or about searches brings its group from the start. A conversation that only looks things up sends about 60% less tool description with every request.
- The assistant is also told to read a page again only when it has really changed, not after every field.

Claude Code manages its own context. All engines use short page readings. OpenAI, Gemini and compatible services receive the full set of permitted tools. Dayjob preserves reasoning and tool signatures in memory until a fresh conversation or summary replaces that history.

Choose the assistant engine and model under **Settings → AI → Models → Assistant**. Set the helper separately. After a provider switch, the next message sends conversation text to the new provider. Images, signatures and encrypted reasoning stay behind.

| Engine | Notes |
| --- | --- |
| Claude Code (default) | Uses the Claude Code signed in on this computer: no API key, and it draws on your subscription. Each conversation starts one `claude -p` process with every built-in tool switched off and only Dayjob's own tools connected. It does not load the other MCP servers you set up in Claude Code and leaves no session behind there. |
| Claude API | Uses your own Anthropic API key (entered under **Settings → AI → Accounts & spending → API key**), billed by use. The default model is Claude Opus 5.6 and can be changed under **Settings → AI → Models → Assistant**. The prompt and what has already been said go through prompt caching, so a running conversation costs less. |
| Codex | Run `codex` and sign in with ChatGPT. Dayjob requests a structured response from a restricted [`codex exec`](https://developers.openai.com/codex/noninteractive/) run in an empty folder. Dayjob validates tool arguments and approvals. Update older clients that lack the required controls. |
| Gemini CLI | Sign in with Google using `gemini`. Put the [official client](https://geminicli.com/docs/get-started/authentication/) on PATH or set `GEMINI_BIN`. Sign-in is checked on the first reply, separately from installation. Dayjob denies local tools and requests cleanup of its temporary session. If managed or unable to sign in, you can explicitly choose Gemini API. |
| Antigravity | The desktop app alone is not enough; install its command line: in PowerShell run `irm https://antigravity.google/cli/install.ps1 \| iex`, then `agy login`. Dayjob finds `agy` by itself, or set its path under **Accounts & spending**. Each run uses Dayjob's own folder with the command, file, web and MCP tools switched off, and its records are deleted afterwards. |
| ChatGPT · OpenAI API | Uses the Responses API with storage disabled. The default is GPT-6.2 Sol. |
| Gemini API | Uses Chat Completions with your Gemini key. The default is Gemini Helium. |
| Other models | Set a trusted Chat Completions URL, key and model ID under **Accounts & spending**. The model must support tool calls. Changing hosts requires entering a key again. |

Schedules use the assistant and helper you selected. The two new CLI routes use text only and start a separate process for every tool request. This can be slower than a persistent connection. See [mailbox setup](#connect-a-read-only-mailbox). A budget cannot limit calls with unknown prices. Step and time limits still apply. MCP cannot set keys or service URLs.

The assistant is not the "Browser assistant" panel inside the browser, which handles autofill and passwords (when it applies for you, it uses the autofill and the vault behind that panel). It is also separate from "Connect an assistant (MCP)" below: that lets a Claude Code or Claude Desktop outside Dayjob use it, while the assistant lives in the Dayjob window and needs no setup.

## User guide

The first time Dayjob opens on this computer, as soon as the opening has played, the assistant's gramophone steps out of its place in the sidebar and stands in the middle of the window:

1. **It says who it is** and what it can do for you (look up jobs, record applications and update their status, change searches and find company job boards, apply for you in the Dayjob browser, keep your preferences in mind, with every change undoable). **Show me around** starts the tour; **Not now** puts it away.
2. **It goes page by page**, in 12 steps: Home, Today, Saved, Applications, Browser, Searches & companies, Resume & profile, Settings, then the record player and Notifications at the bottom of the sidebar, look and sound at the top left, and last the assistant's own place. At each step it brings that page forward, lights what it is talking about, says what it is for, and under **Where to change it** names where the settings are (for example “Settings → Search & alerts → Daily search” or “Resume & profile → Application profile”).

Use **Next** / **Back** or the → / ← keys; Esc or the cross at the top right ends it at any time. The words come out a sentence at a time; a click on the text shows all of it. The rest of the window cannot be clicked meanwhile, and when the guide ends you are back on the page you were on. At the last step **Say hello** opens the side chat; if the assistant cannot answer yet (no Claude Code, or no API key) it says so and offers **Open Settings**.

- The guide is written out in the app and calls no model: it uses no Claude allowance, needs no API key and no network.
- It comes by itself once. After **Show me around** or **Not now** it does not come again by itself; an installation updated from an earlier version also sees it once, the first time it opens after the update.
- To see it again: **User guide** at the top right of **Settings**, or **Show me around Dayjob** in the assistant's empty conversation.
- When Dayjob starts hidden in the tray, the guide waits until you first open the window. When Windows asks for less motion, the gramophone does not hop and the words do not come out one by one; the content is the same.
- The web version (opened in a browser after `npm start`) has no built-in browser, so the guide leaves out the browser and applying for you.
- **Language**: the guide speaks the interface's language. On the first launch, before any language has been picked, both follow the system's language (中文 on a Chinese system, English on any other) and keep it as your choice; the greeting has the **EN / 中** button at its top right in case that guess is wrong. From then on the language you pick in Dayjob is the one used.

### Explain settings

Desktop Settings has 14 pages in four groups. It opens on Models the first time and remembers the last page until you quit. Choose a page on the left, move with the up and down arrows and press Enter, or search for a setting by name above the menu. In a narrow window, use the picker at the top. While Settings is open the main navigation shrinks to a column of icons; the button beside the Settings title brings it back.

Changes take effect at once, and **Saved** shows for a moment at the top right. API keys, passwords and mailbox access wait for you to confirm them.

- **AI** includes Models, Scoring (including the rare skills line, source, model reading and word list), Accounts & spending (API key, Paths & status, Command line updates and API spending) and the connection screen (MCP), named after the service in use: Connect Claude, Codex or Gemini.
- **Search & alerts** includes Daily search (including Results per source and JobSpy), Application tracking (including Status check) and Notifications.
- **Assistant & applications** includes Assistant (including memory), Passwords and Browser. Browser lets you control automatic recording, auto-submit and Claude access, clear sign-ins and cache, and manage application page records.
- **App** includes Language, look and data, Performance & review, Sound and Background & updates.

A dot marks a page with something not saved yet, such as a half-typed number. It stays in place when you switch pages. Leaving Accounts & spending clears typed and revealed keys. Leaving Passwords closes the password editor and hides revealed passwords.

Click **Explain settings** at the top right for the 20-step tour. Some headings, such as API key and JobSpy, have a **question mark** that starts it there. **Next**, **Back** and the → and ← keys switch screens and highlight the setting being explained. You can scroll within that screen. Press Esc or click the cross to finish. The guide changes no settings, calls no model and needs no network.

## Connect an assistant (MCP)

Desktop installer: the last screen under **Settings → AI** shows the app behind the service you use, and both when the assistant and scoring use different ones, along with every other app found on this computer: **Connect Claude** with Claude, **Connect Codex** with ChatGPT, **Connect Gemini CLI** with Gemini, **Connect Antigravity** with Antigravity. Put a plug into its jack to connect and pull it out to disconnect; the switches below do the same. Dayjob changes that app's config: Claude Code's `~/.claude.json` and Claude Desktop's file, Codex's `~/.codex/config.toml`, Gemini CLI's `~/.gemini/settings.json`, or Antigravity's `~/.gemini/config/mcp_config.json`. Each file is backed up first and only the `dayjob` entry is added, updated or removed. Reopen the app afterwards.

From source, run this in a terminal (with your Dayjob folder):

```bash
# Claude Code
claude mcp add dayjob -s user -e DAYJOB_URL=http://127.0.0.1:4318 -- node <Dayjob folder>/integrations/mcp-server.mjs
# Codex
codex mcp add dayjob --env DAYJOB_URL=http://127.0.0.1:4318 -- node <Dayjob folder>/integrations/mcp-server.mjs
# Gemini CLI
gemini mcp add -s user -e DAYJOB_URL=http://127.0.0.1:4318 dayjob node <Dayjob folder>/integrations/mcp-server.mjs
```

Dayjob needs to be running. Then try:

> Which jobs in Dayjob scored 80 or more today? Sort them by match.
>
> I just applied to the Data Scientist role at Lumen Health. Mark it as applied in Dayjob.
>
> Update my Dayjob applications from the interview invites in my Gmail.

| Tool | Purpose |
| --- | --- |
| `dayjob_status` | State, next daily run, resume and scoring status |
| `dayjob_list_postings` / `dayjob_get_posting` | Find jobs (by score, source, time) and read one |
| `dayjob_list_resumes` / `dayjob_get_resume` | List the resumes; read the one a job is matched to (or a given one) |
| `dayjob_save_analysis` / `dayjob_score_posting` | Save Claude's own analysis, run the scorer. `dayjob_score_posting` takes `provider`, `model` and `effort` for that one score, without changing the settings under Settings → AI → Models; left out, the settings are used. The score reports the model and effort. `gemini-api` and `compatible-api` use the accounts configured in Dayjob. MCP cannot set keys or URLs. |
| `dayjob_set_posting_status` / `dayjob_add_posting` | Save or dismiss a job, add one by hand |
| `dayjob_mark_applied` / `dayjob_add_application` | Mark a job as applied, add an application made elsewhere |
| `dayjob_list_applications` / `dayjob_get_application` / `dayjob_update_application` | Read and update stages, notes and follow-up dates |
| `dayjob_list_searches` / `dayjob_save_search` / `dayjob_run_search` | Manage searches, search now (all of them, or only the given searches or companies) |
| `dayjob_find_company_board` / `dayjob_follow_company` | Find a company's board on Greenhouse, Lever or Ashby from its name, a board link or the careers page on its own site (how many jobs are open, how many match the saved searches); follow it, so every daily run reads it |
| `dayjob_list_notifications` | Recent reminders |
| `dayjob_get_goals` / `dayjob_set_goal` / `dayjob_log_goal_progress` | Read monthly goals and weekly tasks, set a goal, log a custom goal |
| `dayjob_get_dashboard` | Read the Home statistics (weekly applications, the funnel, reply rate, results by board, applications that need a follow-up…), handy for a weekly review with Claude |
| `dayjob_browser_open` / `dayjob_browser_read` / `dayjob_browser_screenshot` | Open a page in the Dayjob browser, read its text and the elements to act on, take a screenshot |
| `dayjob_browser_click` / `dayjob_browser_hover` | Click or hover with the mouse: by an element's ref, by the words on it, or at a point of the screenshot taken just before; the answer says how the thing stands afterwards (checked, expanded) and what the click brought on show (the rows of a list that dropped down, say) |
| `dayjob_browser_type` / `dayjob_browser_select` / `dayjob_browser_press_key` | Type, pick a dropdown option (also in a dropdown the page draws itself, or a box that suggests as you type), press a key |
| `dayjob_browser_scroll` / `dayjob_browser_navigate` / `dayjob_browser_tabs` | Scroll, go back, forward or reload, switch and close tabs |
| `dayjob_browser_autofill` | Fill the open application form from the application profile (same as Autofill in the assistant panel), attach the resume that fits the job when the form has a resume field, and tell Claude what was filled, which resume was attached and which required fields are still empty; never submits |
| `dayjob_browser_upload_resume` | Attach a resume's file to the resume field of the open application form (the one that fits the job by default, or a given one); Claude gets the file's name, never the file; never submits |
| `dayjob_list_transcripts` / `dayjob_browser_upload_transcript` | List the transcripts kept in Dayjob (file name, note, which is the default); attach one to the transcript field of the open application form (Dayjob picks by default, or given ones); Claude never gets the file; never submits |

Changes made through MCP show as "Claude" on the timeline.

## Built-in browser

**Browser** in the desktop app's sidebar is Dayjob's own browser, separate from Chrome and Edge. It is a page of its own, like Home or Applications: the sidebar's **Browser** key gives it the whole page, and any other key goes back to that page while the browser works on unseen. It never pops up by itself. To read a job and keep notes at the same time, click **Put at the side** at the browser's top right: only then does it stand at the right of the window, with Home, Applications or any other page on the left. **Take back** makes it a page of its own again:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/browser-dark-en.webp">
  <img alt="The browser page: a careers site's application form, with the browser assistant panel at the right" src="media/browser-en.webp">
</picture>

- At the side, drag the divider between the two to change the width (double-click resets it; the left and right arrow keys work too). Putting it at the side is not kept for the next launch: each time Dayjob starts, the browser is a page of its own. × closes all tabs and asks first (**Cancel** keeps them, also after Dayjob restarts, and they load when first shown). A single tab still closes with its own ×. Quitting Dayjob does not ask: the open tabs are kept.
- Pages are always laid out 1280 pixels wide: in a narrower browser the whole page is shown smaller (at the side of a 1840 x 992 window, about 0.7), so sites do not switch to their phone layout and a notice they put up does not fill the whole browser. This holds on any site, in new tabs, and in the tabs the assistant works in unseen.
- While another page is on show the browser goes on working unseen, and the sidebar's browser key shows how many pages it has open, that Claude is at work (a small green dot), and an orange **!** when a step is waiting for you.
- When the window has no room for the page and the browser side by side (under 1000 px; under 1360 px when the assistant's side chat opened inside the window), there is no **Put at the side** button; a browser already at the side is a page of its own again there, and goes back to the side when the window is wider.
- Sign in to LinkedIn, Indeed, Handshake or company career sites there. Sign-ins and cookies stay in Dayjob's data on this computer (**Settings → Assistant & applications → Browser** clears them).
- "Open on LinkedIn" and "Company apply page" in a job's details open there; **Open in your browser** at the bottom of the assistant panel opens the page in Chrome or Edge.
- **At most 50 tabs**, sleeping ones included. At 50 a new tab is refused until you close some; the tabs a scheduled applying run left sleep in its own group (see scheduled applying above).
- **A page that does not answer**: some pages never finish loading (a body that never ends, an image that never comes), or their own script keeps the page busy. Each time Dayjob reads a page or presses something it waits at most 20 seconds, and a page that has come but is still loading 30 seconds later is stopped by the assistant's step and what has come is read (a navigation the site has not answered yet, such as a slow form send or a slow link, is never stopped: the step gives up and the send goes on waiting for the site; Dayjob's own looks in the background never stop a page either); each of the assistant's steps has a limit too (usually 2 minutes, longer for reading a job list, signing up or in and filling a form; time waiting for your OK does not count). A step past its time tells the assistant that the page did not answer, the next steps go on, and that step never clicks or types after its time. A tab whose page did not answer shows a red hourglass until the page answers again. In scheduled applying, 3 applications in a row held up like this stop the run, and the notification says how many were tried.

The **Browser assistant** panel (not the gramophone [Assistant](#assistant) at the right of the window) sits to the right of the page (`»` folds it into a thin strip):

| Part | What it does |
| --- | --- |
| This page | When the page is already in Dayjob, it shows the title, company and status, with **View in Dayjob** and **Mark applied**. Otherwise click **Add to Dayjob**: it reads the page's standard job data (schema.org JobPosting, which most job sites publish) or its text, and after you check it, saves the job, or **Save and mark applied** in one go. **Record applications by itself**, in this part of the panel, is on by default: when a page says an application was received, Dayjob records it and starts tracking, see [below](#recording-an-application-by-itself). With it off, click **Mark applied** yourself after sending. |
| Autofill | Reads each question on the form and fills the empty boxes from your **Application profile**: name, email, phone, address, LinkedIn / GitHub / website, school and work, work authorization, sponsorship, relocation, desired salary, earliest start date, where you heard about the job and more, including dropdowns and radio buttons. Boxes that already have an answer are left alone. Afterwards it lists what it filled and the required fields still yours to fill in. Forms embedded from another site, like a Greenhouse form on a company's own page, work too. |
| Resume | When the form has a resume field (also one hidden behind an "Attach" button), Autofill attaches your resume's file as well. Some forms have no upload field in the page at all, only a button of their own that opens the computer's file dialog (Google's application form is one): Dayjob presses that button for you and hands the file straight to the page, and the dialog never shows; failing that it drops the file on the page's upload box; only when neither works does it tell you which button to click and which file to choose, and it does not send the form for you then. Some buttons open a small menu of where the file comes from instead of the dialog (Dropbox, File, typing it in, LinkedIn; Jobvite's form is one): Dayjob presses only its item for a file from this computer (one whose whole words are File, Upload, My computer, Local file and the like) and hands the file over the same way, with no dialog; when that item opens no dialog, the one file field that came with the menu gets the file; and the menu is shut again afterwards. Dropbox, drives, LinkedIn and typing the file in are never pressed. What still cannot be done: a page that uses the browser's newer file picker (`showOpenFilePicker()`), a menu inside another site's frame, an item that opens a second menu, a menu with two items that both look like "this computer", or two file fields coming with the menu; then you are told which button to click, and which item after it. By default it is **The one that fits the job**: for a page of a job that is in Dayjob, the resume that job is matched to; otherwise the one that shares the most keywords with the job text on the page. You can pick one resume in the dropdown instead, or **Do not attach one**. **Attach the resume only** does just this step. An upload for a cover letter is left alone; one that says it is for a transcript gets one of the [transcripts](#transcripts) you keep; a field that already has a file is not given another. When an upload box only says how to hand a file over ("Drop or select", "Click to upload"; Rippling's form says the same on its resume and cover letter boxes), or when every upload box has the same name of its own (BambooHR's form calls all three "file-input"), Dayjob goes by the line over the box ("Résumé", "Cover letter", "College Transcript"); and the one box that says nothing, beside a cover letter's, is taken to be the resume's. A line in between that only says how many files are chosen ("Total 0 file selected", "No file chosen") is not a name; when the words do not tell, Dayjob looks at what the page's own code calls the box (`input-resume`, say). The resume and the transcript go in before anything else: some sites (Rippling's, for one) read the resume and write over the form, so Dayjob waits for that and fills in afterwards. The assistant never clicks a button that only opens the computer's file dialog, which nobody but you can answer. |
| Auto-submit | Off by default; while it is off, nothing is submitted unless you click it or allow it. Turning it on asks once more. While it is on, Autofill clicks Submit as soon as every required field is filled and checks that the page says the application was received, and Claude's clicks on Submit no longer ask first. It turns off again every time Dayjob starts. |
| Agents | Untick **Let agents use it** and connected agents can no longer open or use the browser. |

Autofill never touches passwords, one-time codes, signatures, references or emergency contacts. Voluntary self-identification questions (gender, race, veteran, disability) are answered "decline to answer" by default; untick that in the application profile and they are left for you. The profile stays on this computer.

With Claude connected, try:

> Open this job's application page in the Dayjob browser, autofill it, answer the remaining questions from my resume, and show me before you submit.

What Claude can and cannot do there:

- It can open pages, read them, take screenshots, click and hover with the mouse (you see the pointer on the page), type, pick dropdown options (also in dropdowns a page draws itself) and switch tabs, and fill in your profile first with `dayjob_browser_autofill`. You see it happen in the Dayjob window ("An agent is working").
- Clicking a button such as Submit, Send, Confirm or Delete, or pressing Enter in a multi-field form, first asks you in Dayjob. Nothing happens until you click **Allow**, and the request is dropped after 2 minutes. Only while you have **Auto-submit** on does it go ahead straight away, and Claude is told so.
- It never types passwords, card numbers or one-time codes. The resume is attached by Dayjob (`dayjob_browser_autofill` does it along the way, or `dayjob_browser_upload_resume` on its own): Dayjob picks the resume and puts its file into the form, and Claude learns only the file's name and the field it went into, never the file. A transcript goes in the same way (`dayjob_browser_upload_transcript`). Any other file is still yours to choose. A box put on a form to catch robots (its label says to leave it empty) is not filled in by Dayjob, and Claude cannot type in it either. Text on web pages is treated as data, never as instructions.

Some sites do not allow signing in with Google inside an app's browser. Sign in with email and password there, or click **Open in your browser**.

### Recording an application by itself

When an application is sent in the Dayjob browser, whether you clicked Submit yourself, the panel's auto-submit did, the [assistant](#applying-for-you) applied for you or a Claude outside Dayjob clicked, and the next page says the application was received ("Thank you for applying" and the like), Dayjob adds the job to **Applications** by itself: status Applied, dated now, with follow-up reminders and the closed-posting check starting as usual, and a note that says it was recorded automatically and who sent it.

- A strip above the page says **Recorded as applied**, with the company and the title, and goes away after three minutes. **Undo** removes the application again; **View** opens it.
- **The assistant's applications are recorded as their own job**: an application of a job (one you started with Apply, or one a scheduled applying started) that is sent in its own tab is recorded for that job, wherever it ended (from LinkedIn or Handshake to the employer's Workday, say): no new job is made and it never lands on another one; it is "already recorded" only when that job has an application. Dayjob still has to see the confirming page itself.
- **Finished by you in its tab, it is still that job's**: from the moment the assistant opens an application, its tab (and the tabs opened from it) belongs to that job. When you finish the form there and send it, the confirming page records it for that job (here the auto-track switch decides). Once it is recorded, once the tab shows another job's own page, or once another application or Claude sends there, the tab no longer belongs to it. On a scheduled applying's record such a job reads "Sent since".
- **A page that thanks you before anything is sent does not count**: some forms carry "Thank you for your interest in applying" or "once your application is submitted" from the start. Before the assistant sends, Dayjob looks at the page (whatever the switch says): a page that said so before and stays at the same address after is not counted as sent; a scheduled applying's is marked to check.
- A job that is already in Dayjob (the tab came through its posting or its application page) is recorded as that job. One that is not is created from the standard job data on its page (schema.org JobPosting).
- Dayjob records by itself only when it is sure: the form or the confirming page has to name the job's title or its company. When it does not, or the page never said which job it was, and you sent it yourself, the strip asks **Was that an application?**: enter the title and the company and click **Record it**, or **Not an application**. The assistant and Claude are not asked this way; they record it themselves.
- Some sites take an application in a small dialog over the job's own page, with no application form and no change of address (Handshake does). There, when the page is a job Dayjob already has, you pressed the sending button on that page, and only afterwards the page says "Application submitted" or the like, the application is recorded for that job and counts toward the weekly and monthly goals. The job's page is recognised by the job's number, so Handshake's several link shapes all work.
- An application is never recorded twice, and a job that is already tracked is left as it is.
- **Saved pages**: for an application it records, Dayjob also keeps two pages as PDFs in the data folder, under `records/<date>_<company>_<id>/`: `before-send.pdf`, the page just before the assistant, Claude or auto-submit pressed the sending button, and `after-send.pdf`, the page that confirmed it (a send of your own has no moment before, so only the confirming page is kept). Password, code and card fields are painted over; printing gives up after a few seconds and never holds a send up. **Open the saved pages** on the application's page in Applications opens the folder. No model ever gets these files.
- To turn this off, untick **Record applications by itself** under This page in the browser assistant panel. What a scheduled applying sends is recorded whatever this says (the schedule is your consent, and its numbers must be true).

It goes by the words on the page, so some sites will not be recognized (no confirmation after sending, or an unusual one): click **Mark applied** there as before.

### Profile sync and review modes

Choose **Settings → App → Performance & review**. Performance tier and review mode are independent. The rows at the right show the assistant model, the review model, and whether an extra API key or pay-as-you-go billing is needed. Changing either setting never submits an application.

- **Basic review** is the default for new installations and upgrades. Smart review and Independent advanced review from earlier versions become **Strict review**. Basic review runs locally without a model or API charge. It checks the question against your profile, reads back what the form kept and stops a definite contradiction. Unclear answers stay with you. A scheduled application that cannot verify a required fact needs your input.
- **Strict review (recommended)** adds to the basic review: it uses the current assistant service and model to recheck important questions once per page. The verdict is reused for the same page and profile revision. A subscription can cover this check. An API channel charges the assistant’s account. Update an unsupported command-line tool to enable tool-free review.
- Model checks cover work authorization, sponsorship, relocation, pay, start dates, legal statements, consent and unclear facts. They omit contact values, codes, passwords, files and voluntary self-identification answers. Each check starts fresh without assistant tools or conversation history. If the check fails or part of a page cannot be read, that step goes on with the basic review. A hidden work authorization or sponsorship answer that differs from your profile stops the submission. You decide uncertain or disputed answers. The reviewer never switches to another paid service or grants approval to send.
- Use **Resume & profile** to edit details. Keep authorization and sponsorship separate by country. Application notes stay available in all modes. **Organize saved notes** is a separate opt-in that can incur API charges, with a limit per application and per day. Check the site and your inbox before resolving an uncertain submission in **Accounts & spending → Application checks**. Clearing an issue never resends a form.
- Upgrades keep a snapshot beside the local database. Treat the snapshot as private. Never lower the SQLite schema version or overwrite unresolved sends.

### Performance and local models

Open **Settings → App → Performance & review** and choose a tier: Casual, Business or Sport. Business is selected initially. The needle shows Casual until you download and verify the model. Tiers only change local processing. Switching tiers never downloads weights, changes the review mode or submits an application.

The briefcase turntable starts still. Click a tier, or move focus with the arrow keys and press Space or Enter, to play the transition. Select it again to replay. Casual closes the case and shows an acoustic guitar. Business reveals two sheets and an electric guitar. Sport expands the back to the right, showing more files and a drum kit. Your system’s reduced motion setting switches between still views.

| Tier | Capability | Installation and removal |
|---|---|---|
| Casual | Rules and keywords | Built in, no downloads |
| Business | Multilingual experience retrieval | Download about 135 MB for multilingual E5 Small. A CPU worker runs the verified model. Removal also clears the rebuildable index |
| Sport | Business plus local drafting | Install Business first. Connect a trusted local Ollama running the supported Qwen3 4B or use an existing Windows Ollama installation for a separate model download of about 2.5 GB. Shared models are only disconnected |

Pause, resume or cancel a download. Check the running tier after a failed self-test or memory pressure. Try experience search locally to find relevant work history and draft ideas. Neither suggestions nor local models can approve an application or decide your eligibility. Quitting or downgrading leaves external Ollama services running.

### Embedded forms and verification

- Supported Greenhouse and iCIMS applications can be read and operated inside a company page, including same-origin wrappers and open shadow roots. Hidden, detached or unidentified cross-site frames receive no profile data. Read again after navigation. Submission approvals still apply.
- The assistant can get the updated form in the same call as autofill. If reading fails, it can read again without repeating the upload. A focused reading for an application keeps controls and notices while omitting unrelated text. Full readings are still available.
- For supported contact fields the assistant can choose references and let Dayjob insert values from your application profile. A selection belongs to a single reading. It cannot include files, consents, eligibility answers or submission. The receipt reports discrepancies without repeating your details. Other tools and page readings can still include visible text.
- Workday dates are read as separate components. An unmatched field of study is left for review. Dayjob uses one street line and leaves secondary address lines empty. It treats ADP's country selector separately from the phone number and recognizes a prefix-only placeholder. If a site marks an answer invalid, Dayjob leaves it for review and pauses automatic submission. Some city fields require choosing a suggestion.
- An automatic upload uses the current resume choice. When multiple resumes have no clear winner, or the chosen file is missing, Dayjob stops for review. You can select a file explicitly. Dayjob checks the chosen file, the displayed name and the response to that file’s upload. If none confirms it, Dayjob mentions the uncertainty once and continues. It retries once only for a visible error on that file. A letter saved on a manually opened form stays with that page.
- The existing permission to check email still applies. A changed document or verification field invalidates the earlier request. The browser keeps an unresponsive tab when opening another page, subject to the 50-tab limit.

### Application page records

The Dayjob browser keeps the **structure** of the application pages it sees, on this computer, as test data for later: how many steps an application had (a page, or a new set of boxes on the same page), which elements each step had (text boxes, dropdowns, radio questions, checkboxes, file fields, upload buttons, drop zones, the way in, Next, Submit, human checks and the like), and for each element who did what to it and whether it worked. Four hands are kept apart: the assistant, Claude from outside, autofill, and your own clicks and typing.

- **Kept**: each element's kind, label and where the label came from (label, aria-label, placeholder…), whether it is required, on screen, inside a web component or a same-site frame; a dropdown's fixed rows as a count and the first 10; the address as its path only, with the query, the hash and segments that look like ids turned into `«id»`. When the assistant or Claude is refused, only a code is kept (such as "no option" or "covered"), never the refusal's words.
- **Never kept**: what you typed, which row was chosen, whether a checkbox ended up ticked, file names and files, passwords, codes and card fields (only that a secret field is there), cookies, pictures. Words from your application profile in labels and titles (name, email, phone, address, school, employers, titles), the names of your resumes and transcripts, and anything shaped like an email, a phone number, a long run of digits or a file name become placeholders such as `«name-1»`. Google's sign-in pages, single sign-on pages (Okta, Microsoft and the like) and payment pages are never recorded, and a plain sign-in page is not either (too few boxes to count as a form); on Handshake only the form's controls and the way in are kept. What a field draws for a value it holds (a chip and its "Remove" button) is no element, and a dropdown named by the choice it shows gets the label beside it instead. **A limit that stays:** a dropdown drawn as a plain box, with no list role, no aria and no class word such as dropdown, select, combo or picker, is to any reader a button that says the chosen value, and that value is kept as the button's name.
- **Where**: `form-records/<date>_<site>_<id>/record.json` in the data folder. A record holds at most 30 steps, 300 elements a step, 400 actions and 1 MB; at most 300 records or 50 MB are kept, the oldest going first. No record goes to the assistant, Claude, any model or any website.
- **Page skeletons**: each step of a structure not seen before also gets a skeleton, `skeleton-N.json`: how the form's part of the page is built (its tags, web components and same-site frames), how large each element is (and where, for a box kept over the page), whether it is hidden, and what lies over it (a cookie banner, a chat box, a list left open, a dialog). A skeleton keeps only words the list already has (labels and headings; the words of a row or a button only inside it), other words as a rough length, and in attributes the list's words only; never a value or how a control stands (which row is chosen or box ticked, a tick drawn only when chosen, a class that marks the chosen one, what a live region announces, the chips of the values chosen), a link's address, scripts or styles. So on a form whose questions do not depend on the answers, other answers give the same skeleton byte for byte. Sign-in pages and Handshake get none. At most 3,000 elements and 512 KB a skeleton, 10 skeletons a record.
- **As test data**: `scripts/anonymise-record.mjs` turns a record into a test fixture: the site becomes `site-1.example`, the company in addresses and on the page `Example Co 1`, and every text left is printed for a person to read. Handshake records and records with a sign-in step are refused. The fixtures so far all come from the smoke test's own stand-in pages, none from a real site.
- **Your own hand**: the page is read once it has been still for 0.8 seconds, at most once every 5 seconds a tab and 6 times a minute in all; never in a tab an application of the assistant's holds, or that the assistant or Claude acted in during the last 10 minutes. What the page heard while Dayjob itself was pressing and typing is not counted as yours.
- The switch is **Settings → Assistant & applications → Browser → Record how application pages are built** (on by default), with the number of records beside it and **Open the records folder**. Turned off, the record being made is not written either.

## JobSpy

Glassdoor, ZipRecruiter and Google Jobs are fetched through the Python [JobSpy](https://github.com/speedyapply/JobSpy). **The Windows installer and the portable app carry their own**: a Python 3.12 that only Dayjob uses, with JobSpy 1.4.1 in it. It works as soon as Dayjob is installed, with no Python on the computer. LinkedIn, Indeed and company boards do not go through it.

**Settings → Search & alerts → Daily search → JobSpy** shows its version and whether it runs. To use a Python of your own instead (one with a newer JobSpy, say), pick **My own Python** there, give the Python command (`python` on Windows by default) and install JobSpy into that Python first:

```bash
pip install python-jobspy
```

Save the settings to check it again. With several Pythons on the computer, make sure JobSpy went into the one named here: when it is missing, Settings says which Python was asked and what it answered (`No module named jobspy`, for example). Then run `<that Python> -m pip install python-jobspy`, or change the Python command to the one that has JobSpy (`py`, for example).

The built-in copy keeps to itself: it loads modules from its own folder only, ignores `PYTHONPATH` and the other Python variables, the registry and the packages installed for your user, and is removed together with Dayjob. It adds about 25 MB to the download and about 100 MB once installed.

Run from source, Dayjob has no built-in copy and uses your own Python (the `pip install` above). To try the built-in one from source on Windows, put it together in `build/jobspy` and tell Dayjob where it is (in Command Prompt):

```bash
npm run jobspy:build
set DAYJOB_JOBSPY_DIR=%cd%\build\jobspy
npm start
```

`npm run jobspy:build` (which `npm run package:win` runs first) downloads the Python Software Foundation's Python from nuget.org and, from PyPI, the 22 packages listed in `scripts/jobspy-requirements.txt`, each with an exact version and SHA-256 hashes; one file that does not match stops the build. On Windows it also starts the result once and checks that it loads from its own folder only. To move to a newer JobSpy, change that file and the versions in `scripts/build-jobspy.mjs`.

## About scraping

- LinkedIn and Indeed limit frequent requests. Dayjob waits a few random seconds between pages and backs off on HTTP 429; when a site limits it, that run is marked partly succeeded and the other sources carry on. One run a day with a few dozen results per search is usually fine; avoid short intervals or hundreds of results at once.
- A still-open job that just appeared in today's search usually skips that check. On some networks Indeed refuses access to job pages (HTTP 401). Dayjob then cannot confirm a closure. Checks on other sites continue as usual.
- Glassdoor, ZipRecruiter and Google Jobs rely on JobSpy, and these sites often turn automated requests away; when one does, the details of that run say that the site gave nothing (not that Dayjob or JobSpy is set up wrongly) and the other sources carry on. JobSpy may need updating when those sites change (wait for a new Dayjob, or switch to your own Python).
- Follow each site's terms of use and use Dayjob for your own job search only.

To check every source from your network:

```bash
npm run live-check                          # LinkedIn, Indeed, Greenhouse, Lever, Ashby
npm run live-check -- --pipeline            # plus a full run into a temporary database
npm run live-check -- --score resume.pdf    # plus one Claude Code score
npm run live-check -- --jobspy              # plus the JobSpy in your own Python
npm run live-check -- --past                # plus a second LinkedIn and Indeed search that reads past the jobs of the first
```

## Bulk undo and progress

- Removing low matches covers every eligible new job, including jobs outside the visible list. Undo skips groups with later edits, deletions or changes in duplicate relationships. Receipts last for the current session and cover the eight most recent batches.
- Within a month, each application counts once for an online assessment and once for an interview, in the week it first reached each stage. Undoing a manual entry this week only subtracts from this week's count.
- On Windows with fractional scaling, opening and closing the assistant uses the window's content dimensions. A batch may reuse a complete job reading only for an identical link in the same unchanged session. Sign-in and verification pages are read again.
- Schema 21 indexed duplicate postings. Schema 22 adds profile confirmations, review and submission records. Before upgrading to 22, Dayjob creates and checks a `dayjob.sqlite.before-22-v…` snapshot beside the local database. Older copies remain in place. Low disk space stops the upgrade.
- The snapshot contains private data. Protect it like the database itself. Older apps cannot open a newer database. To recover, exit completely, back up the entire directory, check recent submissions and restore to a separate folder. Earlier snapshots lack later submissions.

## Backend recovery

By default the desktop app runs one separate backend. It owns the database connection and keeps the local port, HTTP routes and MCP address. The desktop manages browser tabs, attachment selection, approvals, notifications and updates. The standalone Node server still works independently.

- If the backend exits unexpectedly, web pages stay open and pending approvals expire. After the old process exits, Dayjob tries one fresh backend and gets a new write token. A second failure in the same launch switches to the in-process implementation. Database errors and occupied ports are reported.
- Dayjob never resubmits a form during recovery. If a page already confirmed an application, Dayjob retries saving the record when the backend returns. Check the site or confirmation email before continuing an application. Unsaved chats and session-only undo receipts may be lost.
- After a quit or crash, Dayjob retries an interrupted scheduled search or other task once for that due time. If the retry is interrupted, Dayjob skips that occurrence. An interrupted scheduled application batch skips straight to its next normal time. Manual runs leave the schedule unchanged.
- To force the fallback, quit completely and start with `DAYJOB_BACKEND=local`. Remove the variable and restart to restore the default. `DAYJOB_REPORT_CACHE=off` disables the skill response cache for testing.
- Skill summaries are cached for one connection, up to 16 entries and 1 MiB of serialized data. Rolling date ranges are recalculated. Common first-page selections retain only row IDs and totals. Displayed fields are read from the current rows.
- With a new, empty test directory, use `--smoke-test <absolute-path.json> --smoke-part backend` to check reconnection, expired tokens, approvals and fallback. This intentionally ends the test utility process.

## Tests

Run `npm run test:forms` at the project root for offline form and sign-in checks. To replay saved structures locally, set `DAYJOB_FORM_FIXTURES` to the dedicated `form-records` folder and run `npx --no-install electron scripts/replay-forms.cjs`. Only per-platform counts are printed. No posting details, credentials or answers are included.


```bash
npm test
```

The tests never touch a real site: scrapers read saved pages (`tests/fixtures/`), scoring uses fake providers and MCP an in-memory connection.

The desktop smoke test (`electron . --smoke-test <result.json>`, run on every Windows build) also opens a local application form in the built-in browser (part of it inside an iframe from another origin), autofills it and checks every value, checks that a second run leaves the filled answers alone, checks that Claude clicking Submit asks the user first, and that with auto-submit on, Autofill submits the form and recognizes the "application received" page, after which the application is recorded by itself (as are one you submit by hand, one the page does not name, which is asked about, and one sent from a dialog over the job's own page). It checks as well that a field the page draws anew can still be typed into under the ref it was read with. It also answers a page of questions with choices, clicking radio buttons drawn four different ways and a checkbox and checking that the form really received each answer, and checks that an ordinary text box is not taken for a password or a code while a real one-time-code box is still refused. One more page marks its whole form `aria-hidden` the way Meta Careers does ("not for screen readers", though it is in plain view): it is read and filled like any other, the field in it that is kept for robots is left alone, and once a dialog is open over it only the dialog is offered. Another page, in the same kind of marked box, holds dropdowns and choices a page draws itself: a dropdown with a search box built the way Meta builds its own (the row wanted is only there once it is searched for), a dropdown with no role anywhere, a box that suggests as you type, tiles that are radio buttons, a switch, and a menu that opens under the mouse. It checks that a dropdown is chosen from in one step and the form really received it, that a click reports the rows it brought on show, that a click by words and one at a point of a screenshot both land, that a point on “Delete” still asks the user first, that the words beside a radio button are listed once (as the button's name), that a click on a button the page had to be scrolled to reports only what the click brought, and that the pointer leaves by itself. There is a sign-up form too: it checks that no password is set while the email is empty, that the Ask me first mode asks before anything is typed and a “no” leaves the boxes empty, that under full takeover the password Dayjob makes up goes into both password boxes with the asked length and symbols and is kept even while the vault is locked, without appearing in what the assistant gets back, in the window's state or as plain text on disk; that asking again gives another password and not a second account, that the site receives that password when the form's own button is clicked, that an account the vault already has and a login form get no password, and that this action is not in the browser API that MCP uses. A few pages wait for a verification code: it checks that the Ask me first mode asks before any mail would be read and a “no” stops it, that a code it is given goes into a single box and, a character each, into a row of six boxes, that a code of the wrong length is not typed and a box that holds something is left alone, that a code sent to a phone, a promo code and a ZIP code are not taken for one, and that these two actions are not in the browser API for MCP either (no mailbox is read here; the test supplies the code). One more page is built after Workday's "My Information" (its structure was recorded from a real one): three dropdown buttons that carry their choice in their name, each with a list put at the end of the page that fades in and scrolls back to its chosen row once open (the fade of one stays at nothing); two boxes with a search that draw only the rows in view, search on Enter, take a single hit by themselves, have rows that open a further list, and close neither on Escape nor on a second click; a box for robots clipped to nothing; and a box that keeps what was typed only when it is left. It checks that the dropdowns are named by their labels, that rows far down and back up a list are the ones clicked, that a list whose fade has not started is chosen from all the same, that a search box works by a click, by a search and through a further list, that a search with no hit takes the typed words out and closes the list, that a box hears it was left in a window without the keyboard, that all five lists are read in one go and closed again, and that the box for robots is neither read nor autofilled. All three Windows builds also start the JobSpy inside them once, checking its version and that it loads from its own folder only. For the installed app it also serves a pretend "9.9.9" release from this computer, checks that the sidebar shows the round download button, then clicks it and downloads and verifies the installer (without installing it). The smoke test comes in parts as well: `--smoke-part forms`, `accounts`, `lists`, `assistant`, `schedules` or `app` runs one of them alone (each makes what it needs for itself), and the Windows build runs every part in a process and a fresh profile of its own, with five minutes each; without `--smoke-part` everything runs in one go.

To try the interface without scraping, generate made-up data:

```bash
node scripts/seed-demo.mjs ./demo-data
DAYJOB_DATA_DIR=./demo-data npm start
```

## Releasing

For every pull request and every push to main, GitHub Actions runs the tests on Windows, puts the built-in JobSpy together, builds the installer and the portable app, and starts each form (unpacked, silently installed and portable), including the packaged Claude MCP connection.

To release, change `version` in `package.json` (for example to `0.2.0`) and merge to main. If that version has not been released yet, the workflow publishes the files it just verified as release `v0.2.0`. There is no tag to push, and releases are never published by hand on GitHub.

To check a build on your own computer:

```bash
npm run package:win
powershell -ExecutionPolicy Bypass -File scripts/verify-windows-build.ps1 -Version 0.7.0
```

## License notes

The scrapers follow [JobSpy](https://github.com/speedyapply/JobSpy) (MIT). The Windows builds carry Python, JobSpy and the packages it uses, each under its own license; see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
