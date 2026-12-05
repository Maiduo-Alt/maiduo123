export interface BuyerMeasurements {
  heightCm: number;
  weightJin: number;
  bustCm: number;
  waistCm: number;
  hipCm: number;
  shoulderCm: number;
  usualSize: 'S' | 'M' | 'L' | 'XL' | 'XXL';
  bodyType: 'pear' | 'apple' | 'standard';
}

function inferUsualSize(heightCm: number, weightJin: number): BuyerMeasurements['usualSize'] {
  if (weightJin <= 96 && heightCm <= 162) return 'S';
  if (weightJin <= 110) return 'M';
  if (weightJin <= 124) return 'L';
  if (weightJin <= 138) return 'XL';
  return 'XXL';
}

/**
 * 每个模拟会话独立生成稳定、真实且符合当前买家背景人设的虚拟身材数据（身高、体重、三围、肩宽、常穿尺码）。
 * - 优先沿用买家在对话中已经提过的具体数字；
 * - 结合上下文中的体型特征（小个子/高个子/微胖大码/偏瘦/梨形/苹果型宽肩等）生成贴合人设的虚拟数据。
 */
export function buyerMeasurements(sessionId: number, buyerTexts: string[]): BuyerMeasurements {
  const text = (buyerTexts || []).join(' ');
  const pair = text.match(/(?<!\d)(1[4-9]\d|200)\s*[/／]\s*(\d{2,3})(?!\d)\s*(公斤|kg|斤)?/iu);
  const height = text.match(/(?:身高\s*)?(\d{2,3})\s*(?:厘米|cm)/iu) || text.match(/身高\s*(\d{2,3})(?!\d)/u);
  const meters = text.match(/(?:身高\s*)?1\s*米\s*(\d{2})(?!\d)/u);
  const weight = text.match(/(?:体重\s*)?(\d{2,3})\s*(斤|公斤|kg)/iu) || text.match(/体重\s*(\d{2,3})(?!\d)/u);
  const parsedBust = text.match(/胸围\s*(\d{2,3})/u);
  const parsedWaist = text.match(/腰围\s*(\d{2,3})/u);
  const parsedHip = text.match(/臀围\s*(\d{2,3})/u);
  const parsedShoulder = text.match(/肩宽\s*(\d{2})/u);

  const idx = Math.abs(sessionId);
  const petitePairs = [
    { heightCm: 153, weightJin: 88, bustCm: 80, waistCm: 62, hipCm: 86, shoulderCm: 36 },
    { heightCm: 155, weightJin: 92, bustCm: 82, waistCm: 64, hipCm: 88, shoulderCm: 36 },
    { heightCm: 157, weightJin: 96, bustCm: 83, waistCm: 65, hipCm: 89, shoulderCm: 37 },
  ];
  const tallPairs = [
    { heightCm: 171, weightJin: 114, bustCm: 88, waistCm: 70, hipCm: 94, shoulderCm: 39 },
    { heightCm: 173, weightJin: 118, bustCm: 90, waistCm: 71, hipCm: 96, shoulderCm: 40 },
    { heightCm: 175, weightJin: 122, bustCm: 91, waistCm: 72, hipCm: 97, shoulderCm: 40 },
  ];
  const curvyPairs = [
    { heightCm: 161, weightJin: 128, bustCm: 94, waistCm: 78, hipCm: 102, shoulderCm: 40 },
    { heightCm: 164, weightJin: 134, bustCm: 96, waistCm: 80, hipCm: 104, shoulderCm: 41 },
    { heightCm: 166, weightJin: 140, bustCm: 98, waistCm: 82, hipCm: 106, shoulderCm: 41 },
  ];
  const slimPairs = [
    { heightCm: 159, weightJin: 86, bustCm: 80, waistCm: 60, hipCm: 85, shoulderCm: 36 },
    { heightCm: 162, weightJin: 90, bustCm: 81, waistCm: 61, hipCm: 86, shoulderCm: 37 },
  ];
  const standardPairs = [
    { heightCm: 156, weightJin: 96, bustCm: 82, waistCm: 64, hipCm: 88, shoulderCm: 37 },
    { heightCm: 160, weightJin: 104, bustCm: 84, waistCm: 66, hipCm: 90, shoulderCm: 37 },
    { heightCm: 164, weightJin: 112, bustCm: 88, waistCm: 70, hipCm: 94, shoulderCm: 38 },
    { heightCm: 168, weightJin: 120, bustCm: 90, waistCm: 72, hipCm: 96, shoulderCm: 39 },
    { heightCm: 172, weightJin: 128, bustCm: 92, waistCm: 74, hipCm: 98, shoulderCm: 40 },
    { heightCm: 162, weightJin: 100, bustCm: 84, waistCm: 65, hipCm: 89, shoulderCm: 38 },
    { heightCm: 166, weightJin: 108, bustCm: 86, waistCm: 68, hipCm: 92, shoulderCm: 38 },
    { heightCm: 170, weightJin: 116, bustCm: 89, waistCm: 71, hipCm: 95, shoulderCm: 39 },
  ];

  let pool = standardPairs;
  for (const item of buyerTexts || []) {
    const segment = String(item || '');
    if (!segment) continue;
    if (/小个子|压个子|155以下/u.test(segment)) {
      pool = petitePairs;
      break;
    }
    if (/高个子|170以上|170出头/u.test(segment)) {
      pool = tallPairs;
      break;
    }
    if (/微胖|大码|最大码|偏胖|135斤|140斤/u.test(segment)) {
      pool = curvyPairs;
      break;
    }
    if (/偏瘦|娇小骨架/u.test(segment)) {
      pool = slimPairs;
      break;
    }
  }
  const generated = pool[idx % pool.length];

  const parsedHeight = pair ? Number(pair[1]) : height ? Number(height[1]) : meters ? 100 + Number(meters[1]) : undefined;
  const parsedWeight = pair
    ? Number(pair[2]) * (/公斤|kg/iu.test(pair[3] || '') ? 2 : 1)
    : weight
      ? Number(weight[1]) * (/公斤|kg/iu.test(weight[2] || '') ? 2 : 1)
      : undefined;

  const bodyType: BuyerMeasurements['bodyType'] = /梨形|胯宽|大腿粗|大腿有肉|臀大/u.test(text)
    ? 'pear'
    : /苹果型|肚子有肉|腰粗|小肚腩|宽肩|丰满|大胸/u.test(text)
      ? 'apple'
      : 'standard';

  const heightCm = parsedHeight ?? generated.heightCm;
  const weightJin = parsedWeight ?? generated.weightJin;
  const defaultBust = generated.bustCm + (bodyType === 'apple' && /大胸|丰满/u.test(text) ? 4 : 0);
  const defaultWaist = generated.waistCm + (bodyType === 'pear' ? -2 : bodyType === 'apple' ? 6 : 0);
  const defaultHip = generated.hipCm + (bodyType === 'pear' ? 7 : 0);
  const defaultShoulder = generated.shoulderCm + (/宽肩/u.test(text) ? 2 : 0);

  return {
    heightCm,
    weightJin,
    bustCm: parsedBust ? Number(parsedBust[1]) : defaultBust,
    waistCm: parsedWaist ? Number(parsedWaist[1]) : defaultWaist,
    hipCm: parsedHip ? Number(parsedHip[1]) : defaultHip,
    shoulderCm: parsedShoulder ? Number(parsedShoulder[1]) : defaultShoulder,
    usualSize: inferUsualSize(heightCm, weightJin),
    bodyType,
  };
}

