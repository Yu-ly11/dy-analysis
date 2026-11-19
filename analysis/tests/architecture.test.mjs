import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectArchitecture } from '../scripts/check-architecture.mjs';
import { createAnalysisService } from '../server/modules/analysis/service.ts';
import { createResearchTools } from '../server/modules/research/tools.ts';
import { createScriptService } from '../server/modules/creation/script.ts';

test('shared contracts and application runtime obey dependency boundaries without cycles', () => {
  assert.deepEqual(inspectArchitecture().problems, []);
});

test('direct requests and Agent tools use the same task submission service', async () => {
  const calls = [];
  const store = {
    createAnalysis: (...args) => { calls.push(args); return { batchId: 'batch', jobIds: ['job'] }; },
    getRun: () => ({ projectId: 'project' }), projectMaterials: () => [{ videoId: 'video' }],
    fullAnalysesForVideo: () => [], latestTranscript: () => null,
  };
  const service = createAnalysisService(store, () => ({ baseUrl: 'http://localhost/v1', model: 'fixture', apiKey: '', timeoutMs: 1000 }));
  service.submitAnalysis({ videoIds: ['video'], mode: 'full' });
  const tools = createResearchTools({
    submitAnalysis: (_store, body) => service.submitAnalysis(body),
    submitTranscription: (_store, body) => service.submitTranscription(body),
    compareProject: () => { throw new Error('unexpected comparison'); }, rewriteScript: () => { throw new Error('unexpected rewrite'); },
  });
  const result = await tools.runTool(store, 'run', 'requestVideoAnalysis', { videoIds: ['video'], mode: 'full' }, () => false, async () => {});
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(result.output.jobIds, ['job']);
  assert.throws(() => service.submitAnalysis({ videoIds: ['video'], mode: 'invented' }), /不支持/);
});

test('script service can replace the model adapter without touching HTTP or SQLite', async () => {
  const base = { id: 'base', projectId: 'project', briefId: null, content: { scenes: [{ id: 's1', 台词: '原始' }, { id: 's2', 台词: '保留' }] } };
  const store = { getScriptVersion: () => base, scriptVersionsForProject: () => [base], insertScriptVersion: (_id, content) => ({ content }) };
  const { rewriteScript } = createScriptService(async (_config, messages) => {
    const input = JSON.parse(messages[1].content);
    assert.deepEqual(input.selected.map(s => s.id), ['s1']);
    return { result: { scenes: [{ id: 's1', 台词: '修改' }] }, usage: {}, model: 'injected' };
  }, () => ({ baseUrl: 'http://localhost', model: 'injected', apiKey: '', timeoutMs: 1000 }));
  const result = await rewriteScript(store, 'base', ['s1'], '改第一句');
  assert.equal(result.content.scenes[0].台词, '修改');
  assert.deepEqual(result.content.scenes[1], base.content.scenes[1]);
});
