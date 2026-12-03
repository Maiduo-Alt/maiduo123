/**
 * 商品材质提取与回复页面动态问句生成（纯函数，无副作用）。
 *
 * 设计目的：
 * 1. 问题库中关于材质/面料/洗护的内容不写死具体材质名称（如纯棉/真丝/羊毛/聚酯纤维等），
 *    统一使用通用表述或 `{商品材质}` 占位符，保持服装类目高度通用。
 * 2. 在模拟接待（回复页面）运行时，根据当前会话绑定的商品库商品的实际材质（优先读取商品属性
 *    `attributes` 中的材质/面料/成分字段，其次从商品标题提取），动态生成贴合该商品真实材质的买家提问。
 * 3. 若当前商品未填写材质属性且标题未含材质词，则平滑退化为自然通用问法，绝不露出 `{商品材质}` 原始占位符。
 */

export interface ProductMaterialSource {
  title?: string | null;
  attributes?: Array<{ name?: string | null; value?: string | null }> | null;
}

export interface ExtractedProductMaterial {
  /** 商品库中原始材质/成分描述，如 "95%棉 5%氨纶" */
  raw: string;
  /** 适合放进买家口语提问的简短材质称呼，如 "95%棉5%氨纶" 或 "纯棉" */
  shortLabel: string;
  /** 来源：attribute（商品属性）/ title（商品标题）/ none（未标注） */
  source: 'attribute' | 'title' | 'none';
}

const PLACEHOLDER_RE = /\{商品材质\}/gu;

const GENERIC_ATTRIBUTE_VALUES = new Set([
  '其他',
  '其它',
  '其他材质',
  '其他面料',
  '见详情',
  '见水洗标',
  '详见详情页',
  '无',
  '暂无',
  '未知',
  '-',
  '--',
]);

const KNOWN_TITLE_MATERIALS = [
  '桑蚕丝',
  '三醋酸',
  '醋酸',
  '天丝棉',
  '精梳纯棉',
  '精梳棉',
  '新疆长绒棉',
  '长绒棉',
  '纯棉',
  '全棉',
  '棉麻',
  '亚麻',
  '真丝',
  '重磅真丝',
  '绵羊毛',
  '美利奴羊毛',
  '羊毛',
  '羊绒',
  '羊羔毛',
  '水貂绒',
  '法兰绒',
  '珊瑚绒',
  '灯芯绒',
  '德绒',
  '冰丝',
  '天丝',
  '莫代尔',
  '莱赛尔',
  '竹纤维',
  '雪纺',
  '蕾丝',
  '网纱',
  '欧根纱',
  '针织',
  '牛仔',
  '西装料',
  '毛呢',
  '羽绒',
  '白鸭绒',
  '鹅绒',
  '聚酯纤维',
  '涤纶',
  '锦纶',
  '尼龙',
  '氨纶',
  '粘纤',
  '人造棉',
  '丝绒',
  '金丝绒',
  '麂皮绒',
  'PU皮',
  '真皮',
  '绵羊皮',
];

function cleanMaterialText(input: string): string {
  return String(input || '')
    .replace(/\s+/g, ' ')
    .replace(/[；;]+$/g, '')
    .trim();
}

function toShortMaterialLabel(raw: string): string {
  const cleaned = cleanMaterialText(raw);
  if (!cleaned) return '';
  // 如果本身简短（<= 14 字），直接去掉多余空格作为自然称呼
  const compact = cleaned.replace(/\s+/g, '');
  if (compact.length <= 14) return compact;
  // 若是多段成分（如 "面料：65%棉 35%聚酯纤维；里料：100%聚酯纤维"），优先取第一段主面料
  const firstSegment = cleaned.split(/[；;，,\/|]/u)[0]?.replace(/^(?:主?面料|材质|成分)[:：]\s*/u, '').trim() || cleaned;
  const compactFirst = firstSegment.replace(/\s+/g, '');
  if (compactFirst.length <= 14) return compactFirst;
  // 再尝试提取其中的核心已知材质词
  for (const kw of KNOWN_TITLE_MATERIALS) {
    if (compactFirst.includes(kw)) return kw;
  }
  return compactFirst.slice(0, 12);
}

/** 从商品库商品对象中提取材质/面料信息。 */
export function extractProductMaterial(product?: ProductMaterialSource | null): ExtractedProductMaterial {
  if (!product) return { raw: '', shortLabel: '', source: 'none' };

  const attrs = Array.isArray(product.attributes) ? product.attributes : [];
  // 优先匹配明确的「面料/材质/成分」属性
  const prioritized = attrs
    .map((a) => ({
      name: cleanMaterialText(String(a?.name || '')),
      value: cleanMaterialText(String(a?.value || '')),
    }))
    .filter((a) => a.name && a.value && !GENERIC_ATTRIBUTE_VALUES.has(a.value));

  const primaryAttr =
    prioritized.find((a) => /^(?:主?面料|材质成分|面料成分|材质|面料|成分)$/u.test(a.name)) ||
    prioritized.find((a) => /面料|材质|成分|含棉|填充/u.test(a.name));

  if (primaryAttr) {
    const shortLabel = toShortMaterialLabel(primaryAttr.value);
    if (shortLabel) {
      return { raw: primaryAttr.value, shortLabel, source: 'attribute' };
    }
  }

  // 其次从商品标题中提取常见服装材质词
  const title = cleanMaterialText(String(product.title || ''));
  if (title) {
    for (const kw of KNOWN_TITLE_MATERIALS) {
      if (title.includes(kw)) {
        return { raw: kw, shortLabel: kw, source: 'title' };
      }
    }
  }

  return { raw: '', shortLabel: '', source: 'none' };
}

