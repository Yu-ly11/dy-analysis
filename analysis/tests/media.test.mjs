import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { detectRuntime, extractOpening, probeVideo, asr, validateMediaUrl, projectRoot } from '../server/media.ts';

test('媒体下载拒绝非抖音域名、HTTP及伪装域名', () => {
  assert.equal(validateMediaUrl('https://v3-web.douyinvod.com/example').hostname, 'v3-web.douyinvod.com');
  for (const url of ['http://127.0.0.1/private', 'https://douyinvod.com.evil.example/video', 'file:///C:/Windows/win.ini', 'https://user:pass@douyinvod.com/video']) assert.throws(() => validateMediaUrl(url));
});
test('真实本地媒体抽取和常驻Whisper转写，素材与时间均限制在前三秒', { timeout: 120000 }, async t => {
  const runtime = await detectRuntime();
  assert.equal(runtime.ffmpeg, true, 'FFmpeg必须可用');
  assert.equal(runtime.ffprobe, true, 'ffprobe必须可用');
  assert.equal(runtime.asr.available, true, '本机ASR必须可用');
  const base = path.join(projectRoot, 'test-output'); await mkdir(base, { recursive: true });
  const directory = await mkdtemp(path.join(base, 'media-'));
  t.after(async () => { asr.stop(); if (directory.startsWith(base + path.sep)) await rm(directory, { recursive: true, force: true }); });
  const source = fileURLToPath(new URL('./fixtures/media/sample.mp4', import.meta.url));
  const started = Date.now();
  const output = await extractOpening(directory, source, 'test-video', 'test-job');
  const probe = await probeVideo(output.opening);
  assert.ok(probe.duration <= 3.1 && probe.duration > 2.5);
  assert.equal(output.frames.length, 6);
  assert.ok(output.frames.every(f => f.time >= 0 && f.time < 3));
  for (const frame of output.frames) assert.ok((await stat(frame.path)).size > 100);
  assert.ok(output.audioPath);
  const first = await asr.request(output.audioPath);
  const second = await asr.request(output.audioPath);
  assert.ok(first.segments.length, '真实中文样本应识别到口播');
  assert.ok(second.segments.every(s => s.start >= 0 && s.end <= 3 && s.start <= s.end));
  t.diagnostic(`真实媒体提取+两次ASR共${Date.now() - started}ms，首次ASR ${first.elapsedMs}ms，热模型 ${second.elapsedMs}ms。`);
});
