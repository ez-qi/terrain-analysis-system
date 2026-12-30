import { config } from '../config/index.js';

/**
 * 组装可用的大模型供应商列表（按优先级排序）：
 * - 默认顺序：SCNet（超算互联网 GLM-5.3-Flash）→ 腾讯云混元 → DeepSeek；
 * - 未配置某家 key 时自动跳过；
 * - 可通过 LLM_PROVIDER=scnet|hunyuan|deepseek 指定某个供应商排在最前。
 */
export function buildProviders(cfg = config) {
  const scnet = {
    name: 'scnet',
    url: `${cfg.scnetBaseUrl}/chat/completions`,
    key: cfg.scnetKey,
    model: cfg.scnetModel,
    // SCNet 的 GLM-5.3-Flash：关闭深度思考 + 推理强度 low（降低首字延迟）
    extraBody: {
      ...(cfg.scnetThinking === 'enabled' ? {} : { enable_thinking: false }),
      reasoning_effort: cfg.scnetReasoningEffort || 'low',
    },
    // 若网关因不兼容参数返回 400：先去掉 enable_thinking 仅保留 reasoning_effort，再退回不带额外参数（见 callProvider）
    relaxedExtras: [
      { reasoning_effort: cfg.scnetReasoningEffort || 'low' },
      {},
    ],
  };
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
  const list = [scnet, hunyuan, deepseek].filter((p) => Boolean(p.key));
  if (cfg.llmProvider === 'scnet' || cfg.llmProvider === 'hunyuan' || cfg.llmProvider === 'deepseek') {
    const pref = cfg.llmProvider;
    list.sort((a, b) => (a.name === pref ? -1 : b.name === pref ? 1 : 0));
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
  // 额外请求体依次尝试：先主参数（如 SCNet 的 enable_thinking=false + reasoning_effort=low），
  // 若网关以 400 拒绝不兼容字段，再逐级退化到 relaxedExtras（去掉 enable_thinking → 不带额外参数）
  const extras = [provider.extraBody || {}, ...(provider.relaxedExtras || [])];
  let result = null, lastErr = null;
  for (const extra of extras) {
    // 优先启用 JSON 模式
    try {
      result = await requestOnce(provider, {
        ...extra,
        model: provider.model,
        messages: baseMessages,
        response_format: { type: 'json_object' },
        stream: false,
      }, timeoutMs, fetchImpl);
      break;
    } catch (e) {
      if (e?.status !== 400) throw e;
      lastErr = e;
    }
    // 某些模型/供应商不支持 response_format 时，去掉该参数重试一次
    try {
      result = await requestOnce(provider, {
        ...extra,
        model: provider.model,
        messages: baseMessages,
        stream: false,
      }, timeoutMs, fetchImpl);
      break;
    } catch (e) {
      if (e?.status !== 400) throw e;
      lastErr = e;
    }
  }
  if (!result) throw lastErr || new Error('请求失败');
  const content = result?.choices?.[0]?.message?.content || '';
  return extractJson(content);
}

/**
 * 按优先级依次调用供应商，返回 { data, provider, model }。
 * 所有供应商均失败时抛出聚合错误。
 */
export async function chatJson({ system, user, providers = buildProviders(), logger = console, ...opts }) {
  if (!providers.length) {
    throw new Error('未配置大模型密钥：请在 .env 中设置 SCNET_API_KEY（超算互联网 GLM-5.3-Flash）、HUNYUAN_API_KEY（腾讯云混元）或 DEEPSEEK_API_KEY');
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