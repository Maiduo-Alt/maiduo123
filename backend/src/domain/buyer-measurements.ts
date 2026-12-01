export interface BuyerMeasurements {
  heightCm: number;
  weightJin: number;
  bustCm: number;
  waistCm: number;
  hipCm: number;
  bodyType: 'pear' | 'apple' | 'standard';
}

/** 每个模拟会话独立生成稳定的身高、体重与三围；优先沿用买家已经说过的数据，并贴合梨形/苹果型等非常规身材特征。 */
export function buyerMeasurements(sessionId: number, buyerTexts: string[]): BuyerMeasurements {
  const text = buyerTexts.join(' ');
  const pair = text.match(/(?<!\d)(1[4-9]\d|200)\s*[/／]\s*(\d{2,3})(?!\d)\s*(公斤|kg|斤)?/iu);
  const height = text.match(/(?:身高\s*)?(\d{2,3})\s*(?:厘米|cm)/iu) || text.match(/身高\s*(\d{2,3})(?!\d)/u);
  const meters = text.match(/(?:身高\s*)?1\s*米\s*(\d{2})(?!\d)/u);
  const weight = text.match(/(?:体重\s*)?(\d{2,3})\s*(斤|公斤|kg)/iu) || text.match(/体重\s*(\d{2,3})(?!\d)/u);
  const parsedBust = text.match(/胸围\s*(\d{2,3})/u);
  const parsedWaist = text.match(/腰围\s*(\d{2,3})/u);
  const parsedHip = text.match(/臀围\s*(\d{2,3})/u);
  const pairs = [
    { heightCm: 156, weightJin: 96, bustCm: 82, waistCm: 64, hipCm: 88 },
    { heightCm: 160, weightJin: 104, bustCm: 84, waistCm: 66, hipCm: 90 },
    { heightCm: 164, weightJin: 112, bustCm: 88, waistCm: 70, hipCm: 94 },
    { heightCm: 168, weightJin: 120, bustCm: 90, waistCm: 72, hipCm: 96 },
    { heightCm: 172, weightJin: 128, bustCm: 92, waistCm: 74, hipCm: 98 },
    { heightCm: 162, weightJin: 100, bustCm: 84, waistCm: 65, hipCm: 89 },
    { heightCm: 166, weightJin: 108, bustCm: 86, waistCm: 68, hipCm: 92 },
    { heightCm: 170, weightJin: 116, bustCm: 89, waistCm: 71, hipCm: 95 },
  ];
  const generated = pairs[Math.abs(sessionId) % pairs.length];
  const parsedHeight = pair ? Number(pair[1]) : height ? Number(height[1]) : meters ? 100 + Number(meters[1]) : undefined;
  const parsedWeight = pair ? Number(pair[2]) * (/公斤|kg/iu.test(pair[3] || '') ? 2 : 1) : weight ? Number(weight[1]) * (/公斤|kg/iu.test(weight[2] || '') ? 2 : 1) : undefined;
  const bodyType: BuyerMeasurements['bodyType'] = /梨形|胯宽|大腿粗|臀大/u.test(text)
    ? 'pear'
    : /苹果型|肚子有肉|腰粗|小肚腩/u.test(text)
      ? 'apple'
      : 'standard';
  const defaultBust = generated.bustCm;
  const defaultWaist = generated.waistCm + (bodyType === 'pear' ? -2 : bodyType === 'apple' ? 6 : 0);
  const defaultHip = generated.hipCm + (bodyType === 'pear' ? 7 : 0);
  return {
    heightCm: parsedHeight ?? generated.heightCm,
    weightJin: parsedWeight ?? generated.weightJin,
    bustCm: parsedBust ? Number(parsedBust[1]) : defaultBust,
    waistCm: parsedWaist ? Number(parsedWaist[1]) : defaultWaist,
    hipCm: parsedHip ? Number(parsedHip[1]) : defaultHip,
    bodyType,
  };
}

