// For runs nobody watches (the smoke, the scripts that check forms). Electron answers an error nobody caught, even a
// log line written after its reader went away, with a window: "A JavaScript error occurred in the main process". On
// someone's own computer that window lands in front of them and stays. Here the error goes to stderr and the run ends.
const fs = require('node:fs');

// logs: 'needed' when the output is the result (without a reader the run ends), 'extra' when a report file is.
module.exports = function quiet(app, logs = 'needed') {
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => { if (logs === 'needed') app.exit(1); });
  process.on('uncaughtException', error => {
    try { fs.writeSync(2, `${error?.stack || error}\n`); } catch { /* no reader */ }
    app.exit(1);
  });
};