function alreadyMentionsConcreteMaterial(text: string): boolean {
  return KNOWN_TITLE_MATERIALS.some((kw) => text.includes(kw));
}

function buildMaterialNoun(label: string): string {
  if (!label) return '面料';
  if (/(?:面料|材质|纤维|料|绒|丝|棉|麻|毛|纱|皮|呢|纺|织|仔)$/u.test(label)) {
    return label.endsWith('面料') || label.endsWith('材质') ? label : `${label}材质`;
  }
  return `${label}面料`;
}

/**
 * 将单条买家提问按当前商品库的实际材质动态实例化（用于回复页面发送前与会话初始化）。
 * - 含 `{商品材质}` 占位符时：有商品材质则填入真实材质，无材质则退化为自然通用表述。
 * - 不含占位符但属于材质/洗护类问句（含「这款面料/这个材质」等泛称）且商品有明确材质时：
 *   自动将泛称具体化为当前商品的真实材质，提升模拟接待真实度。
 */
export function materializeQuestionWithProduct(
  question: string,
  product?: ProductMaterialSource | null,
): string {
  const rawText = String(question || '');
  if (!rawText) return rawText;

  const info = extractProductMaterial(product);
  const hasPlaceholder = PLACEHOLDER_RE.test(rawText);
  PLACEHOLDER_RE.lastIndex = 0;

  if (hasPlaceholder) {
    if (info.shortLabel) {
      const noun = buildMaterialNoun(info.shortLabel);
      // 针对「这款的{商品材质}具体是什么成分」这类追问成分的句式做更自然的口语衔接
      let rendered = rawText
        .replace(/这款的\{商品材质\}具体是什么成分/gu, `我看商品写的材质是${info.shortLabel}，具体成分比例是多少`)
        .replace(/\{商品材质\}具体是什么成分/gu, `${noun}具体成分比例是多少`)
        .replace(/这款\{商品材质\}/gu, `这款${noun}`)
        .replace(/\{商品材质\}/gu, noun);
      // 避免出现 "面料面料" / "材质材质" 叠词
      rendered = rendered.replace(/面料面料/gu, '面料').replace(/材质材质/gu, '材质');
      return rendered;
    }
    // 商品未标注具体材质时，平滑退化为自然通用表述，不露占位符
    return rawText
      .replace(/这款的\{商品材质\}具体是什么成分/gu, '这款具体是什么面料成分')
      .replace(/\{商品材质\}具体是什么成分/gu, '这款具体是什么面料成分')
      .replace(/这款\{商品材质\}/gu, '这款面料')
      .replace(/\{商品材质\}/gu, '面料')
      .replace(/面料面料/gu, '面料')
      .replace(/材质材质/gu, '材质');
  }

  // 无占位符但本身是材质/洗护类通用问句，且商品库已有明确材质、问句尚未提及具体材质时，自然注入当前商品材质
  if (
    info.shortLabel &&
    !alreadyMentionsConcreteMaterial(rawText) &&
    /(?:这款|这件|这个)(?:面料|材质)/u.test(rawText)
  ) {
    const noun = buildMaterialNoun(info.shortLabel);
    return rawText
      .replace(/(这款|这件|这个)(?:面料|材质)/u, `$1${noun}`)
      .replace(/面料面料/gu, '面料')
      .replace(/材质材质/gu, '材质');
  }

  return rawText;
}

/** 批量对会话中的 ScriptQuestion 列表进行商品材质动态实例化。 */
export function materializeQuestionsForSession<
  T extends { question: string; baseQuestion?: string; conversationPlan?: { promptTemplates?: string[]; [k: string]: any } },
>(questions: T[], product?: ProductMaterialSource | null): T[] {
  return (questions || []).map((q) => {
    const nextQuestion = materializeQuestionWithProduct(q.question, product);
    const nextBase = q.baseQuestion ? materializeQuestionWithProduct(q.baseQuestion, product) : q.baseQuestion;
    const nextPlan = q.conversationPlan?.promptTemplates?.length
      ? {
          ...q.conversationPlan,
          promptTemplates: q.conversationPlan.promptTemplates.map((tpl) =>
            materializeQuestionWithProduct(tpl, product),
          ),
        }
      : q.conversationPlan;
    return {
      ...q,
      question: nextQuestion,
      ...(nextBase !== undefined ? { baseQuestion: nextBase } : {}),
      ...(nextPlan !== undefined ? { conversationPlan: nextPlan } : {}),
    };
  });
}
