import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { validateReport, normalizeReport, testModelConnection, analyzeHook } from '../server/model.ts';

const frames = [{ id: 'f0', time: 0, path: new URL('./fixtures/media/frame.jpg', import.meta.url).pathname, url: '/media/f0.jpg' }];
const transcript = [{ id: 't0', start: 0, end: 2.8, text: '几块钱一大壶' }];
const report = () => ({ hookSpans: [], hookTypes: ['利益前置'], headline: '把成本和分量放在开头', summary: '用具体信息引出内容。', evidence: [{ id: 'e0', time: 0, kind: 'speech', title: '具体利益', description: '开头说出成本与分量。', observation: '开头说出成本与分量。', mechanism: '具体信息可能降低理解门槛。', frameIds: [], transcriptIds: ['t0'] }], coordination: '食材与口播配合。', transferablePatterns: [{ text: '表达具体利益。', evidenceIds: ['e0'] }], takeaways: ['表达具体利益。'], limitations: ['只观察开头。'] });

test('报告依据必须对应真实素材和前三秒范围', () => {
  assert.equal(validateReport(report(), frames, transcript).evidence[0].transcriptIds[0], 't0');
  const missing = report(); missing.evidence[0].transcriptIds = ['invented'];
  assert.throws(() => validateReport(missing, frames, transcript), /不存在/);
  const outside = report(); outside.evidence[0].time = 3.2;
  assert.throws(() => validateReport(outside, frames, transcript), /以外/);
  assert.throws(() => validateReport(report(), frames, []), /不存在/);
});
test('视觉依据不能借用口播假装有画面证据，时间须匹配素材', () => {
  const visual = report(); visual.evidence[0].kind = 'visual';
  assert.throws(() => validateReport(visual, frames, transcript), /实际关键帧/);
  visual.evidence[0].frameIds = ['f0']; visual.evidence[0].transcriptIds = []; visual.evidence[0].time = 2;
  assert.throws(() => validateReport(visual, frames, transcript), /不对应/);
});
test('兼容服务返回单条说明字符串时仅规范化容器，不编造分析内容', () => {
  const input = report(); input.limitations = '只有前三秒采样。';
  assert.deepEqual(validateReport(input, frames, transcript).limitations, ['只有前三秒采样。']);
  input.limitations = { invented: 'unsupported schema' };
  assert.throws(() => validateReport(input, frames, transcript), /须为文本列表/);
});
test('图文模型不能将未输入音频的语速或情绪当作观察事实', () => {
  const input = report(); input.evidence[0].description = '语速平稳无情绪起伏，未能制造冲突。';
  assert.throws(() => validateReport(input, frames, transcript), /声音特征/);
});
test('不能把ASR识别错误归咎于视频表达、字幕或钩子质量', () => {
  for (const claim of [
    '由于ASR识别错误，导致画面展示的卖点与口播信息严重不对等。',
    '视频开头存在明显的识别错乱，导致语义逻辑断裂且信息混乱。',
    '转写乱码造成观众认知障碍，无法形成有效吸引点。',
  ]) {
    const input = report(); input.summary = claim;
    assert.throws(() => validateReport(input, frames, transcript), /识别误差/);
  }
  const advice = report(); delete advice.transferablePatterns; advice.takeaways = ['修正ASR识别错误导致的字幕混乱，避免观众疑虑。'];
  assert.throws(() => validateReport(advice, frames, transcript), /识别误差/);
});
test('可以保留转写不确定性，同时分析有画面支持的利益表达', () => {
  const input = report();
  input.summary = '根据画面展示可以研究产品利益点；ASR转写可能有误，不能据此判断原视频表达混乱。';
  input.limitations = ['自动转写不是画面字幕；疑似错字需对照原素材确认。'];
  assert.doesNotThrow(() => validateReport(input, frames, transcript));
});
test('未提供音频或人脸信息不能写成视频没有音乐、情绪或表情', () => {
  for (const text of ['无背景音乐、无表情、无人声情绪信息，无法评估情感钩子。', '视频没有背景音乐。', '没有人声情绪，无法共鸣。']) {
    const input = report(); input.limitations = [text];
    assert.throws(() => validateReport(input, frames, transcript), /未提供.*不存在/);
  }
  const input = report(); input.limitations = ['模型未接收原始音频，无法判断背景音乐。'];
  assert.doesNotThrow(() => validateReport(input, frames, transcript));
});
test('借鉴方法不能编造精确操作时间或产品效果对比', () => {
  for (const advice of ['可在0.5秒内加入手部快速动作，制造节奏感。', '补充效果对比：以前涂3次，现在一次搞定。', '需要叠加情绪词或结果对比。']) {
    const input = report(); delete input.transferablePatterns; input.takeaways = [advice];
    assert.throws(() => validateReport(input, frames, transcript), /借鉴/);
  }
});
test('可借鉴结构必须关联已存在的依据，观察与机制可以分别保存', () => {
  const input = report();
  const validated = validateReport(input, frames, transcript);
  assert.equal(validated.evidence[0].observation, '开头说出成本与分量。');
  assert.equal(validated.transferablePatterns[0].evidenceIds[0], 'e0');
  input.transferablePatterns[0].evidenceIds = ['unknown'];
  assert.throws(() => validateReport(input, frames, transcript), /借鉴结构/);
});
test('只用真实素材机械修复模型ID容器、未知引用和错位时间', () => {
  const input = report();
  input.evidence[0].transcriptIds = [{ id: 't0', text: '不能从对象复制内容' }, { id: 'invented' }];
  input.evidence[0].frameIds = ['invented'];
  input.evidence[0].time = 99;
  input.transferablePatterns[0].evidenceIds = [{ id: 'e0' }, 'invented'];
  input.hookSpans = [{ start: 8, end: 9, evidenceIds: [{ id: 'e0' }] }];
  const normalized = normalizeReport(input, frames, transcript, 3);
  assert.deepEqual(normalized.evidence[0].transcriptIds, ['t0']);
  assert.deepEqual(normalized.evidence[0].frameIds, []);
  assert.equal(normalized.evidence[0].time, 0);
  assert.deepEqual(normalized.transferablePatterns[0].evidenceIds, ['e0']);
  assert.deepEqual(normalized.hookSpans[0].evidenceIds, ['e0']);
  assert.doesNotThrow(() => validateReport(normalized, frames, transcript, 3));
});
test('结构修复不会为没有真实来源的证据生成引用', () => {
  const input = report(); input.evidence[0].transcriptIds = ['invented'];
  const normalized = normalizeReport(input, frames, transcript, 3);
  assert.equal(normalized.evidence.length, 0);
  assert.equal(normalized.transferablePatterns.length, 0);
  assert.throws(() => validateReport(normalized, frames, transcript, 3), /依据/);
});
test('模型漏填钩子分类时使用中性状态，不伪造具体类型', () => {
  const withSpan = report(); withSpan.hookTypes = []; withSpan.hookSpans = [{ start: 0, end: 1, evidenceIds: ['e0'] }];
  assert.deepEqual(normalizeReport(withSpan, frames, transcript, 3).hookTypes, ['未分类钩子']);
  const withoutSpan = report(); withoutSpan.hookTypes = []; withoutSpan.hookSpans = [];
  assert.deepEqual(normalizeReport(withoutSpan, frames, transcript, 3).hookTypes, ['所选范围内未发现明确钩子']);
});

