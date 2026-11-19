import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
if (Number(process.versions.node.split('.')[0]) < 24) { console.error('请使用 Node.js 24 或更新版本。'); process.exit(1); }
if (existsSync('.env')) process.loadEnvFile('.env');
const npmCli = process.env.npm_execpath || path.resolve(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
function run(args) { return new Promise((resolve, reject) => { const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true }); child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`构建或启动失败，退出码 ${code}`))); }); }
if (!existsSync('node_modules/typescript')) { console.error('请先在 analysis 目录执行 npm install。'); process.exit(1); }
if (!process.env.WORKBENCH_SKIP_BUILD) await run([npmCli, 'run', 'build']);
const child = spawn(process.execPath, ['server/index.ts'], { cwd: root, stdio: 'inherit', windowsHide: true });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code || 0; });
