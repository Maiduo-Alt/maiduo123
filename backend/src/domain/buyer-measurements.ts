/** 每个模拟会话独立生成稳定的身高、体重；优先沿用买家已经说过的数据。 */
export function buyerMeasurements(sessionId: number, buyerTexts: string[]): { heightCm: number; weightJin: number } {
  const text = buyerTexts.join(' ');
  const pair = text.match(/(?<!\d)(1[4-9]\d|200)\s*[/／]\s*(\d{2,3})(?!\d)\s*(公斤|kg|斤)?/iu);
  const height = text.match(/(?:身高\s*)?(\d{2,3})\s*(?:厘米|cm)/iu) || text.match(/身高\s*(\d{2,3})(?!\d)/u);
  const meters = text.match(/(?:身高\s*)?1\s*米\s*(\d{2})(?!\d)/u);
  const weight = text.match(/(?:体重\s*)?(\d{2,3})\s*(斤|公斤|kg)/iu) || text.match(/体重\s*(\d{2,3})(?!\d)/u);
  const pairs = [
    { heightCm: 156, weightJin: 96 }, { heightCm: 160, weightJin: 104 },
    { heightCm: 164, weightJin: 112 }, { heightCm: 168, weightJin: 120 },
    { heightCm: 172, weightJin: 128 }, { heightCm: 162, weightJin: 100 },
    { heightCm: 166, weightJin: 108 }, { heightCm: 170, weightJin: 116 },
  ];
  const generated = pairs[Math.abs(sessionId) % pairs.length];
  const parsedHeight = pair ? Number(pair[1]) : height ? Number(height[1]) : meters ? 100 + Number(meters[1]) : undefined;
  const parsedWeight = pair ? Number(pair[2]) * (/公斤|kg/iu.test(pair[3] || '') ? 2 : 1) : weight ? Number(weight[1]) * (/公斤|kg/iu.test(weight[2] || '') ? 2 : 1) : undefined;
  return { heightCm: parsedHeight ?? generated.heightCm, weightJin: parsedWeight ?? generated.weightJin };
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
const CONCRETE_SIZE_RECOMMENDATION_RE = /(?:推荐|建议|参考|穿|选|拍)\s*(?:[SMLX]{1,4}|\d{2,3})\s*码|(?:[SMLX]{1,4}|\d{2,3})\s*码(?:比较|更)?(?:合适|适合|可以|正好|刚好|就行|就好)/iu;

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

