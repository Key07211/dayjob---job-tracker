import { parentPort, workerData } from 'node:worker_threads';
import { pickResume } from './keywords.mjs';

// Worker lifetime = one proposed resume set. No DB handle, paths, files or settings.
parentPort.on('message', rows => {
  parentPort.postMessage(rows.map(row => [row.id, ...pickResume(row, workerData)]));
});
