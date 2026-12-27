// Local launcher: worker first, then the web server, as separate processes.
import { fork } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const kids = [];
let stopping = false;
const stop = (code = 0) => { if (stopping) return; stopping = true; for (const k of kids) k.kill('SIGTERM'); process.exitCode = code; };
const start = (file) => { const k = fork(path.join(root, file)); kids.push(k); k.on('exit', (c) => stop(c ?? 1)); return k; };

start('worker/index.js').once('message', () => start('web/server.js'));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
