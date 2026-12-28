// extra: fields the error's answer carries beside `error`, for a client that has to tell one refusal from another.
export class HttpError extends Error {
  constructor(status, message, extra = null) { super(message); this.status = status; this.extra = extra; }
}

// A response already serialized by the local report cache. A field on a
// user-controlled JSON value can never opt into this path.
export class EncodedJson {
  constructor(bytes) { this.bytes = bytes; }
}

export function respond(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(value instanceof EncodedJson ? value.bytes : JSON.stringify(value));
}

export async function readJson(request, limit = 256 * 1024) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Use Content-Type: application/json.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'The request body is too large.');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new HttpError(400, 'Request body must contain valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Request body must be an object.');
  return value;
}
