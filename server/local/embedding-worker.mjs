// CPU-only E5 in a single, short-lived worker. The worker gets a fixed
// model directory and individual texts, never the database or settings.
import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/wasm';

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
const tokenizer = new Tokenizer(JSON.parse(await readFile(join(workerData.dir, 'tokenizer.json'), 'utf8')), {
  tokenizer_class: 'XLMRobertaTokenizer',
  model_max_length: 512,
  bos_token: '<s>',
  eos_token: '</s>',
  pad_token: '<pad>',
  cls_token: '<s>',
  unk_token: '<unk>',
  sep_token: '</s>',
  mask_token: '<mask>',
});
const model = await ort.InferenceSession.create(await readFile(join(workerData.dir, 'model.onnx')), {
  executionProviders: ['wasm'],
});
const normalize = v => {
  const length = Math.hypot(...v);
  if (!Number.isFinite(length) || !length) throw new Error('Invalid vector');
  return v.map(n => n / length);
};
async function encode(text, query) {
  const prefix = query ? 'query: ' : 'passage: ';
  const ids = tokenizer.encode(prefix + text).ids;
  if (ids.length > 512) {
    // Split the original at a code point boundary. Never discard the end
    // of a sentence just because it contains a late qualifier.
    const chars = Array.from(text);
    const n = Math.floor(chars.length / 2);
    if (!n) throw new Error('Token overflow');
    const a = await encode(chars.slice(0, n).join(''), query);
    const b = await encode(chars.slice(n).join(''), query);
    return normalize(a.map((v, i) => v + b[i]));
  }
  const tensor = values => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, ids.length]);
  const inputs = { input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1)) };
  if (model.inputNames.includes('token_type_ids')) inputs.token_type_ids = tensor(ids.map(() => 0));
  const result = await model.run(inputs);
  const hidden = result.last_hidden_state;
  if (hidden?.dims[2] !== 384 || hidden.dims[1] !== ids.length) throw new Error('Model mismatch');
  const vector = new Float32Array(384);
  for (let j = 0; j < ids.length; j++) for (let i = 0; i < vector.length; i++) vector[i] += hidden.data[384 * j + i];
  return normalize(vector);
}
parentPort.on('message', async ({ text, query }) => {
  try {
    const vector = await encode(text, query);
    parentPort.postMessage(vector, [vector.buffer]);
  } catch {
    parentPort.postMessage(null);
  }
});
