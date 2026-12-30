import { createHash } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { mkdir, lstat, statfs, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const E5 = 'multilingual-e5-small@' + revision;
export const assets = [
  {
    name: 'tokenizer.json',
    source: 'tokenizer.json',
    size: 17082730,
    sha: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  },
  {
    name: 'model.onnx',
    source: 'onnx/model_quantized.onnx',
    size: 118308185,
    sha: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  },
];
export const modelBytes = assets.reduce((n, f) => n + f.size, 0);
const fail = code => {
  throw new Error(code);
};
async function hash(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}
async function get(request, asset, offset, signal) {
  let url = new URL('https://huggingface.co/Xenova/multilingual-e5-small/resolve/' + revision + '/' + asset.source);
  for (let n = 0; n < 5; n++) {
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !(url.hostname === 'huggingface.co' || url.hostname.endsWith('.hf.co') || url.hostname.endsWith('.huggingface.co'))
    )
      fail('MODEL_ORIGIN');
    const r = await request(url, { signal, redirect: 'manual', headers: offset ? { Range: 'bytes=' + offset + '-' } : {} });
    if (r.status === 200) return { r, at: 0 };
    if (offset && r.status === 206 && r.headers.get('content-range')?.startsWith('bytes ' + offset + '-'))
      return { r, at: offset };
    await r.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(r.status) || !r.headers.get('location')) fail('MODEL_NETWORK');
    url = new URL(r.headers.get('location'), url);
  }
  fail('MODEL_ORIGIN');
}
export function createModelFiles(directory, { assets: items = assets, request = fetch } = {}) {
  function size(path) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1)) fail('MODEL_ORIGIN');
    return info?.size || 0;
  }
  const present = () => items.every(f => size(join(directory, f.name)) === f.size);
  async function verify() {
    if (!present()) return false;
    if ((await lstat(directory)).isSymbolicLink()) fail('MODEL_ORIGIN');
    for (const f of items) if ((await hash(join(directory, f.name))) !== f.sha) return false;
    return true;
  }
  async function install({ signal, progress = () => {} }) {
    await mkdir(directory, { recursive: true });
    if ((await lstat(directory)).isSymbolicLink()) fail('MODEL_ORIGIN');
    const disk = await statfs(directory);
    if (disk.bavail * disk.bsize < items.reduce((n, x) => n + x.size, 0) + 16777216) fail('MODEL_DISK');
    let total = 0;
    for (const f of items) {
      const to = join(directory, f.name),
        partial = to + '.part';
      signal?.throwIfAborted();
      if (size(to) === f.size && (await hash(to)) === f.sha) {
        total += f.size;
        progress(total);
        continue;
      }
      const offset = size(partial);
      if (offset !== f.size) {
        const { r, at } = await get(request, f, offset < f.size ? offset : 0, signal);
        const handle = await open(partial, at ? 'a' : 'w', 0o600);
        try {
          let written = at;
          for await (const chunk of r.body) {
            signal?.throwIfAborted();
            if (written + chunk.length > f.size) fail('MODEL_INTEGRITY');
            await handle.writeFile(chunk);
            written += chunk.length;
            progress(total + written);
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
      signal?.throwIfAborted();
      if (size(partial) !== f.size || (await hash(partial)) !== f.sha) {
        await rm(partial, { force: true });
        fail('MODEL_INTEGRITY');
      }
      signal?.throwIfAborted();
      await rename(partial, to);
      total += f.size;
      progress(total);
    }
  }
  async function remove() {
    const d = lstatSync(directory, { throwIfNoEntry: false });
    if (!d) return;
    if (!d.isDirectory() || d.isSymbolicLink()) fail('MODEL_ORIGIN');
    for (const f of items) for (const suffix of ['', '.part']) await rm(join(directory, f.name + suffix), { force: true });
  }
  return { present, verify, install, remove, directory };
}
