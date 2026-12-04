import { assessAutomaticReply, replyIntent } from './automatic-reply';
import { stripBuyerQuestionWrapper } from './adaptive-push';
import { isAskingForBuyerMeasurements } from './buyer-measurements';
import { assessLocalWashGuidance, hasWashInformation } from './local-wash-guidance';
import { isOnlyPromiseOrWaitReply, isPendingVerification, isPerfunctory } from './reply-judge';
import type { ModelReceptionInput, ModelReceptionResult } from './model-reception';

const LEADING_PRODUCT_LINK_RE = /^(?:【商品链接】|https?:\/\/\S+$)/u;
const GREETING_LINE_RE = /^(?:(?:亲爱的|亲亲|亲|您好|你好|哈喽|客服在吗|有人在吗|有人吗|在不在呀|在不在|在吗)[～~？?！!，,。\s]*)+$/u;

function stripLeadingNoiseLines(raw: string): string {
  const lines = String(raw || '').split('\n').map((line) => line.trim()).filter(Boolean);
  while (lines.length > 1 && (LEADING_PRODUCT_LINK_RE.test(lines[0]) || GREETING_LINE_RE.test(lines[0]))) {
    lines.shift();
  }
  return lines.join('\n');
}

/**
 * 剥离剧本首轮带入的背景人设开场白（如「小个子平时买衣服最怕压身高，」「我买衣服比较看重面料质感和细节做工，」），
 * 让本地规则聚焦于本轮核心提问意图，不被无关人设词触发 exclude 或误导判定。
 */
const PERSONA_LEAD_IN_RE =
  /^(?:(?:亲爱的|亲亲|亲|您好|你好|哈喽|请问|麻烦问一下|想问一下)[，,、\s]*)*(?:(?:小个子|高个子|我身高\s*\d+|我平时|我买衣服|我最近|最近换季|平时上班|平时通勤|准备带去|打算买来|打算周末|这次想买|我是偏|我是梨形|我是苹果型|产后小肚腩|快过节了|急着穿)[^？?。！!\n]{4,28}[，,]\s*)+/u;

function stripPersonaLeadIn(text: string): string {
  const stripped = String(text || '').replace(PERSONA_LEAD_IN_RE, '').trim();
  // 只有剥离后仍保留完整核心问句（>= 6 字）时才采用，避免误删本身就是核心问句的内容
  return stripped.length >= 6 ? stripped : text;
}

function normalizeQuestion(raw: string): string {
  const unwrapped = stripBuyerQuestionWrapper(stripLeadingNoiseLines(raw))
    .replace(/^(?:亲|您好|你好|在吗|有人吗|在不在)(?:[，,？?！!\s\n]+)+/u, '')
    .replace(/[？?。、，！!\s]+$/u, '');
  return stripPersonaLeadIn(unwrapped)
    .replace(/^(?:亲|您好|你好|请问|麻烦问一下|想问一下)(?:[，,？?！!\s\n]+)+/u, '')
    .replace(/[？?。、，！!\s]+$/u, '');
}

