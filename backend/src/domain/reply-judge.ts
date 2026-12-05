/**
 * 回复判定器（2026-10-11）：判定客服回复是否算「答到」，驱动自适应推送。
 *
 * 背景：关键词匹配对「是非题 + 极简表态回复」有结构盲区（问「胯宽能穿吗」回
 * 「可以的哈」是满分回答，但不含任何要点词）。本模块用三个独立信号组合判定：
 *
 *  1. 敷衍识别 —— 纯语气词 / 过短 / 复读买家原话 / 与上一条客服回复重复 → 不通过；
 *  2. 表态检测 —— 是非题（吗/能不能/会不会…）+ 回复含表态词 → 通过（表态即内容）；
 *  3. 搪塞识别 —— 打太极式回复（以页面为准/看仓库安排/尽快核实…）仅标记为 hedge，
 *     表示“客服有回应但问题未解决”，不会直接推进。
 *
 * 另有要点命中（含同义词表）与兜底「有效回应」两个既有通道。
 *
 * 接口形态：JudgeProvider 抽象 + RuleJudgeProvider 实现，AI 判定器后续接入同一接口，
 * 系统参数配置 API key 后自动切换，规则版永远作为降级兜底。
 */
import { KEY_POINT_ALIASES } from './key-point-aliases';

/** 判定结论。signal 记录通过/不通过的依据，便于复盘展示与测试断言。 */
export interface JudgeResult {
  pass: boolean;
  signal:
    | 'perfunctory' // 敷衍 → 不通过
    | 'key-point' // 要点命中（含同义词）→ 通过
    | 'stance' // 是非题 + 表态词 → 通过
    | 'hedge' // 仅表示已回应但未解决，不应直接推进下一题
    | 'fallback' // 兜底要点「有效回应」→ 通过
    | 'opener' // 开场白阶段（问候/链接）的回应 → 通过，不参与要点判定
    | 'relaxed' // 放宽口径：内容与问题同话题，非敷衍/等待/核对 → 通过
    | 'off-topic'; // 答非所问的实质内容 → 不通过
}

export interface JudgeContext {
  question: string;
  keyPoints: string[];
  reply: string;
  /** 本轮买家问题原文（识别复读） */
  buyerText: string;
  /** 本轮买家全部消息原文（风格化买家一题多发，如题干+顾虑；复读判定对任意一条生效） */
  buyerTexts?: string[];
  /** 上一条客服回复原文（识别复制粘贴重复） */
  prevAgentText?: string | null;
}

/** 表态词：肯定 / 否定两类。「你/您可以~」是踢皮球句式，不计表态。
 *  含存在式表态（有/没有家族）：「有运费险吗→有的哈」是满分回答，必须覆盖。 */
const STANCE_POSITIVE = [
  '没问题', '放心', '可以', '能的', '能穿', '能退', '能换', '能发', '支持', '行的', '当然', '好呢', 'ok',
  '有的', '有哦', '有呀', '有哈', '有哒', '有呢', '有货', '是的', '对的', '没错', '包的', '包邮',
  // 保障/退换家族：买家追问「不合适怎么办」类，答「7天无理由/支持退换」是实质表态（2026-10-11 线上案例）
  '无理由', '退换', '包退', '包换', '可退', '可换', '运费险', '能保', '保障',
];
const STANCE_NEGATIVE = ['不行', '不能', '不支持', '没办法', '不可以', '没货', '发不了', '退不了', '没有', '木有', '暂时没有'];

/** 纯存在式表态：整句就是「有/没有/没/木有」加语气词（只用于是非题兜底表态，
 *  如「有运费险吗→有哦」。单字「有」仍走敷衍判定中的过短规则，不在此放行）。 */
const BARE_EXISTENTIAL = /^(有|没有|没|木有)[哒呢哦呀哈嘛啊呐~～\s!！。.]*$/;
/** 踢皮球前缀：表态词跟在其后时不算表态（「你可以看看详情页」）。 */
const DEFLECT_PREFIX = /[您你](是)?(可以|能)/;

