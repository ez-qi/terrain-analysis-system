import assert from 'node:assert';
import { test } from 'node:test';
import { buildProviders, extractJson, chatJson } from '../src/services/llmService.js';

const cfg = {
  scnetKey: 'sk', scnetBaseUrl: 'https://scnet.test/api/llm/v1', scnetModel: 'GLM-5.3-Flash', scnetThinking: 'disabled', scnetReasoningEffort: 'low',
  hunyuanKey: 'hk', hunyuanBaseUrl: 'https://tokenhub.test/v1', hunyuanModel: 'hy4-flash', hunyuanThinking: 'disabled',
  deepseekKey: 'dk', deepseekBaseUrl: 'https://ds.test', deepseekModel: 'deepseek-chat',
  llmProvider: 'scnet',
};

const jsonResponse = (content) => new Response(JSON.stringify({
  choices: [{ message: { content } }],
}), { status: 200, headers: { 'Content-Type': 'application/json' } });

const failResponse = (status, body = 'error') => new Response(body, { status });

test('buildProviders 默认顺序：SCNet 第一、混元第二、DeepSeek 兜底', () => {
  const list = buildProviders(cfg);
  assert.deepEqual(list.map((p) => p.name), ['scnet', 'hunyuan', 'deepseek']);
  assert.equal(list[0].url, 'https://scnet.test/api/llm/v1/chat/completions');
  assert.equal(list[0].model, 'GLM-5.3-Flash');
  // SCNet 默认关闭深度思考 + 推理强度 low
  assert.deepEqual(list[0].extraBody, { enable_thinking: false, reasoning_effort: 'low' });
  assert.equal(list[1].url, 'https://tokenhub.test/v1/chat/completions');
});

test('buildProviders 在 LLM_PROVIDER=hunyuan/deepseek 时把对应供应商调到最前', () => {
  assert.deepEqual(buildProviders({ ...cfg, llmProvider: 'hunyuan' }).map((p) => p.name), ['hunyuan', 'scnet', 'deepseek']);
  assert.deepEqual(buildProviders({ ...cfg, llmProvider: 'deepseek' }).map((p) => p.name), ['deepseek', 'scnet', 'hunyuan']);
});

test('buildProviders 未配置 key 自动跳过', () => {
  assert.deepEqual(buildProviders({ ...cfg, scnetKey: '' }).map((p) => p.name), ['hunyuan', 'deepseek']);
  assert.deepEqual(buildProviders({ ...cfg, hunyuanKey: '' }).map((p) => p.name), ['scnet', 'deepseek']);
  assert.deepEqual(buildProviders({ ...cfg, deepseekKey: '' }).map((p) => p.name), ['scnet', 'hunyuan']);
});

test('extractJson 支持 markdown 围栏与前后杂文', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('前缀 {"a":2} 后缀'), { a: 2 });
});

test('chatJson SCNet 成功时不调用兜底，且请求体带关闭思考 + 低推理强度', async () => {
  const calls = []; const bodies = [];
  const fetchImpl = async (url, opts) => { calls.push(url); bodies.push(JSON.parse(opts.body)); return jsonResponse('{"ok":true}'); };
  const res = await chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null });
  assert.equal(res.provider, 'scnet');
  assert.equal(res.model, 'GLM-5.3-Flash');
  assert.deepEqual(res.data, { ok: true });
  assert.deepEqual(calls, ['https://scnet.test/api/llm/v1/chat/completions']);
  assert.equal(bodies[0].enable_thinking, false);
  assert.equal(bodies[0].reasoning_effort, 'low');
  assert.deepEqual(bodies[0].response_format, { type: 'json_object' });
});

test('chatJson SCNet 500 时自动切混元', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return url.includes('scnet') ? failResponse(500, 'server error') : jsonResponse('{"ok":2}');
  };
  const res = await chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null });
  assert.equal(res.provider, 'hunyuan');
  assert.deepEqual(res.data, { ok: 2 });
  assert.deepEqual(calls, ['https://scnet.test/api/llm/v1/chat/completions', 'https://tokenhub.test/v1/chat/completions']);
});

test('chatJson SCNet 400（enable_thinking 不兼容）时先去掉该参数重试，仍失败才转下一家', async () => {
  const bodies = [];
  const fetchImpl = async (url, opts) => {
    bodies.push({ url, body: JSON.parse(opts.body) });
    if (url.includes('scnet') && 'enable_thinking' in bodies.at(-1).body) return failResponse(400, 'unsupported enable_thinking');
    return jsonResponse('{"ok":3}');
  };
  const res = await chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null });
  assert.equal(res.provider, 'scnet');
  assert.deepEqual(res.data, { ok: 3 });
  // 尝试 1：enable_thinking+reasoning_effort+response_format → 400；尝试 2：去掉 response_format → 400；尝试 3：去掉 enable_thinking 保留 reasoning_effort → 成功
  assert.equal(bodies.length, 3);
  assert.equal('enable_thinking' in bodies[0].body, true);
  assert.equal(bodies[1].body.response_format, undefined);
  assert.equal('enable_thinking' in bodies[2].body, false);
  assert.equal(bodies[2].body.reasoning_effort, 'low');
  assert.deepEqual(bodies[2].body.response_format, { type: 'json_object' });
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
  assert.equal(bodies[1].enable_thinking, false);
});

test('chatJson 全部供应商失败时抛错且含各供应商原因', async () => {
  const fetchImpl = async () => failResponse(401, 'bad key');
  await assert.rejects(
    () => chatJson({ system: 's', user: 'u', providers: buildProviders(cfg), fetchImpl, logger: null }),
    (err) => /scnet/.test(err.message) && /hunyuan/.test(err.message) && /deepseek/.test(err.message) && /401/.test(err.message),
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
  const hunyuanOnly = buildProviders({ ...cfg, scnetKey: '' });
  await chatJson({ system: 's', user: 'u', providers: hunyuanOnly, fetchImpl, logger: null });
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  await chatJson({ system: 's', user: 'u', providers: buildProviders({ ...cfg, scnetKey: '', hunyuanThinking: 'enabled' }), fetchImpl, logger: null });
  assert.deepEqual(bodies[1].thinking, { type: 'enabled' });
});