async function withProvider(handler, run) {
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    try { await handler(req, res, JSON.parse(Buffer.concat(chunks).toString())); } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'protocol-test', apiKey: 'test-only-secret', timeoutMs: 10000 };
  try { await run(config); } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
function reply(res, content) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ model: 'protocol-test', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 10, completion_tokens: 20 } })); }

test('真实HTTP协议测试发送图片并校验模型图像能力，不只是探测URL', async () => {
  await withProvider((req, res, body) => {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer test-only-secret');
    assert.ok(body.messages[0].content.some(c => c.type === 'image_url' && c.image_url.url.startsWith('data:image/png;base64,')));
    reply(res, { color: 'red' });
  }, async config => assert.equal((await testModelConnection(config)).imageSupported, true));
});
test('分析请求同时发送关键帧和转写，保存前执行引用校验', async () => {
  await withProvider((_req, res, body) => {
    assert.equal(body.messages[0].role, 'system');
    const contents = body.messages[1].content;
    const metadata = JSON.parse(contents[0].text);
    assert.deepEqual(metadata.transcriptProvenance, { source: 'automatic_asr', verified: false, isOnScreenSubtitle: false });
    assert.match(body.messages[0].content, /不能将ASR识别错误/);
    assert.ok(contents.some(c => c.type === 'image_url'));
    assert.ok(contents.some(c => c.type === 'text' && c.text.includes('几块钱一大壶')));
    reply(res, report());
  }, async config => {
    const { fileURLToPath } = await import('node:url');
    const input = { frames: [{ ...frames[0], path: fileURLToPath(new URL('./fixtures/media/frame.jpg', import.meta.url)) }], transcript, videoTitle: '真实素材协议验收' };
    const result = await analyzeHook(config, input);
    assert.equal(result.report.headline, '把成本和分量放在开头');
    assert.equal(result.report.transferablePatterns[0].evidenceIds[0], 'e0');
  });
});
test('模型服务错误中的Key被隐藏，不将接口异常当作成功', async () => {
  await withProvider((_req, res) => { res.writeHead(401); res.end(JSON.stringify({ error: { message: 'bad test-only-secret' } })); }, async config => {
    await assert.rejects(testModelConnection(config), error => error.message.includes('401') && !error.message.includes('test-only-secret'));
  });
});
test('图像内容检查不通过时拒绝声称视觉可用', async () => {
  await withProvider((_req, res) => reply(res, { color: 'green' }), async config => { await assert.rejects(testModelConnection(config), /未通过图像/); });
});
test('模型网络连接中断只自动重试一次', async () => {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async (...args) => { calls++; if (calls === 1) throw new TypeError('simulated connection reset'); return original(...args); };
  try { await withProvider((_req, res) => reply(res, { color: 'red' }), async config => assert.equal((await testModelConnection(config)).ok, true)); }
  finally { globalThis.fetch = original; }
  assert.equal(calls, 2);
});
