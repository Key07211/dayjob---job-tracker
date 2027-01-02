// A file upload can finish without leaving a picker or filename onscreen.
// Match the actual payload and request ID inside this browser session. No
// URLs, headers, bytes or request IDs go into the assistant or logs.
function observeUploads(session, shared = false) {
  const active = new Map();
  const web = session.webRequest;
  function before({ id, webContentsId, method, uploadData }) {
    const item = active.get(webContentsId);
    if (!item) return;
    item.pending.delete(id); // Do not credit a redirect's unrelated response.
    if (!uploadData?.length || !/^(?:POST|PUT|PATCH)$/i.test(method)) return;
    item.pending.set(id, Promise.all(uploadData.map(async part => {
      if (part.file) return item.paths.indexOf(part.file);
      const data = part.bytes || (part.blobUUID && await session.getBlobData(part.blobUUID));
      return data?.length ? item.files.findIndex(file => file.data.equals(data)) : -1;
    })).catch(() => []));
  }
  function complete({ id, statusCode }) {
    for (const item of active.values()) {
      const match = item.pending.get(id);
      item.pending.delete(id);
      if (match && statusCode >= 200 && statusCode < 300) {
        void match.then(indices => {
          for (const index of indices) if (index >= 0) item.confirmed.add(index);
        });
      }
    }
  }
  function start(webContentsId, files) {
    if (!shared && !active.size) {
      web.onBeforeRequest((detail, next) => { try { before(detail); } finally { next({}); } });
      web.onCompleted(complete);
    }
    const item = { files, paths: [], pending:new Map(), confirmed:new Set() };
    active.set(webContentsId, item);
    return {
      confirmed: () => item.confirmed.size === files.length,
      stop() {
        if (active.get(webContentsId) !== item) return;
        active.delete(webContentsId);
        if (!shared && !active.size) {
          web.onBeforeRequest(null);
          web.onCompleted(null);
        }
      },
    };
  }
  function disk(webContentsId, files) {
    const item = active.get(webContentsId);
    if (item) item.paths = files;
  }
  return { before, complete, start, disk };
}

module.exports = { observeUploads };
