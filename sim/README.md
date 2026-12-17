# Dayjob simulation

The real Dayjob interface, running in a web page with nothing behind it: the local service, the desktop window, the
built-in browser and the model that answers the assistant are all stand-ins. The data is the demo data of
`scripts/seed-demo.mjs`; the assistant's replies are written out beforehand. Nothing leaves the page and nothing is saved.

真实的 Dayjob 界面，在一个网页里运行：本地服务、桌面窗口、内置浏览器和回答助手的模型都换成了替身。数据是
`scripts/seed-demo.mjs` 的演示数据，助手的回答是预先写好的。不会连到任何地方，也不会保存任何改动。

| File | What it is |
| --- | --- |
| `src/index.html` | The page around the window: a short introduction and the downloads on top, underneath the demo with its modules, the line about each step, previous and next. Chinese and English. |
| `src/boot.js` | The stand-ins: `/api/…` answered from the demo data, `window.dayjobDesktop`, the clock. |
| `src/pages.js` | The web pages of the simulated browser (a careers page with a form for each demo job). |
| `src/chat.js` | What the assistant says, and what happens in the window while it "works". |
| `src/tour.js`, `src/tour-meta.js` | The guided steps of each module. |
| `demo/zh.json`, `demo/en.json` | The demo data as a running Dayjob answered it, in each language (`tools/capture.mjs`). |

Build: `node sim/build.mjs` writes `sim/out/`, a folder of static files for any web host. Open `index.html` there
through a web server (`python3 -m http.server --directory sim/out`). `.github/workflows/pages.yml` builds it on every
push to main and publishes it with GitHub Pages: <https://key07211.github.io/dayjob---job-tracker/>.

The address picks the language and the module: `#en`, `#zh-today`, `#en-assistant`. On `app-zh.html` and
`app-en.html` (the window alone) `?speed=3` plays a module faster and `?theme=dark` starts at night.

Take the data again after the demo data or the service's answers change: start Dayjob on a fresh demo profile
(`node scripts/seed-demo.mjs <dir>/Dayjob/data`), then `node sim/tools/capture.mjs zh http://127.0.0.1:<port>`.
For English, switch the profile's language to English first and pass the Chinese file as the third argument, which
keeps its desktop answers: `node sim/tools/capture.mjs en http://127.0.0.1:<port> sim/demo/zh.json`.
