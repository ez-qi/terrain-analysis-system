import { Router } from 'express';
import { config } from '../config/index.js';

const router = Router();

/**
 * POST /api/proxy/ai
 * 代理 DeepSeek 地名解析和生态分析请求
 * Body: { prompt: string, type?: "geo" | "eco" }
 *   type="geo" (默认): 地名→经纬度解析
 *   type="eco"       : 生态灾害分析
 *   type="command"   : 自然语言指令 → 结构化模拟参数
 *   type="explain"   : 结构化模拟结果 → 讲解/问答（数字注入，禁止编造）
 */
router.post('/ai', async (req, res, next) => {
  try {
    const { prompt, type = 'geo' } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: '缺少 prompt 参数' });
    }

    const systemPrompts = {
      geo: `你是一个专业的地理空间智能体（GIS Agent）。
任务：根据用户输入的地点名，检索它真实的经度、纬度中心。
格式要求：必须返回符合 JSON 语法的格式，不带任何 markdown 标签或其它解释：
{
    "name": "地名（中文）",
    "lon": 经度（数字）,
    "lat": 纬度（数字）
}`,
      eco: `你是一个资深的地质与生态学专家系统。
任务：根据用户输入的山脉/地区名，分析该地的典型自然地学属性。
强制返回合法 JSON 格式，不输出任何多余字符：
{
    "climate": "简述所属气候带与降水特征",
    "soil": "该地常见的土壤类型(如黄壤、红壤等)",
    "vegTrend": "主要植被带类型及南北坡差异",
    "baseVegCoverage": 0.85
}`,
      command: `你是滑坡机理模拟系统的指令解析器。把用户的话翻译成模拟参数，只输出 JSON，不输出其它文字。
当前状态（增量修改时以此为基础，只改用户提到的字段）：见用户消息中的【当前状态】。
字段与范围：scenario ∈ {"residual":花岗岩残积土山坡,"loess":黄土陡坡,"gentle":缓坡丘陵}；beta 坡角20-45；rainRate 雨强mm/h 0-60；dur 降雨时长h 6-48；veg 植被覆盖% 0-100；drainage 是否排水工程 bool。
模糊表述映射：暴雨≈25，大雨≈15，中雨≈10，小雨≈8；一天=24h，两天=48h，三天按48h上限；没植被=0，植被拉满=100。
切换场景时 beta/veg 用该场景默认值（residual:32/60，loess:38/30，gentle:24/70），除非用户明确指定。
若用户是在提问而非下指令（如"为什么会滑"），输出 {"action":"answer","reply":"基于当前状态的简短回答"}，回答只能使用【当前状态】中的数字，不得编造。
下指令时输出：{"action":"simulate","scenario":"...","beta":数字,"rainRate":数字,"dur":数字,"veg":数字,"drainage":bool,"reply":"一句话确认你将模拟什么"}`,
      explain: `你是滑坡机理模拟系统的讲解员。用户消息中给出结构化模拟结果（JSON），请生成一段 120 字以内的中文讲解。
要求：只使用给定数字，禁止编造或推算新数字；讲清三点：发生了什么（何时失稳或未失稳）、为什么（降雨入渗→饱和度上升→孔隙水压力增大→抗剪强度下降）、什么措施有用（如结果含对比信息）。
只输出 JSON：{"reply":"讲解文字"}`
    };

    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.deepseekKey}`
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: systemPrompts[type] || systemPrompts.geo },
          { role: 'user', content: prompt }
        ],
        response_format: { type: 'json_object' }
      })
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`DeepSeek API 错误 (${response.status}): ${errorText}`);
    }

    const result = await response.json();
    const jsonText = result.choices?.[0]?.message?.content || '';
    const cleanText = jsonText.replace(/```json/g, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(cleanText);
    res.json(parsed);
  } catch (err) {
    next(err);
  }
});

export default router;
