# Dayjob · Job tracker

[简体中文](README.md) · **English**

[![Release](https://img.shields.io/github/v/release/Key07211/dayjob---job-tracker?label=release)](https://github.com/Key07211/dayjob---job-tracker/releases/latest) [![Downloads](https://img.shields.io/github/downloads/Key07211/dayjob---job-tracker/total)](https://github.com/Key07211/dayjob---job-tracker/releases) [![Build](https://img.shields.io/github/actions/workflow/status/Key07211/dayjob---job-tracker/windows.yml?branch=main&label=build)](https://github.com/Key07211/dayjob---job-tracker/actions/workflows/windows.yml) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4)

Dayjob fetches the jobs you want every day and scores each one against your resume with AI. Its assistant fills in and sends applications in a built-in browser. Once you click "I applied", Dayjob keeps tracking the application: it reminds you to follow up, notices a long silence and checks whether the posting has closed. Everything is stored on your computer.

## Download

- **[Installer (Dayjob-Setup.exe)](https://github.com/Key07211/dayjob---job-tracker/releases/latest/download/Dayjob-Setup.exe)**: open Dayjob from the Start menu afterwards. It updates itself.
- **[Portable (Dayjob-Portable.exe)](https://github.com/Key07211/dayjob---job-tracker/releases/latest/download/Dayjob-Portable.exe)**: runs without installing.

Windows x64. The programs are not signed yet: on first start click "More info", then "Run anyway". Each version's notes and checksums are on the [Releases](https://github.com/Key07211/dayjob---job-tracker/releases/latest) page.

## Product demo

<a href="https://key07211.github.io/dayjob---job-tracker/#en">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/sim-cover-dark-en.webp">
    <img alt="Dayjob's Today page with a button in the middle: open the interactive demo" src="docs/media/sim-cover-en.webp">
  </picture>
</a>

**[Open the interactive demo](https://key07211.github.io/dayjob---job-tracker/#en)**: the web page holds the real Dayjob interface on demo data, with assistant replies written beforehand. It plays by itself, and you can click anything. Nine modules, one page turn apart:

| | Module | What it shows |
| --- | --- | --- |
| 1 | [Today](https://key07211.github.io/dayjob---job-tracker/#en-today) | The day's new jobs, each with its score, strengths and gaps; saving and marking as applied |
| 2 | [Assistant](https://key07211.github.io/dayjob---job-tracker/#en-assistant) | Asking the assistant about your jobs, then having it open the application page and fill in the form |
| 3 | [Autofill](https://key07211.github.io/dayjob---job-tracker/#en-browser) | Applying yourself: one click fills in the form in the built-in browser |
| 4 | [Tracking](https://key07211.github.io/dayjob---job-tracker/#en-track) | Each application's status and timeline; progress and monthly goals on Home |
| 5 | [Searches](https://key07211.github.io/dayjob---job-tracker/#en-searches) | Saved searches, followed companies, suggestions from your resume, the record of every run |
| 6 | [Schedules](https://key07211.github.io/dayjob---job-tracker/#en-schedules) | The daily fetch, the check that jobs are still open, scheduled applying |
| 7 | [Resume & profile](https://key07211.github.io/dayjob---job-tracker/#en-resume) | Resumes, cover letters, transcripts and the application profile |
| 8 | [Skills](https://key07211.github.io/dayjob---job-tracker/#en-skills) | The skills the fetched jobs ask for most; click one to see which jobs |
| 9 | [Settings](https://key07211.github.io/dayjob---job-tracker/#en-settings) | Models, scoring rules, connecting Claude (MCP), passwords, appearance and language |

The companies, jobs, applications and resume in the demo are made up. How the demo page is built: [sim/](sim/README.md).

## Browsing and scoring jobs

In **Today** and **Saved**, the list and details scroll independently when the window has room. Pick another job to read it from the top.

Desktop Settings has 13 screens in four groups. Choose one on the left or use the picker at the top in a narrow window. A dot marks unsaved edits. Daily search (including JobSpy), Application tracking and Notifications save separately.

Upload resumes under **Resume & profile**. The scoring model and limit appear at the top. Choose the scoring, assistant and helper models under **Settings → AI → Models**. Choices save immediately. For a typed model ID, press Enter or leave the box.

Scoring, skills, the assistant and its form helper all offer **Claude**, **ChatGPT**, **Gemini** and **Other models**. Under **Settings → AI → Models**, you can choose separate services for the assistant and helper. The helper defaults to Claude Haiku 5.5. Switching providers sends the open conversation’s text to the new provider on the next turn.

Choose Codex, Gemini CLI, Claude Code or an API separately for the assistant and helper. Scoring keeps its own provider. Keep the Claude Code mail connector or register a desktop OAuth client to [connect Gmail or Outlook / Microsoft 365 directly](docs/guide.en.md#connect-a-read-only-mailbox). Existing selections stay in place. The OpenAI API defaults to GPT-6.2 Sol and the Gemini API to Helium. Skills follow the scoring provider.

Add keys in **Settings → AI → Accounts & spending**. On Gemini's free tier Google may use sent content, including your resume, to improve its products. This does not apply to paid keys. Carbon and Neon require the paid tier. For **Other models**, enter a trusted Chat Completions base URL, key and model ID. Set **Context size** to match your model. It defaults to 128,000 tokens. Application forms need at least 64,000. Dayjob records tokens, but the cost is unknown and budgets cannot limit it.

Under **Settings → AI → Scoring**, the defaults are 40 jobs per run and 4 at a time. Choose 1–1,000 jobs or **No limit**, and 1–8 at a time. Every job you tick by hand is scored. Each job uses one AI call against your allowance. Click **Save** after changing the scoring rules. Find API keys, sign-in status and spending under **Settings → AI → Accounts & spending**.

A degree due within 12 months counts as complete for education. The default 39-point cap applies only to specific mandatory requirements your resume clearly shows you cannot meet. See the [scoring rules](docs/guide.en.md#ai-scoring).

## Forms and attachments

**Apply for me** and scheduled applications check the link in the built-in browser first. If Dayjob confirms the job is gone, it explains why and skips the model call for that application. Asking in a regular chat can still use a model to understand your request. For a mistaken closure, choose **Undo closing** in chat. See [page checks](docs/guide.en.md#applying-for-you) and [resuming an application](docs/guide.en.md#several-applications-at-once).

Basic review is the default. It checks profile facts and reads back filled answers locally, with no model call or API cost. Smart review uses the current assistant channel for one check of important questions. Independent advanced review uses a separate model before and after filling. Any review mode works with any performance tier. See [application review and local models](docs/guide.en.md#profile-sync-and-review-modes).

Dayjob can read supported Greenhouse and iCIMS applications inside company sites. It asks you to choose a resume when matches tie. With the helper enabled, Dayjob can execute and verify simple plans locally. The assistant can select contact fields by reference and let Dayjob supply the values from your profile. Autofill can also return the updated form in the same call. See [embedded forms and verification](docs/guide.en.md#embedded-forms-and-verification).

## Browser conversation groups

The assistant opens pages in its own group. Each scheduled application run has a separate group. Groups show their start time, earliest first.
Use the chat button beside the address to return to an available conversation, or the globe in chat to see its pages.
After a submission is recorded, the page in view closes when you switch away. Keep browsing there to keep the page.
Ordinary conversation pages never expire by age. Restart Claude Code to group new external connections separately.

## Bulk undo and browser tabs

Removing low matches covers all eligible new jobs. Undo restores the batch and preserves later edits. Clicking an ordinary job link twice switches to its opening tab. Sign-in, uploads and submissions keep their existing permission checks.

## Independent backend

The desktop app runs SQLite, searches, scoring, schedules and local HTTP in a separate process. The window, browser and approval prompts stay on the desktop side. Open pages survive a backend restart. Check interrupted applications before continuing. [Recovery, fallback and tests](docs/guide.en.md#backend-recovery)

## Run from source

Needs Node.js 22.13 or newer.

```bash
npm install
npm run build
npm start                 # open http://127.0.0.1:4318
npm run desktop:preview   # desktop app: builds the interface and opens it in Electron
```

## More

- **[The full guide](docs/guide.en.md)**: every feature in detail, including [First steps](docs/guide.en.md#first-steps), [AI scoring](docs/guide.en.md#ai-scoring), [Schedules](docs/guide.en.md#schedules) and [Where the data lives](docs/guide.en.md#where-the-data-lives).
- **Scoring stopped?** Most likely Claude Code's sign-in has expired: Dayjob shows "Claude Code's sign-in has expired"; press **Sign in in a terminal** to sign in again. See [First steps](docs/guide.en.md#first-steps).
- Dayjob is the job-search mode of [Daylight](https://github.com/Key07211/daylight). It is developed as a separate project first and will be merged into Daylight once every feature is finished and verified.
- The scrapers follow [JobSpy](https://github.com/speedyapply/JobSpy) (MIT). The licenses of the Python, JobSpy and packages inside the installer are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
