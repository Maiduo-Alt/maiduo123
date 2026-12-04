import { createRng } from './rng';
import { isQuestionCompatibleWithCategory } from './product-consistency';
import { ScriptQuestion } from './types';

export interface ScriptVariationContext {
  bgName?: string | null;
  bgDescription?: string | null;
  productTitle?: string | null;
  productCategory?: string | null;
  styleCode?: string | null;
  stage?: string | null;
  variantIndex?: number;
  seed?: number;
}

export interface AutoBackgroundCandidate {
  id: number;
  name: string;
  description?: string | null;
  category?: string | null;
}

function hashText(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick<T>(items: T[], rng: () => number, offset = 0): T {
  if (!items.length) throw new Error('pick requires non-empty array');
  const idx = (Math.floor(rng() * items.length) + offset) % items.length;
  return items[idx];
}

/** 从商品标题中提取自然口语称呼，用于把泛泛的「这款/这件」替换得更贴合具体商品。 */
export function extractGarmentPhrase(productTitle?: string | null): string | null {
  const title = String(productTitle || '').trim();
  if (!title) return null;
  const rules: Array<[RegExp, string]> = [
    [/连衣裙/u, '这条连衣裙'],
    [/半身裙/u, '这条半身裙'],
    [/牛仔短裤|热裤/u, '这条牛仔短裤'],
    [/牛仔裤/u, '这条牛仔裤'],
    [/阔腿裤/u, '这条阔腿裤'],
    [/西裤|长裤|九分裤/u, '这条裤子'],
    [/针织开衫/u, '这件针织开衫'],
    [/毛衣|针织衫/u, '这件针织衫'],
    [/风衣/u, '这件风衣'],
    [/毛呢大衣|大衣/u, '这件大衣'],
    [/羽绒服/u, '这件羽绒服'],
    [/西装外套|西装/u, '这件西装外套'],
    [/卫衣/u, '这件卫衣'],
    [/衬衫/u, '这件衬衫'],
    [/吊带|背心/u, '这件吊带'],
    [/打底衫/u, '这件打底衫'],
    [/T恤|短袖/u, '这件T恤'],
    [/夹克|外套/u, '这件外套'],
  ];
  for (const [pattern, phrase] of rules) {
    if (pattern.test(title)) return phrase;
  }
  return null;
}

interface PersonaFraming {
  pattern: RegExp;
  presaleOpeners: string[];
  aftersaleOpeners: string[];
  followUpLeads: string[];
  duplicateCheck: RegExp;
}

const PERSONA_FRAMINGS: PersonaFraming[] = [
  {
    pattern: /小个子|娇小|155/u,
    presaleOpeners: ['我个子偏娇小不到158，', '身高155左右想挑件显比例的，', '小个子平时买衣服最怕压身高，'],
    aftersaleOpeners: ['我个子比较娇小，刚试穿完有点纠结，', '刚收到试了下，对小个子来说不太合预期，'],
    followUpLeads: ['顺便确认下，', '还有点拿不准想问问，', '再多问一句，'],
    duplicateCheck: /155|158|娇小|小个子/u,
  },
  {
    pattern: /高个子|170|172/u,
    presaleOpeners: ['我身高170出头平时买衣服老怕偏短，', '高个子女生选码比较在意衣长袖长，', '我个子172左右，想先问清楚，'],
    aftersaleOpeners: ['我身高170多，刚收到试穿发现不太合身，', '刚试完发现对高个子不算友好，'],
    followUpLeads: ['顺便再确认一下，', '还有一点比较在意，', '再问下，'],
    duplicateCheck: /170|172|高个子/u,
  },
  {
    pattern: /梨形|微胖|胯宽|大码/u,
    presaleOpeners: ['我偏梨形身材下半身稍微有点肉，', '微胖身材平时挑版型挺怕显壮的，', '我腰细胯宽，想先了解下版型，'],
    aftersaleOpeners: ['我偏微胖梨形身材，收到试穿有点不太对劲，', '刚试穿完感觉腰臀这块不太合适，'],
    followUpLeads: ['顺便帮我看看，', '还有上身包容度这块，', '再确认下，'],
    duplicateCheck: /梨形|微胖|假胯宽/u,
  },
  {
    pattern: /产后|肚腩|小肚子/u,
    presaleOpeners: ['产后腰腹还稍微有点肉，想挑件舒适遮肉的，', '我小肚子稍微明显一点，穿衣比较在意腰腹设计，', '平时想藏住小肚腩又不想太紧绷，'],
    aftersaleOpeners: ['刚试穿发现腰腹这块不太自在，', '收到试了一下，上身效果和我想的不太一样，'],
    followUpLeads: ['顺便问一句，', '还有穿着舒适度这块，', '再多了解下，'],
    duplicateCheck: /产后|小肚子|小肚腩/u,
  },
  {
    pattern: /苹果型|宽肩|大胸/u,
    presaleOpeners: ['我上身稍微偏丰满、肩膀有点宽，', '苹果型身材挑上衣比较怕显壮显紧，', '平时买上衣总担心胸围和肩宽卡着，'],
    aftersaleOpeners: ['刚收到试穿，感觉上身肩胸位置不太合身，', '试了一下前襟和肩线这边有点别扭，'],
    followUpLeads: ['顺便确认下，', '还有上身活动度这块，', '再问下，'],
    duplicateCheck: /宽肩|胸围|苹果型/u,
  },
  {
    pattern: /黄黑皮|黄皮|显白/u,
    presaleOpeners: ['我肤色稍微偏黄，平时挑颜色很怕踩雷，', '想买个素颜也能撑住、显气色的款式，', '黄黑皮选衣服比较谨慎，想先问下，'],
    aftersaleOpeners: ['收到实物试了下，感觉上身和我肤色不太搭，', '刚拆开试穿，实际效果跟我想象中有点落差，'],
    followUpLeads: ['顺便帮我参考下，', '还有实际观感这块，', '再多问下，'],
    duplicateCheck: /黄皮|黄黑皮|肤色偏黄/u,
  },
  {
    pattern: /通勤|办公|上班/u,
    presaleOpeners: ['打算买来平时上班通勤穿，', '想挑件办公室日常能穿、好打理的，', '工作日通勤穿得多，想先确认下，'],
    aftersaleOpeners: ['本来买来上班通勤穿的，刚收到有点问题，', '刚拆开试穿，感觉上班穿不太合适，'],
    followUpLeads: ['顺便问下，', '还有平时上班穿这块，', '再确认一句，'],
    duplicateCheck: /通勤|上班|办公室/u,
  },
  {
    pattern: /面试|正式/u,
    presaleOpeners: ['过两天有个比较正式的场合要穿，', '想挑件见客户或者面试穿都得体的，', '这次想买件质感利落些的款式，'],
    aftersaleOpeners: ['我是买来正式场合急着穿的，收到发现有点状况，', '刚拆开检查，正式场合穿怕不够体面，'],
    followUpLeads: ['顺便核实下，', '还有上身质感这块，', '再确认下，'],
    duplicateCheck: /面试|正式场合|见客户/u,
  },
  {
    pattern: /约会|聚会|上镜|拍照/u,
    presaleOpeners: ['周末准备约会聚会穿，比较在意上镜效果，', '打算和朋友出门拍照穿，想挑件有质感的，', '准备周末约会穿，想先了解清楚，'],
    aftersaleOpeners: ['本来打算约会穿的，收到试了下有点失望，', '刚试穿拍了张照，发现效果和预期不太一样，'],
    followUpLeads: ['顺便问一下，', '还有上身细节这块，', '再多问一句，'],
    duplicateCheck: /约会|聚会|拍照|上镜/u,
  },
  {
    pattern: /周末|休闲|出差|旅行|外出/u,
    presaleOpeners: ['准备周末出门逛街或者短途出行穿，', '打算带去出差旅行穿，想要舒服省心一点，', '平时周末休闲穿为主，想先问问，'],
    aftersaleOpeners: ['本来准备出门带着穿的，刚收到发现有点情况，', '拆开试了下，感觉外出穿不太顺手，'],
    followUpLeads: ['顺便确认下，', '还有出门穿着方不方便，', '再问一句，'],
    duplicateCheck: /周末|出差|旅行|旅游/u,
  },
  {
    pattern: /换季/u,
    presaleOpeners: ['现在换季早晚温差挺大的，想添件实用的，', '最近换季整理衣柜，想买件能多穿一阵的，', '换季穿衣拿不准厚薄，想先问下，'],
    aftersaleOpeners: ['买来换季穿的，收到试了一下感觉不太合适，', '刚收到货，发现和换季需求有点偏差，'],
    followUpLeads: ['顺便问下，', '还有跨季实穿这块，', '再了解下，'],
    duplicateCheck: /换季|温差/u,
  },
  {
    pattern: /急需|赶时间|节前/u,
    presaleOpeners: ['我过两天出门急着穿，想先快速确认下，', '时间比较紧想早点定下来，请问，', '赶着穿怕买错耽误事，先问清楚，'],
    aftersaleOpeners: ['我这边挺着急用的，结果收到货遇到问题了，', '赶着要穿结果拆开不太满意，急着问下，'],
    followUpLeads: ['再抓紧确认下，', '还有一点麻烦一起说下，', '顺便问下，'],
    duplicateCheck: /急着|赶时间|过两天/u,
  },
  {
    pattern: /挑剔|谨慎|多疑|耐穿|打理|面料/u,
    presaleOpeners: ['我买衣服比较看重面料质感和细节做工，', '平时比较在意耐穿和好不好打理，先问仔细点，', '下单前习惯把细节问透，免得来回退换，'],
    aftersaleOpeners: ['我买东西比较看重细节，收到检查了一下不太满意，', '刚仔细检查完实物，发现有几处不太理想，'],
    followUpLeads: ['还有细节方面再确认下，', '顺便核实一下，', '我再多确认一句，'],
    duplicateCheck: /细节做工|在意做工|看重细节/u,
  },
  {
    pattern: /学生|平价|比价|优惠/u,
    presaleOpeners: ['预算有限想挑件耐穿、性价比高一点的，', '对比了好几家看中你们这款，想先确认下，', '想买件百搭实穿不踩雷的，请问，'],
    aftersaleOpeners: ['对比了好久才在你们家下单的，收到发现有点落差，', '刚收到货，感觉和预期性价比有点差距，'],
    followUpLeads: ['顺便再问下，', '还有一点想对比下，', '再确认下，'],
    duplicateCheck: /预算|性价比|对比了好/u,
  },
  {
    pattern: /宝妈|带娃/u,
    presaleOpeners: ['平时要带娃活动比较多，想买件舒服好打理的，', '日常照顾家里走动频繁，穿衣偏重实用耐穿，'],
    aftersaleOpeners: ['平时带娃挺忙的，不想来回折腾，收到发现有点不合适，'],
    followUpLeads: ['顺便问下，', '还有日常好不好打理，', '再确认下，'],
    duplicateCheck: /带娃/u,
  },
  {
    pattern: /爽快|直接/u,
    presaleOpeners: ['直接问几个重点，', '省点时间直接确认下，', '麻烦直接给个准话，'],
    aftersaleOpeners: ['直说吧，刚收到货遇到点问题，', '直接问怎么处理，'],
    followUpLeads: ['再直接问下，', '顺便确认，', '还有，'],
    duplicateCheck: /直接问|直说/u,
  },
  {
    pattern: /长辈|父母/u,
    presaleOpeners: ['想买来送给家里长辈穿，比较看重舒服得体，', '打算挑件送给妈妈/长辈的礼物，先帮我确认下，'],
    aftersaleOpeners: ['本来买来送长辈的，收到发现不太合适，', '给家里人买的刚拆开有点情况，'],
    followUpLeads: ['顺便替长辈确认下，', '还有礼盒和尺码这块，', '再问下，'],
    duplicateCheck: /长辈|父母|妈妈/u,
  },
  {
    pattern: /恋人|闺蜜|送礼|礼物/u,
    presaleOpeners: ['打算买来送闺蜜当礼物，比较看重颜值和质感，', '想挑件送人有仪式感的款式，先了解下，'],
    aftersaleOpeners: ['这件本来准备送人的，收到发现有点小状况，', '买来送礼的刚拆包检查不太满意，'],
    followUpLeads: ['顺便问下送礼这块，', '还有包装细节再确认下，', '再多问一句，'],
    duplicateCheck: /闺蜜|送礼|送人|礼物/u,
  },
  {
    pattern: /品牌偏好|知名品牌/u,
    presaleOpeners: ['平时买衣服比较认品质和售后保障，先核实下，', '看中你们店口碑不错，想把细节确认清楚，'],
    aftersaleOpeners: ['冲着品质口碑在你们家买的，收到有点落差，', '平时挺信任你们家品质的，这次遇到点问题，'],
    followUpLeads: ['再核实下品质这块，', '顺便确认下售后保障，', '还有一点想问下，'],
    duplicateCheck: /品牌|口碑/u,
  },
  {
    pattern: /居家/u,
    presaleOpeners: ['主要想买来平时居家或者楼下散步穿，舒服最重要，', '想挑件在家穿轻松自在、好洗好打理的，'],
    aftersaleOpeners: ['本来买来日常居家穿的，刚收到试了下不太舒服，'],
    followUpLeads: ['顺便问下日常洗护，', '还有穿着舒适度这块，', '再确认下，'],
    duplicateCheck: /居家|在家穿/u,
  },
  {
    pattern: /运动|健身/u,
    presaleOpeners: ['打算平时散步或者轻运动的时候穿，在意透气不闷汗，', '想要活动方便、弹性好一点的款式，先问下，'],
    aftersaleOpeners: ['买来活动穿着的，刚试穿感觉不太顺手，'],
    followUpLeads: ['顺便问下弹性活动度，', '还有透气这块再确认下，', '再问一句，'],
    duplicateCheck: /运动|健身|闷汗/u,
  },
  {
    pattern: /第一次网购|新手/u,
    presaleOpeners: ['我平时很少在网上买衣服，不太懂怎么挑，麻烦帮我看下，', '第一次网购这类款式有点拿不准，想先问清楚，'],
    aftersaleOpeners: ['我不太熟悉线上售后流程，刚收到发现有点不合适，'],
    followUpLeads: ['不好意思再多问一句，', '顺便麻烦教我确认下，', '还有一点不太懂，'],
    duplicateCheck: /第一次网购|很少在网上买|不太懂/u,
  },
  {
    pattern: /老买家|熟客/u,
    presaleOpeners: ['老顾客回购啦，废话不多说直接确认几个关键点，', '之前在你们家买过，这款先核实下细节，'],
    aftersaleOpeners: ['在你们家买过好几次了，这单刚收到遇到点情况，'],
    followUpLeads: ['顺便再确认下，', '还有一点直接说下，', '再核实一句，'],
    duplicateCheck: /老顾客|熟客|买过好几次/u,
  },
  {
    pattern: /价格敏感|等优惠/u,
    presaleOpeners: ['关注这款好一阵了，想看看现在入手划不划算，', '准备趁活动下单，先确认下细节和优惠，'],
    aftersaleOpeners: ['蹲活动下单的，结果收到货发现有点问题，'],
    followUpLeads: ['顺便问下性价比这块，', '还有一点想提前确认，', '再问一句，'],
    duplicateCheck: /蹲活动|划不划算|关注这款/u,
  },
  {
    pattern: /急躁|易怒/u,
    presaleOpeners: ['别发套话，直接把我要问的说清楚，', '我脾气比较急，赶紧如实告诉我，'],
    aftersaleOpeners: ['真无语了，刚收到货就出状况，你们赶紧给个说法，', '买个衣服这么折腾人，现在到底怎么解决，'],
    followUpLeads: ['还有，别敷衍，', '顺便把这个也说清楚，', '再问一遍，'],
    duplicateCheck: /给个说法|别发套话|真无语/u,
  },
  {
    pattern: /已收到货不满意|不满意/u,
    presaleOpeners: ['之前买衣服踩过几次雷，这次下单前一定要问透，', '怕收到实物失望，先逐项确认清楚，'],
    aftersaleOpeners: ['刚拆开试穿完实在不太满意，跟想象中差距挺大，', '实物收到看了下不太符合预期，想问下怎么处理，'],
    followUpLeads: ['还有一点我也很在意，', '顺便问清楚，', '再确认一下，'],
    duplicateCheck: /不太满意|差距挺大|踩过.*雷/u,
  },
  {
    pattern: /包裹破损|少件|破损/u,
    presaleOpeners: ['之前收快递遇到过破损少件，想先确认下包装和发货，', '麻烦先确认下发货质检这块，'],
    aftersaleOpeners: ['刚签收拆开包裹发现外袋破了还差点少件，这怎么算，', '收到包裹发现有破损异常，麻烦赶紧核实处理，'],
    followUpLeads: ['那接下来具体怎么处理，', '顺便确认下补偿和时效，', '还有，'],
    duplicateCheck: /包裹.*破|少件/u,
  },
];

const GENERIC_PRESALE_OPENERS = [
  '你好，看中这件想下单前先确认下，',
  '麻烦问一下，买之前想先了解清楚，',
  '准备入手这件，先跟你核实个问题，',
  '刚刷到这款挺心动的，想先问问，',
];

const GENERIC_AFTERSALE_OPENERS = [
  '刚拆开试穿了一下，有点情况想咨询，',
  '收到包裹检查了下，想找你确认一下，',
  '你好，这单收到了但遇到点小状况，',
];

const STYLE_OPENERS: Record<string, string[]> = {
  friendly: ['你好呀，', '亲，麻烦问一下，', '打扰一下呀，'],
  direct: ['直接问下，', '麻烦简单说下，', '重点确认下，'],
  hesitant: ['有点纠结怕买回来不合适，', '下单前反复看了一会还是不太放心，', '怕踩雷想先多确认下，'],
  impatient: ['我赶时间，快点告诉我，', '别绕弯子直接说，', '着急下单，赶紧回复下，'],
  silent: ['问下，', '请问，'],
  bargain: ['对比了几家想看看值不值，', '准备下单前再核实下细节，'],
  skeptic: ['先说清楚免得后面扯皮，', '麻烦按实际情况如实说下，'],
  newbie: ['不太懂怎么挑，麻烦你帮我看看，', '第一次买这类款式不太拿得准，'],
};

const FOLLOWUP_LEADS_POOL = [
  '顺便再确认一下，',
  '还有一点也想了解一下，',
  '我再多问一句，',
  '对了，顺便问下，',
  '紧接着想再确认下，',
];

/**
 * 口语同义替换表：在不丢失任何核心判定关键词（如 机洗/缩水/起球/色差/尺码/版型/内衬/走光/退换）的前提下，
 * 改变句式和遣词，显著降低与原始问题库的字面相似度。
 */
const PHRASE_REWRITES: Array<{ pattern: RegExp; variants: string[] }> = [
  {
    pattern: /洗了会缩水吗/u,
    variants: ['下水洗完容不容易缩水', '正常过水洗会不会缩水变小', '水洗几次后会不会出现缩水'],
  },
  {
    pattern: /能机洗吗/u,
    variants: ['平时能直接丢洗衣机机洗吗', '支持洗衣机轻柔机洗吗', '清洗的时候可以机洗吗'],
  },
  {
    pattern: /会不会起球/u,
    variants: ['穿久了摩擦多容不容易起球', '日常穿洗几次会不会起球', '面料实际容不容易起球'],
  },
  {
    pattern: /会不会掉色/u,
    variants: ['下水洗容不容易掉色', '清洗时掉色明显吗', '正常穿洗会不会掉色'],
  },
  {
    pattern: /会不会变形/u,
    variants: ['洗几次后版型容不容易变形', '穿洗多了会不会松垮变形', '洗后会不会走样变形'],
  },
  {
    pattern: /会不会有色差/u,
    variants: ['实物和商品图色差明显吗', '拿到手颜色会不会有明显色差', '实物颜色和页面图色差大不大'],
  },
  {
    pattern: /有实拍图吗/u,
    variants: ['有没有自然光实拍图可以参考', '能看下买家秀或者实拍图吗', '有没有不加滤镜的实拍图'],
  },
  {
    pattern: /容易皱吗/u,
    variants: ['穿一天或者坐久了容不容易皱', '面料抗皱怎么样容易起皱吗', '平时穿起来是不是很容易皱'],
  },
  {
    pattern: /穿起来显瘦吗/u,
    variants: ['上身修饰身材显瘦吗', '实际穿着效果显不显瘦', '版型穿上去显瘦效果好不好'],
  },
  {
    pattern: /选哪个码合适/u,
    variants: ['建议拍哪个尺码更合身', '拿哪个码数最稳妥', '按这身材选什么尺码合适'],
  },
  {
    pattern: /偏大还是偏小/u,
    variants: ['整体尺码是偏大偏小还是正码', '版型码数偏大还是偏小一点', '实际尺码有没有偏大或偏小'],
  },
  {
    pattern: /是包边还是锁边/u,
    variants: ['内里缝份是做的包边还是锁边工艺', '衣服里面采用包边还是锁边处理', '里侧工艺是包边还是普通锁边'],
  },
  {
    pattern: /走线整齐吗/u,
    variants: ['车缝走线平整细致吗', '整体做工走线整齐不整齐', '缝线走线工整吗有没有跳线'],
  },
  {
    pattern: /有内衬吗/u,
    variants: ['衣服里面带不带内衬', '内部有没有做内衬处理', '里面配有内衬吗'],
  },
  {
    pattern: /怎么处理/u,
    variants: ['这种情况一般怎么安排处理', '现在能怎么帮我解决处理', '售后这边怎么处理比较快'],
  },
  {
    pattern: /运费谁承担/u,
    variants: ['寄回来的运费谁来承担', '退换货运费是哪边承担', '来回运费怎么算谁承担'],
  },
  {
    pattern: /可以退货吗/u,
    variants: ['支持七天无理由退货吗', '如果不合适能申请退货吗', '这种情况可以办理退货吗'],
  },
  {
    pattern: /会不会透光/u,
    variants: ['强光底下穿会不会透光', '单穿容不容易透光', '在阳光下会不会透'],
  },
  {
    pattern: /夏天穿会不会闷/u,
    variants: ['天热穿着透不透气会不会闷汗', '夏天上身透气吗会不会闷热', '热天穿起来会不会觉得闷'],
  },
  {
    pattern: /怎么保养/u,
    variants: ['平时洗涤收纳怎么保养更耐穿', '日常护理保养要注意什么', '平时怎么洗护保养比较好'],
  },
  {
    pattern: /穿上去会/u,
    variants: ['上身会', '实际穿起来会', '平时穿着容易'],
  },
  {
    pattern: /卡胯紧绷吗/u,
    variants: ['卡胯或者紧绷勒肉吗', '卡在胯部显得紧绷吗', '勒胯紧绷不舒服吗'],
  },
  {
    pattern: /的效果怎么样/u,
    variants: ['实际表现好不好', '上身效果明不明显', '穿出来的效果够不够理想'],
  },
  {
    pattern: /选尺码应该按腰围还是按臀围看更准/u,
    variants: ['挑尺码时按腰围还是照臀围选更稳妥', '优先对照腰围还是臀围拿码更准', '拍尺码照着腰围还是按臀围看更合适'],
  },
  {
    pattern: /走路会不会贴在腿上/u,
    variants: ['平时走起路来容不容易贴腿', '迈步走动会不会贴在腿上显肉', '走路的时候会不会粘在腿上'],
  },
  {
    pattern: /会不会显肚子显怀/u,
    variants: ['容不容易凸出小肚子显怀', '上身会不会显小腹显肚子', '会不会把小肚子显出来'],
  },
  {
    pattern: /会不会勒肚子/u,
    variants: ['坐久了容不容易勒着肚子难受', '腰头会不会紧勒肚子', '久坐的话会不会勒肚子'],
  },
  {
    pattern: /会不会压身高显矮/u,
    variants: ['穿出来容不容易压个子显矮', '上身会不会压身高显得比例短', '穿着会不会拖沓压身高'],
  },
  {
    pattern: /会不会显壮显虎背熊腰/u,
    variants: ['穿上去容不容易显肩宽显壮', '上身会不会显得虎背熊腰', '会不会把肩膀衬得很宽显壮'],
  },
  {
    pattern: /会不会崩开走光/u,
    variants: ['穿起来扣子容不容易撑开走光', '前襟会不会绷紧崩扣走光', '胸口位置会不会撑开走光'],
  },
  {
    pattern: /单穿会不会透/u,
    variants: ['直接单穿容不容易透肉', '单穿的话透不透光', '直接穿出门会不会显透'],
  },
  {
    pattern: /会不会扎脖子、扎皮肤/u,
    variants: ['贴肤穿容不容易扎脖子磨皮肤', '直接贴身穿会不会觉得扎人', '上身会不会扎皮肤不舒服'],
  },
  {
    pattern: /容不容易起静电/u,
    variants: ['穿脱的时候会不会劈啪起静电', '干冷天穿着容易起静电吗', '容不容易静电粘身'],
  },
  {
    pattern: /会不会卡档/u,
    variants: ['坐下起身容不容易卡档', '穿久了会不会觉得卡档勒着', '活动的时候会不会卡档'],
  },
  {
    pattern: /容不容易起皱/u,
    variants: ['平时穿着坐久了会不会起很多褶皱', '穿大半天容不容易皱巴巴的', '日常穿洗容易起皱吗'],
  },
  {
    pattern: /会不会/u,
    variants: ['容不容易', '实际穿着会不会', '平时会不会'],
  },
  {
    pattern: /怎么样/u,
    variants: ['表现好不好', '实际体验如何', '够不够实用'],
  },
  {
    pattern: /有没有/u,
    variants: ['有没有', '目前有没有', '具体有没有'],
  },
  {
    pattern: /可以吗[？?]?$/u,
    variants: ['行不行呀？', '方便办理吗？', '这样合适吗？'],
  },
  {
    pattern: /还能退吗[？?]?$/u,
    variants: ['还可以申请退换吗？', '这样还能正常办理退货吗？', '支持退换处理吗？'],
  },
];

function stripLeadingGreeting(text: string): string {
  return text.replace(/^(?:你好[呀啊]?[，,、\s]*|请问[，,、\s]*|麻烦问[一]?下[，,、\s]*)/u, '').trim();
}

function joinOpenerAndBody(opener: string, body: string): string {
  let cleanBody = body;
  // 若开场已带「我」，且原句也以「我…」开头，去掉重复主语「我」让衔接更像真人聊天
  if (opener.startsWith('我') && cleanBody.startsWith('我') && !/^我们/u.test(cleanBody)) {
    cleanBody = `平时${cleanBody.slice(1)}`;
  }
  return normalizePunctuation(`${opener}${cleanBody}`);
}

function applySafeRewrite(text: string, productCategory: string | null | undefined, rng: () => number, variantOffset: number): string {
  let out = text;
  for (const rule of PHRASE_REWRITES) {
    if (rule.pattern.test(out)) {
      const candidate = out.replace(rule.pattern, pick(rule.variants, rng, variantOffset));
      if (!productCategory || isQuestionCompatibleWithCategory(candidate, productCategory)) {
        out = candidate;
        break;
      }
    }
  }
  return out;
}

function applyGarmentReference(
  text: string,
  garmentPhrase: string | null,
  productCategory: string | null | undefined,
): string {
  if (!garmentPhrase) return text;
  // 若问题本身已明确写出了衣物部位/款式名词（如“裤子/裙子/毛衣/大衣/衬衫/卫衣/吊带/针织”），不硬替换以免语义冲突
  if (/连衣裙|半身裙|牛仔裤|阔腿裤|短裤|裤子|裙子|毛衣|针织|风衣|大衣|羽绒服|西装|卫衣|衬衫|吊带|打底|T恤/u.test(text)) {
    return text;
  }
  if (!/(?:这款|这件|这个)(?![码色个项种])/u.test(text)) return text;
  const candidate = text.replace(/(?:这款|这件|这个)/u, garmentPhrase);
  if (productCategory && !isQuestionCompatibleWithCategory(candidate, productCategory)) {
    return text;
  }
  return candidate;
}

function findPersona(bgText: string): PersonaFraming | null {
  if (!bgText) return null;
  for (const persona of PERSONA_FRAMINGS) {
    if (persona.pattern.test(bgText)) return persona;
  }
  return null;
}

/**
 * 当管理员在素材库新建了自定义买家背景（未命中内置人设词典）时，
 * 直接抽取该背景的名称与需求描述作为剧本开场与追问基调，确保任意自定义背景都能“带入情境”。
 */
export function buildDynamicPersonaFromBackground(bgName: string, bgDescription: string): PersonaFraming | null {
  const shortName = String(bgName || '')
    .replace(/^[^：:]{1,8}[：:]/u, '')
    .trim();
  if (!shortName || shortName.length < 2 || /^(?:通用|默认|案例回流|常规买家)$/u.test(shortName)) {
    return null;
  }
  const descParts = String(bgDescription || '')
    .replace(/^(?:需求|背景|关注点|痛点)[：:]/u, '')
    .split(/[、，,；;。]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 16)
    .slice(0, 2);
  const needClause = descParts.length ? `，比较看重${descParts.join('和')}` : '';
  const escaped = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    pattern: new RegExp(escaped, 'u'),
    presaleOpeners: [
      `我是${shortName}的需求${needClause}，下单前想先确认下，`,
      `平时偏重${shortName}${needClause}，麻烦帮我看下，`,
    ],
    aftersaleOpeners: [
      `本来是按${shortName}买的${needClause}，刚收到试了下有点不太合预期，`,
      `我这边是${shortName}的场景，刚拆开遇到点情况，想问下，`,
    ],
    followUpLeads: ['顺便结合我这个需求确认下，', '还有一点比较在意，', '再多问一句，'],
    duplicateCheck: new RegExp(escaped, 'u'),
  };
}