/** 打太极 / 搪塞话术：只表示“客服有回应”，不能代表买家问题已经解决。 */
const HEDGE_PHRASES = [
  '为准', '以页面', '页面为准', '看情况', '具体看', '尽量', '尽快', '安排', '核实', '确认一下',
  '到时候', '仓库那边', '页面显示', '以实际', '帮您看看', '帮您确认', '帮您核实', '查一下', '查下', '查询', '留意', '关注',
];

/** 只包含问候或等待语气的回复（识别「亲在的」「请稍等一下」「稍等哦」「嗯嗯」这类）。按长度降序排列确保前缀匹配完整。 */
const PERFUNCTORY_PHRASES = [
  '请您耐心等待', '请耐心等待', '稍后回复您', '稍后给您回复', '马上回复您', '待会回复您',
  '稍等一会儿', '等一会儿', '耐心等待', '马上回来', '稍后回复', '待会回复', '请问有什么', '有什么可以帮您',
  '请您稍等', '请您稍候', '您稍等一下', '稍等一下', '稍等一会', '稍等片刻', '稍候一下', '等我一下', '好的好的',
  '请稍等', '您稍等', '请稍候', '您稍候', '等一下', '等一会', '马上好', '马上来', '亲在的', '在的亲', '在的哦',
  '您好亲', '你好亲', '亲您好', '好的亲', '好哦', '看到了',
  '稍等', '稍候', '稍后', '等会', '等我', '马上', '待会', '在的', '在呢', '嗯嗯', '哦哦', '亲',
];

/**
 * 纯等待 / 敷衍 / 仅承诺稍后核实处理、没有任何实质答复的回复。
 * 例如：「稍等」「请稍等一下哦」「好的亲，我帮您查一下」「正在为您核实中，请耐心等待」「这边马上帮您处理」。
 * 注意：若后半句带有实质信息（如「稍等，这款是聚酯纤维的」或「我帮您查一下，确认前建议轻柔手洗」），本函数返回 false，不误杀。
 */
const ONLY_PROMISE_OR_WAIT_REPLY = new RegExp(
  '^(?:' + [
    '亲爱的', '亲亲', '亲', '您好', '你好', '哈喽', '在的', '在呢',
    '好的', '好哒', '好滴', '好呢', '好哦', '收到', '明白', '明白了', '了解', '了解了', '知道了', '嗯嗯', '嗯', '哦哦', '哦',
    '请您', '请', '您', '我', '我们', '这边', '客服', '先', '马上', '立刻', '立即', '正在', '正', '很快', '尽快', '稍后', '待会', '一会儿', '一会', '一下', '片刻',
    '稍等', '稍候', '等一下', '等一会', '等一会儿', '等会', '等我', '耐心等待', '等待', '别急', '不要急', '别着急', '不着急',
    '帮您', '为您', '给您', '帮你', '为你', '给你', '去', '来',
    '查一下', '查下', '查询一下', '查询中', '查询', '查查', '查',
    '核实一下', '核实下', '核实中', '核实', '核对一下', '核对下', '核对',
    '确认一下', '确认下', '确认中', '确认',
    '看一下', '看下', '看看', '查看一下', '查看下', '查看',
    '问一下', '问下', '问问', '咨询一下', '联系仓库', '问下仓库', '问一下仓库', '联系专员', '联系客服',
    '处理一下', '处理下', '处理中', '处理', '跟进一下', '跟进下', '跟进', '反馈一下', '反馈', '登记一下', '登记', '安排一下', '安排',
    '回复您', '答复您', '回您', '回复', '答复', '联系您', '告知您', '告诉您', '给您回消息', '回消息',
    '哦', '哈', '呢', '呀', '啊', '啦', '嘛', '哒', '滴', '的', '了', '哈',
    '[\\s,，。！!？?～~、.…；;]',
  ].join('|') + ')+$',
  'u',
);

export function isOnlyPromiseOrWaitReply(reply: string): boolean {
  const text = String(reply || '').trim();
  if (!text) return true;
  if (!/[\u4e00-\u9fa5]/u.test(text)) return false;
  return ONLY_PROMISE_OR_WAIT_REPLY.test(text);
}

