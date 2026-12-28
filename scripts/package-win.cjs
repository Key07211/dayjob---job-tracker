// electron-builder 26 invokes the portable executable with an unquoted
// $INSTDIR. When TEMP contains spaces Windows can fail before Electron
// receives any arguments. Only adapt a private copy for this build. Leave
// the installed builder, installer script and the user's TEMP unchanged.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');

function quotedLauncher(source) {
  const original = 'ExecWait "$INSTDIR\\${APP_EXECUTABLE_FILENAME} $R0" $0';
  const corrected = 'ExecWait \'"$INSTDIR\\${APP_EXECUTABLE_FILENAME}" $R0\' $0';
  return source.replace(original, corrected);
}

function build() {
  const cli = require.resolve('electron-builder/cli.js');
  const nsis = createRequire(cli)('app-builder-lib/out/targets/nsis/nsisUtil');
  const file = 'portable.nsi';
  const original = fs.readFileSync(path.join(nsis.nsisTemplatesDir, file), 'utf8');
  const corrected = quotedLauncher(original);
  if (corrected !== original) {
    // 26.15.3 has no portable script override. Scope the template path
    // to this process and skip the adapter once the upstream line changes.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-nsis-'));
    process.once('exit', () => {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); }
      catch { console.warn('The temporary NSIS template directory was still in use.'); }
    });
    fs.cpSync(nsis.nsisTemplatesDir, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), corrected);
    nsis.nsisTemplatesDir = dir;
  }
  require(cli);
}

if (require.main === module) build();
module.exports = { quotedLauncher };
