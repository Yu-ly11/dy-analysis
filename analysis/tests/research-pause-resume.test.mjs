import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { openDatabase } from '../server/db.ts';
import { saveModelConfig } from '../server/settings.ts';
import { createWorkbenchServer } from '../server/index.ts';
import { projectRoot } from '../server/media.ts';

const PORT = 4195;

test('研究项目编辑目标、Agent 暂停即时中止请求与恢复继续', { timeout: 60000 }, async (t) => {
  const baseDirectory = path.join(projectRoot, 'test-output');
  await mkdir(baseDirectory, { recursive: true });
  const dataDir = await mkdtemp(path.join(baseDirectory, 'pause-'));

  let requestCount = 0;
  let abortedFirstRequest = false;
  let firstRequestStarted;
  const firstRequestPromise = new Promise((resolve) => {
    firstRequestStarted = resolve;
  });

  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const bytes of req) chunks.push(bytes);
    requestCount++;
    if (requestCount === 1) {
      firstRequestStarted();
      let timer;
      await new Promise((resolve) => {
        res.on('close', () => {
          if (!res.writableEnded) abortedFirstRequest = true;
          clearTimeout(timer);
          resolve();
        });
        // 模拟慢速模型响应，等待被 cancel 中止
        timer = setTimeout(resolve, 10000);
      });
      if (!res.writableEnded && !abortedFirstRequest) {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            model: 'fixture',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    plan: null,
                    message: '不应该写入的延迟回复',
                    tool: null,
                    waitingFor: null,
                  }),
                },
              },
            ],
          }),
        );
      }
      return;
    }

    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        model: 'fixture',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                plan: null,
                message: '恢复后已完成分析。',
                tool: null,
                waitingFor: null,
              }),
            },
          },
        ],
      }),
    );
  });

  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;

  const store = openDatabase(dataDir);
  saveModelConfig(store, { baseUrl: providerUrl, model: 'fixture', apiKey: '' });
  const app = createWorkbenchServer({ store, port: PORT, startWorker: true });
  app.server.listen(PORT, '127.0.0.1');
  await once(app.server, 'listening');
  app.startAgentWorker();

  t.after(async () => {
    await app.close();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    store.close();
    if (dataDir.startsWith(baseDirectory + path.sep)) {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  const api = async (url, body, method = 'POST') => {
    const response = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await response.json();
    return { status: response.status, body: json };
  };

  // 1) 创建无目标项目，再通过 PUT 更新目标
  const created = await api('/api/projects', { title: '临时项目', goal: '' });
  assert.equal(created.status, 201);
  assert.equal(created.body.goal, '');
  const updated = await api(
    `/api/projects/${created.body.id}`,
    { title: '正式研究项目', goal: '对比开头前5秒钩子' },
    'PUT',
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.body.title, '正式研究项目');
  assert.equal(updated.body.goal, '对比开头前5秒钩子');

  // 2) 无素材时禁止启动 Agent，避免浪费 token；加入素材后再启动并在挂起时暂停
  const emptyRun = await api(`/api/projects/${created.body.id}/runs`, {
    goal: updated.body.goal,
  });
  assert.equal(emptyRun.status, 400);

  const sampleBytes = await readFile(path.join(projectRoot, 'tests/fixtures/media/sample.mp4'));
  const uploadRes = await fetch(`http://127.0.0.1:${PORT}/api/videos/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'video/mp4', 'X-File-Name': 'pause-sample.mp4' },
    body: sampleBytes,
  });
  const uploaded = await uploadRes.json();
  assert.equal(uploadRes.status, 201);
  await api(`/api/projects/${created.body.id}/materials`, { videoIds: [uploaded.video.id] });

  const run = await api(`/api/projects/${created.body.id}/runs`, {
    goal: updated.body.goal,
  });
  assert.equal(run.status, 201);
  await firstRequestPromise;

  const cancelled = await api(`/api/runs/${run.body.id}/cancel`, {});
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');

  // 等待最多 2 秒确认正在进行中的 HTTP 请求被及时 abort
  const startWait = Date.now();
  while (!abortedFirstRequest && Date.now() - startWait < 2000) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(abortedFirstRequest, true, '暂停应立即中止进行中的模型请求');

  // 3) 调用 /resume 恢复执行，直至完成
  const resumed = await api(`/api/runs/${run.body.id}/resume`, {});
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.status, 'queued');

  let finalRun;
  const waitDone = Date.now();
  while (Date.now() - waitDone < 10000) {
    const detail = await api(`/api/runs/${run.body.id}`, undefined, 'GET');
    if (['completed', 'failed'].includes(detail.body.status)) {
      finalRun = detail.body;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(finalRun, '恢复后应在超时前完成');
  assert.equal(finalRun.status, 'completed');
  assert.ok(
    finalRun.messages.some(
      (m) => m.role === 'assistant' && m.content?.text === '恢复后已完成分析。',
    ),
    '恢复后应正常产出回复',
  );
  assert.equal(
    finalRun.messages.some((m) => m.content?.text === '不应该写入的延迟回复'),
    false,
    '被暂停的请求结果不应写入',
  );
});
