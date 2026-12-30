import { config } from '../config/index.js';

/**
 * 组装可用的大模型供应商列表（按优先级排序）：
 * - 默认混元（TokenHub，OpenAI 兼容接口）在前，DeepSeek 作为兜底；
 * - 未配置某家 key 时自动跳过；
 * - 可通过 LLM_PROVIDER=deepseek 调换优先级。
 */
export function buildProviders(cfg = config) {
  const hunyuan = {
    name: 'hunyuan',
    url: `${cfg.hunyuanBaseUrl}/chat/completions`,
    key: cfg.hunyuanKey,
    model: cfg.hunyuanModel,
    // 混元 hy4-flash 默认开启深度思考，速度慢；演示场景默认关闭（HUNYUAN_THINKING=enabled 可开回）
    extraBody: cfg.hunyuanThinking === 'enabled'
      ? { thinking: { type: 'enabled' } }
      : { thinking: { type: 'disabled' } },
  };
  const deepseek = {
    name: 'deepseek',
    url: `${cfg.deepseekBaseUrl}/chat/completions`,
    key: cfg.deepseekKey,
    model: cfg.deepseekModel,
  };
  const list = [hunyuan, deepseek].filter((p) => Boolean(p.key));
  if (cfg.llmProvider === 'deepseek') {
    list.sort((a, b) => (a.name === 'deepseek' ? -1 : b.name === 'deepseek' ? 1 : 0));
  }
  return list;
}

/** 去掉 markdown 代码围栏并解析 JSON 对象 */
export function extractJson(text) {
  const raw = String(text || '').trim();
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    // 容错：截取第一个 { 到最后一个 } 之间的内容
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('模型返回内容不是合法 JSON');
  }
}

async function requestOnce(provider, body, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(provider.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.key}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      const err = new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
      err.status = response.status;
      err.body = text;
      throw err;
    }
    return JSON.parse(text);
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(`请求超时（${timeoutMs}ms）`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function callProvider(provider, system, user, { timeoutMs = config.llmTimeoutMs, fetchImpl = fetch } = {}) {
  const baseMessages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  const extra = provider.extraBody || {};
  let result;
  try {
    // 优先启用 JSON 模式
    result = await requestOnce(provider, {
      ...extra,
      model: provider.model,
      messages: baseMessages,
      response_format: { type: 'json_object' },
      stream: false,
    }, timeoutMs, fetchImpl);
  } catch (e) {
    // 某些模型/供应商不支持 response_format 时，去掉该参数重试一次
    if (e?.status === 400) {
      result = await requestOnce(provider, {
        ...extra,
        model: provider.model,
        messages: baseMessages,
        stream: false,
      }, timeoutMs, fetchImpl);
    } else {
      throw e;
    }
  }
  const content = result?.choices?.[0]?.message?.content || '';
  return extractJson(content);
}

/**
 * 按优先级依次调用供应商，返回 { data, provider, model }。
 * 所有供应商均失败时抛出聚合错误。
 */
export async function chatJson({ system, user, providers = buildProviders(), logger = console, ...opts }) {
  if (!providers.length) {
    throw new Error('未配置大模型密钥：请在 .env 中设置 HUNYUAN_API_KEY（腾讯云 TokenHub 混元）或 DEEPSEEK_API_KEY');
  }
  const failures = [];
  for (const provider of providers) {
    try {
      const data = await callProvider(provider, system, user, opts);
      return { data, provider: provider.name, model: provider.model };
    } catch (e) {
      failures.push(`${provider.name}: ${e.message}`);
      logger?.warn?.(`[llm] ${provider.name} 调用失败，尝试下一供应商：${e.message}`);
    }
  }
  throw new Error(`大模型调用失败（已尝试 ${providers.map((p) => p.name).join(' → ')}）：${failures.join('；')}`);
}