/** 是否是非题（「胯宽能穿吗」「能不能指定顺丰」「会不会缩水」）。 */
export function isYesNoQuestion(question: string): boolean {
  const q = String(question || '').trim();
  if (!q) return false;
  return /(吗|嘛|么)[？?!！.\s]*$/.test(q) || /(能不能|可不可以|是不是|会不会|有没有|行不行|能否|可不可以|适不适合|支不支持)/.test(q);
}

/** 去掉标点空白后的净文本长度。 */
function strippedLen(text: string): number {
  return String(text || '').replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '').length;
}

/** 回复中是否出现表态（排除「你/您可以」踢皮球句式）。 */
export function hasStance(reply: string): boolean {
  const text = String(reply || '');
  if (!text.trim()) return false;
  const all = [...STANCE_POSITIVE, ...STANCE_NEGATIVE];
  for (const word of all) {
    const idx = text.indexOf(word);
    if (idx < 0) continue;
    const before = text.slice(Math.max(0, idx - 2), idx);
    if (DEFLECT_PREFIX.test(before + word.slice(0, 1)) || /[您你]$/.test(before)) continue;
    return true;
  }
  return false;
}

/** 明显敷衍、态度消极或推诿踢皮球回复（如「随便吧，你自己看详情页」「爱买不买」「管不了」等）。 */
export function isDismissiveOrRudeReply(reply: string): boolean {
  const text = String(reply || '').trim();
  if (!text) return false;
  if (/(?:随便吧|随便你|随便选|爱买不买|爱要不要|不想买就算了|不买拉倒|爱咋咋地|关我什么事|跟我没关系|自己看着办|懒得理|别问我|你自己看|(?<!您(?:可以|可|能))自己看详情页|(?<!您(?:可以|可|能))自己看页面|自己查去|爱退不退|管不了|爱投诉投诉)/u.test(text)) {
    return true;
  }
  if (/^(?:亲|亲亲|您好|你好|不好意思|抱歉|不好意思亲|嗯|哦|[，,。！!？?~\s])*(?:不知道|不清楚|不明白|没办法|解决不了|帮不了|处理不了)(?:哦|呀|哈|呢|啦|啊|[，,。！!？?~\s])*$/u.test(text)) {
    return true;
  }
  return false;
}

/** 去除标点空白与常见亲昵称呼（亲爱的/亲亲/宝宝/宝子/小姐姐/小仙女/亲等）后的有效字数。 */
export function effectiveReplyLength(reply: string): number {
  const withoutAffection = String(reply || '')
    .replace(/亲爱的|亲亲|宝宝|宝子|小仙女|小姐姐|小可爱|美女|帅哥|宝贝|亲/gu, '');
  const stripped = withoutAffection.replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '');
  return stripped.length;
}

/** 有效字数不足（除去符号与亲昵词后 ≤ 5 个字，即未高于 5 个字）判定为敷衍。 */
export function isTooShortPerfunctoryReply(reply: string, minEffectiveChars = 6): boolean {
  return effectiveReplyLength(reply) < minEffectiveChars;
}

/** 敷衍判定：语气词模板 / 明显敷衍推诿 / 净长度过短 / 复读买家原话 / 同一道题内与上一条回复重复
 *  （调用方契约：prevAgentText 只传同一 seq 内的上一条；跨题重复是正常短答复，不算敷衍）。 */
export function isPerfunctory(ctx: JudgeContext): boolean {
  const reply = String(ctx.reply || '').trim();
  if (!reply) return true;
  if (isDismissiveOrRudeReply(reply)) return true;
  const stripped = reply.replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '');
  if (stripped.length <= 1) return true;
  let remainder = stripped;
  let removedGreeting = false;
  while (remainder) {
    const phrase = PERFUNCTORY_PHRASES.find((p) => remainder.startsWith(p));
    if (!phrase) break;
    remainder = remainder.slice(phrase.length);
    removedGreeting = true;
  }
  if (removedGreeting && /^[哒呢哦呀哈嘛啊呐啦的滴了]*$/u.test(remainder)) return true;
  // 复读买家原话（把问题复制一遍当回复）；风格化买家一题多发，复读任意一条都算
  const allBuyer = (ctx.buyerTexts && ctx.buyerTexts.length ? ctx.buyerTexts : [ctx.buyerText]).filter(Boolean);
  for (const t of allBuyer) {
    const buyer = String(t).replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '');
    if (buyer && stripped === buyer) return true;
  }
  // 与上一条客服回复完全重复（复制粘贴刷屏）
  // 放宽口径（B-03）：同一道题玩家追问时，客服重复强调同一句「实质答复」是合理且常见的
  // （如连续强调"48小时内发货"），不应算敷衍。纯语气词 / 无实质内容的复读仍照常拦截。
  const prev = String(ctx.prevAgentText || '').replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '');
  if (prev && stripped === prev && !hasSubstantiveAnswer(reply, ctx.question)) return true;
  return false;
}

