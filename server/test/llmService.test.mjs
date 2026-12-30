import assert from 'node:assert';
import { test } from 'node:test';
import { buildProviders, extractJson, chatJson } from '../src/services/llmService.js';

const cfg = {
  hunyuanKey: 'hk', hunyuanBaseUrl: 'https://tokenhub.test/v1', hunyuanModel: 'hy4-flash', hunyuanThinking: 'disabled',
  deepseekKey: 'dk', deepseekBaseUrl: 'https://ds.test', deepseekModel: 'deepseek-chat',
  llmProvider: 'hunyuan',
};

const jsonResponse = (content) => new Response(JSON.stringify({
  choices: [{ message: { content } }],
}), { status: 200, headers: { 'Content-Type': 'application/json' } });

const failResponse = (status, body = 'error') => new Response(body, { status });

test('buildProviders 默认混元在前、DeepSeek 兜底', () => {
  const list = buildProviders(cfg);
  assert.deepEqual(list.map((p) => p.name), ['hunyuan', 'deepseek']);
  assert.equal(list[0].url, 'https://tokenhub.test/v1/chat/completions');
  assert.equal(list[0].model, 'hy4-flash');
});

test('buildProviders 在 LLM_PROVIDER=deepseek 时调换优先级', () => {
  const list = buildProviders({ ...cfg, llmProvider: 'deepseek' });
  assert.deepEqual(list.map((p) => p.name), ['deepseek', 'hunyuan']);
});

test('buildProviders 未配置 key 自动跳过', () => {
  assert.deepEqual(buildProviders({ ...cfg, hunyuanKey: '' }).map((p) => p.name), ['deepseek']);
  assert.deepEqual(buildProviders({ ...cfg, deepseekKey: '' }).map((p) => p.name), ['hunyuan']);
});

test('extractJson 支持 markdown 围栏与前后杂文', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('前缀 {"a":2} 后缀'), { a: 2 });
});

test('chatJson 混元成功时不调用兜底', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return jsonResponse('{"ok":true}'); };
  const res = await chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null });
  assert.equal(res.provider, 'hunyuan');
  assert.deepEqual(res.data, { ok: true });
  assert.deepEqual(calls, ['https://tokenhub.test/v1/chat/completions']);
});

test('chatJson 混元 500 时自动切 DeepSeek', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return url.includes('tokenhub') ? failResponse(500, 'server error') : jsonResponse('{"ok":2}');
  };
  const res = await chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null });
  assert.equal(res.provider, 'deepseek');
  assert.deepEqual(res.data, { ok: 2 });
  assert.deepEqual(calls, ['https://tokenhub.test/v1/chat/completions', 'https://ds.test/chat/completions']);
});

test('chatJson 遇到 400 时去掉 response_format 重试一次', async () => {
  const bodies = [];
  const fetchImpl = async (_url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return bodies.length === 1 ? failResponse(400, 'response_format not supported') : jsonResponse('{"ok":3}');
  };
  const res = await chatJson({ system: 's', user: 'u', providers: [buildProviders(cfg)[0]], fetchImpl, logger: null });
  assert.deepEqual(res.data, { ok: 3 });
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].response_format);
  assert.equal(bodies[1].response_format, undefined);
});

test('chatJson 全部供应商失败时抛错且含各供应商原因', async () => {
  const fetchImpl = async () => failResponse(401, 'bad key');
  await assert.rejects(
    () => chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null }),
    (err) => /hunyuan/.test(err.message) && /deepseek/.test(err.message) && /401/.test(err.message),
  );
});

test('chatJson 未配置任何 key 时报配置错误', async () => {
  await assert.rejects(
    () => chatJson({ system: 's', user: 'u', providers: [], fetchImpl: async () => jsonResponse('{}'), logger: null }),
    /未配置大模型密钥/,
  );
});

test('混元请求默认携带 thinking disabled，enabled 时可开启', async () => {
  const bodies = [];
  const fetchImpl = async (_url, opts) => { bodies.push(JSON.parse(opts.body)); return jsonResponse('{"ok":true}'); };
  await chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null });
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  await chatJson({ system: 's', user: 'u', providers: buildProviders({ ...cfg, hunyuanThinking: 'enabled' }), fetchImpl, logger: null });
  assert.deepEqual(bodies[1].thinking, { type: 'enabled' });
});