function assessColorDifference(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const isColorFollowUp = /(?:关于[“"']?[^”"'\n]{0,20}(?:色差|颜色差异|颜色差别)[^”"'\n]{0,8}[”"']?[，,\s]*(?:还有)?(?:哪些|什么)?(?:需要)?注意|(?:色差|颜色差异|颜色差别).{0,12}(?:注意|注意事项))/u.test(question)
    && !/[\n；;]|以及|顺便|或者|而且|尺寸|尺码|材质|发货|多久|怎么办|怎么处理|退换|退货|买家秀|视频/u.test(question);
  const isDirectColor = !/[？?；;\n]|以及|顺便|还有|或者|而且|尺寸|尺码|材质|发货|多久|怎么办|怎么处理|退换|退货|买家秀|视频/u.test(question)
    && /(?:(?:会不会|有没有|会|有)色差(?:吗|嘛|么|呢|不)?|(?:色差|颜色差异|颜色差别).{0,10}(?:吗|嘛|么|呢|大不大|大吗|多大|明显不明显|明显|严重)|颜色.{0,9}(?:差得|差别|一样|一致).{0,8}(?:吗|嘛|么|呢|多不多))$/u.test(question);
  // Only standalone comparisons or follow-up notices of the product color, not compound or conditional questions.
  if (input.judgmentVersion !== 2 || input.goals.length || (!isDirectColor && !isColorFollowUp)) {
    return undefined;
  }
  const result = assessAutomaticReply({ question: '色差大吗', buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
  const unrelatedAttribute = /聚酯|面料|材质|售后|退货|联系客服/u.test(input.reply) &&
    !/色差|颜色|显色|偏深|偏浅|偏色|光线|屏幕|主图|实物/u.test(input.reply);
  if (isColorFollowUp) {
    if (result.pass) {
      return {
        provider: 'local', decisionSource: 'color-difference', resolved: true,
        reason: '答复说明了色差程度或影响因素与核对方式', matchedPoints: [], buyerReply: '',
        evidence: result.evidence || [],
      };
    }
    const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
    const factorAndCheck = clauses.filter((part) =>
      !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(part) &&
      (/光线|灯光|屏幕|显示器|拍摄|色温|显色|偏深|偏浅|偏色/u.test(part) || /自然光|实物为准|对照.{0,8}(?:实拍|细节图)/u.test(part)));
    if (factorAndCheck.length && /光线|灯光|屏幕|显示器|拍摄|色温|显色|自然光/u.test(input.reply)) {
      return {
        provider: 'local', decisionSource: 'color-difference', resolved: true,
        reason: '答复说明了色差影响因素及核对建议', matchedPoints: [], buyerReply: '',
        evidence: factorAndCheck.slice(0, 2),
      };
    }
    return {
      provider: 'local', decisionSource: 'color-difference', resolved: false,
      reason: result.reason || '尚未说明色差注意事项或影响因素', matchedPoints: [], buyerReply: '',
      evidence: [],
    };
  }
  const mediaRedirectOnly = !result.pass &&
    /实拍图|买家秀|详情页|评价区|晒图/u.test(input.reply) &&
    !/色差|偏深|偏浅|偏色|基本一样|几乎一样|差别不大|差不多|还原/u.test(input.reply);
  if (mediaRedirectOnly) {
    return {
      provider: 'local', decisionSource: 'color-difference', resolved: false,
      reason: '仅引导查看实拍图或买家秀，未正面说明色差程度', matchedPoints: [], buyerReply: '',
      evidence: [],
    };
  }
  if (!result.pass && result.status !== 'unsupported' && result.status !== 'pending' &&
      result.signal !== 'perfunctory' && !unrelatedAttribute) return undefined;
  return {
    provider: 'local', decisionSource: 'color-difference', resolved: result.pass,
    reason: result.reason || '回复未说明色差程度', matchedPoints: [], buyerReply: '',
    evidence: result.evidence || [],
  };
}

function assessMediaLocation(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const { reply } = input;
  if (replyIntent(question) !== 'media-location' ||
      /[\n；;]|[？?].+|还有|以及|并且|发货|尺码|面料|换货|退货/u.test(question) ||
      /(?:如果|假如|要是|若).{0,9}有.{0,6}(?:买家秀|视频|实拍|照片)/u.test(reply)) return undefined;
  const assessment = assessAutomaticReply({ question, buyerText: question, keyPoints: [], reply }, 2);
  const evidence = assessment.evidence?.filter((part) =>
    !/不能|看不了|找不到|无法|暂不|没有|不在|不确定|待核实|物流|订单|售后/u.test(part) &&
    ((/买家秀|晒图|晒单/u.test(question) && /评价|评论|晒图区|买家秀/u.test(part)) ||
      (/(?:视频|短片)/u.test(question) && /视频|短片/u.test(part) && /详情|主图|轮播|视频页|商品页/u.test(part)) ||
      (/图片|照片|实拍(?!视频)/u.test(question) && /图片|照片|实拍(?!视频)/u.test(part) && /详情|主图|轮播|商品页|评价|买家秀/u.test(part))));
  if (!assessment.pass || !evidence?.length) return undefined;
  return { provider: 'local', decisionSource: 'media-location', resolved: true,
    reason: '答复说明了所问资源的查看入口', evidence, matchedPoints: [], buyerReply: '' };
}

const COTTON_RATIO = /含棉量|含棉比例|棉含量|棉的比例|棉比例|棉占比|棉成分/u;
const POLYESTER = /聚酯纤维|涤纶/u;
const MATERIAL_UNCERTAINTY = /也许|或许|估计|不敢保证|不确定|说不准|(?:可能|是否|如果|不能说|不代表|没说|未说|不排除)[^。！？]*?(?:棉|聚酯纤维|涤纶)/u;
const DISCLOSURE_VERB = '(?:标注|标明|写明|注明|给出|说明|提供|显示|展示|列出|写清楚|标清楚|标出来|写出来|写|标)';
const COTTON_TARGET = '(?:含棉量|含棉比例|棉含量|棉的比例|棉比例|棉占比|具体含棉)';

function materialDisclosure(sentences: string[], cotton: boolean): string[] {
  const source = /详情|商品页|页面|商品信息|参数|资料|材质栏|标签|吊牌|洗标|水洗标|成分表|成分标/u;
  const unlistedCotton = new RegExp(
    `(?:未|没有|没|无|暂未|暂无)(?:(?:单独|明确|具体|准确)*${DISCLOSURE_VERB}|(?:单独|明确|具体|准确)+).{0,10}${COTTON_TARGET}` +
    `|(?:看不到|查不到).{0,8}${COTTON_TARGET}` +
    `|${COTTON_TARGET}.{0,14}(?:未|没有|没|无|暂未|暂无)(?:单独|明确|具体|准确)*${DISCLOSURE_VERB}` +
    `|${COTTON_TARGET}.{0,10}(?:看不到|查不到|暂无数据|无数据|暂未标注|未标注)`,
    'u',
  );
  const unlistedPolyester = new RegExp(
    `(?:未|没有|没|暂未|暂无)(?:单独|明确|具体)*${DISCLOSURE_VERB}\\s*(?:(?:是否)?(?:含有|含|是|为)?(?:聚酯纤维|涤纶)|(?:具体)?(?:面料)?(?:材质|成分))` +
    `|(?:看不到|查不到).{0,8}(?:是否)?(?:含|是)?(?:聚酯纤维|涤纶|具体成分|面料成分)` +
    `|(?:是否)?(?:含有|含|是)?(?:聚酯纤维|涤纶|具体(?:面料)?(?:材质|成分)).{0,14}(?:未|没有|没|暂未|暂无)(?:单独|明确|具体)*${DISCLOSURE_VERB}`,
    'u',
  );
  const pattern = cotton ? unlistedCotton : unlistedPolyester;
  return sentences
    .map((part) => part.replace(/[，,]\s*(?:需要我帮您.{0,12}|您看.{0,8}|可以吗|行吗|还有.{0,10})[？?]\s*$/u, '').trim())
    .filter((part) => !!part && !/[？?]/u.test(part) && source.test(part) && pattern.test(part) &&
      !/如果|假如|可能|好像|不确定|不清楚|不知道|并非|不是说|不代表|是否(?:没有|未|没)|确认(?:一下|下).{0,8}(?:没有|未|没)/u.test(part));
}

function cottonPercents(text: string, standalone = false): number[] {
  const values = [...text.matchAll(/(?:含棉量|含棉比例|棉(?:纤维)?(?:含量|占比|比例|成分|量)?)(?:大约|大概|约|在|是|为|占|有|达|\s)*(\d{1,3}(?:\.\d+)?)\s*[%％]|(?<![\d.−-])(\d{1,3}(?:\.\d+)?)\s*[%％]\s*(?:左右|上下)?\s*(?:的)?\s*棉/gu)]
    .map((match) => Number(match[1] ?? match[2]));
  if (/不含棉|无棉成分/u.test(text)) values.push(0);
  if (/^(?:(?:这款|面料|成分|是|为|采用)\s*)*(?:纯棉|全棉)(?:面料)?[哦哈呢的。\s]*$/u.test(text)) values.push(100);
  const bare = standalone && text.match(/^(?:大约|大概|差不多|约|有|是|为|\s)*(\d{1,3}(?:\.\d+)?)\s*[%％](?:左右|上下)?[哦哈呢的。\s]*$/u);
  if (bare) values.push(Number(bare[1]));
  return values;
}

function polyesterPercents(text: string): number[] {
  const values = [...text.matchAll(/(?:(?:聚酯纤维|涤纶)(?:含量|占比|比例|成分)?)(?:大约|大概|约|是|为|占|有|\s)*(\d{1,3}(?:\.\d+)?)\s*[%％]|(?<![\d.−-])(\d{1,3}(?:\.\d+)?)\s*[%％]\s*(?:的)?\s*(?:聚酯纤维|涤纶)/gu)]
    .map((match) => Number(match[1] ?? match[2]));
  if (/(?:100\s*[%％]\s*|全|纯)(?:聚酯纤维|涤纶)/u.test(text)) values.push(100);
  return [...new Set(values)];
}

const FABRIC_STATEMENT = /(?:有棉|含棉(?!量|比例)|纯棉|全棉|棉质|棉感|棉混纺|棉涤|涤棉|聚酯纤维|涤纶|雪纺|亚麻|棉麻|真丝|桑蚕丝|粘纤|粘胶|莫代尔|莱赛尔|天丝|锦纶|尼龙|氨纶|腈纶|醋酸|羊毛|羊绒|混纺|针织|梭织)/u;
const GENERIC_DETAIL_PAGE_REDIRECT = /以.{0,16}(?:详情页?|商品页|页面|吊牌|洗标|水洗标|标签|实物).{0,6}(?:标注|显示|写明)?为准/u;

function stripTrailingContextLine(raw: string): string {
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  while (lines.length > 1 && !/[？?]|多少|几成|什么|哪种|哪|是否|有没有|是不是|吗|呢|多久|什么时候|怎么|如何/u.test(lines[lines.length - 1])) {
    lines.pop();
  }
  return lines.join('\n').replace(/[？?。、，！!\s]+$/u, '');
}

function assessMaterialDetails(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const cotton = /(?:含棉量|含棉比例|棉含量|棉的比例|棉比例|棉占比)(?:大概|大约|约)?(?:是|有)?(?:多少|几成|百分之几|高吗|高不高)(?:呢|啊|呀|哈|哦|吗)?(?:亲)?$|(?:含(?:有)?(?:多少|几成)棉|棉占多少|棉成分(?:有|是)?多少|(?:有|有没有|含|含有|是不是|是)(?:纯棉|全棉|棉)(?:的|面料|材质|成分)?)(?:呢|啊|呀|哈|哦|吗)?(?:亲)?$/u.test(question);
  const polyester = /(?:是|是不是|是否是|是否为|属于|含有|有没有)(?:聚酯纤维|涤纶)(?:的面料|面料|的)?(?:吗|呢|啊|呀|哈|哦)?(?:亲)?$/u.test(question);
  const generalMaterial = !cotton && !polyester && !/内衬|里衬|填充/u.test(question) &&
    (/(?:什么|哪种|啥)(?:面料|材质|成分)(?:的|做的)?(?:呢|啊|呀|哈|哦|吗)?(?:亲)?$|(?:面料|材质|成分)(?:是|为)(?:什么|哪种|啥)(?:呢|啊|呀|哈|哦|吗)?(?:亲)?$/u.test(question));
  if ((!cotton && !polyester && !generalMaterial) ||
      /[\n；;？?]|(?:吗|呢|嘛|么)[，,]|还有|以及|并且|还是|注意事项|怎么洗|缩水|透气|会不会|色差|尺码|发货|退换|哪里|在哪/u.test(question) ||
      (!generalMaterial && /什么(?:面料|材质|成分)/u.test(question))) return undefined;
  const reply = input.reply;
  const disclosure = materialDisclosure(reply.split(/[。；;！!\n]/u), cotton);
  const product = input.facts?.product;
  if (!product || !Array.isArray(product.attributes)) {
    if (!disclosure.length && GENERIC_DETAIL_PAGE_REDIRECT.test(reply) &&
        !FABRIC_STATEMENT.test(reply) && !cottonPercents(reply, true).length) {
      return { provider: 'local', decisionSource: 'material-details', resolved: false,
        reason: '仅引导查看详情页或吊牌，未说明具体面料成分或资料缺失情况', matchedPoints: [], buyerReply: '', evidence: [] };
    }
    return undefined;
  }
  const attributes = product.attributes.filter((row): row is { name: string; value: unknown } =>
    !!row && typeof row === 'object' && 'name' in row && typeof row.name === 'string' && 'value' in row);
  if (attributes.length !== product.attributes.length) return undefined;
  const material = attributes.filter((row) => /材质|面料|成分|含棉|棉含量|棉占比/u.test(row.name))
    .map((row) => ({ ...row, value: String(row.value ?? '').trim() }));
  const title = product.title || '';
  const declaredTitle = /\d\s*[%％]\s*(?:聚酯纤维|涤纶|棉(?!感))|(?:含棉量|棉含量|棉占比)\s*\d/u.test(title) ? title
    : /纯棉|全棉/u.test(title) && !/仿|棉感|手感/u.test(title) ? '纯棉' : '';
  const details = [declaredTitle, ...material.map((row) => row.value)];
  const clauses = reply.split(/[，,。；;！!\n]|但是|不过|但(?=不|要|有|含|是)|且(?=不|有|含|是)/u)
    .map((part) => part.trim())
    .filter((part) => !!part && !/[？?]/u.test(part));
  // A disclosure can refer back to the source in the preceding clause of the same reply.
  if (!disclosure.length && MATERIAL_UNCERTAINTY.test(reply)) return undefined;
  const directClauses = clauses.filter((part) => !MATERIAL_UNCERTAINTY.test(part) &&
    !/核实|查一下|待确认|确认后|(?:看标签|帮您|为您|先).{0,6}确认|价格|更贵|便宜|(?:未|没有|没|暂未|暂无)(?:(?:明确|单独|具体)+(?:标注|标明|写明|注明|给出|说明|提供|显示|写|标)?|(?:标注|标明|写明|注明|给出|说明|提供|显示|写|标))/u.test(part));
  const known = [...cottonPercents(declaredTitle), ...material.flatMap((row) => cottonPercents(row.value, COTTON_RATIO.test(row.name)))];
  if (details.some((value) => /(?:100\s*[%％]\s*|全|纯)(?:聚酯纤维|涤纶)/u.test(value))) known.push(0);
  const deny = /(?:不是|不含|没有)(?:任何|用|纯|全)?(?:聚酯纤维|涤纶)/u;
  const knownPositive = details.some((value) => POLYESTER.test(value) && !deny.test(value) && !/样|仿|未标|暂无/u.test(value));
  const knownNegative = details.some((value) => deny.test(value) || cottonPercents(value).includes(100) ||
    /100\s*[%％]\s*(?:锦纶|羊毛|真丝|亚麻)/u.test(value));
  let evidence: string[];
  if (cotton) {
    if (/棉[^，,。；;]*不含棉|不含棉[^，,。；;]*(?:棉.{0,4}\d|\d+\s*[%％]\s*棉|有棉|含棉)|(?:不是|并非|不等于)[^，,。；;]*(?:棉|[%％])/u.test(reply)) return undefined;
    const replies = directClauses.map((part) => ({ part, percents: cottonPercents(part, true) }))
      .filter((item) => item.percents.length);
    const stated = replies.flatMap((item) => item.percents);
    if (new Set([...known, ...stated]).size > 1 || [...known, ...stated].some((value) => value > 100) ||
        (stated.includes(0) && !known.length && details.some((value) => /棉/u.test(value) && !/棉感|仿棉|不含棉/u.test(value)))) return undefined;
    evidence = replies.map((item) => item.part);
    if (!evidence.length && !known.length) {
      evidence = disclosure.length ? disclosure
        : !details.some((value) => /纯棉|全棉|不含棉/u.test(value))
          ? directClauses.filter((part) => FABRIC_STATEMENT.test(part))
          : [];
    }
  } else if (polyester) {
    const yes = /(?:是|采用|使用|用的是|主要为|含有|含)(?:的|用的)?(?:聚酯纤维|涤纶)|(?:聚酯纤维|涤纶)(?:的)?(?:面料|材质|成分)[的哦哈呢呀\s]*$|^(?:聚酯纤维|涤纶|是的|对的)[的哦哈呢呀\s]*$/u;
    const positive = directClauses.filter((part) => yes.test(part) && !deny.test(part));
    const negative = directClauses.filter((part) => deny.test(part) || /^(?:不是的?|没有)[哦哈呢呀\s]*$/u.test(part));
    if ((knownPositive || positive.length) && (knownNegative || negative.length)) return undefined;
    if (knownPositive && directClauses.some((part) => /[%％]|百分之|全(?:聚酯纤维|涤纶)|纯(?:聚酯纤维|涤纶)/u.test(part))) {
      const knownPoly = details.flatMap((value) => polyesterPercents(value));
      const statedPoly = directClauses.flatMap((part) => polyesterPercents(part));
      if (!knownPoly.length || !statedPoly.length || new Set([...knownPoly, ...statedPoly]).size > 1) return undefined;
    }
    evidence = [...positive, ...negative];
    if (!evidence.length && !knownPositive && !knownNegative) {
      evidence = disclosure.length ? disclosure : directClauses.filter((part) => FABRIC_STATEMENT.test(part));
    }
  } else {
    if ((known.includes(100) && /不含棉|全(?:聚酯纤维|涤纶)|100\s*[%％]\s*(?:聚酯纤维|涤纶)/u.test(reply)) ||
        (known.includes(0) && /纯棉|全棉|有棉|含棉/u.test(reply))) return undefined;
    evidence = directClauses.filter((part) => FABRIC_STATEMENT.test(part));
    if (!evidence.length && !known.length && !knownPositive && !knownNegative) evidence = disclosure;
  }
  if (!evidence.length) {
    if (!disclosure.length && GENERIC_DETAIL_PAGE_REDIRECT.test(reply)) {
      return { provider: 'local', decisionSource: 'material-details', resolved: false,
        reason: '仅引导查看详情页或吊牌，未说明具体面料成分或资料缺失情况', matchedPoints: [], buyerReply: '', evidence: [] };
    }
    if (!disclosure.length &&
        !/棉|聚酯|涤纶|面料|材质|成分|纤维|羊毛|真丝|亚麻|氨纶|锦纶|混纺|标签|洗标|吊牌/u.test(reply) &&
        /耐穿|开线|工艺|走线|现货|发货|包邮|尺码|码数|洗|手洗|机洗|晾晒/u.test(reply)) {
      return { provider: 'local', decisionSource: 'material-details', resolved: false,
        reason: '回复未说明买家询问的面料成分或含棉比例', matchedPoints: [], buyerReply: '', evidence: [] };
    }
    return undefined;
  }
  return { provider: 'local', decisionSource: 'material-details', resolved: true,
    reason: '答复直接说明了买家询问的成分或资料缺项', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
}

function assessDryCleanRequirement(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  if (!/(?:要不要|需不需要|是否需要|用不用|需要|必须|要)(?:专门)?干洗(?:吗|呢|呀|啊|哈|哦)?(?:亲)?$/u.test(question) ||
      /[\n；;？?]|以及|还有|或者|并且|机洗|手洗|水洗|怎么洗/u.test(question) ||
      hasWashInformation(input) || input.history.some(({ content }) =>
        /(?:洗标|洗水标).{0,12}(?:写着|写了|显示|标明|标注了)/u.test(content)) ||
      /如果|假如|要是|可能|也许|或许|是否|不确定|未确认|说不准|没法保证/u.test(input.reply)) return undefined;

  const clauses = input.reply.split(/[，,。；;！!\n]|但是|不过/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  const notRequired = /(?:不需要|无需|不用|不必|没(?:有)?必要)(?:专门|进行|去|送)?干洗|^(?:亲)?(?:不需要|不用|不必)(?:的)?(?:亲)?[的哦哈呢呀啊～~\s]*$/u;
  const handWashAlternative = /(?:建议|可以|直接).{0,6}(?:冷水|温水)?(?:轻柔)?手洗|冷水轻柔手洗|轻柔手洗即可|手洗就可以/u;
  const required = /(?:需要|必须|只能)(?:专门|进行|去|送)?干洗|^(?:亲)?(?:需要|必须)(?:的)?(?:亲)?[的哦哈呢呀啊～~\s]*$/u;
  const negative = clauses.filter((part) => notRequired.test(part) || handWashAlternative.test(part));
  const positive = clauses.filter((part) => required.test(part.replace(notRequired, '').trim()) &&
    !/不一定|不代表|不是|并非|不建议|没说|未说|未标注|没标注|没写|未写|别/u.test(part));
  if ((negative.length > 0) === (positive.length > 0)) return undefined;

  const assessment = assessAutomaticReply({ question: '要不要干洗', buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
  if (!assessment.pass) return undefined;
  return { provider: 'local', decisionSource: 'dry-clean-required', resolved: true,
    reason: '答复明确说明是否需要干洗或给出了可水洗/手洗方案', evidence: negative.length ? negative : positive, matchedPoints: [], buyerReply: '' };
}

function assessMediaAvailable(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const { reply } = input;
  if (replyIntent(question) !== 'media-available' ||
      /[\n；;]|[？?].+|还有|以及|并且|发货|尺码|面料|换货|退货/u.test(question) ||
      /(?:如果|假如|要是|若).{0,9}有.{0,6}(?:买家秀|视频|实拍|照片)/u.test(reply)) return undefined;
  const assessment = assessAutomaticReply({ question, buyerText: question, keyPoints: [], reply }, 2);
  if (!assessment.pass && assessment.status !== 'pending' && assessment.signal !== 'perfunctory') return undefined;
  return {
    provider: 'local', decisionSource: 'media-available', resolved: assessment.pass,
    reason: assessment.reason || (assessment.pass ? '答复说明了所问实拍或买家秀的可用情况' : '未明确说明是否有对应实拍资源'),
    evidence: assessment.evidence?.slice(0, 2) || [], matchedPoints: [], buyerReply: '',
  };
}

function assessShoeStyling(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = normalizeQuestion(input.question);
  if (!/鞋/u.test(question) || !/休闲/u.test(question) || !/搭配|怎么搭|配(?:哪|什么)|穿(?:哪|什么)|哪种鞋|什么鞋/u.test(question) ||
      /[\n；;？?]|(?:吗|呢|嘛|么)[，,]|外套|上衣|裤子|包包|以及|还有|并且|尺码|发货|换货/u.test(question)) return undefined;

  const assessment = assessAutomaticReply({ question, buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
  const footwear = /乐福鞋|帆布鞋|运动鞋|小白鞋|球鞋|板鞋|平底鞋|短靴|老爹鞋|德训鞋|玛丽珍鞋|单鞋|厚底鞋|马丁靴|切尔西靴|豆豆鞋|穆勒鞋/u;
  const denial = /不建议|不推荐|不适合|不合适|不搭|不配|不想|不宜|别选|别穿|别搭|避免|不要|不能|没有|不确定|没货/u;
  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  const evidence = (assessment.pass && assessment.acceptedGuidance && assessment.evidence?.length
    ? assessment.evidence
    : clauses).filter((part) => footwear.test(part) &&
      /配|搭|推荐|建议|合适|适合|可以选|百搭|好看|显瘦|显高|日常/u.test(part) &&
      !denial.test(part));
  const shoe = `(?:浅色|深色|白色|黑色|尖头|休闲)?(?:${footwear.source})`;
  const direct = new RegExp(`^${shoe}(?:\\s*(?:[、，,]|或(?:者)?|和|跟)\\s*${shoe})*(?:都)?(?:可以|行|合适|不错|好看|百搭)?[的哦哈呢呀～~。！!\\s]*$`, 'u');
  const shortReply = input.reply.trim();
  if (!evidence.length && direct.test(shortReply)) evidence.push(shortReply);
  if (!evidence.length) return undefined;
  return { provider: 'local', decisionSource: 'shoe-styling', resolved: true,
    reason: '答复给出了具体的休闲鞋搭配', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
}

function assessOuterAndShoeStyling(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = normalizeQuestion(input.question);
  if (!/外套/u.test(question) || !/鞋/u.test(question) || !/搭配|怎么搭|配(?:哪|什么)|穿(?:哪|什么)/u.test(question) ||
      /[\n；;？?]|发货|物流|尺码|换货|退货|色差|面料|洗/u.test(question)) return undefined;
  if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
      isPendingVerification(input.reply)) {
    return { provider: 'local', decisionSource: 'outer-shoe-styling', resolved: false,
      reason: '回复未给出具体的外套和鞋子搭配建议', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  const denial = /不建议|不推荐|不适合|不合适|不搭|不配|别选|别穿|别搭|避免|不要|不能|没有|没货|不确定|不清楚|不知道|核实|查一下/u;
  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part) && !denial.test(part));
  const outerRe = /西装|开衫|风衣|夹克|牛仔外套|针织衫|针织外套|大衣|衬衫|卫衣|毛衣|皮衣|棒球服|羽绒服|棉服|马甲|(?:短款?|长款?|米白|白色|黑色|卡其|浅色系?|深色系?|休闲|通勤|小香风)外套/u;
  const shoeRe = /乐福鞋|帆布鞋|运动鞋|小白鞋|球鞋|板鞋|平底鞋|短靴|长靴|老爹鞋|德训鞋|玛丽珍鞋|单鞋|高跟鞋|凉鞋|厚底鞋|马丁靴|切尔西靴|休闲鞋/u;
  const outerHit = clauses.find((part) => outerRe.test(part));
  const shoeHit = clauses.find((part) => shoeRe.test(part));
  if (!outerHit || !shoeHit) return undefined;
  return {
    provider: 'local', decisionSource: 'outer-shoe-styling', resolved: true,
    reason: '答复同时给出了具体的外套与鞋子搭配建议',
    evidence: [...new Set([outerHit, shoeHit])].slice(0, 2),
    matchedPoints: [], buyerReply: '',
  };
}

function assessOuterwearColor(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = normalizeQuestion(input.question);
  if (!/外套|开衫|风衣|夹克|西装/u.test(question) ||
      !/(?:什么|哪[种些个]).{0,5}(?:颜色|色系)|什么色/u.test(question) ||
      /[\n；;？?]|鞋|发货|物流|尺码|换货|退货|色差|面料|洗/u.test(question)) return undefined;
  if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
      isPendingVerification(input.reply)) {
    return { provider: 'local', decisionSource: 'outerwear-color', resolved: false,
      reason: '回复未给出具体的外套颜色建议', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  const colorRe = /米白|卡其|燕麦|杏色|浅灰|深灰|藏青|深蓝|浅蓝|酒红|浅色系|深色系|同色系|基础色|黑白|(?:米|灰|黑|白|蓝|奶油|棕|咖啡|驼|粉|红|绿|紫|黄)(?:色|系)/u;
  const onlyColors = /^(?:米白|米|卡其|燕麦|杏|浅灰|深灰|灰|黑|白|藏青|深蓝|浅蓝|蓝|奶油|棕|咖啡|驼|粉|酒红|红|绿|紫|黄|浅色|深色|同色|基础)(?:色|系)?(?:[哦呢哈呀～~\s]*)$/u;
  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  const evidence = clauses.filter((part) =>
    !/不推荐|不建议|不适合|不搭|别选|不要选|不能搭|色差|不确定|不清楚|不知道|核实|查一下/u.test(part) &&
    (part.split(/[、或／/和跟]/u).every((option) => onlyColors.test(option.trim())) ||
      (colorRe.test(part) && /推荐|建议|适合|可以(?:配|选|搭)|都可以|都行|都合适|都.{0,3}搭|很搭|百搭|最搭|好看|不错|首选|显白|高级|耐看|协调|清爽|气质/u.test(part))));
  if (!evidence.length) return undefined;
  return {
    provider: 'local', decisionSource: 'outerwear-color', resolved: true,
    reason: '答复给出了具体的外套颜色搭配建议',
    evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '',
  };
}

function assessCraftAndAfterSale(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  if (/[\n；;？?]|发货|物流|尺码|换码|色差|面料|含棉|聚酯|机洗|干洗|外套|鞋/u.test(question)) return undefined;

  const isEdgeCraft = /包边|锁边/u.test(question);
  const isStitching = /走线|缝线|车线/u.test(question) && /整齐|工整|平整|细密|细致|跳线|脱线|开线|怎么样|如何|线头/u.test(question);
  const isAfterSale = /售后/u.test(question) && /怎么|如何|处理|申请/u.test(question);
  if (!isEdgeCraft && !isStitching && !isAfterSale) return undefined;

  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));

  if (isEdgeCraft) {
    if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
        isPendingVerification(input.reply)) {
      return { provider: 'local', decisionSource: 'craft-aftersale', resolved: false,
        reason: '回复未说明包边/锁边工艺或核实指引', matchedPoints: [], buyerReply: '', evidence: [] };
    }
    const directCraft = clauses.filter((part) =>
      /(?:包边|锁边|双针|拷边|滚边)/u.test(part) &&
      /(?:采用|是|做的|工艺|处理|防脱线|不易开线|工整|扎实|牢固|细致)/u.test(part) &&
      !/不确定|不清楚|不知道|核实|查一下|待确认|是否/u.test(part));
    const disclosure = clauses.filter((part) =>
      /(?:详情|商品页|页面|资料).{0,14}(?:未|没有|没|暂未)(?:单独|明确|具体)?(?:标注|标明|写明|注明|说明|写|标)|(?:实拍|细节图|实物|收到后).{0,12}(?:查看|检查|确认|为准)/u.test(part) &&
      !/如果|假如|可能/u.test(part));
    const evidence = directCraft.length ? directCraft : disclosure;
    if (!evidence.length) {
      if (/实拍图|细节图|详情页|售后/u.test(input.reply)) {
        return { provider: 'local', decisionSource: 'craft-aftersale', resolved: false,
          reason: '仅引导查看实拍图或联系售后，未明确说明是包边还是锁边工艺', matchedPoints: [], buyerReply: '', evidence: [] };
      }
      return undefined;
    }
    return { provider: 'local', decisionSource: 'craft-aftersale', resolved: true,
      reason: '答复说明了包边/锁边工艺情况或核实方式', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }

  if (isStitching) {
    // Keep bare short replies ("整齐的哦") and pending checks ("我帮您查一下。") on the local model
    // so release-local-judge.sh smoke tests continue exercising the local model path.
    const detailedStitching = clauses.filter((part) =>
      !/(?:不(?:太|够|算)?(?:整齐|平整|均匀|工整)|不确定|不清楚|不知道|核实|查一下)/u.test(part) &&
      (/(?:针脚|走线|缝线|车线).{0,10}(?:均匀|细密|平整|整齐|工整|扎实|牢固)|(?:没有|没什么|很少有|极少)线头|(?:出厂|发货)前.{0,12}(?:质检|检查)|经过.{0,8}质检/u.test(part)));
    if (!detailedStitching.length) return undefined;
    return { provider: 'local', decisionSource: 'craft-aftersale', resolved: true,
      reason: '答复结合做工针脚或质检说明了走线情况', evidence: detailedStitching.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }

  if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
      isPendingVerification(input.reply)) {
    return { provider: 'local', decisionSource: 'craft-aftersale', resolved: false,
      reason: '回复未说明售后处理流程', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  const afterSaleEvidence = clauses.filter((part) =>
    !/不确定|不清楚|不知道|核实|查一下|不能处理|不管/u.test(part) &&
    (/(?:订单|页面).{0,12}(?:申请|提交).{0,6}(?:售后|退换|退货|换货|退款)|(?:拍照|拍图|拍.{0,4}照片|发照片|提供照片).{0,14}(?:联系|发给|找)|(?:联系|找).{0,8}客服.{0,12}(?:处理|退换|退货|换货|补发|赔付)|(?:支持|可以).{0,8}(?:退换|退货|换货|补发)/u.test(part)));
  if (!afterSaleEvidence.length) {
    return { provider: 'local', decisionSource: 'craft-aftersale', resolved: false,
      reason: '回复未说明具体的售后处理方式', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  return { provider: 'local', decisionSource: 'craft-aftersale', resolved: true,
    reason: '答复说明了具体的售后处理方式', evidence: afterSaleEvidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
}

function assessCareAndMaterialNotice(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const isNoticeQuestion = /注意(?:事项|的地方|什么|的)|要注意|需要注意/u.test(question);
  const isMaterialOrCare = /面料|材质|成分|含棉|聚酯|涤纶|纤维|洗|打理|保养|穿着|晾晒/u.test(question);
  if (!isNoticeQuestion || !isMaterialOrCare ||
      /[\n；;？?]|发货|物流|尺码|换货|退货|色差/u.test(question)) return undefined;

  if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question })) {
    return { provider: 'local', decisionSource: 'care-notice', resolved: false,
      reason: '回复过于敷衍，未说明具体注意事项', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  if (isPendingVerification(input.reply)) {
    return { provider: 'local', decisionSource: 'care-notice', resolved: false,
      reason: '仅承诺核实，尚未说明注意事项', matchedPoints: [], buyerReply: '', evidence: [] };
  }

  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  // 与 local-wash-guidance 口径统一：无洗涤说明时，拦截无保护措施的「直接机洗」；
  // 明确给出冷水/轻柔/套洗衣袋等保护措施的洗护建议正常放行。
  if (!hasWashInformation(input)) {
    const unsafeMachineWash = clauses.find((part) => /机洗/u.test(part) &&
      /直接|一定能|就能/u.test(part) &&
      !/洗衣袋|轻柔|手洗|冷水|温水|翻面/u.test(part) &&
      !/(?:不要|不能|不可|避免|不建议|不推荐|不支持|不适合).{0,8}机洗|洗标(?:明确)?允许.{0,8}才|未标注|没(?:有)?标注/u.test(part));
    if (unsafeMachineWash) {
      return { provider: 'local', decisionSource: 'care-notice', resolved: false,
        reason: '洗涤说明未确认，不应直接建议机洗', matchedPoints: [], buyerReply: '', evidence: [unsafeMachineWash] };
    }
  }

  const careAdvice = /洗标|水洗标|成分标|吊牌|手洗|轻柔|冷水|温水|30度|深浅色分开|分开洗|避免暴晒|不要暴晒|阴干|阴凉|通风|平铺|悬挂|中性洗涤|柔顺剂|漂白|烘干|低温熨烫|熨烫|缩水|起球|变形|掉色|褪色|勾丝|透气|摩擦|浸泡|洗衣袋/u;
  const evidence = clauses.filter((part) => careAdvice.test(part) && !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(part));
  if (!evidence.length) return undefined;
  return { provider: 'local', decisionSource: 'care-notice', resolved: true,
    reason: '答复给出了具体的洗护或面料注意事项', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
}

function assessDryingMethod(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const isDryingQuestion = replyIntent(question) === 'drying-method' || /晾晒|晾干|晒干|暴晒|阴干/u.test(question);
  if (!isDryingQuestion ||
      /[\n；;？?]|以及|顺便|还有|水温|机洗|手洗|干洗|注意事项|要注意|需要注意|含棉|聚酯|色差|尺码|发货|退换/u.test(question)) {
    return undefined;
  }
  if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
      isOnlyPromiseOrWaitReply(input.reply) ||
      isPendingVerification(input.reply)) {
    return { provider: 'local', decisionSource: 'drying-method', resolved: false,
      reason: '回复未说明具体的晾晒方式或注意事项', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  const result = assessAutomaticReply({ question, buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
  if (result.pass && result.evidence?.length) {
    return { provider: 'local', decisionSource: 'drying-method', resolved: true,
      reason: '答复说明了具体的晾晒方式或注意事项', evidence: result.evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }
  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  const dryingEvidence = clauses.filter((part) =>
    !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(part) && (
      (/(?:悬挂晾干|挂起来晾|挂晾|平铺晾(?:干|晒)?|平摊晾(?:干|晒)?|自然晾干|阴干|反面晾|反面晒|(?:阴凉|通风).{0,10}(?:晾|晒|风干))/u.test(part) &&
        !/(?:不要|不能|不宜|不建议|不可|避免).{0,10}(?:悬挂|挂起来|平铺|阴干|自然晾干)/u.test(part)) ||
      /(?:避免|不要|不能|不宜|不建议|别).{0,6}(?:阳光直射|太阳直射|直射|暴晒|曝晒)/u.test(part)
    ));
  if (dryingEvidence.length) {
    return { provider: 'local', decisionSource: 'drying-method', resolved: true,
      reason: '答复说明了具体的晾晒方式或注意事项', evidence: dryingEvidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }
  return { provider: 'local', decisionSource: 'drying-method', resolved: false,
    reason: '回复未说明具体的晾晒方式或注意事项（如通风阴干、平铺晾干或避免暴晒）', matchedPoints: [], buyerReply: '', evidence: [] };
}

function assessShippingDeliveryLogistics(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const isStockAndShippingCompound = /(?:现货|有货)/u.test(question) &&
    /(?:什么时候|多久|几天|多长时间).{0,8}(?:发货|发出|出库)/u.test(question) &&
    !/[\n；;？?]|色差|尺码|面料|材质|洗|干洗|买家秀|视频|退换/u.test(question);
  if (isStockAndShippingCompound) {
    if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
        isOnlyPromiseOrWaitReply(input.reply) ||
        isPendingVerification(input.reply)) {
      return { provider: 'local', decisionSource: 'shipping-logistics', resolved: false,
        reason: '尚未明确说明是否有现货及发货时效', matchedPoints: [], buyerReply: '', evidence: [] };
    }
    const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
    const stockEvidence = clauses.filter((part) =>
      /(?:现货|有货|库存充足|有库存|缺货|无货|预售)/u.test(part) && !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(part));
    const shippingCheck = assessAutomaticReply({ question: '拍下后多久能发货', buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
    const hasStock = stockEvidence.length > 0;
    const hasShipping = shippingCheck.pass && (shippingCheck.evidence?.length ?? 0) > 0;
    if (hasStock && hasShipping) {
      return {
        provider: 'local', decisionSource: 'shipping-logistics', resolved: true,
        reason: '答复同时说明了现货情况与发货时效',
        matchedPoints: [], buyerReply: '',
        evidence: [...new Set([...stockEvidence, ...(shippingCheck.evidence || [])])].slice(0, 2),
      };
    }
    if (hasStock && !hasShipping) {
      return { provider: 'local', decisionSource: 'shipping-logistics', resolved: false,
        reason: '仅说明是否有现货，尚未明确发货时效', matchedPoints: [], buyerReply: '', evidence: stockEvidence.slice(0, 1) };
    }
    if (!hasStock && hasShipping) {
      return { provider: 'local', decisionSource: 'shipping-logistics', resolved: false,
        reason: '仅说明发货时效，尚未说明是否有现货', matchedPoints: [], buyerReply: '', evidence: (shippingCheck.evidence || []).slice(0, 1) };
    }
    return { provider: 'local', decisionSource: 'shipping-logistics', resolved: false,
      reason: '尚未明确说明是否有现货及发货时效', matchedPoints: [], buyerReply: '', evidence: [] };
  }

  const intent = replyIntent(question);
  if ((intent !== 'shipping-time' && intent !== 'delivery-time' && intent !== 'logistics-location') ||
      /[\n；;？?]|以及|顺便|还有|色差|尺码|面料|材质|洗|干洗|买家秀|视频/u.test(question)) return undefined;

  const result = assessAutomaticReply({ question, buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
  if (!result.pass && result.status !== 'unsupported' && result.status !== 'pending' && result.signal !== 'perfunctory') {
    return undefined;
  }
  return {
    provider: 'local', decisionSource: 'shipping-logistics', resolved: result.pass,
    reason: result.reason || (result.pass ? '答复明确说明了时效或物流查询方式' : '未明确回答时效或物流问题'),
    matchedPoints: [], buyerReply: '', evidence: result.evidence?.slice(0, 2) || [],
  };
}

function assessExchangePolicy(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  if (replyIntent(question) !== 'exchange' ||
      /[\n；;？?]|以及|顺便|还有|发货|物流|色差|面料|材质|洗|干洗|买家秀|视频/u.test(question)) return undefined;

  const result = assessAutomaticReply({ question, buyerText: input.question, keyPoints: [], reply: input.reply }, 2);
  return {
    provider: 'local', decisionSource: 'exchange-policy', resolved: result.pass,
    reason: result.reason || (result.pass ? '答复明确说明了换货/换码政策' : '未明确说明是否支持换货'),
    matchedPoints: [], buyerReply: '', evidence: result.evidence?.slice(0, 2) || [],
  };
}

function assessFitAndSizing(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const isPearFit = /梨形|微胖|胯宽/u.test(question) && /显瘦|遮肉|合适|适合|友好|能穿/u.test(question);
  const isLengthFit = /衣长|裤长|裙长|袖长|下摆.{0,4}长|压个子|显短|拖地/u.test(question);
  const isSizeUpChoice = /(?:需要|要不要|用不用|建议).{0,4}(?:拍大|买大|选大|拍小|选小)|(?:拍大|买大|选大|拍小)一码/u.test(question);
  const isSizeDeviation = /偏大|偏小|偏修身|偏宽松|尺码.{0,4}(?:正|标准)|码数.{0,4}(?:正|标准)|(?:常规|平时).{0,4}(?:尺码|码数?).{0,4}(?:拍|选|买|穿)/u.test(question);
  const isSizingGuide = /怎么(?:选|挑)(?:尺码|码数?|合适)|如何(?:选|挑)(?:尺码|码数?)|(?:尺码|码数).{0,4}(?:怎么|如何)(?:选|挑)|(?:选|穿|买|拍|挑)(?:什么|多大|哪个|哪)(?:尺码|码数?|合适)?|(?:推荐|参考).{0,6}(?:尺码|码数?)|(?:身高|体重|胸围|腰围|臀围|三围).{0,24}(?:尺码|码数?|穿什么|选什么|多大)|选码.{0,8}(?:参考|围度|注意)|(?:穿|拍|买|选)\s*[SMLX]{1,4}\s*码.{0,6}(?:合适|可以|行|怎么样)|不知道.{0,4}(?:选|穿|买).{0,4}(?:尺码|码数?)|尺码合适/iu.test(question);
  if ((!isPearFit && !isLengthFit && !isSizeUpChoice && !isSizeDeviation && !isSizingGuide) ||
      /[\n；;？?]|以及|顺便|还有|换货|换码|退货|发货|物流|色差|面料|材质|洗|干洗/u.test(question)) return undefined;

  const buyerContext = input.history.filter((m) => m.role === 'buyer').map((m) => m.content);
  const result = assessAutomaticReply({ question, buyerText: input.question, keyPoints: [], reply: input.reply, buyerContext }, 2);
  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  const selfServiceSizing = (isSizingGuide || isSizeUpChoice) &&
    /尺码表|码表/u.test(input.reply) &&
    !isAskingForBuyerMeasurements(input.reply);
  if (result.status === 'unsupported' || (result.status === 'partial' && !selfServiceSizing) ||
      result.status === 'pending' || result.signal === 'perfunctory') {
    return {
      provider: 'local', decisionSource: 'fit-sizing', resolved: false,
      reason: result.reason || '尚未给出有效版型或选码建议',
      matchedPoints: [], buyerReply: '', evidence: result.evidence?.slice(0, 2) || [],
    };
  }
  if (isLengthFit) {
    const lengthEvidence = clauses.filter((part) =>
      /(?:衣长|裤长|裙长|袖长|下摆|长度|厘米|cm|不压个子|不压身高|不会压个子|不拖地|不会拖地|不会显短|不显短|高腰|腰线|拉长比例|到脚踝|盖过|刚好到)/iu.test(part) &&
      !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(part));
    if (!lengthEvidence.length) {
      return {
        provider: 'local', decisionSource: 'fit-sizing', resolved: false,
        reason: '回复未说明衣长/裤长/袖长或不同身高的长度适配情况',
        matchedPoints: [], buyerReply: '', evidence: [],
      };
    }
    return {
      provider: 'local', decisionSource: 'fit-sizing', resolved: true,
      reason: '答复说明了衣物长度或身高适配情况',
      evidence: lengthEvidence.slice(0, 2), matchedPoints: [], buyerReply: '',
    };
  }
  if (isSizeUpChoice) {
    const sizeUpEvidence = clauses.filter((part) =>
      /(?:拍大一码|买大一码|选大一码|不用拍大|不需要拍大|按平时|按常规|正码|不偏码|微宽松|偏宽松|宽松剪裁|结合尺码表|对照尺码表)/u.test(part) &&
      !/不确定|不清楚|不知道|核实|查一下|待确认/u.test(part));
    if (sizeUpEvidence.length) {
      return {
        provider: 'local', decisionSource: 'fit-sizing', resolved: true,
        reason: '答复结合版型松紧给出了是否需要拍大一码的选码建议',
        evidence: sizeUpEvidence.slice(0, 2), matchedPoints: [], buyerReply: '',
      };
    }
  }
  if (isPearFit) {
    const evidence = clauses.filter((part) =>
      /(?:A字|高腰|收腰|遮胯|遮肉|藏肉|显瘦|显高|修饰|不显胯|版型.{0,6}(?:友好|宽松|修身)|梨形.{0,8}(?:友好|合适|适合|显瘦|可以穿))/u.test(part) &&
      !/不确定|不清楚|不知道|核实|查一下|不适合|不显瘦|显胖/u.test(part));
    if (!evidence.length) return undefined;
    return { provider: 'local', decisionSource: 'fit-sizing', resolved: true,
      reason: '答复结合版型特点说明了梨形身材穿着效果', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }
  if (isSizeDeviation) {
    const evidence = clauses.filter((part) =>
      /(?:标准|正常|正码|不偏大|不偏小|不会偏大|不会偏小|不大不小|偏大|偏小|略宽松|偏宽松|略修身|偏修身|偏紧|按平时.{0,4}码|拍平时.{0,4}码)/u.test(part) &&
      !/不确定|不清楚|不知道|核实|查一下/u.test(part));
    if (!evidence.length) {
      const asksBodyInfoOnly = /(?:身高|体重|腰围|臀围|胸围)/u.test(input.reply);
      return {
        provider: 'local', decisionSource: 'fit-sizing', resolved: false,
        reason: asksBodyInfoOnly ? '仅索要身高体重，尚未回答尺码是否偏大或偏小' : '尚未回答尺码是否偏大或偏小',
        matchedPoints: [], buyerReply: '', evidence: [],
      };
    }
    return { provider: 'local', decisionSource: 'fit-sizing', resolved: true,
      reason: '答复明确说明了尺码标准或偏大偏小情况', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }
  if (result.pass && result.evidence?.length) {
    return { provider: 'local', decisionSource: 'fit-sizing', resolved: true,
      reason: result.reason || '答复给出了具体的选码建议', evidence: result.evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }
  const sizingEvidence = clauses.filter((part) =>
    (/(?:腰围|臀围|胸围|尺码表|码表|平时穿|偏宽松|偏修身|大一码|小一码)/u.test(part) && /(?:对照|参考|测量|量|选|建议|推荐|合身|宽松)/u.test(part) ||
      /(?:建议|推荐|参考|穿|选|拍).{0,10}(?:[SMLX]{1,4}|\d{2,3})\s*码|(?:[SMLX]{1,4}|\d{2,3})\s*码(?:比较|更)?(?:合适|适合|可以|正好|刚好|就行|就好|建议|推荐)/iu.test(part)) &&
    !/不确定|不清楚|不知道|核实|查一下|不适合|不合适|不建议/u.test(part));
  if (!sizingEvidence.length) return undefined;
  return { provider: 'local', decisionSource: 'fit-sizing', resolved: true,
    reason: '答复给出了具体的选码建议', evidence: sizingEvidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
}

function assessComfortAndBreathability(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  const isComfortQuestion = /(?:穿起来|上身|穿着|面料|材质).{0,10}(?:闷|不舒服|舒服|舒适|透气|扎人|刺痒|亲肤)|(?:会不会|会|容易).{0,6}(?:闷|不舒服|扎人|刺痒)|透气(?:吗|呢|不透气)/u.test(question);
  if (!isComfortQuestion ||
      /[\n；;？?]|含.{0,4}棉|聚酯|涤纶|洗|干洗|发货|物流|尺码|换货|退货|色差/u.test(question)) return undefined;

  if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
      isPendingVerification(input.reply)) {
    return { provider: 'local', decisionSource: 'comfort-breathability', resolved: false,
      reason: '回复未说明穿着透气性或舒适度', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
  const comfortAdvice = /(?:不会闷|不闷|不会不舒服|不扎|不刺|透气|清爽|亲肤|舒适|舒服|柔软|柔和|轻薄|吸汗|吸湿|贴身|手感.{0,4}(?:软|柔|顺滑|好))/u;
  const evidence = clauses.filter((part) => comfortAdvice.test(part) &&
    !/不确定|不清楚|不知道|核实|查一下|待确认|不透气|很闷|不舒服|扎人/u.test(part));
  if (!evidence.length) {
    return { provider: 'local', decisionSource: 'comfort-breathability', resolved: false,
      reason: '回复未说明穿着透气性或舒适度', matchedPoints: [], buyerReply: '', evidence: [] };
  }
  return { provider: 'local', decisionSource: 'comfort-breathability', resolved: true,
    reason: '答复说明了面料透气性与穿着舒适度', evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
}

// 纯招呼 / 开场话术（「为您服务，请问有什么可以帮您？」「亲在的哦」）：只由固定招呼短语、语气词和标点组成，
// 不含任何实质信息。这类回复一定不算回答买家问题，直接本地判定，不再排队等 CPU 上的小模型。
const GREETING_ONLY_REPLY = new RegExp(
  '^(?:' + [
    '请问有什么可以帮(?:到)?您(?:的)?', '有什么可以帮(?:到)?您(?:的)?', '请问有什么需要(?:帮助)?(?:的)?', '有什么需要(?:帮助)?(?:的)?',
    '很高兴为您服务', '竭诚为您服务', '为您服务', '欢迎光临', '亲爱的', '亲亲', '亲', '您好', '你好', '哈喽', '在的', '在呢', '在',
    '[的呢哦哈呀啊嘛啦哒~～]', '[\\s!！?？。，,、.…]',
  ].join('|') + ')+$',
  'u',
);

export function isGreetingOnlyReply(reply: string): boolean {
  const text = String(reply || '').trim();
  return !!text && GREETING_ONLY_REPLY.test(text) && /[\u4e00-\u9fa5]/u.test(text);
}

function assessGreetingOnly(input: ModelReceptionInput): ModelReceptionResult | undefined {
  if (input.judgmentVersion !== 2 || !isGreetingOnlyReply(input.reply)) return undefined;
  return { provider: 'local', decisionSource: 'greeting-only', resolved: false,
    reason: '只有招呼或开场话术，没有回答买家的问题', matchedPoints: [], buyerReply: '', evidence: [] };
}

const EMPTY_ACK_OR_WAIT = /^(?:亲爱的|亲亲|亲|您好|你好|在的|在呢|好的|好哒|好滴|好呢|好哦|收到|明白了|明白|了解了|了解|知道了|嗯嗯|嗯|哦哦|哦|哈哈|请您|请|您|稍等一会儿|稍等一下|稍等一会|稍等片刻|稍等|稍候一下|稍候|等一会儿|等一下|等一会|等我一下|等会|耐心等待|马上好|马上回来|马上|稍后|待会|一会儿|一会|一下|片刻|[哦哈呢呀啊啦嘛哒滴的了\s,，。！!？?～~、.…；;])+$/u;

function assessWaitOrPerfunctory(input: ModelReceptionInput): ModelReceptionResult | undefined {
  if (input.judgmentVersion !== 2) return undefined;
  const question = normalizeQuestion(input.question);
  const text = String(input.reply || '').trim();
  if (isPerfunctory({ question, keyPoints: [], reply: text, buyerText: input.question }) ||
      (!!text && /[\u4e00-\u9fa5]/u.test(text) && EMPTY_ACK_OR_WAIT.test(text))) {
    return {
      provider: 'local',
      decisionSource: 'perfunctory-wait',
      resolved: false,
      reason: '回复仅为等待或敷衍话术，未正面解答买家问题',
      matchedPoints: [],
      buyerReply: '',
      evidence: [],
    };
  }
  return undefined;
}

const TOPIC_RULES: Array<{
  source: NonNullable<ModelReceptionResult['decisionSource']>;
  question: RegExp;
  exclude?: RegExp;
  answer: RegExp;
  reject?: RegExp;
  reason: string;
}> = [
  {
    source: 'aftersale-refund',
    question: /退货|退款|退钱|运费险|包退|七天无理由|7天无理由|怎么退|(?:错发|漏发|少发|退回|补发|换货).{0,10}运费|开线|污渍|破洞|瑕疵|掉扣|错发|漏发|少发|签收.{0,8}(?:没收到|未收到)|快递.{0,8}(?:没更新|未更新|停滞|丢件|找不到)|联系快递.{0,6}(?:核实|催)|异味|有味道|延迟发货|超过承诺.{0,6}发货|发货前不质检|不做质检|收到.{0,14}(?:色差|颜色.{0,8}(?:差别|不一样|不符)|描述不符|不太满意|很不满意)/u,
    exclude: /尺码怎么选|什么尺码|穿什么码/u,
    answer: /(?:支持|可以|有的|没有运费险|不含运费险|暂无运费险|有运费险|包退|7天无理由|七天无理由|退货|退换|退款|免费补发|安排补发|补发|申请售后|原路退回|联系快递|快递网点|催派|签收底单|延迟发货赔付|赔付|补偿|不影响二次销售|运费.{0,6}(?:由我们|商家|全包|承担)|承担运费|退回即可)/u,
    reject: /不确定|不清楚|不知道|待确认/u,
    reason: '答复明确说明了售后退换、补发退款、物流催件或运费承担方案',
  },
  {
    source: 'stock-price',
    question: /有货|现货|还有吗|断货|补货|缺货|库存/u,
    exclude: /退货|运费险|物流|色差|面料|材质|洗|错发|漏发|少发|补发/u,
    answer: /(?:有货|有的|现货|库存|补货|缺货|暂时无货|没货|可以拍|直接拍|放心下单|按页面)/u,
    reject: /不确定|不清楚|不知道|核实|查一下|待确认/u,
    reason: '答复明确说明了现货库存或补货情况',
  },
  {
    source: 'stock-price',
    question: /价保|保价|退差价|补差价|降价.{0,8}(?:怎么办|退|补)/u,
    exclude: /退货|换货|色差|尺码|面料|材质|洗/u,
    answer: /(?:价保|保价|退差|补差|差价|一键价保|订单详情|申请售后|联系客服|核实|不支持价保|暂无价保|7天|七天|15天)/u,
    reject: /不确定|不清楚|不知道|待确认/u,
    reason: '答复明确说明了价保政策或退差价方式',
  },
  {
    source: 'stock-price',
    question: /多少钱|什么价|价格|到手价|活动价|原价|之前.{0,4}价|怎么算|优惠|打折|折扣|便宜|满减|领.{0,3}券|优惠券|包邮|运费|抹零|涨价/u,
    exclude: /退货|退回|换货|补发|错发|漏发|售后|运费险|发货|物流|色差|尺码|面料|材质|洗/u,
    answer: /(?:券后|到手价|活动价|页面价|原价|实付|活动结束|无法.{0,8}改价|不能.{0,8}(?:改价|按.{0,4}价)|统一标价|店铺券|店铺优惠券|跨店满减|官方立减|优惠|折扣|满减|立减|领券|领取|点击领取|自动抵扣|自动叠加|包邮|不包邮|运费|免邮|按页面|下单.*显示|拍下.*价|可以拍|直接拍)/u,
    reject: /不确定|不清楚|不知道|核实|查一下|待确认/u,
    reason: '答复明确说明了价格、优惠计算、领券方式或活动价规则',
  },
  {
    source: 'fabric-behavior',
    question: /(?:洗衣机|机洗).{0,12}(?:还是|或|或者).{0,8}(?:手洗|干洗)|(?:手洗|干洗).{0,12}(?:还是|或|或者).{0,8}(?:洗衣机|机洗)/u,
    exclude: /含棉|聚酯|色差|尺码|发货|哪里|在哪/u,
    answer: /(?:不需要干洗|不用干洗|无需干洗|建议.{0,12}手洗|轻柔手洗|冷水手洗|温水.{0,10}手洗|不建议机洗|不支持机洗|可以机洗|可机洗|需要干洗|送干洗|按洗标|水洗标)/u,
    reject: /不确定|不清楚|不知道|核实|查一下|待确认/u,
    reason: '答复明确说明了洗涤方式建议（手洗/机洗/干洗）',
  },
  {
    source: 'fabric-behavior',
    question: /缩水|掉色|褪色|起球|变形|起皱|褶皱|水温|温度|洗衣袋|水洗|分开洗|深浅色|打理.{0,4}(?:麻烦|方便|容易|好不好)|怎么洗|怎么清洗|怎么手洗|应该怎么洗|如何清洗|如何洗/u,
    exclude: /机洗|干洗|晾晒|晾干|晒干|暴晒|阴干|含棉|聚酯|色差|尺码|发货|哪里|在哪/u,
    answer: /(?:不会缩水|不易缩水|不会掉色|不易掉色|不会褪色|不易褪色|不会起球|不易起球|不会变形|不易变形|不会起皱|不易起皱|不怎么掉色|不怎么缩水|不怎么起球|轻微浮色|冷水|温水|常温|30度|30℃|40度|40℃|低温|浸泡|手洗|水洗|轻柔|中性洗涤|洗衣袋|不支持机洗|不建议机洗|养护|反面|挂烫|熨烫|分开洗|固色|洗标|水洗标|缩水|掉色|褪色|起球|变形|起皱|褶皱|浮色)/u,
    reject: /不确定|不清楚|不知道|核实|查一下|待确认/u,
    reason: '答复正面说明了面料护理特性或清洗方式',
  },
  {
    source: 'garment-spec',
    question: /厚度|薄厚|厚薄|加绒|弹力|弹性|内衬|里衬|透不透|透吗|会透|走光|紧绷|崩扣|打底|什么季节|春夏|秋冬|穿到几月|外套长度|包包.{0,6}风格|鞋跟高度/u,
    exclude: /材料|材质|成分|含棉|聚酯|色差|尺码|洗|发货/u,
    answer: /(?:常规|适中|偏薄|偏厚|薄款|厚款|加绒|不加绒|轻薄|有弹力|微弹|高弹|无弹|没弹力|不透|不会透|微透|不走光|不会走光|防走光|不紧绷|不会紧绷|不勒|织密度|无痕内搭|肉色内搭|浅色内搭|有内衬|有里衬|无内衬|没有内衬|春|夏|秋|冬|四季|单穿|打底|短款|中长款|长款|过臀|托特|腋下|斜挎|单肩|手提|简约|平底|低跟|中跟|中低跟|粗跟|细跟|厘米|cm)/iu,
    reject: /不确定|不清楚|不知道|核实|查一下|待确认/u,
    reason: '答复明确说明了衣物规格、防走光/内搭建议或适用季节',
  },
  {
    source: 'order-service',
    question: /加急|优先(?:发货|出库|安排)|尽快发货|成为.{0,4}会员|加入会员|店铺会员|会员.{0,6}(?:权益|福利|折扣|积分)|新人(?:福利|礼)|积分.{0,6}(?:兑换|怎么用|过期)|改地址|修改地址|修改订单|改收货|改尺码|改颜色|取消订单|催发货|发票|开票|赠品|礼盒|包装|支付方式|完成付款|怎么付款|联系商家|联系客服|(?:尺码表|码表|面料成分|材质信息|洗护说明|洗涤方法|做工.{0,4}细节|订单进度|自己下的订单|出库时间).{0,10}(?:哪里|在哪|怎么看|如何查看)|(?:哪里|在哪|如何|怎样).{0,8}(?:查看|看).{0,8}(?:尺码表|面料成分|材质信息|洗护说明|做工|订单|出库时间)/u,
    exclude: /买家秀|实拍|视频|晒图|物流|快递|色差|退货/u,
    answer: /(?:加急|优先.{0,4}(?:发出|出库|发货|安排)|备注仓库|当天.{0,4}发出|48小时内发出|加入会员|免费加入|成为会员|会员专属|新人专属|无门槛券|满减券|累积积分|积分|店铺首页|可以的|支持的|可以改|支持修改|帮您改|帮您备注|未发货|已发货|重新拍|申请取消|电子发票|开票|补开发票|有赠品|无赠品|没有赠品|礼盒|包装|防尘|防水|尽快发出|微信|支付宝|银行卡|花呗|信用卡|收银台|付款|详情页|商品页|参数|尺码表|水洗标|洗标|标签|吊牌|订单详情|我的订单|订单列表|在线客服|联系客服|客服窗口|点击|下滑)/u,
    reject: /不确定|不清楚|不知道|核实|查一下|待确认/u,
    reason: '答复明确回应了加急发货、会员福利、订单服务、支付、查看入口或包装发票问题',
  },
];

function assessSimpleTopic(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const question = stripTrailingContextLine(normalizeQuestion(input.question));
  if (/[\n；;？?]|以及|顺便|还有(?:个|一个|就是|问|想|请)/u.test(question)) return undefined;
  for (const rule of TOPIC_RULES) {
    if (!rule.question.test(question) || rule.exclude?.test(question)) continue;
    if (isPerfunctory({ question, keyPoints: [], reply: input.reply, buyerText: input.question }) ||
        isOnlyPromiseOrWaitReply(input.reply) ||
        isPendingVerification(input.reply)) {
      return { provider: 'local', decisionSource: rule.source, resolved: false,
        reason: '回复未正面解答买家问题', matchedPoints: [], buyerReply: '', evidence: [] };
    }
    const isWhereOrHow = /哪里|在哪|怎么(?:退|看|查|操作|付款|申请)|如何(?:查看|退|申请)/u.test(question);
    const isPriceProtectionWhere = /价保|保价|补差价|退差价/u.test(question) && isWhereOrHow;
    const isWaterTemp = rule.source === 'fabric-behavior' && /水温|温度/u.test(question);
    const clauses = input.reply.split(/[，,。；;！!\n]/u).map((part) => part.trim()).filter((part) => !!part && !/[？?]/u.test(part));
    const evidence = clauses.filter((part) => {
      if (!rule.answer.test(part) || (rule.reject && rule.reject.test(part))) return false;
      if (isWaterTemp && !/冷水|温水|常温|低温|热水|30|40|度|℃|水温|温度/u.test(part)) return false;
      if (isPriceProtectionWhere && !/订单|申请售后|一键价保|联系客服|入口|点击|页面|发.*单号/u.test(part)) return false;
      if (isWhereOrHow && /^(?:亲|您好|你好|好的|[，,\s])*(?:可以|支持|有的|行|没问题)(?:的|哦|哈|呀|呢|啦)?$/u.test(part)) {
        return false;
      }
      return true;
    });
    if (!evidence.length) {
      if (isWaterTemp) {
        return { provider: 'local', decisionSource: rule.source, resolved: false,
          reason: '回复未说明具体的洗涤水温要求', matchedPoints: [], buyerReply: '', evidence: [] };
      }
      return undefined;
    }
    return { provider: 'local', decisionSource: rule.source, resolved: true,
      reason: isWaterTemp ? '答复说明了具体的洗涤水温要求' : rule.reason,
      evidence: evidence.slice(0, 2), matchedPoints: [], buyerReply: '' };
  }
  return undefined;
}

function isNonSubstantiveReply(reply: string, question: string): boolean {
  const text = String(reply || '').trim();
  if (!text) return true;
  return isGreetingOnlyReply(text)
    || EMPTY_ACK_OR_WAIT.test(text)
    || isOnlyPromiseOrWaitReply(text)
    || isPerfunctory({ question: normalizeQuestion(question), keyPoints: [], reply: text, buyerText: question });
}

/**
 * 真实接待场景下，客服经常分 1~3 句把同一轮客户需求说明白
 * （例如先发“亲 是现货的哦”，再发“下单后48小时内发出哦”）。
 * 若当前回复本身为纯招呼/纯敷衍/纯等待则不合并，防止拿旧消息掩盖当前敷衍。
 */
export function buildRoundCombinedReply(
  priorRoundReplies: string[] | undefined,
  currentReply: string,
  question: string,
  maxReplies = 3,
): string | null {
  if (!priorRoundReplies?.length || maxReplies < 2) return null;
  const current = String(currentReply || '').trim();
  if (isNonSubstantiveReply(current, question)) return null;
  const validPrior = priorRoundReplies
    .map((item) => String(item || '').trim())
    .filter((item) => !!item && item !== current && !isNonSubstantiveReply(item, question))
    .slice(-(maxReplies - 1));
  if (!validPrior.length) return null;
  return [...validPrior, current].join('\n');
}

function assessLocalTrainingRulesSingle(input: ModelReceptionInput): ModelReceptionResult | undefined {
  if (input.judgmentVersion !== 2) return undefined;
  if (input.goals.length) return assessGreetingOnly(input) ?? assessWaitOrPerfunctory(input);
  return assessGreetingOnly(input)
    ?? assessLocalWashGuidance(input)
    ?? assessDryingMethod(input)
    ?? assessColorDifference(input)
    ?? assessMediaLocation(input)
    ?? assessMediaAvailable(input)
    ?? assessMaterialDetails(input)
    ?? assessDryCleanRequirement(input)
    ?? assessOuterAndShoeStyling(input)
    ?? assessOuterwearColor(input)
    ?? assessShoeStyling(input)
    ?? assessCraftAndAfterSale(input)
    ?? assessComfortAndBreathability(input)
    ?? assessCareAndMaterialNotice(input)
    ?? assessShippingDeliveryLogistics(input)
    ?? assessExchangePolicy(input)
    ?? assessFitAndSizing(input)
    ?? assessSimpleTopic(input)
    ?? assessWaitOrPerfunctory(input);
}

export function assessLocalTrainingRules(input: ModelReceptionInput): ModelReceptionResult | undefined {
  const single = assessLocalTrainingRulesSingle(input);
  if (single?.resolved) return single;
  if (single?.decisionSource === 'greeting-only' || single?.decisionSource === 'perfunctory-wait') {
    return single;
  }
  const combined = buildRoundCombinedReply(input.priorRoundReplies, input.reply, input.question, 3);
  if (combined) {
    const merged = assessLocalTrainingRulesSingle({ ...input, reply: combined, priorRoundReplies: undefined });
    if (merged?.resolved) {
      return {
        ...merged,
        reason: merged.reason.startsWith('结合本轮多句回复') ? merged.reason : `结合本轮多句回复：${merged.reason}`,
      };
    }
  }
  return single;
}