const BODY_METRIC_RE =
  '身高|体重|腰围|臀围|胸围|三围|腰臀围|围度|肩宽|大腿围|身材数据|身材情况|体型';
const ASK_BEFORE_METRIC_RE = new RegExp(
  `(?:提供|告诉|告知|透露|发一下|发我|给我发|发给我|发下|报一下|报下|说一下|说下|给一下|测量|量一下|量下|问一下|问下|请问|了解下|了解一下|方便说|方便发|参考您的).{0,24}(?:${BODY_METRIC_RE})`,
  'u',
);
const METRIC_BEFORE_ASK_RE = new RegExp(
  `(?:${BODY_METRIC_RE}).{0,16}(?:发一下|发我|给我发|发给我|发下|报一下|报下|说一下|说下|告诉|提供|告知|多少|多大|几斤|几厘米|发过来|怎么样|呢|呀|吗)`,
  'u',
);
const COLLOQUIAL_BODY_ASK_RE =
  /(?:您|亲|亲亲|宝宝|小姐姐)?.{0,6}(?:多高|多重|多少斤|几斤|平时穿(?:什么|多大|几)码|常穿(?:什么|多大|几)码|常规穿(?:什么|多大|几)码)/u;
const CONCRETE_SIZE_RECOMMENDATION_RE =
  /(?:推荐|建议|参考|穿|选|拍)\s*(?:[SMLX]{1,4}|\d{2,3})\s*码|(?:[SMLX]{1,4}|\d{2,3})\s*码(?:比较|更)?(?:合适|适合|可以|正好|刚好|就行|就好|建议|推荐)/iu;