function normalizePunctuation(text: string): string {
  return text
    .replace(/([，,]){2,}/gu, '，')
    .replace(/[，,]\s*[？?]/gu, '？')
    .replace(/\s+/g, ' ')
    .trim();
}

const ROBOTIC_DERIVED_RE = /关于[“"'].+[”"']|还有哪些需要注意|可以再帮我确认一下吗/u;

/** 识别问题的细粒度语义意图，用于识别同剧本内反复问同一意思的情况。 */
export function detectQuestionIntentKey(text: string): string {
  const clean = String(text || '').trim();
  if (/买家秀|实拍|实物图|视频|晒图/u.test(clean)) return 'photo-proof';
  if (/自然光|室内光|灯光|偏亮|偏暗|显白|显黑|显老气|肤色/u.test(clean)) return 'color-tone';
  if (/色差|颜色.{0,8}(?:一样|一致|差距|差得多|相符)/u.test(clean)) return 'color-diff';
  if (/机洗|洗衣机/u.test(clean)) return 'wash-machine';
  if (/干洗/u.test(clean)) return 'wash-dryclean';
  if (/缩水/u.test(clean)) return 'wash-shrink';
  if (/掉色|褪色|串色/u.test(clean)) return 'wash-fade';
  if (/起球|勾丝/u.test(clean)) return 'fabric-pilling';
  if (/透光|透肉|走光/u.test(clean)) return 'fabric-sheer';
  if (/偏大|偏小|正码/u.test(clean)) return 'size-bias';
  if (/(?:选|拍|穿|推荐).{0,5}(?:码|尺码|尺寸)/u.test(clean)) return 'size-recommend';
  if (/运费险|运费谁承担|运费怎么算/u.test(clean)) return 'freight-insurance';
  if (/退货|换货|换码|退换/u.test(clean)) return 'return-exchange';
  if (/什么时候发|多久发|几天发|出库/u.test(clean)) return 'shipping-time';
  if (/多久到|几天到|物流多久/u.test(clean)) return 'delivery-time';
  if (/包边|锁边/u.test(clean)) return 'craft-edge';
  if (/走线|针脚|做工/u.test(clean)) return 'craft-stitch';
  if (/内衬/u.test(clean)) return 'craft-lining';
  if (/什么材质|什么面料|成分|含棉/u.test(clean)) return 'material-comp';
  if (/透气|闷汗|闷热|亲肤|扎/u.test(clean)) return 'material-feel';
  if (/优惠券|活动|满减|折扣/u.test(clean)) return 'promo-coupon';
  return '';
}

function charBigramSet(text: string): Set<string> {
  const clean = String(text || '')
    .replace(/[\s，,。！？?、：:；;“”"'（）()【】\[\]~～啊呀呢嘛哦哈啦吧的了]/gu, '');
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

/** 判定两个问句是否在语义或字面上高度重复（避免同一剧本反复问同一问题）。 */
export function isNearDuplicateQuestion(a: string, b: string): boolean {
  const cleanA = String(a || '').trim();
  const cleanB = String(b || '').trim();
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;
  const intentA = detectQuestionIntentKey(cleanA);
  const intentB = detectQuestionIntentKey(cleanB);
  if (intentA && intentA === intentB) return true;

  const setA = charBigramSet(cleanA);
  const setB = charBigramSet(cleanB);
  if (!setA.size || !setB.size) return false;
  let inter = 0;
  for (const bg of setA) {
    if (setB.has(bg)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 && inter / union >= 0.55;
}

/** 同主题递进追问库：当原始问题或补题出现语义重复时，推进到下一个合理关注维度，而不是复读同一问题。 */
const PROGRESSIVE_NEXT_ANGLES: Record<string, string[]> = {
  'color-diff': [
    '在不同光线下颜色偏亮还是偏暗，日常穿显不显肤色？',
    '浅色或深色款洗几次以后容不容易褪色发旧？',
    '如果收到实物觉得颜色和预期不太一样，支持七天退换吗？',
  ],
  'photo-proof': [
    '评价区里的买家秀或者实拍视频一般在哪里可以直接看到？',
    '自然光下的实拍和主图相比，质感细节出入大吗？',
  ],
  'size-recommend': [
    '整体版型偏修身还是偏宽松，平时按常规尺码拍就行吗？',
    '收到试穿如果尺码不太合身，支持换码且有运费险吗？',
  ],
  'size-bias': [
    '腰围和臀围哪个位置比较挑身材，选码建议优先看哪项？',
    '如果试穿后觉得松紧不合适，换尺码怎么操作？',
  ],
  'wash-machine': [
    '平时清洗完怎么晾晒才能不容易变形起皱？',
    '深浅色分开洗的话，下水容不容易掉色或缩水？',
  ],
  'wash-shrink': [
    '洗完后需要平铺阴干还是可以正常悬挂晾晒？',
    '平时穿久了容不容易起球或者变形松垮？',
  ],
  'material-comp': [
    '这款面料贴身穿亲不亲肤透气，热天会不会觉得闷？',
    '日常穿洗几次容不容易起球或者起静电？',
  ],
  'material-feel': [
    '这种面料平时清洗和收纳打理有什么要注意的？',
    '穿久了摩擦多的地方容不容易起球变形？',
  ],
  'craft-stitch': [
    '衣服里面的包边和内衬做工平整吗，日常耐不耐穿？',
    '如果收到发现线头或瑕疵问题，售后怎么处理？',
  ],
  'return-exchange': [
    '退换货寄回去的运费怎么算，下单有送运费险吗？',
    '申请退换后一般多久能审核并处理完成？',
  ],
};

/** 剥离可能与线上动态推送冲突的静态机械转场前缀，确保模拟接待上下文衔接自然且无双前缀。 */
export function stripStaticTransitionPrefix(text: string): string {
  return String(text || '')
    .trim()
    .replace(/^(?:顺便再?问[一]?[下句][，,：:\s]*|顺便帮我看看[，,：:\s]*|顺便确认[一]?下[，,：:\s]*|顺便核实[一]?下[，,：:\s]*|对了[，,、\s]*(?:顺便问下[，,：:\s]*)?|还有一点[^，,。！？?]{0,8}[，,：:\s]*|还有[，,：:\s]*|再多问一句[，,：:\s]*|再确认[一]?[下句][，,：:\s]*|另外[，,：:\s]*)/u, '')
    .trim();
}

/**
 * 将原始问题库序列（`buyer_qa`）按「买家背景 × 关联商品 × 沟通风格 × 变体序号」进行情境化改写：
 * - 第 1 轮自然带入买家咨询背景基调；
 * - 全序列去重并把重复语义推进到合理递进维度，杜绝同一问题反复追问或机械兜底句；
 * - 第 2~N 轮保持单句清晰核心意图、不堆砌机械转场词，保证与线上模拟接待的上下文动态追问 100% 兼容。
 */
export function diversifyScriptQuestionSeq(
  baseSeq: ScriptQuestion[],
  context: ScriptVariationContext,
): ScriptQuestion[] {
  if (!Array.isArray(baseSeq) || !baseSeq.length) return baseSeq;

  const variantIndex = Math.max(0, Number(context.variantIndex) || 0);
  const bgName = String(context.bgName || '').trim();
  const bgDescription = String(context.bgDescription || '').trim();
  const bgText = `${bgName} ${bgDescription}`.trim();
  const styleCode = String(context.styleCode || 'friendly').trim();
  const stage = context.stage === 'aftersale' ? 'aftersale' : 'presale';
  const garmentPhrase = extractGarmentPhrase(context.productTitle);

  const seed =
    (Number(context.seed) || 0) ^
    hashText(`${bgText}|${context.productTitle || ''}|${styleCode}|${variantIndex}|${baseSeq.map((q) => q.question).join('|')}`);
  const rng = createRng(seed || 20261202);

  // 多变体时：对于无转接依赖、长度 >= 3 的核心问题，偶数/奇数变体适度轮换第 2~N 轮次序，避免节奏千篇一律
  let working = baseSeq.map((item) => ({ ...item }));
  const allCore = working.every((item) => (item.sourceType || 'core') === 'core');
  const hasTransfer = working.some((item) => item.needTransfer);
  if (allCore && !hasTransfer && working.length >= 3 && variantIndex % 2 === 1) {
    const [first, ...rest] = working;
    const shift = Math.max(1, variantIndex % rest.length);
    const rotated = [...rest.slice(shift), ...rest.slice(0, shift)];
    working = [first, ...rotated].map((item, idx) => ({ ...item, seq: idx + 1 }));
  }

  const persona = findPersona(bgText) || buildDynamicPersonaFromBackground(bgName, bgDescription);
  const emitted: ScriptQuestion[] = [];
  const emittedTexts: string[] = [];

  for (let idx = 0; idx < working.length; idx += 1) {
    const item = working[idx];
    const raw = String(item.question || '').trim();
    if (!raw) continue;

    // 1. 若遇到旧式机械兜底句，先尝试替换为与前文语义不重复的合理递进问句
    let baseText = raw;
    if (ROBOTIC_DERIVED_RE.test(baseText)) {
      const prevIntent = emittedTexts.map((t) => detectQuestionIntentKey(t)).find(Boolean) || '';
      const progressivePool = PROGRESSIVE_NEXT_ANGLES[prevIntent] || [];
      const replacement = progressivePool.find(
        (cand) =>
          !emittedTexts.some((prev) => isNearDuplicateQuestion(prev, cand)) &&
          (!context.productCategory || isQuestionCompatibleWithCategory(cand, context.productCategory)),
      );
      if (replacement) {
        baseText = replacement;
      } else if (emitted.length >= 3) {
        continue;
      }
    }

    let text = applySafeRewrite(baseText, context.productCategory, rng, variantIndex + idx);
    if (idx === 0 || (variantIndex + idx) % 2 === 0) {
      text = applyGarmentReference(text, garmentPhrase, context.productCategory);
    }

    // 2. 检测与前序轮次是否语义重复（如“实物颜色和图片一样吗”后紧跟“会不会有色差”）：自动推进到下一维度或去重
    if (emittedTexts.some((prev) => isNearDuplicateQuestion(prev, text))) {
      const dupIntent = detectQuestionIntentKey(text) || detectQuestionIntentKey(baseText);
      const pool = PROGRESSIVE_NEXT_ANGLES[dupIntent] || [];
      const progressive = pool.find(
        (cand) =>
          !emittedTexts.some((prev) => isNearDuplicateQuestion(prev, cand)) &&
          (!context.productCategory || isQuestionCompatibleWithCategory(cand, context.productCategory)),
      );
      if (progressive) {
        text = progressive;
      } else if (emitted.length >= 2) {
        continue;
      }
    }

    if (emitted.length === 0) {
      // 第 1 轮：融合买家背景人设或风格开场（绝不使用“另外”，保持与既有验收用例兼容）
      // 若本轮核心问题属于价保/优惠/会员/订单/发票/支付/现货等通用服务问题，不硬拼体型/面料类人设前缀以免跨意图违和或干扰判定
      const body = stripLeadingGreeting(text);
      const isGenericServiceQuestion =
        /价保|保价|差价|优惠券|满减|到手价|活动价|会员|新人福利|积分|发票|开票|改地址|取消订单|支付方式|花呗|分期|抹零|涨价|直播间|加急|优先发货|现货|库存|断码|补货|发货|截单|快递|顺丰|偏远|赠品|礼盒/u.test(body);
      const alreadyHasContext = persona ? persona.duplicateCheck.test(body) : false;
      let opener = '';
      if (persona && !alreadyHasContext && !isGenericServiceQuestion) {
        const pool = stage === 'aftersale' ? persona.aftersaleOpeners : persona.presaleOpeners;
        opener = pick(pool, rng, variantIndex);
      } else if (STYLE_OPENERS[styleCode]?.length && (variantIndex > 0 || text === raw)) {
        opener = pick(STYLE_OPENERS[styleCode], rng, variantIndex);
      } else if (text === raw) {
        const fallbackPool = stage === 'aftersale' ? GENERIC_AFTERSALE_OPENERS : GENERIC_PRESALE_OPENERS;
        opener = pick(fallbackPool, rng, variantIndex);
      }

      if (opener) {
        const candidate = joinOpenerAndBody(opener, body);
        if (!context.productCategory || isQuestionCompatibleWithCategory(candidate, context.productCategory)) {
          text = candidate;
        }
      }
    } else {
      // 第 2~N 轮：不堆砌“顺便问下/还有/对了”等机械转场词，交由模拟接待运行时根据上下文自动衔接
      const cleaned = stripStaticTransitionPrefix(text);
      if (cleaned.length >= 5) text = cleaned;
    }

    // 静默型买家不堆砌过长前缀；其他风格在文本与原句完全相同时，仅当末尾不含语气词时才追加轻微自然语气词，杜绝「呢呢？」「呀呀？」叠词
    if (text === raw && styleCode !== 'silent') {
      const hasTrailingParticle = /[吗嘛呢呀啊吧么][？?]?$/u.test(text);
      if (!hasTrailingParticle) {
        const suffix = /[？?]$/u.test(text)
          ? pick(['呀？', '呢？'], rng, variantIndex + idx)
          : pick(['，麻烦帮我看下。', '，想确认清楚。'], rng, variantIndex + idx);
        const replaced = /[？?]$/u.test(text)
          ? text.replace(/[？?]$/u, suffix)
          : `${text.replace(/[。！!]$/u, '')}${suffix}`;
        if (!context.productCategory || isQuestionCompatibleWithCategory(replaced, context.productCategory)) {
          text = replaced;
        }
      }
    }
    // 统一兜底清洗重复语气词与标点（如 呢呢？ / 呀呀？ / 吗呢？）
    text = text
      .replace(/([呢呀啊吗嘛吧])\1+(?=[？?。！!\s]*$)/gu, '$1')
      .replace(/(?:吗呢|呢吗|吗呀)(?=[？?。！!\s]*$)/gu, '吗');

    emittedTexts.push(text);
    emitted.push({
      ...item,
      seq: emitted.length + 1,
      question: text,
      // 保留与 question 一致的 baseQuestion（若原本存在）避免下游回退回原题库字面文本
      ...(item.baseQuestion !== undefined ? { baseQuestion: text } : {}),
    });
  }

  return emitted.length ? emitted : working;
}

/**
 * 自动智能匹配买家背景：当用户选择「自动匹配背景」时，
 * 按咨询内容的分类/阶段优先挑选最贴合且不重复的买家背景。
 */
export function pickAutoBackgroundsForQa(
  qa: { stage?: string | null; category?: string | null; template_name?: string | null },
  allBgs: AutoBackgroundCandidate[],
  count: number,
  seed = 20261202,
): AutoBackgroundCandidate[] {
  if (!allBgs.length || count <= 0) return [];
  const stage = qa.stage === 'aftersale' ? 'aftersale' : 'presale';
  const isWomenTopic =
    qa.category === '女装专项' ||
    /女装|连衣裙|半身裙|牛仔|毛衣|针织|风衣|大衣|羽绒服|尺码|版型|面料|显瘦|显白|走光|穿搭/u.test(
      String(qa.template_name || ''),
    );

  const scored = allBgs.map((bg, idx) => {
    const text = `${bg.name} ${bg.description || ''} ${bg.category || ''}`;
    let score = 0;
    if (stage === 'aftersale') {
      if (bg.category === '售后反馈相关' || bg.category === '退换货相关' || /售后|不满意|破损|挑剔|谨慎|急躁/u.test(text)) {
        score += 40;
      }
      if (isWomenTopic && (bg.category === '女装专项' || bg.category === '商品咨询相关')) {
        score += 20;
      }
    } else {
      if (bg.category === '售后反馈相关' || /售后场景|包裹破损|已收到货不满意/u.test(text)) {
        score -= 40;
      }
      if (isWomenTopic && bg.category === '女装专项') score += 45;
      if (isWomenTopic && bg.category === '商品咨询相关') score += 30;
      if (/通勤|约会|换季|周末|面试|微胖|高个子|小个子|面料|耐穿|爽快|谨慎/u.test(text)) score += 20;
    }
    return { bg, score, tie: hashText(`${seed}|${qa.template_name || ''}|${bg.id}|${idx}`) };
  });

  scored.sort((a, b) => b.score - a.score || a.tie - b.tie);
  const topPool = scored.slice(0, Math.max(count * 3, 12));
  const rng = createRng(seed ^ hashText(String(qa.template_name || 'auto-bg')));
  const shuffled = [...topPool].sort((a, b) => b.score - a.score || (rng() - 0.5));

  const picked: AutoBackgroundCandidate[] = [];
  for (let i = 0; i < count; i += 1) {
    picked.push(shuffled[i % shuffled.length].bg);
  }
  return picked;
}

const VARIANT_ANGLE_TAGS = ['场景实穿', '细节核实', '对比决策', '高频追问', '深度体验'];

/**
 * 为同一批次生成的剧本构建唯一且语义清晰的剧本名称。
 * 首次出现沿用标准「阶段-背景简称-模板名」，同一批次内重复时自动附带差异化视角标签。
 */
export function buildDistinctScriptName(
  stage: string | null | undefined,
  bgName: string,
  templateName: string,
  usedNames: Set<string>,
  variantIndex = 0,
): string {
  const stageName = stage === 'aftersale' ? '售后' : '售前';
  const bgShort = String(bgName || '').replace(/^[^：:]*[：:]/, '') || '常规买家';
  const base = `${stageName}-${bgShort}-${templateName}`;
  if (!usedNames.has(base)) {
    usedNames.add(base);
    return base;
  }
  for (let offset = 0; offset < VARIANT_ANGLE_TAGS.length; offset += 1) {
    const tag = VARIANT_ANGLE_TAGS[(variantIndex + offset) % VARIANT_ANGLE_TAGS.length];
    const candidate = `${base}（${tag}）`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
  let seq = 2;
  while (usedNames.has(`${base}#${seq}`)) seq += 1;
  const fallback = `${base}#${seq}`;
  usedNames.add(fallback);
  return fallback;
}

export interface ComposableQaSource {
  id?: number;
  template_name: string;
  accepted_answer?: string | null;
  stage?: string | null;
  category?: string | null;
  question_list: string[];
  key_points: string[][];
}

/**
 * 将多条咨询问题模板与可选的临时自定义问句，在同一个「买家咨询背景基调」下融合成一套连贯多轮问题源。
 * - 自动去重相同问句；
 * - 若勾选的模板过多导致总轮次超过 maxRounds（默认 10 轮），按轮询均衡抽取各主题的核心问句，避免单套剧本过长。
 */
export function composeMultiQaSource(
  qas: ComposableQaSource[],
  customQuestions: string[] = [],
  maxRounds = 10,
): {
  template_name: string;
  accepted_answer: string;
  stage: 'presale' | 'aftersale';
  category: string;
  question_list: string[];
  key_points: string[][];
} {
  const cleanCustom = (customQuestions || [])
    .map((q) => String(q || '').trim())
    .filter(Boolean);
  const validQas = (qas || []).filter((q) => Array.isArray(q.question_list) && q.question_list.length > 0);
  const seen = new Set<string>();
  const question_list: string[] = [];
  const key_points: string[][] = [];

  const pushUnique = (q: string, kps?: string[]) => {
    const clean = String(q || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    question_list.push(clean);
    const normKps = Array.isArray(kps) && kps.length ? kps.map((k) => String(k || '').trim()).filter(Boolean) : ['有效回应'];
    key_points.push(normKps.length ? normKps : ['有效回应']);
  };

  const totalQaQuestions = validQas.reduce((sum, qa) => sum + qa.question_list.length, 0);
  const qaBudget = Math.max(1, maxRounds - Math.min(cleanCustom.length, 4));

  if (totalQaQuestions <= qaBudget) {
    for (const qa of validQas) {
      qa.question_list.forEach((q, idx) => pushUnique(q, qa.key_points?.[idx]));
    }
  } else if (validQas.length > 0) {
    // 均衡轮询抽取，保证每个选中的咨询主题至少贡献靠前的核心问题
    const maxLen = Math.max(...validQas.map((qa) => qa.question_list.length));
    for (let roundIdx = 0; roundIdx < maxLen && question_list.length < qaBudget; roundIdx += 1) {
      for (const qa of validQas) {
        if (question_list.length >= qaBudget) break;
        if (roundIdx < qa.question_list.length) {
          pushUnique(qa.question_list[roundIdx], qa.key_points?.[roundIdx]);
        }
      }
    }
  }

  for (const cq of cleanCustom) {
    if (question_list.length >= maxRounds) break;
    pushUnique(cq, ['有效回应']);
  }

  const shortTopic = (name: string) =>
    String(name || '')
      .replace(/^(?:女装咨询|女装售后|女装专项|咨询|售后)[-－—：:\s]*/u, '')
      .trim() || name;

  let template_name = '自定义咨询剧本';
  if (validQas.length === 1) {
    template_name = cleanCustom.length ? `${validQas[0].template_name}+补充追问` : validQas[0].template_name;
  } else if (validQas.length > 1) {
    const head = validQas.slice(0, 2).map((q) => shortTopic(q.template_name)).join('+');
    template_name = validQas.length > 2 ? `${head}等${validQas.length}项综合咨询` : `${head}综合咨询`;
  } else if (cleanCustom.length) {
    template_name = cleanCustom[0].replace(/[？?！!。]+$/u, '').slice(0, 20);
  }

  const stage: 'presale' | 'aftersale' =
    validQas.some((q) => q.stage === 'aftersale') ||
    cleanCustom.some((q) => /退货|退款|换货|补发|破损|少件|发错|开线|脱线|瑕疵|污渍|质量问题|投诉|赔偿|差评|售后/u.test(q))
      ? 'aftersale'
      : 'presale';

  const accepted_answer = validQas
    .map((q) => String(q.accepted_answer || '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('；');

  const category = validQas.find((q) => q.category === '女装专项')?.category || validQas[0]?.category || '女装专项';

  return {
    template_name: template_name.slice(0, 80),
    accepted_answer,
    stage,
    category,
    question_list,
    key_points,
  };
}

