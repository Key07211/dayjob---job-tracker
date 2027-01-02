import test from 'node:test';
import assert from 'node:assert/strict';
import evidence from '../desktop/attachment-evidence.cjs';

test('only the corresponding upload response counts, including asynchronous multipart blobs', async () => {
  const listeners = {};
  const webRequest = Object.fromEntries(['onBeforeRequest','onCompleted'].map(name => [name, fn => listeners[name] = fn]));
  const file = { name: 'Application.txt', data: Buffer.from('attachment') };
  const gate = Promise.withResolvers();
  const watcher = evidence.observeUploads({ webRequest, getBlobData: id => id === 'ok' ? gate.promise : Promise.resolve(Buffer.from('other')) });
  const token = watcher.start(2, [file]);
  const send = (id, payload, statusCode, webContentsId=2) => {
    let continued = false;
    listeners.onBeforeRequest({ id, method:'POST', webContentsId, uploadData:payload }, () => { continued = true; });
    assert.ok(continued);
    listeners.onCompleted({ id, statusCode });
  };
  send(1,[{bytes:file.data}],400);
  send(2,[{bytes:file.data}],201,3);
  send(3,[{bytes:Buffer.from('other')}],200);
  send(4,[{blobUUID:'other'}],200);
  await new Promise(r=>setImmediate(r));
  assert.equal(token.confirmed(),false);
  send(5,[{bytes:Buffer.from('header')},{blobUUID:'ok'}],204);
  assert.equal(token.confirmed(),false);
  gate.resolve(file.data);
  await new Promise(r=>setImmediate(r));
  assert.equal(token.confirmed(),true);
  token.stop();
  assert.equal(listeners.onBeforeRequest,null);
  assert.equal(listeners.onCompleted,null);
});
