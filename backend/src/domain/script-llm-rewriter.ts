import { orderStageForQuestion } from './order';
import { isQuestionCompatibleWithCategory, isProductCompatibleWithQuestions } from './product-consistency';
import {
  diversifyScriptQuestionSeq,
  isNearDuplicateQuestion,
  ScriptVariationContext,
  stripStaticTransitionPrefix,
} from './script-variation';
import { ScriptQuestion } from './types';

export interface LocalLlmConfig {
  url: string;
  model: string;
  timeoutMs?: number;
}

export interface ScriptLlmRewriteInput extends ScriptVariationContext {
  baseQuestions: ScriptQuestion[];
}

export interface ScriptLlmRewriteResult {
  questions: ScriptQuestion[];
  source: 'local-llm' | 'rule-fallback';
  model?: string;
  fallbackReason?: string;
}

const ROBOTIC_OR_META_RE = /关于[“"'].+[”"']|还有哪些需要注意|可以再帮我确认一下吗|JSON|改写|买家背景|原始问题|提示词|模拟接待|第\s*\d+\s*轮/iu;
const STYLE_DESC: Record<string, string> = {
  friendly: '友善自然、礼貌口语',
  direct: '干脆直接、重点明确',
  hesitant: '谨慎纠结、怕踩雷想问细',
  impatient: '赶时间、简短急切',
  silent: '极简少话、直奔主题',
  bargain: '注重性价比与实用细节',
  skeptic: '严谨核实、怕夸大宣传',
  newbie: '不太懂挑选、希望客服指导',
};

const TOPIC_ANCHORS: Array<{ pattern: RegExp; keep: RegExp }> = [
  { pattern: /色差|颜色|显白|肤色/u, keep: /色差|颜色|显白|肤色|浅色|深色|实拍|买家秀|褪色/u },
  { pattern: /买家秀|实拍|视频/u, keep: /买家秀|实拍|照片|图片|视频|颜色|细节/u },
  { pattern: /尺码|码数|身高|体重|偏大|偏小|版型|显瘦|遮胯|小个子|高个子/u, keep: /尺码|码|身高|体重|偏大|偏小|版型|显瘦|腰|臀|肩|长度|换码/u },
  { pattern: /机洗|手洗|干洗|洗涤|洗护|缩水|掉色|起球|变形/u, keep: /机洗|手洗|干洗|洗|缩水|掉色|褪色|起球|变形|晾晒|打理/u },
  { pattern: /面料|材质|成分|含棉|透气|闷|亲肤|扎|透光|透肉|走光/u, keep: /面料|材质|成分|棉|透气|闷|亲肤|扎|透|走光|内衬|舒适/u },
  { pattern: /包边|锁边|走线|工艺|内衬|做工|瑕疵|开线/u, keep: /包边|锁边|走线|工艺|内衬|做工|线头|瑕疵|耐穿|质量/u },
  { pattern: /发货|出库|物流|快递|多久到|包邮/u, keep: /发货|出库|物流|快递|多久|几天|包邮|地址/u },
  { pattern: /退货|换货|换码|退换|退款|运费险|售后|破损|少件|补发|赔偿/u, keep: /退|换|运费|售后|破损|少件|补发|处理|核实|补偿/u },
  { pattern: /优惠|折扣|满减|价保|券|到手价|赠品|发票|会员/u, keep: /优惠|折扣|满减|价保|补差|券|价|赠品|发票|会员/u },
];

/** 解析小模型可能返回的标准 JSON 或带 Markdown 代码块包裹的 JSON。 */
function extractJsonObject(raw: string): any {
  const trimmed = String(raw || '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/iu);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('模型输出不是合法 JSON');
  }
}

function cleanSingleQuestion(raw: string, roundIndex: number): string {
  let text = String(raw || '')
    .trim()
    .replace(/^(?:第?\s*\d+\s*轮[：:.\s]*|\d+\s*[.、)）]\s*|[-*•]\s*)/u, '')
    .replace(/^[“"'「『]+|[”"'」』]+$/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (roundIndex > 0) {
    text = stripStaticTransitionPrefix(text);
  }
  return text;
}

/**
 * 严格质检本地小模型改写出的多轮问句：
 * 1. 无重复提问、无机械兜底句、无提示词泄漏；
 * 2. 第 1 轮不带“另外”，第 2~N 轮无静态机械转场词（不影响模拟过程上下文回复）；
 * 3. 100% 符合商品品类一致性且未跑题。
 */
export function validateLlmRewrittenQuestions(
  rawCandidates: unknown,
  sourceQuestions: string[],
  productCategory?: string | null,
): { ok: true; questions: string[] } | { ok: false; reason: string } {
  if (!Array.isArray(rawCandidates) || !rawCandidates.length) {
    return { ok: false, reason: '模型未返回 questions 数组' };
  }

  const targetCount = sourceQuestions.length;
  const minCount = Math.min(2, targetCount);
  const maxCount = Math.max(targetCount, 3) + 1;
  const cleaned = rawCandidates
    .map((item, idx) => cleanSingleQuestion(typeof item === 'string' ? item : '', idx))
    .filter(Boolean);

  if (cleaned.length < minCount || cleaned.length > maxCount) {
    return { ok: false, reason: `改写轮数异常（期望 ${minCount}~${maxCount} 轮，实际 ${cleaned.length} 轮）` };
  }

  for (let i = 0; i < cleaned.length; i += 1) {
    const q = cleaned[i];
    if (q.length < 6 || q.length > 68 || !/[\u4e00-\u9fa5]/u.test(q)) {
      return { ok: false, reason: `第 ${i + 1} 轮字数或语言不符合要求` };
    }
    if (ROBOTIC_OR_META_RE.test(q)) {
      return { ok: false, reason: `第 ${i + 1} 轮含机械兜底或提示词泄漏` };
    }
    if (i === 0 && q.includes('另外')) {
      return { ok: false, reason: '第 1 轮不能包含「另外」' };
    }
    if (productCategory && !isQuestionCompatibleWithCategory(q, productCategory)) {
      return { ok: false, reason: `第 ${i + 1} 轮与商品类目「${productCategory}」不一致` };
    }
    for (let j = 0; j < i; j += 1) {
      if (isNearDuplicateQuestion(cleaned[j], q)) {
        return { ok: false, reason: `第 ${j + 1} 轮与第 ${i + 1} 轮语义重复` };
      }
    }
  }

  if (productCategory && !isProductCompatibleWithQuestions(productCategory, cleaned)) {
    return { ok: false, reason: `整体剧本与商品类目「${productCategory}」不兼容` };
  }

  // 主题锚点检查：确保小模型没有跑偏到完全无关的主题
  const srcJoined = sourceQuestions.join(' ');
  const outJoined = cleaned.join(' ');
  const matchedAnchors = TOPIC_ANCHORS.filter((a) => a.pattern.test(srcJoined));
  if (matchedAnchors.length > 0 && !matchedAnchors.some((a) => a.keep.test(outJoined))) {
    return { ok: false, reason: '改写结果偏离原始咨询主题' };
  }

  return { ok: true, questions: cleaned };
}

/**
 * 调用服务器本地小模型（Ollama semantic-judge）以「买家咨询背景为基调」改写问题剧本。
 * - 自动兼容 Ollama 原生 `/api/chat`（对 qwen3 关闭 thinking 保证 2~4 秒出结果）及 OpenAI `/v1/chat/completions`；
 * - 任何超时、异常或质检不通过时，无缝降级为去重递进规则引擎，绝不阻断生成且绝不影响模拟接待上下文动态回复。
 */
export async function rewriteScriptWithLocalModel(
  input: ScriptLlmRewriteInput,
  config?: LocalLlmConfig | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ScriptLlmRewriteResult> {
  // 先用升级后的去重递进规则引擎构建干净基线（也作为失败时的即时兜底）
  const fallbackSeq = diversifyScriptQuestionSeq(input.baseQuestions, input);
  if (!config?.url || !config?.model || !fallbackSeq.length) {
    return { questions: fallbackSeq, source: 'rule-fallback', fallbackReason: '未配置本地小模型' };
  }

  // 送给小模型的源问题直接取去重后的清晰轮次，防止重复问题误导小模型继续复读
  const seedQuestions = fallbackSeq.map((q) => q.question);
  const stageLabel = input.stage === 'aftersale' ? '售后处理' : '售前咨询';
  const styleText = STYLE_DESC[String(input.styleCode || 'friendly')] || '自然口语';
  const bgShort = String(input.bgName || '常规买家').trim();
  const bgDesc = String(input.bgDescription || '').trim();
  const productHint = input.productTitle ? `商品：${input.productTitle}` : (input.productCategory ? `品类：${input.productCategory}` : '');

  const isOllamaNativeChat = /\/api\/chat\/?$/iu.test(config.url);
  const isQwen3 = /^(?:qwen3(?::|$))/iu.test(config.model);

  const systemPrompt = (appendNoThink: boolean) =>
    '你是电商女装模拟买家剧本改写助手。请以给定的买家背景为出发点，把待改写问题整理成符合真人网购思维逻辑的多轮提问。' +
    '硬性规则：' +
    '1) 每轮只问一个清晰重点，按「核心顾虑→细节确认/实拍参考→售后或选买决策」自然递进，严禁任意两轮反复问同一个意思；' +
    '2) 严禁出现“关于‘xxx’，还有哪些需要注意的呢”这类机械句；' +
    '3) 第1轮自然融入买家背景出发点，禁止出现“另外”；第2轮起直接发问，不要堆砌“顺便问下、还有、对了、另外”等机械转场词；' +
    '4) 严禁编造商品未提供的面料成分、具体价格或活动规则；' +
    '5) 每句10~40字，口语自然，保留原咨询主题，输出轮数与待改写问题条数一致。' +
    '只输出JSON：{"questions":["第1轮","第2轮",...]}' +
    (appendNoThink ? ' /no_think' : '');

  const userPayload = JSON.stringify({
    阶段: stageLabel,
    买家背景: bgShort,
    ...(bgDesc ? { 背景诉求: bgDesc } : {}),
    沟通风格: styleText,
    ...(productHint ? { 咨询商品: productHint } : {}),
    待改写问题: seedQuestions,
  });

  const timeoutMs = config.timeoutMs ?? 12000;
  const seed = Number.isFinite(Number(input.seed)) ? Math.abs(Math.floor(Number(input.seed))) % 2147483647 : 42;

  const invoke = async (useNative: boolean): Promise<{ ok: true; questions: string[] } | { ok: false; reason: string }> => {
    const targetUrl = useNative
      ? config.url
      : config.url.replace(/\/api\/chat\/?$/iu, '/v1/chat/completions');
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(
        useNative
          ? {
            model: config.model,
            stream: false,
            ...(isQwen3 ? { think: false } : {}),
            keep_alive: '24h',
            format: 'json',
            options: {
              temperature: 0.45,
              top_p: 0.9,
              seed,
              num_predict: 384,
              num_ctx: 1536,
            },
            messages: [
              { role: 'system', content: systemPrompt(false) },
              { role: 'user', content: userPayload },
            ],
          }
          : {
            model: config.model,
            temperature: 0.45,
            top_p: 0.9,
            seed,
            max_tokens: 384,
            ...(isQwen3 ? { reasoning_effort: 'none' } : {}),
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt(isQwen3) },
              { role: 'user', content: userPayload },
            ],
          },
      ),
    });
    if (!response.ok) throw new Error(`本地模型接口 HTTP ${response.status}`);
    const body = (await response.json()) as any;
    const content = body?.choices?.[0]?.message?.content ?? body?.message?.content;
    if (typeof content !== 'string' || !content.trim()) return { ok: false, reason: '本地模型返回为空' };
    let parsed: any;
    try {
      parsed = extractJsonObject(content);
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
    return validateLlmRewrittenQuestions(parsed?.questions, seedQuestions, input.productCategory);
  };

  try {
    let outcome: { ok: true; questions: string[] } | { ok: false; reason: string };
    if (isOllamaNativeChat) {
      try {
        outcome = await invoke(true);
      } catch {
        outcome = await invoke(false);
      }
    } else {
      outcome = await invoke(false);
    }
    if (outcome.ok === false) {
      return {
        questions: fallbackSeq,
        source: 'rule-fallback',
        model: config.model,
        fallbackReason: outcome.reason,
      };
    }
    const rewrittenTexts = outcome.questions;

    const stage: 'presale' | 'aftersale' = input.stage === 'aftersale' ? 'aftersale' : 'presale';
    // 保持原始轮次结构干净：不注入 semanticGoals / triggerConditions，确保模拟接待上下文动态追问 100% 正常工作
    const mapped: ScriptQuestion[] = rewrittenTexts.map((qText, idx) => {
      const template = fallbackSeq[idx] || fallbackSeq[fallbackSeq.length - 1];
      const nextItem: ScriptQuestion = {
        seq: idx + 1,
        question: qText,
        keyPoints: Array.isArray(template?.keyPoints) && template.keyPoints.length ? template.keyPoints : ['有效回应'],
        sourceType: 'core',
        needTransfer: !!template?.needTransfer,
        stage: template?.stage || stage,
      };
      return { ...nextItem, orderStage: orderStageForQuestion(nextItem) };
    });

    return {
      questions: mapped,
      source: 'local-llm',
      model: config.model,
    };
  } catch (err) {
    return {
      questions: fallbackSeq,
      source: 'rule-fallback',
      model: config.model,
      fallbackReason: (err as Error)?.message || '本地模型调用失败，已自动切换规则改写',
    };
  }
}