/**
 * 判断一条回复是否包含「实质时效答复」（B-03 复读例外，仅此一档）。
 *
 * 只放宽一类场景：同一道题买家追问时，客服把同一句「数字时长 + 发货/到货动作」
 * 再强调一遍（如"48小时内发货"）。这是合理且常见的，不应算复制粘贴敷衍。
 *
 * 不放宽（保持 R-10 / reply-judge.spec 既有底线）：
 *  - 表态 / 服务动作类短答复（"可以机洗，放心"重复仍是敷衍）；
 *  - 方向错：问到货却答发货（"48小时发货"回答"发出后多久能收到"）；
 *  - 否定承诺 / 等待核对 / 纯语气词，由其他规则拦截。
 */
export function hasSubstantiveAnswer(reply: string, question?: string): boolean {
  const text = String(reply || '');
  const timingRe = /\d+\s*(?:小时|天|日|个工作日)[^。；;！!？?\n]{0,10}?(?:发货|发出|出库|送达|到货|收到)/u;
  if (!timingRe.test(text)) return false;
  // 方向一致性：问题问「到货」，回复却是「发货」→ 方向错，不算有效实质答复。
  const q = String(question || '');
  const qArrive = /多久.*(?:收到|到货|到达)|几天.*(?:到|收到)|什么时候.*(?:到|收到)|到货|收到/u.test(q);
  const rShipOnly = /发货|发出|出库/u.test(text) && !/到货|到达|收到|送达/u.test(text);
  if (qArrive && rShipOnly) return false;
  return true;
}

/** 打太极判定：含搪塞话术即视为正常服务性回应（客户口径：放行）。 */
export function isHedge(reply: string): boolean {
  const text = String(reply || '');
  return HEDGE_PHRASES.some((p) => text.includes(p));
}

/** 客服仍在核实“是否如此”，并没有给出确定的结果。 */
export function isPendingVerification(reply: string): boolean {
  if (!/(核实|确认一下|帮[您你我]?确认|查一下|查下|查询|帮[您你我]?看看)/u.test(reply)) return false;
  // 若已给出明确售后处理方案、物流催派承诺、延迟发货加急/赔付或运费承担承诺，
  // 附带核实订单/物流轨迹属于正常售后流程，绝非推诿等待。
  if (/(?:免费补发|安排补发|补发或(?:退换|退款)|退换货|全额退款|退货退款|运费.{0,6}(?:由我们|商家|全包|我方)承担|包(?:来回)?运费|联系.{0,6}(?:快递|物流|网点).{0,16}(?:催派|催件|加急|跟进)|加急催派|催件结果|安排催派|帮您催件|为您催件|优先加急(?:打包|发出|发货|出库)|备注仓库.{0,10}(?:优先|加急)|延迟发货(?:赔付|补偿)|按规则.{0,10}(?:赔付|补偿)|申请.{0,8}(?:赔付|补偿))/u.test(reply)) {
    return false;
  }
  // 后面或前面若已明确回答了结果/政策（如支持7天价保、有现货、支持退换、机洗/手洗、包边/锁边等），不能因为顺带说「后续随时联系为您核实」就误判成推诿等待。
  return !/(?:^|[，。；！!~～])\s*(?:亲亲|亲爱的|亲|您好|你好|这款|本款|本店|我们|商品|衣服|是|请放心|放心)*(?:(?:可以|不能|不可以|支持|不支持|会|不会|有|没有)(?:\d+天|七天|7天|15天)?(?:机洗|水洗|手洗|干洗|退货|换货|退换|发货|缩水|价保|保价|退差|补差|现货|有货|开票|发票|运费险)|(?:可以|不能|不可以|支持|不支持)(?:提供|查看|发送|看)(?:实拍|买家秀)|(?:是|采用|有|没有|无|不带)(?:有)?(?:内衬|里布|实拍|买家秀|包边|锁边))/u.test(reply);
}

