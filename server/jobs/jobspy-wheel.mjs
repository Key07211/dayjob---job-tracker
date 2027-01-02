import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { detectJobspy } from './scrapers/jobspy-bridge.mjs';

const exec = promisify(execFile);

// The bundled interpreter has no pip. Inspect the wheel without importing it.
// A dependency or version rule we cannot satisfy waits for a new app build.
const unpack = String.raw`
from email.parser import BytesParser
from importlib import metadata
from pathlib import Path
import sys, zipfile, re, operator

wheel, target, expected = sys.argv[1:]
def require(condition, reason):
    if not condition:
        sys.exit(reason)

def satisfies(actual, rules):
    def parts(s):
        require(re.fullmatch(r'\d+(?:\.\d+)*', s), 'Unsupported version: ' + s)
        return tuple(map(int, s.split('.')))
    ops = {'>':operator.gt, '>=':operator.ge, '<':operator.lt, '<=':operator.le, '==':operator.eq, '!=':operator.ne}
    for rule in rules.strip(' ()').split(','):
        if not rule.strip():
            continue
        match = re.fullmatch(r'(>=|<=|==|!=|>|<|~=)\s*([\d.]+)', rule.strip())
        require(match, 'Unsupported requirement: ' + rule)
        op, wanted = match.groups()
        a, b = parts(actual), parts(wanted)
        size = max(len(a), len(b))
        if op == '~=':
            if a[:len(b)-1] != b[:-1]:
                return False
            op = '>='
        if not ops[op](a + (0,)*(size-len(a)), b + (0,)*(size-len(b))):
            return False
    return True

with zipfile.ZipFile(wheel) as archive:
    prefix = 'python_jobspy-' + expected + '.dist-info/'
    require(sum(item.file_size for item in archive.infolist()) <= 32*1024*1024, 'Wheel too large')
    for name in archive.namelist():
        require(name.startswith(('jobspy/', prefix)) and not set(name.split('/')).intersection({'.', '..'})
            and not re.search(r'[\\:]', name), 'Unexpected wheel path')
    require('jobspy/__main__.py' in archive.namelist() and 'jobspy/__init__.py' in archive.namelist(), 'Missing command')
    info = BytesParser().parsebytes(archive.read(prefix + 'METADATA'))
    require(info['Name'].lower().replace('_','-') == 'python-jobspy' and info['Version'] == expected, 'Wrong distribution')
    require(satisfies('.'.join(map(str,sys.version_info[:3])), info.get('Requires-Python','')), 'Incompatible Python')
    for req in info.get_all('Requires-Dist', []):
        dep, _, marker = req.partition(';')
        if re.fullmatch(r"""\s*extra\s*==\s*['"][\w.-]+['"]\s*""", marker):
            continue
        match = re.fullmatch(r'([\w.-]+)\s*(.*)', dep.strip())
        require(not marker and match, 'Unsupported dependency: ' + req)
        name, rules = match.groups()
        try:
            actual = metadata.version(name)
        except metadata.PackageNotFoundError:
            sys.exit('Missing dependency: ' + req)
        require(satisfies(actual, rules), 'Incompatible dependency: ' + req + ' (bundled ' + actual + ')')
    archive.extractall(target)
`;

export async function prepareWheel({ command, folder, version, signal }) {
  const dir = path.join(folder, 'package');
  try {
    await exec(command, ['-I', '-B', '-X', 'utf8', '-c', unpack, path.join(folder, 'package.whl'), dir, version],
      { windowsHide: true, shell: false, timeout: 30000, signal });
  } catch (error) {
    throw new Error(error.stderr?.trim().split(/\r?\n/).at(-1) || 'Wheel inspection failed.');
  }
  const check = await detectJobspy(command, undefined, dir, signal);
  if (!check.available || check.version !== version) throw new Error(check.reason || 'Local version check failed.');
}
