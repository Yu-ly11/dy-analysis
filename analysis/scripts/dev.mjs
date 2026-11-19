import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
if (existsSync('.env')) process.loadEnvFile('.env');
const processes = [
  spawn(process.execPath, ['--watch', 'server/index.ts'], { cwd: root, stdio: 'inherit', windowsHide: true }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { cwd: root, stdio: 'inherit', windowsHide: true }),
];
let closing = false;
function stop() { if (closing) return; closing = true; for (const child of processes) child.kill(); }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
for (const child of processes) { child.on('error', error => { console.error(error.message); stop(); process.exitCode = 1; }); child.on('exit', code => { if (!closing) { stop(); process.exitCode = code || 0; } }); }
