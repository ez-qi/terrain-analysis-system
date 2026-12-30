import dotenv from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '../../..'); // server/ → project root

dotenv.config({ path: resolve(root, '.env') });

const trimSlash = (url) => String(url || '').replace(/\/+$/, '');

export const config = {
  root,
  // 默认大模型：腾讯云 TokenHub 混元（OpenAI 兼容接口），DeepSeek 作为可选兜底
  hunyuanKey: process.env.HUNYUAN_API_KEY || process.env.TOKENHUB_API_KEY || '',
  hunyuanBaseUrl: trimSlash(process.env.HUNYUAN_BASE_URL || 'https://tokenhub.tencentmaas.com/v1'),
  hunyuanModel: process.env.HUNYUAN_MODEL || 'hy4-flash',
  // hy4-flash 默认开启深度思考（会多花几秒生成 reasoning_tokens），演示场景默认关闭；需要时设 enabled
  hunyuanThinking: (process.env.HUNYUAN_THINKING || 'disabled').toLowerCase(),
  deepseekKey: process.env.DEEPSEEK_API_KEY || '',
  deepseekBaseUrl: trimSlash(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'),
  deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  // 主供应商：hunyuan（默认）或 deepseek；主供应商失败会自动尝试另一个
  llmProvider: (process.env.LLM_PROVIDER || 'hunyuan').toLowerCase(),
  llmTimeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || '25000', 10),
  tdtTk: process.env.TDT_TK || '',
  port: parseInt(process.env.PORT || '3001'),
  demDataDir: resolve(root, 'server/data/dem'),
  tileCacheDir: resolve(root, 'server/cache/tiles'),
};