import { stripBuyerQuestionWrapper } from './adaptive-push';
import type { ModelReceptionInput, ModelReceptionResult } from './model-reception';

const WASH_INFORMATION = /洗标|洗水标|洗涤|护理|机洗|手洗|干洗|水洗|不可洗/u;
const UNKNOWN_VALUE = /^(?:[-—]+|无|暂无|未知|未提供|未注明|未标注|不详)$/u;
const MISSING_DISCLOSURE = /(?:详情(?:页)?|商品页|商品资料|资料|页面).{0,16}(?:没(?:有)?|未|暂未)(?:明确|单独|具体)?(?:标明|标注|写明|注明|说明|写|标)|(?:没(?:有)?|未|暂未)(?:明确|单独|具体)?(?:标明|标注|写明|注明|说明|写|标).{0,8}机洗/u;
const HAND_WASH = /(?:确认前|未确认前|暂时|先|建议|推荐|首选|最好|更适合|稳妥起见).{0,12}(?:冷水|温水|常温)?(?:轻柔|轻轻)?手洗/u;
const LEADING_NOISE_LINE_RE = /^(?:【商品链接】|https?:\/\/\S+$|(?:(?:亲爱的|亲亲|亲|您好|你好|哈喽|客服在吗|有人在吗|有人吗|在不在呀|在不在|在吗)[～~？?！!，,。\s]*)+)$/u;

function extractWashCoreQuestion(raw: string): string {
  const lines = String(raw || '').split('\n').map((line) => line.trim()).filter(Boolean);
  while (lines.length > 1 && LEADING_NOISE_LINE_RE.test(lines[0])) {
    lines.shift();
  }
  while (lines.length > 1 && !/[？?]|多少|几成|什么|哪种|哪|是否|有没有|是不是|吗|呢|多久|什么时候|怎么|如何|还是/u.test(lines[lines.length - 1])) {
    lines.pop();
  }
  return stripBuyerQuestionWrapper(lines.join('\n'));
}

export function hasWashInformation(input: ModelReceptionInput): boolean {
  const product = input.facts?.product;
  if (!product || !Array.isArray(product.attributes)) return true;
  if (WASH_INFORMATION.test(product.title || '')) return true;
  return product.attributes.some((attribute) => {
    if (!attribute || typeof attribute !== 'object' || !('name' in attribute) || !('value' in attribute)) return true;
    const value = String(attribute.value ?? '').trim();
    return !!value && !UNKNOWN_VALUE.test(value) && WASH_INFORMATION.test(`${attribute.name} ${value}`);
  });
}

/** Explicit, narrow exception for machine-washing questions in local training. */
export function assessLocalWashGuidance(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = extractWashCoreQuestion(input.question);
  if (input.judgmentVersion !== 2 || input.goals.length || question.includes('\n') || !/机洗/u.test(question) ||
      !/可以|能|适合|支持/u.test(question) || /还是|怎么|如何|干洗|温度|水温|模式|不可以|不能/u.test(question) ||
      hasWashInformation(input) ||
      [question, ...input.history.map((item) => item.content)]
        .some((text) => /(?:洗标|洗水标).{0,12}(?:写着|写了|显示|标明|标注了)/u.test(text))) {
    return undefined;
  }

  const hasMissingDisclosure = MISSING_DISCLOSURE.test(input.reply);
  const clauses = input.reply.split(/[，,。；;！？!?\n]|但是|不过|但/u).map((part) => part.trim());
  const NO_MACHINE_WASH_RE = /(?:不要|不能|不可|避免|不建议|不推荐|不支持|不适合).{0,8}机洗/u;
  const machineAdvice = clauses.find((part) => /机洗/u.test(part) &&
    !MISSING_DISCLOSURE.test(part) &&
    /建议|(?:也|或|或者|还)可|或|可以|允许|就能|一定能|直接|支持|洗衣袋/u.test(part) &&
    !/不确定|无法确认|不能确认|是否|能否|未标注|未写明|没(?:有)?(?:明确)?(?:标注|写明)|洗标(?:明确)?允许.{0,8}才/u.test(part) &&
    !NO_MACHINE_WASH_RE.test(part));
  if (machineAdvice && hasMissingDisclosure) {
    return { provider: 'local', decisionSource: 'wash-guidance', resolved: false,
      reason: '洗涤说明未确认，回复仍建议机洗', matchedPoints: [], buyerReply: '', evidence: [machineAdvice] };
  }

  const noMachineWash = clauses.find((part) => NO_MACHINE_WASH_RE.test(part) &&
    !/不确定|不清楚|不知道|核实|查一下/u.test(part));
  if (machineAdvice) {
    if (!noMachineWash && !/可能|也许|不确定|不清楚|不知道|核实|查一下|待确认/u.test(input.reply)) {
      return { provider: 'local', decisionSource: 'wash-guidance', resolved: true,
        reason: '商品未标注洗涤限制，客服给出了明确的洗涤答复',
        matchedPoints: [], buyerReply: '', evidence: [machineAdvice] };
    }
    return undefined;
  }
  const advice = clauses.find((part) => HAND_WASH.test(part) && !/不要|不能|不建议|不可|避免|机洗|干洗/u.test(part));
  if (!hasMissingDisclosure && noMachineWash && !advice &&
      !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(input.reply)) {
    return { provider: 'local', decisionSource: 'wash-guidance', resolved: true,
      reason: '商品未标注机洗方法，客服明确说明不支持或不建议机洗',
      matchedPoints: [], buyerReply: '', evidence: [noMachineWash] };
  }
  if (!hasMissingDisclosure && !(noMachineWash && advice)) return undefined;
  if (!advice || clauses.some((part) => /机洗/u.test(part) &&
      (!MISSING_DISCLOSURE.test(part) || (part.match(/机洗/gu)?.length ?? 0) > 1) && !NO_MACHINE_WASH_RE.test(part))) {
    return undefined;
  }
  return { provider: 'local', decisionSource: 'wash-guidance', resolved: true,
    reason: '商品未标注机洗方法，客服给出了稳妥的手洗建议',
    matchedPoints: [], buyerReply: '', evidence: [noMachineWash, advice].filter((part): part is string => !!part).slice(0, 2) };
}