/** 识别客服是否在主动索要买家的身高/体重/围度/肩宽/常穿尺码等身材数据（尚未给出具体尺码）。 */
export function isAskingForBuyerMeasurements(reply: string): boolean {
  const text = String(reply || '').trim();
  if (!text || CONCRETE_SIZE_RECOMMENDATION_RE.test(text)) return false;
  return ASK_BEFORE_METRIC_RE.test(text) || METRIC_BEFORE_ASK_RE.test(text) || COLLOQUIAL_BODY_ASK_RE.test(text);
}

/** 识别买家此前在对话中是否已经明确提供过身高和体重数据。 */
export function hasBuyerProvidedMeasurements(buyerTexts: string[]): boolean {
  const text = (buyerTexts || []).join(' ');
  if (/(?<!\d)(1[4-9]\d|200)\s*[/／]\s*(\d{2,3})(?!\d)/u.test(text)) return true;
  const hasHeight = /(?:身高\s*)?\d{2,3}\s*(?:厘米|cm)|身高\s*\d{2,3}(?!\d)|(?:身高\s*)?1\s*米\s*\d{2}(?!\d)/iu.test(text);
  const hasWeight = /(?:体重\s*)?\d{2,3}\s*(?:斤|公斤|kg)|体重\s*\d{2,3}(?!\d)/iu.test(text);
  return hasHeight && hasWeight;
}

/**
 * 根据客服索要内容与买家身材类型，生成真实的虚拟买家身材数据回复：
 * - 客服明确索要三围/腰臀围/肩宽/常穿尺码，或买家属于梨形/苹果型/胯宽/微胖等非常规身材时，主动发齐对应数据；
 * - 若买家已给过身高体重，客服继续追问三围或肩宽/常穿尺码时，直接补充新维度数据，绝不机械复读。
 */
export function buildBuyerMeasurementReply(sessionId: number, buyerTexts: string[], agentReply: string): string {
  const m = buyerMeasurements(sessionId, buyerTexts);
  const askedThreeMeasurements = /胸围|腰围|臀围|三围|腰臀围|围度/u.test(agentReply);
  const askedShoulder = /肩宽/u.test(agentReply);
  const askedUsualSize = /平时穿|常穿|常规穿/u.test(agentReply);
  const isNonStandardBody = m.bodyType !== 'standard' || /微胖|非常规|扁身|圆身|溜肩|宽肩/u.test((buyerTexts || []).join(' '));
  const alreadyGaveHW = hasBuyerProvidedMeasurements(buyerTexts);

  const extras: string[] = [];
  if (askedShoulder) extras.push(`肩宽大概${m.shoulderCm}厘米`);
  if (askedUsualSize) extras.push(`平时一般穿${m.usualSize}码`);
  const extraStr = extras.length ? `，${extras.join('，')}` : '';

  if (alreadyGaveHW && (askedThreeMeasurements || askedShoulder || askedUsualSize || isNonStandardBody)) {
    if (askedThreeMeasurements || isNonStandardBody) {
      return `我胸围${m.bustCm}厘米，腰围${m.waistCm}厘米，臀围${m.hipCm}厘米${extraStr}，麻烦帮我看看选什么码合适。`;
    }
    return `我${extras.join('，')}，麻烦帮我看看选什么码合适。`;
  }
  if (askedThreeMeasurements || isNonStandardBody) {
    return `我身高${m.heightCm}厘米，体重${m.weightJin}斤，胸围${m.bustCm}厘米，腰围${m.waistCm}厘米，臀围${m.hipCm}厘米${extraStr}，麻烦帮我推荐一下尺码。`;
  }
  return `我身高${m.heightCm}厘米，体重${m.weightJin}斤${extraStr}，麻烦帮我参考一下尺码。`;
}
