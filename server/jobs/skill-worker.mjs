import { parentPort, workerData } from 'node:worker_threads';
import { extract, matcherFor } from './skills.mjs';

const matcher = matcherFor(workerData);
parentPort.on('message', texts => parentPort.postMessage(texts.map(text => extract(text, matcher))));
