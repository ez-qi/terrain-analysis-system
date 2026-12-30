import dotenv from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '../../..'); // server/ → project root

dotenv.config({ path: resolve(root, '.env') });

const trimSlash = (url) => String(url || '').replace(/\/+$/, '');

export const config = {
  root,
  // 第一主供应商：超算互联网 SCNet（OpenAI 兼容接口）GLM-5.3-Flash
  scnetKey: process.env.SCNET_API_KEY || '',
  scnetBaseUrl: trimSlash(process.env.SCNET_BASE_URL || 'https://api.scnet.cn/api/llm/v1'),
  scnetModel: process.env.SCNET_MODEL || 'GLM-5.3-Flash',
  // 深度思考关闭（enable_thinking=false）；需要时设 enabled；推理强度默认 low（low / high / max）
  scnetThinking: (process.env.SCNET_THINKING || 'disabled').toLowerCase(),
  scnetReasoningEffort: (process.env.SCNET_REASONING_EFFORT || 'low').toLowerCase(),
  // 第二供应商：腾讯云 TokenHub 混元（OpenAI 兼容接口）
  hunyuanKey: process.env.HUNYUAN_API_KEY || process.env.TOKENHUB_API_KEY || '',
  hunyuanBaseUrl: trimSlash(process.env.HUNYUAN_BASE_URL || 'https://tokenhub.tencentmaas.com/v1'),
  hunyuanModel: process.env.HUNYUAN_MODEL || 'hy4-flash',
  // hy4-flash 默认开启深度思考（会多花几秒生成 reasoning_tokens），演示场景默认关闭；需要时设 enabled
  hunyuanThinking: (process.env.HUNYUAN_THINKING || 'disabled').toLowerCase(),
  // 兜底供应商：DeepSeek
  deepseekKey: process.env.DEEPSEEK_API_KEY || '',
  deepseekBaseUrl: trimSlash(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'),
  deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  // 主供应商：scnet（默认）→ hunyuan → deepseek，前一个失败自动尝试下一个；可用 LLM_PROVIDER 指定优先者
  llmProvider: (process.env.LLM_PROVIDER || 'scnet').toLowerCase(),
  llmTimeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || '25000', 10),
  tdtTk: process.env.TDT_TK || '',
  port: parseInt(process.env.PORT || '3001'),
  demDataDir: resolve(root, 'server/data/dem'),
  tileCacheDir: resolve(root, 'server/cache/tiles'),
};