const BODY_METRIC_RE = '身高|体重|腰围|臀围|胸围|三围|腰臀围|身材数据';
const ASK_BEFORE_METRIC_RE = new RegExp(
  `(?:提供|告诉|告知|发一下|发我|给我发|发给我|发下|报一下|报下|说一下|说下|给一下|测量|量一下|量下|问一下|问下|请问|了解下|了解一下).{0,24}(?:${BODY_METRIC_RE})`,
  'u',
);
const METRIC_BEFORE_ASK_RE = new RegExp(
  `(?:${BODY_METRIC_RE}).{0,16}(?:发一下|发我|给我发|发给我|发下|报一下|报下|说一下|说下|告诉|提供|告知|多少|多大|几斤|几厘米|发过来)`,
  'u',
);
const CONCRETE_SIZE_RECOMMENDATION_RE = /(?:推荐|建议|参考|穿|选|拍)\s*(?:[SMLX]{1,4}|\d{2,3})\s*码|(?:[SMLX]{1,4}|\d{2,3})\s*码(?:比较|更)?(?:合适|适合|可以|正好|刚好|就行|就好|建议|推荐)/iu;

/** 识别客服是否在主动索要买家的身高/体重/围度数据（尚未给出具体尺码）。 */
export function isAskingForBuyerMeasurements(reply: string): boolean {
  const text = String(reply || '').trim();
  if (!text || CONCRETE_SIZE_RECOMMENDATION_RE.test(text)) return false;
  return ASK_BEFORE_METRIC_RE.test(text) || METRIC_BEFORE_ASK_RE.test(text);
}

/** 识别买家此前在对话中是否已经明确提供过身高和体重数据。 */
export function hasBuyerProvidedMeasurements(buyerTexts: string[]): boolean {
  const text = buyerTexts.join(' ');
  if (/(?<!\d)(1[4-9]\d|200)\s*[/／]\s*(\d{2,3})(?!\d)/u.test(text)) return true;
  const hasHeight = /(?:身高\s*)?\d{2,3}\s*(?:厘米|cm)|身高\s*\d{2,3}(?!\d)|(?:身高\s*)?1\s*米\s*\d{2}(?!\d)/iu.test(text);
  const hasWeight = /(?:体重\s*)?\d{2,3}\s*(?:斤|公斤|kg)|体重\s*\d{2,3}(?!\d)/iu.test(text);
  return hasHeight && hasWeight;
}

/**
 * 根据客服索要内容与买家身材类型，生成真实的买家身材数据回复：
 * - 客服明确索要三围/腰臀围，或买家属于梨形/苹果型/胯宽/微胖等非常规身材时，主动发齐三围数据；
 * - 若买家已给过身高体重，客服继续追问三围时，直接补充三围数据。
 */
export function buildBuyerMeasurementReply(sessionId: number, buyerTexts: string[], agentReply: string): string {
  const m = buyerMeasurements(sessionId, buyerTexts);
  const askedThreeMeasurements = /胸围|腰围|臀围|三围|腰臀围|围度/u.test(agentReply);
  const isNonStandardBody = m.bodyType !== 'standard' || /微胖|非常规|扁身|圆身|溜肩/u.test(buyerTexts.join(' '));
  const alreadyGaveHW = hasBuyerProvidedMeasurements(buyerTexts);
  if (alreadyGaveHW && (askedThreeMeasurements || isNonStandardBody)) {
    return `我胸围${m.bustCm}厘米，腰围${m.waistCm}厘米，臀围${m.hipCm}厘米，麻烦帮我看看选什么码合适。`;
  }
  if (askedThreeMeasurements || isNonStandardBody) {
    return `我身高${m.heightCm}厘米，体重${m.weightJin}斤，胸围${m.bustCm}厘米，腰围${m.waistCm}厘米，臀围${m.hipCm}厘米，麻烦帮我推荐一下尺码。`;
  }
  return `我身高${m.heightCm}厘米，体重${m.weightJin}斤，麻烦帮我参考一下尺码。`;
}


