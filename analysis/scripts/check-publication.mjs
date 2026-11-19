import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, stat, rm, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Read-only review of Git candidates. A temporary Git directory is used so this
// command neither initializes the user's repository nor stages or commits files.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const metadata = await mkdtemp(path.join(tmpdir(), 'dy-public-review-'));
const git = args => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error('Git candidate inspection failed. Install Git and retry.');
  return result.stdout;
};
try {
  git(['init', '--bare', '--quiet', metadata]);
  const args = [`--git-dir=${metadata}`, `--work-tree=${root}`, '-c', 'core.excludesFile=/dev/null'];
  const candidates = git([...args, 'ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean).sort();
  const problems = [];
  const privatePrefixes = ['docs/', 'tests/', 'analysis/docs/', 'analysis/assets/', 'analysis/data/', 'analysis/prototype/', 'analysis/bin/'];
  const binaryAllowlist = new Set(['analysis/tests/fixtures/media/sample.mp4', 'analysis/tests/fixtures/media/frame.jpg', 'extension/icons/16.png', 'extension/icons/48.png', 'extension/icons/128.png']);
  let totalBytes = 0;
  for (const relative of candidates) {
    const file = path.join(root, relative), info = await stat(file); totalBytes += info.size;
    const name = path.basename(relative);
    if (privatePrefixes.some(prefix => relative.startsWith(prefix)) || relative.endsWith('.md') && relative !== 'README.md' || /(?:^|\/)(?:node_modules|data|\.venv|dist|test-output|out|__pycache__)(?:\/|$)/.test(relative)) problems.push({ file: relative, kind: 'private-path' });
    if ((name.startsWith('.env') && name !== '.env.example') || /\.(?:sqlite(?:-wal|-shm)?|db|pem|key|har|exe|dll|bin|zip|csv|xlsx)$/i.test(name) || name === '.settings-secret') problems.push({ file: relative, kind: 'private-or-local-artifact' });
    if (info.size > 5 * 1024 * 1024) problems.push({ file: relative, kind: 'large-file' });
    if (binaryAllowlist.has(relative)) continue;
    const bytes = await readFile(file);
    if (bytes.includes(0)) { problems.push({ file: relative, kind: 'unreviewed-binary' }); continue; }
    const content = bytes.toString('utf8');
    const realToken = /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/;
    const signedUrl = /https?:\/\/[^\s"']+[?&](?:x-signature|x-expires|msToken|a_bogus)=[^\s"']+/i;
    if (realToken.test(content) || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content)) problems.push({ file: relative, kind: 'possible-secret' });
    if (signedUrl.test(content)) problems.push({ file: relative, kind: 'signed-user-url' });
    if (/C:(?:\\|\/)Users(?:\\|\/)[A-Za-z0-9_]/i.test(content)) problems.push({ file: relative, kind: 'personal-machine-path' });
  }
  // Guards keep newly added local records from accidentally entering Git later.
  const mustIgnore = ['analysis/data/workbench.sqlite', 'analysis/data/.settings-secret', 'analysis/.env', 'analysis/.env.local', 'analysis/HANDOFF.md', 'analysis/README.md', 'analysis/docs/项目规划.md', 'analysis/assets/opening.mp4', 'analysis/bin/ffmpeg.exe', 'analysis/python/.venv/private.txt', 'analysis/test-output/private.json', 'docs/verification/fixes/browser.json', 'tests/analyze-export.js'];
  for (const relative of mustIgnore) {
    const result = spawnSync('git', [...args, 'check-ignore', '--no-index', '-q', relative], { cwd: root, windowsHide: true });
    if (result.status !== 0) problems.push({ file: relative, kind: 'ignore-rule-missing' });
  }
  const report = { candidateCount: candidates.length, candidateMiB: Number((totalBytes / 1024 / 1024).toFixed(2)), problems, files: candidates, note: 'Candidate inspection only; no source staging, commit or network upload. Pattern checks are not a proof that all secrets are absent.' };
  const output = path.join(root, 'analysis/test-output'); await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'publication-review.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ candidateCount: report.candidateCount, candidateMiB: report.candidateMiB, problems }, null, 2));
  if (problems.length) { process.exitCode = 1; }
  else if (process.argv.includes('--export')) {
    const destination = path.join(output, `public-export-${Date.now()}`); await mkdir(destination);
    for (const relative of candidates) { const target = path.join(destination, relative); await mkdir(path.dirname(target), { recursive: true }); await copyFile(path.join(root, relative), target); }
    console.log(`Local public-source snapshot: ${destination}`);
  }
} finally { await rm(metadata, { recursive: true, force: true }); }