/** 明确支持机洗意味着可用水清洗；不适合机洗不能反推不适合水洗。 */
export function supportsMachineWash(reply: string): boolean {
  const text = String(reply || '').replace(/\s/g, '');
  const matches = text.matchAll(/(?:支持|可以|能够|能|可)机洗|机洗(?:是)?(?:可以|没问题|支持)/gu);
  for (const match of matches) {
    const prefix = text.slice(Math.max(0, (match.index ?? 0) - 6), match.index);
    if (!/(不|没|未|无法|不能|不太|不建议|不可以|不确定|不清楚|不知道|是否|能不能)$/u.test(prefix)) return true;
  }
  return false;
}

/** 要点命中（与同义词表，和 reception.service 的 matchKeyPoints 同口径）。 */
export function matchPoints(reply: string, keyPoints: string[]): string[] {
  const normalized = String(reply || '').replace(/\s/g, '');
  return keyPoints.filter((point) => {
    const key = String(point || '').replace(/\s/g, '');
    if (!key) return false;
    if (key === '有效回应') return normalized.length > 0;
    if (normalized.includes(key)) return true;
    return (KEY_POINT_ALIASES[key] || []).some((alias) => normalized.includes(alias));
  });
}

/**
 * 是非题中的“表态”必须和问题类型兼容。
 * 例如“会缩水吗？”回复“可以的”虽然包含肯定词，但并没有回答“会/不会缩水”，不能推进下一题。
 */
export function hasCompatibleStance(question: string, reply: string): boolean {
  const q = String(question || '');
  const r = String(reply || '').trim();
  if (!isYesNoQuestion(q)) return false;

  // 发生性/属性类问题需要“会/不会/容易/不容易”一类对应表态。
  if (/(会不会|会.{0,10}[吗嘛么][？?!！.\s]*$)/u.test(q) && !/(能不能|能否)/u.test(q)) {
    return /(不会|会的|会哦|会呀|会哈|会呢|容易|不容易|可能会|一般会|一般不会)/u.test(r);
  }

  // 存在类问题需要明确“有/没有”。
  if (/(有没有|有.{0,10}[吗嘛么][？?!！.\s]*$)/u.test(q)) {
    return BARE_EXISTENTIAL.test(r) || /(?:^|[，。！？!\s])(有的|有哦|有呀|有哈|有呢|没有|没|暂时没有)/u.test(r);
  }

  return hasStance(r) || BARE_EXISTENTIAL.test(r);
}

/** 综合判定（见模块头注释的优先级）。 */
export function judgeReply(ctx: JudgeContext): JudgeResult {
  const reply = String(ctx.reply || '');
  if (isPerfunctory(ctx)) return { pass: false, signal: 'perfunctory' };
  if (isPendingVerification(reply)) return { pass: false, signal: 'hedge' };
  const hits = matchPoints(reply, ctx.keyPoints || []);
  if (hits.length > 0) return { pass: true, signal: hits.includes('有效回应') ? 'fallback' : 'key-point' };
  if (hasCompatibleStance(ctx.question, reply)) {
    return { pass: true, signal: 'stance' };
  }
  if (isHedge(reply)) return { pass: false, signal: 'hedge' };
  return { pass: false, signal: 'off-topic' };
}

/** 判定器接口：AI 判定器（语义理解）后续接入，未配置时永远使用规则版。 */
export interface JudgeProvider {
  readonly kind: 'rule' | 'ai';
  judge(ctx: JudgeContext): Promise<JudgeResult>;
}

export class RuleJudgeProvider implements JudgeProvider {
  readonly kind = 'rule' as const;
  async judge(ctx: JudgeContext): Promise<JudgeResult> {
    return judgeReply(ctx);
  }
}
